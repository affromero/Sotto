// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';

describe('sottoTransaction', () => {
  it('keeps a custom execution deadline independent of connection wait time', async () => {
    const deadlines: { maxWait: number; timeout?: number }[] = [];
    const database = {
      $transaction: async (
        work: () => Promise<string>,
        options: { maxWait: number; timeout?: number }
      ) => {
        deadlines.push(options);
        return work();
      },
    } as unknown as PrismaClient;

    const run = (options: { timeoutMs?: number; maxWaitMs?: number }) =>
      sottoTransaction(database, async () => 'ok', options);
    await run({ timeoutMs: 50 });
    await run({ maxWaitMs: 250 });
    expect(deadlines[0]).toMatchObject({ maxWait: 10_000, timeout: 50 });
    expect(deadlines[1]).toMatchObject({ maxWait: 250 });
    expect(deadlines[1]).not.toHaveProperty('timeout');
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects an invalid execution timeout of %s before opening a transaction',
    (timeoutMs) => {
      const database = { $transaction: vi.fn() } as unknown as PrismaClient;
      expect(() => sottoTransaction(database, async () => 'ok', { timeoutMs })).toThrow(
        'Transaction timeout must be a positive integer'
      );
    }
  );
});
