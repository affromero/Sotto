import type { Prisma } from '@/generated/prisma/client';
import type { ClassPreparation } from '../preparation-state';
import {
  isLearningQualityFailure,
  isLearningSubscriptionFailure,
  readLearningFailure,
  type LearningFailure,
} from '../quality/teaching-failure-store';
import { hasResumablePreparationAgentCalls } from './agent-call-receipts';

/**
 * Canonical resumability check shared across preparation admission, activity reads,
 * and admin diagnostics. Subscription limits take precedence over quality rejections
 * when parallel stages fail with both.
 */
export async function canResumeClassPreparation(
  database: Prisma.TransactionClient,
  operation: ClassPreparation,
  options: { binding?: string; failure?: LearningFailure | null } = {}
): Promise<boolean> {
  if (
    operation.intent ||
    operation.result === 'created' ||
    operation.status !== 'FAILED' ||
    operation.failure !== 'generation_failed'
  )
    return false;
  const failure =
    options.failure !== undefined
      ? options.failure
      : await readLearningFailure(database, operation);
  if (!failure) return false;
  if (isLearningSubscriptionFailure(failure)) {
    return hasResumablePreparationAgentCalls(database, operation, options.binding);
  }
  if (isLearningQualityFailure(failure)) {
    return hasResumablePreparationAgentCalls(database, operation, options.binding, {
      requireSavedCalls: true,
    });
  }
  return false;
}
