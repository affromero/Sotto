import { skillRequirementsSchema, type CefrLevel } from '@sotto/shared';
import { z } from 'zod';
import { OptimisticStateStore } from 'thesidedoor-core/storage/optimistic';
import type { AtomicStateBackend } from 'thesidedoor-core/storage/optimistic';
import { delegationBindingSchema } from 'thesidedoor-core/runtime/delegation';
import { randomUUID } from 'node:crypto';
import {
  normalizePreparationReviewMode,
  preparationReviewEffortSchema,
  preparationReviewModeSchema,
} from './preparation/review-policy';

// Allow contention on class writes without extending admission or heartbeat transactions.
export const CLASS_PREPARATION_WRITE_TIMEOUT_MS = 10_000;

// Version 8 keeps the admission decision in the existing durable identity, so
// older web instances can read the strict preparation record during cutover.
export function newClassPreparationId(initialA1Class: boolean): string {
  const id = randomUUID();
  const last = Number.parseInt(id[35], 16);
  return `${id.slice(0, 14)}8${id.slice(15, 35)}${((last & 14) | Number(initialA1Class)).toString(16)}`;
}

export function classPreparationInitialA1(operation: ClassPreparation): boolean {
  if (operation.id[14] !== '8') return operation.initialA1Class ?? true;
  const captured = (Number.parseInt(operation.id[35], 16) & 1) === 1;
  if (operation.initialA1Class !== undefined && operation.initialA1Class !== captured)
    throw new PreparationConflictError('The preparation policy changed.');
  return captured;
}

export function classPreparationRequiresTeachingProof(
  operation: ClassPreparation,
  level: CefrLevel
): boolean {
  return (
    operation.intent?.kind !== 'REPAIR' && level === 'A1' && classPreparationInitialA1(operation)
  );
}

export const quizRetryContextSchema = z
  .object({
    previousQuestions: z
      .array(
        z
          .object({
            question: z.string().min(1).max(16000),
            options: z.array(z.string().max(8000)).min(2).max(4),
          })
          .strict()
      )
      .min(1)
      .max(1000),
    missedQuestions: z
      .array(
        z
          .object({
            question: z.string().min(1).max(16000),
            selectedAnswer: z.string().min(1).max(8000),
            explanation: z.string().min(1).max(32000),
          })
          .strict()
      )
      .min(1)
      .max(5),
  })
  .strict()
  .refine((value) => new TextEncoder().encode(JSON.stringify(value)).length <= 262144);

