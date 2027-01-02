import { z } from 'zod';
import {
  findAgentSubscriptionLimit,
  isAgentSubscriptionLimit,
} from '@/lib/providers/agents/subscription-limit';
import { SectionQualityError } from '../section-quality';
import { generationDiagnostic } from './failure/diagnostic';
import { ReviewerProtocolError, TeachingQualityRejectionError } from './teaching-quality';
import { retainedTeachingFailure, teachingFailureSchema } from './teaching-failure';
import { generationAttemptFailures, generationAttemptFailuresSchema } from './generation-structure';
import {
  reviewerProtocolEvidence,
  reviewerProtocolEvidenceSchema,
} from './private-protocol-evidence';

const generationFailureCategorySchema = z.enum([
  'teaching_rejected',
  'review_protocol',
  'section_quality',
  'database_conflict',
  'subscription_limit',
  'generation_failed',
]);

export type GenerationFailureCategory = z.infer<typeof generationFailureCategorySchema>;

const failureDetailSchema = z
  .object({
    category: generationFailureCategorySchema,
    teachingFailure: teachingFailureSchema.optional(),
    attemptFailures: generationAttemptFailuresSchema.optional(),
    protocolEvidence: reviewerProtocolEvidenceSchema.optional(),
    subscriptionPause: z
      .object({
        reason: z.enum(['reserve', 'unavailable']),
        resetAt: z.iso.datetime().nullable(),
      })
      .strict()
      .optional(),
  })
  .strict();
const stageFailureSchema = failureDetailSchema.extend({
  stage: z.enum(['grammar', 'reading', 'listening', 'writing']),
});
export const generationFailureSchema = failureDetailSchema.extend({
  stages: z
    .array(stageFailureSchema)
    .min(1)
    .max(4)
    .refine((stages) => new Set(stages.map(({ stage }) => stage)).size === stages.length)
    .optional(),
});
export type GenerationFailure = z.infer<typeof generationFailureSchema>;

/** The durable explanation category is shared with older readers; review authority stays private. */
export function durableGenerationFailure(failure: GenerationFailure): GenerationFailure {
  const durable = generationFailureSchema.parse(failure);
  const project = (detail: z.infer<typeof failureDetailSchema>) => {
    if (detail.teachingFailure?.kind === 'teaching') detail.teachingFailure.kind = 'explanations';
    for (const attempt of detail.attemptFailures ?? [])
      if (attempt.type === 'teaching' && attempt.failure.kind === 'teaching')
        attempt.failure.kind = 'explanations';
    for (const evidence of detail.protocolEvidence ?? [])
      if (evidence.kind === 'teaching') evidence.kind = 'explanations';
  };
  project(durable);
  for (const stage of durable.stages ?? []) project(stage);
  return durable;
}

const parallelFailures = new WeakMap<
  object,
  { stages: z.infer<typeof stageFailureSchema>[]; cleanupUnconfirmed: boolean }
>();

function captureFailureDetail(error: unknown): z.infer<typeof failureDetailSchema> {
  const subscription = findAgentSubscriptionLimit(error);
  const attemptFailures = generationAttemptFailures(error);
  const protocolEvidence = reviewerProtocolEvidence(error);
  const teachingFailure =
    error instanceof TeachingQualityRejectionError && error.teachingFailure
      ? error.teachingFailure
      : error instanceof ReviewerProtocolError && error.teachingFailure
        ? (retainedTeachingFailure(error) ?? error.teachingFailure)
        : error instanceof SectionQualityError && error.blindReviewFailure
          ? error.blindReviewFailure
          : retainedTeachingFailure(error);
  return failureDetailSchema.parse({
    category: classifyGenerationFailure(error),
    ...(teachingFailure ? { teachingFailure } : {}),
    ...(attemptFailures ? { attemptFailures } : {}),
    ...(protocolEvidence ? { protocolEvidence } : {}),
    ...(subscription && subscription.reason !== 'exhausted'
      ? { subscriptionPause: { reason: subscription.reason, resetAt: subscription.resetAt } }
      : {}),
  });
}

/** Retain settled child failures while preserving the original thrown error and cleanup identity. */
export function retainParallelGenerationFailures(
  error: unknown,
  failures: readonly {
    stage: z.infer<typeof stageFailureSchema>['stage'];
    error: unknown;
  }[],
  cleanupUnconfirmed: boolean
): void {
  if ((typeof error !== 'object' || error === null) && typeof error !== 'function') return;
  const stages = generationFailureSchema.parse({
    ...captureFailureDetail(error),
    stages: failures.map((failure) => ({
      stage: failure.stage,
      ...captureFailureDetail(failure.error),
    })),
  }).stages;
  if (stages) parallelFailures.set(error, { stages, cleanupUnconfirmed });
}

export function generationCleanupUnconfirmed(error: unknown): boolean {
  if ((typeof error !== 'object' || error === null) && typeof error !== 'function') return false;
  return parallelFailures.get(error)?.cleanupUnconfirmed === true;
}

export function captureGenerationFailure(error: unknown): GenerationFailure {
  const stages =
    (typeof error === 'object' && error !== null) || typeof error === 'function'
      ? parallelFailures.get(error)?.stages
      : undefined;
  return generationFailureSchema.parse({
    ...captureFailureDetail(error),
    ...(stages ? { stages } : {}),
  });
}

/** Classify trusted terminal errors without retaining provider messages or transport bodies. */
export function classifyGenerationFailure(error: unknown): GenerationFailureCategory {
  if (isAgentSubscriptionLimit(error)) return 'subscription_limit';
  if (error instanceof TeachingQualityRejectionError) return 'teaching_rejected';
  if (error instanceof ReviewerProtocolError) return 'review_protocol';
  if (error instanceof SectionQualityError) return 'section_quality';
  const diagnostic = generationDiagnostic(error);
  if (
    diagnostic.type === 'prisma' &&
    (diagnostic.code === 'P2034' ||
      diagnostic.code === 'serialization_conflict' ||
      diagnostic.code === 'deadlock')
  )
    return 'database_conflict';
  return 'generation_failed';
}
