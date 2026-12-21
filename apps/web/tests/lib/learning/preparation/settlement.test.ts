// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { CLASS_PREPARATION_WRITE_TIMEOUT_MS } from '@/lib/classes/preparation-state';
import { learningPreparationProviderRequest } from '@/lib/learning/preparation/preparation-provider';
import { withClassGeneration } from '@/lib/learning/classes/formative/class-generation-state';

// Model a database lock held beyond Prisma's five second interactive default.
vi.mock('@/lib/prisma', () => ({
  prismaUnfiltered: {
    $transaction: async (
      work: (db: unknown) => Promise<unknown>,
      options: { timeout?: number }
    ) => {
      const wait = async (ms: number) => {
        if (ms > (options.timeout ?? 5_000)) throw new Error('Transaction expired');
      };
      return work({
        $queryRaw: (sql: TemplateStringsArray, value: unknown) =>
          wait(sql[0].includes('pg_sleep') ? Number(value) * 1000 : 6_200),
        courseClass: {
          findUnique: async () => ({
            status: 'GENERATING',
            attempt: 1,
            course: { userId: 'owner' },
          }),
        },
      });
    },
  },
}));

describe('class preparation transaction deadlines', () => {
  it('allows a contended material write after rechecking ownership and attempt', async () => {
    const execution = { userId: 'owner', authorize: async () => ({ userId: 'owner' }) };
    const write = async () => 'saved';
    await expect(withClassGeneration(execution, 'class', 1, write)).resolves.toBe('saved');
    await expect(withClassGeneration(execution, 'class', 2, write)).rejects.toMatchObject({
      name: 'ClassGenerationCancelledError',
    });
  });

  function provider(delay: number, settlementTimeoutMs?: number) {
    const outcomes: string[] = [];
    let sends = 0;
    let unresolved = false;
    const request = learningPreparationProviderRequest(
      {
        selection: {},
        settlementTimeoutMs,
        admit: async () => ({ dispatch: true }),
        settle: async (db, attempt, outcome) => {
          expect(attempt.id).toBeTruthy();
          if (outcome === 'succeeded') await db.$queryRaw`SELECT pg_sleep(${delay / 1000})`;
          outcomes.push(outcome);
        },
      },
      new AbortController().signal,
      () => {
        unresolved = true;
      }
    );
    const send = () =>
      request(new Request('https://provider.invalid/'), async () => {
        sends++;
        return new Response('ok');
      });
    return { send, state: () => ({ sends, outcomes, unresolved }) };
  }

  it('settles a slow write without sending the provider request again', async () => {
    const call = provider(6_200, CLASS_PREPARATION_WRITE_TIMEOUT_MS);
    expect(await (await call.send()).text()).toBe('ok');
    expect(call.state()).toEqual({ sends: 1, outcomes: ['succeeded'], unresolved: false });
  });

  it.each([
    [6_200, undefined],
    [10_500, CLASS_PREPARATION_WRITE_TIMEOUT_MS],
  ])('fences retries after a %i ms write outlasts its transaction', async (delay, timeout) => {
    const call = provider(delay, timeout);
    await expect(call.send()).rejects.toMatchObject({ name: 'PreparationProviderOutcomeUnknown' });
    await expect(call.send()).rejects.toThrow(/earlier provider outcome is unresolved/);
    expect(call.state()).toEqual({ sends: 1, outcomes: ['unknown'], unresolved: true });
  });
});
