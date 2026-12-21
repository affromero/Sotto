// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { Prisma, PrismaClient } from '@/generated/prisma/client';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';

describe('sottoTransaction', () => {
  it('applies a 30s default interactive transaction timeout and 10s maxWait', async () => {
    const $transaction = vi.fn(
      async (op: (tx: Prisma.TransactionClient) => Promise<string>) =>
        op({} as Prisma.TransactionClient)
    );
    const database = { $transaction } as unknown as PrismaClient;

    const result = await sottoTransaction(database, async () => 'ok');

    expect(result).toBe('ok');
    expect($transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'Serializable',
      maxWait: 10_000,
      timeout: 30_000,
    });
  });

  it('respects explicit timeoutMs and maxWaitMs overrides', async () => {
    const $transaction = vi.fn(
      async (op: (tx: Prisma.TransactionClient) => Promise<string>) =>
        op({} as Prisma.TransactionClient)
    );
    const database = { $transaction } as unknown as PrismaClient;

    await sottoTransaction(database, async () => 'ok', { timeoutMs: 50, maxWaitMs: 250 });

    expect($transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'Serializable',
      maxWait: 250,
      timeout: 50,
    });
  });

  it('rejects non-positive or non-integer timeoutMs and maxWaitMs', () => {
    const database = { $transaction: vi.fn() } as unknown as PrismaClient;

    expect(() => sottoTransaction(database, async () => 'ok', { timeoutMs: 0 })).toThrow(
      'Transaction timeout must be a positive integer'
    );
    expect(() => sottoTransaction(database, async () => 'ok', { maxWaitMs: -1 })).toThrow(
      'Transaction maxWait must be a positive integer'
    );
  });
});
