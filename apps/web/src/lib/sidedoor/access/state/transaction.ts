import { retrySerializableTransaction } from 'thesidedoor-core/storage/sql';
import type { Prisma, PrismaClient } from '@/generated/prisma/client';

const DEFAULT_TRANSACTION_MAX_WAIT_MS = 10_000;
const DEFAULT_TRANSACTION_TIMEOUT_MS = 30_000;

/** Retry only complete database transactions. External effects belong after commit. */
export function sottoTransaction<Result>(
  database: PrismaClient,
  operation: (transaction: Prisma.TransactionClient) => Promise<Result>,
  options: { signal?: AbortSignal; timeoutMs?: number; maxWaitMs?: number } = {}
): Promise<Result> {
  if (
    options.timeoutMs !== undefined &&
    (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1)
  )
    throw new Error('Transaction timeout must be a positive integer');
  if (
    options.maxWaitMs !== undefined &&
    (!Number.isSafeInteger(options.maxWaitMs) || options.maxWaitMs < 1)
  )
    throw new Error('Transaction maxWait must be a positive integer');
  const maxWait = options.maxWaitMs ?? DEFAULT_TRANSACTION_MAX_WAIT_MS;
  const timeout = options.timeoutMs ?? DEFAULT_TRANSACTION_TIMEOUT_MS;
  return retrySerializableTransaction(
    () =>
      database.$transaction(operation, {
        isolationLevel: 'Serializable',
        maxWait,
        timeout,
      }),
    { signal: options.signal }
  );
}