export const preparationSchema = z
  .object({
    id: z.uuid(),
    courseId: z.string().min(1),
    userId: z.string().min(1),
    courseCreatedAt: z.number().int(),
    userCreatedAt: z.number().int(),
    instanceId: z.uuid(),
    createdAt: z.number().int(),
    availableAt: z.number().int(),
    expiresAt: z.number().int(),
    timeZone: z.string().min(1).max(100),
    deferAudio: z.boolean(),
    maxProviderRequests: z.number().int().min(1).max(256).nullable(),
    subscriptionReservePercent: z.number().int().min(1).max(99).optional(),
    reviewMode: preparationReviewModeSchema.optional(),
    reviewEffort: preparationReviewEffortSchema.optional(),
    subscriptionReplayRoot: z.uuid().optional(),
    requirements: skillRequirementsSchema.optional(),
    initialA1Class: z.boolean().optional(),
    intent: z
      .object({
        kind: z.enum(['REGENERATE', 'REPAIR']),
        classId: z.string().min(1),
        attempt: z.number().int().positive(),
        priorStatus: z.string().min(1),
        classFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        grammarSourceHash: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        writingSourceHash: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        speakingSourceHash: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        skills: z.array(z.enum(['GRAMMAR', 'READING', 'LISTENING', 'SPEAKING', 'WRITING'])),
        retainedQuiz: z
          .object({
            version: z.literal(1),
            sections: z.array(
              z
                .object({
                  sectionId: z.string().min(1),
                  digest: z.string().regex(/^[a-f0-9]{64}$/),
                })
                .strict()
            ),
          })
          .strict()
          .optional(),
        retry: z
          .object({
            sectionId: z.string().min(1),
            expectedAttempt: z.number().int().positive(),
            expectedRevision: z.number().int().nonnegative(),
            sourceReceipt: z
              .object({ version: z.literal(1), digest: z.string().regex(/^[a-f0-9]{64}$/) })
              .strict()
              .optional(),
            context: quizRetryContextSchema,
            readingVocabulary: z.json().optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    courseLevel: z.string().optional(),
    speechFingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    selection: z
      .object({
        provider: z.string().min(1),
        model: z.string().min(1),
        endpoint: z.string().optional(),
        isolatedImage: z.string().optional(),
        credentialFingerprint: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .nullable(),
        moderationCredentialFingerprint: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .nullable()
          .optional(),
      })
      .strict(),
    grant: delegationBindingSchema,
    inputFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    status: z.enum([
      'QUEUED',
      'RUNNING',
      'CANCELLING',
      'CANCELLED',
      'COMPLETED',
      'FAILED',
      'UNRESOLVED',
    ]),
    classId: z.string().nullable(),
    audioEpisodeIds: z.array(z.string().min(1)).max(16),
    result: z.enum(['created', 'gated', 'done', 'requirements']).nullable(),
    updatedAt: z.number().int(),
    failure: z
      .enum(['generation_failed', 'source_unreadable', 'interrupted', 'expired'])
      .nullable(),
  })
  .strict();

export type ClassPreparation = z.infer<typeof preparationSchema>;
const activePreparation = (value: ClassPreparation) =>
  ['QUEUED', 'RUNNING', 'CANCELLING', 'UNRESOLVED'].includes(value.status);

export class PreparationConflictError extends Error {
  constructor(message = 'This course already has an active preparation task.') {
    super(message);
    this.name = 'PreparationConflictError';
  }
}

/** The database caller owns the transaction spanning this state and course/outbox rows. */
export function preparationStore(backend: AtomicStateBackend) {
  return new OptimisticStateStore<ClassPreparation | null>({
    backend,
    parse: (value) => preparationSchema.nullable().parse(value),
    initial: () => null,
  });
}

/** Replays retain the original identity. A new request cannot replace uncertain work. */
export function admitPreparation(current: ClassPreparation | null, proposed: ClassPreparation) {
  const next = preparationSchema.parse(proposed);
  if (!current || !activePreparation(current)) return next;
  if (
    current.userId === next.userId &&
    current.courseCreatedAt === next.courseCreatedAt &&
    current.userCreatedAt === next.userCreatedAt &&
    current.instanceId === next.instanceId &&
    current.inputFingerprint === next.inputFingerprint &&
    current.deferAudio === next.deferAudio &&
    current.maxProviderRequests === next.maxProviderRequests &&
    current.subscriptionReservePercent === next.subscriptionReservePercent &&
    normalizePreparationReviewMode(current.reviewMode) ===
      normalizePreparationReviewMode(next.reviewMode) &&
    current.reviewEffort === next.reviewEffort &&
    current.timeZone === next.timeZone &&
    JSON.stringify(current.selection) === JSON.stringify(next.selection) &&
    (next.deferAudio
      ? current.availableAt === next.availableAt
      : current.availableAt <= next.availableAt) &&
    current.status !== 'UNRESOLVED'
  )
    return current;
  throw new PreparationConflictError();
}

type PreparationLifecycle = Pick<
  ClassPreparation,
  'status' | 'audioEpisodeIds' | 'expiresAt' | 'availableAt' | 'updatedAt' | 'failure'
>;

export function startPreparation<T extends PreparationLifecycle>(current: T, now: number): T {
  if (current.status === 'CANCELLING' && current.audioEpisodeIds.length === 0)
    return { ...current, status: 'CANCELLED', updatedAt: now };
  if (current.status === 'RUNNING')
    return { ...current, status: 'UNRESOLVED', failure: 'interrupted', updatedAt: now };
  if (current.status !== 'QUEUED') return current;
  if (now < current.availableAt) throw new PreparationConflictError('Preparation is not due yet.');
  if (now >= current.expiresAt)
    return { ...current, status: 'FAILED', failure: 'expired', updatedAt: now };
  return { ...current, status: 'RUNNING', updatedAt: now };
}

export function cancelPreparation<T extends PreparationLifecycle>(current: T, now: number): T {
  if (current.status === 'COMPLETED' && current.audioEpisodeIds.length > 0)
    return { ...current, status: 'CANCELLING', updatedAt: now };
  if (current.status === 'QUEUED') return { ...current, status: 'CANCELLED', updatedAt: now };
  if (current.status === 'RUNNING') return { ...current, status: 'CANCELLING', updatedAt: now };
  if (current.status === 'UNRESOLVED')
    throw new PreparationConflictError(
      'This task needs execution recovery before it can be replaced.'
    );
  return current;
}
