import { type CefrLevel } from '@sotto/shared';
import { resolveSkillRequirementsInTransaction } from '../learning/skill-requirements';
import { readSkillRequirements } from '../learning/skill-requirements';
import {
  requireRepairQuizFence,
  quizRetrySourceDigest,
  retainedQuizReceipt,
  selectClassRepairSkills,
} from '../learning/classes/formative/class-repair';
import { captureClassQuizRetry } from '../learning/classes/formative/class-quiz-retry';
import { claimClassRegenerationInTransaction } from '../learning/classes/formative/class-generation-state';
import { readPristine } from './regeneration/pristine';
import { targetFingerprint } from './regeneration/target-fingerprint';
export { preparationProgress } from './generation/preparation-progress';
import { learningSpeechFingerprint } from '../learning/speech-configuration';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { prepareJob } from 'thesidedoor-core/runtime/outbox';
import { z } from 'zod';
import { delegationGrantBinding, type DelegationGrant } from 'thesidedoor-core/runtime/delegation';
import { Prisma } from '@/generated/prisma/client';
import { prismaUnfiltered as prisma } from '@/lib/prisma';
import type { SottoProviderExecution } from '@/lib/sidedoor/credentials/runtime/provider-execution';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { SIDEDOOR_STATE_ID } from '@/lib/sidedoor/access/state/store';
import { captureCourseStorage } from '@/lib/sidedoor/storage/core/course-storage';
import { sottoJobOutbox } from '@/lib/sidedoor/jobs/core/job-delivery';
import { resolveCapturedLearningAi, captureLearningModerationCredential } from '@/lib/learning-ai';
import { assertCourseNotesAvailable } from '@/lib/course-notes/scope';
import { learningCredentialFingerprint } from './preparation-selection';
import { canReadLocalSubscription } from './preparation/subscription-reserve';
import { parseAgentModelId } from '@/lib/agent-models/id';
import { validateSottoExecutionCredential } from '@/lib/sidedoor/credentials/runtime/credential-execution';
import { classPreparationGrant, preparationGrantSpec } from './preparation-grant';
import { settlePreparationCleanup } from './preparation/settlement';
import { writingRepairSourceHash } from './repair/writing-repair-source';
import { speakingRepairSourceHash } from './repair/speaking-repair-source';
import { grammarRepairSourceHash } from './repair/grammar-repair-source';
import {
  readLearningFailure,
  writeLearningFailure,
  learningFailureReason,
  isLearningQualityFailure,
  isLearningSubscriptionFailure,
  type LearningFailure,
} from './quality/teaching-failure-store';
import {
  capturePreparationSubscriptionAccount,
  clearPreparationAgentCalls,
  retainCompletedStageAgentCalls,
} from './preparation/agent-call-receipts';
import { canResumeClassPreparation } from './preparation/resume';
import {
  normalizePreparationReviewMode,
  type PreparationReviewEffort,
  type PreparationReviewMode,
} from './preparation/review-policy';
import type { PreparationStage } from './preparation/usage';
import {
  admitPreparation,
  cancelPreparation,
  PreparationConflictError,
  newClassPreparationId,
  type ClassPreparation,
} from './preparation-state';

import {
  CLASS_PREPARATION_QUEUE,
  classPreparationBackend,
  classPreparationPayload,
  classPreparationStore,
  validateClassPreparation,
  validatePreparationSchedule,
} from './preparation/runtime';
export {
  CLASS_PREPARATION_QUEUE,
  classPreparationBackend,
  classPreparationPayload,
  classPreparationStore,
  validateClassPreparation,
} from './preparation/runtime';

/** The operation and outbox record commit before callers receive an accepted response. */
export async function requestClassPreparation(
  courseId: string,
  execution: SottoProviderExecution,
  input: {
    sourceUrl?: string;
    topic?: string;
    courseNotesOnly?: boolean;
    intent?: {
      kind: 'REGENERATE' | 'REPAIR';
      classId: string;
      expectedAttempt: number;
      pristineSnapshot?: string;
      retry?: { sectionId: string; expectedRevision: number };
    };
    availableAt?: number;
    maxProviderRequests?: number;
    subscriptionReservePercent?: number;
    reviewMode?: PreparationReviewMode;
    reviewEffort?: PreparationReviewEffort;
    resumeOperationId?: string;
    deferAudio?: boolean;
    timeZone?: string;
    expectedPreviousPreparation?: { operationId: string; classId: string };
  } = {}
): Promise<ClassPreparation> {
  let resumeBinding: string | undefined;
  if (input.resumeOperationId) {
    if (
      input.intent ||
      input.sourceUrl ||
      input.topic ||
      input.courseNotesOnly !== undefined ||
      input.expectedPreviousPreparation ||
      input.reviewMode !== undefined ||
      input.reviewEffort !== undefined
    )
      throw new PreparationConflictError(
        'Resume the saved preparation without changing its source or review settings.'
      );
    const previous = await sottoTransaction(
      prisma,
      async (database) => {
        const actor = await execution.authorize(database);
        const operation = await validateClassPreparation(
          database,
          courseId,
          input.resumeOperationId!,
          true
        );
        if (
          actor.userId !== operation.userId ||
          !(await canResumeClassPreparation(database, operation))
        )
          throw new PreparationConflictError(
            'This preparation has no verified model work to resume.'
          );
        const parent = await sottoJobOutbox(database).read(operation.id);
        const payload = classPreparationPayload.safeParse(parent?.job.payload);
        if (!payload.success)
          throw new PreparationConflictError('The saved preparation details are unavailable.');
        return { operation, payload: payload.data };
      },
      { signal: execution.signal }
    );
    resumeBinding =
      (await capturePreparationSubscriptionAccount(previous.operation, execution)) ?? undefined;
    if (!resumeBinding)
      throw new PreparationConflictError('The original subscription account is unavailable.');
    input = {
      resumeOperationId: input.resumeOperationId,
      sourceUrl: previous.payload.sourceUrl,
      topic: previous.payload.topic,
      courseNotesOnly: previous.payload.courseNotesOnly,
      timeZone: previous.operation.timeZone,
      deferAudio: previous.operation.deferAudio,
      maxProviderRequests: previous.operation.maxProviderRequests ?? undefined,
      subscriptionReservePercent: previous.operation.subscriptionReservePercent,
      reviewMode: previous.operation.reviewMode,
      reviewEffort: previous.operation.reviewEffort,
    };
  }
  const normalizedReviewMode = normalizePreparationReviewMode(input.reviewMode);
  const now = Date.now();
  const { availableAt, budgeted, maxProviderRequests, timeZone } = validatePreparationSchedule(
    input,
    now
  );
  const revision = randomUUID();
  classPreparationPayload.parse({
    courseId,
    operationId: revision,
    ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
    ...(input.topic ? { topic: input.topic } : {}),
    ...(input.courseNotesOnly ? { courseNotesOnly: true } : {}),
  });
  if (input.expectedPreviousPreparation && input.intent)
    throw new PreparationConflictError('Choose either a new class or an existing class.');
  const inputFingerprint = createHash('sha256')
    .update(
      JSON.stringify({
        sourceUrl: input.sourceUrl || null,
        topic: input.topic || null,
        ...(input.courseNotesOnly ? { courseNotesOnly: true } : {}),
      })
    )
    .digest('hex');
  const ai = await resolveCapturedLearningAi(execution.userId, execution);
  if (
    input.subscriptionReservePercent !== undefined &&
    ((ai.provider !== 'codex' && ai.provider !== 'claude-code' && ai.provider !== 'agy') ||
      !canReadLocalSubscription(ai.provider, ai.isolatedImage) ||
      !parseAgentModelId(ai.model, ai.provider)?.model)
  )
    throw new PreparationConflictError(
      'Choose an explicit local Codex, Claude Code, or Antigravity subscription model to use the reserve.'
    );
  if (input.reviewEffort !== undefined && ai.provider !== 'codex' && ai.provider !== 'claude-code')
    throw new PreparationConflictError(
      'Review effort applies only to Codex and Claude Code models.'
    );
  const moderationCredential = await captureLearningModerationCredential(execution);
  if (
    budgeted &&
    (ai.provider === 'codex' ||
      ai.provider === 'agy' ||
      (ai.provider === 'claude-code' && !ai.isolatedImage))
  )
    throw new PreparationConflictError(
      'Budgeted background preparation requires an API or local HTTP model. Select one in Settings.'
    );
  const selection = {
    provider: ai.provider,
    model: ai.model,
    ...(ai.endpoint ? { endpoint: ai.endpoint } : {}),
    ...(ai.isolatedImage ? { isolatedImage: ai.isolatedImage } : {}),
    credentialFingerprint: learningCredentialFingerprint(ai.execution.credential),
    moderationCredentialFingerprint: learningCredentialFingerprint(moderationCredential),
  };
  const previous = await sottoTransaction(
    prisma,
    async (database) => {
      const actor = await execution.authorize(database);
      if (actor.userId !== execution.userId) throw new PreparationConflictError();
      if (ai.execution.credential)
        await validateSottoExecutionCredential(
          database,
          execution.authorize,
          ai.execution.credential,
          execution.signal
        );
      if (moderationCredential)
        await validateSottoExecutionCredential(
          database,
          execution.authorize,
          moderationCredential,
          execution.signal
        );
      if (!input.intent) {
        const course = await database.course.findFirst({
          where: { id: courseId, userId: actor.userId },
          select: { nativeLang: true, targetLang: true, currentLevel: true },
        });
        if (!course) throw new PreparationConflictError('Course not found.');
        const requirements = await resolveSkillRequirementsInTransaction(database, execution, {
          scope: 'CLASS',
          nativeLang: course.nativeLang,
          targetLang: course.targetLang,
          level: course.currentLevel as CefrLevel,
        });
        await learningSpeechFingerprint(
          database,
          execution.authorize,
          requirements,
          execution.signal
        );
      }
      if (input.expectedPreviousPreparation) {
        const cls = await database.courseClass.findUnique({
          where: { id: input.expectedPreviousPreparation.classId },
          select: { courseId: true, status: true },
        });
        if (cls && (cls.courseId !== courseId || cls.status !== 'GENERATING'))
          throw new PreparationConflictError('The unpublished class changed. Refresh its status.');
        return input.expectedPreviousPreparation;
      }
      if (input.intent) return null;
      const current = await classPreparationStore(database, courseId).read();
      if (
        input.resumeOperationId &&
        (current?.id !== input.resumeOperationId ||
          !isDeepStrictEqual(current.selection, selection) ||
          !(await canResumeClassPreparation(database, current, { binding: resumeBinding })))
      )
        throw new PreparationConflictError('The saved preparation changed. Refresh its status.');
      if (
        !current ||
        current.userId !== actor.userId ||
        current.intent ||
        current.result === 'created' ||
        !current.classId ||
        !['FAILED', 'CANCELLED'].includes(current.status)
      )
        return null;
      return { operationId: current.id, classId: current.classId };
    },
    { signal: execution.signal }
  );
  if (previous) await cancelClassPreparation(courseId, execution, previous);
  const result = await sottoTransaction(
    prisma,
    async (database) => {
      const actor = await execution.authorize(database);
      if (actor.userId !== execution.userId)
        throw new PreparationConflictError('The learner changed.');
      if (ai.execution.credential)
        await validateSottoExecutionCredential(
          database,
          execution.authorize,
          ai.execution.credential,
          execution.signal
        );
      if (moderationCredential)
        await validateSottoExecutionCredential(
          database,
          execution.authorize,
          moderationCredential,
          execution.signal
        );
      const ownership = await captureCourseStorage(database, courseId);
      if (ownership.userId !== actor.userId)
        throw new PreparationConflictError('Course not found.');
      const courseScope = ownership.scopes.find(
        (scope) => scope.subjectId === `course:${courseId}`
      )!;
      const userScope = ownership.scopes.find(
        (scope) => scope.subjectId === `profile:${actor.userId}`
      )!;
      const course = await database.course.findUniqueOrThrow({
        where: { id: courseId },
        select: {
          nativeLang: true,
          targetLang: true,
          currentLevel: true,
        },
      });
      const store = classPreparationStore(database, courseId);
      let current = await store.read();
      const resumed =
        input.resumeOperationId && current?.id === input.resumeOperationId ? current : null;
      if (
        input.resumeOperationId &&
        (!resumed ||
          !(await canResumeClassPreparation(database, resumed, { binding: resumeBinding })) ||
          !isDeepStrictEqual(resumed.selection, selection) ||
          resumed.subscriptionReservePercent !== input.subscriptionReservePercent ||
          normalizePreparationReviewMode(resumed.reviewMode) !== normalizedReviewMode ||
          resumed.reviewEffort !== input.reviewEffort)
      )
        throw new PreparationConflictError(
          'The original class settings or saved model work changed.'
        );
      if (input.expectedPreviousPreparation) {
        const expected = input.expectedPreviousPreparation;
        if (
          !current ||
          current.id !== expected.operationId ||
          current.classId !== expected.classId ||
          current.intent ||
          current.result === 'created' ||
          !['FAILED', 'CANCELLED'].includes(current.status)
        )
          throw new PreparationConflictError('The failed preparation changed. Refresh its status.');
        await validateClassPreparation(database, courseId, current.id, true);
      }
      if (current?.status === 'FAILED' || current?.status === 'CANCELLED') {
        const cleanup = await settlePreparationCleanup(database, current);
        current = cleanup.operation;
        if (!cleanup.settled) return { cleanupBlocked: true as const };
        if (cleanup.cleanupClass) {
          const { recoverPrerequisiteClassDeletion } = await import('./help/prerequisite-deletion');
          const recovered = await recoverPrerequisiteClassDeletion(
            database,
            cleanup.cleanupClass.id,
            current.userId,
            {
              operationId: current.id,
              attempt: cleanup.cleanupClass.attempt,
              createdAt: cleanup.cleanupClass.createdAt,
            }
          );
          if (
            !recovered ||
            recovered.phase !== 'complete' ||
            recovered.episodeJobs.some((job) => job.phase !== 'complete')
          )
            return { cleanupBlocked: true as const };
        }
        if (
          input.expectedPreviousPreparation &&
          (await database.courseClass.findUnique({
            where: { id: input.expectedPreviousPreparation.classId },
            select: { id: true },
          }))
        )
          throw new PreparationConflictError('The unpublished class changed. Refresh its status.');
      }
      if (input.intent)
        await database.$queryRaw`
          SELECT cls.id FROM "CourseClass" cls
          JOIN "Course" course ON course.id = cls."courseId"
          WHERE cls.id = ${input.intent.classId} AND course.id = ${courseId}
            AND course."userId" = ${actor.userId}
          FOR UPDATE OF cls
        `;
      if (input.intent?.retry) {
        await requireRepairQuizFence(database);
        await database.$queryRaw`
          SELECT s.id FROM "ClassSection" s
          JOIN "CourseClass" cls ON cls.id = s."classId"
          JOIN "Course" course ON course.id = cls."courseId"
          WHERE cls.id = ${input.intent.classId} AND course.id = ${courseId}
            AND course."userId" = ${actor.userId}
          ORDER BY s.id FOR UPDATE OF s
        `;
      }
      const target = input.intent
        ? await database.courseClass.findFirst({
            where: { id: input.intent.classId, courseId, course: { userId: actor.userId } },
            include: {
              lesson: true,
              course: true,
              sections: {
                include: {
                  questions: true,
                  prompts: true,
                  writingPrompts: true,
                  episode: { include: { script: true } },
                },
              },
            },
          })
        : null;
      if (input.intent && (!target || target.status === 'PASSED'))
        throw new PreparationConflictError('Class not found or already passed.');
      if (input.courseNotesOnly || target?.courseNotesOnly)
        await assertCourseNotesAvailable(database, courseId, actor.userId);
      const requirements =
        (input.intent?.kind !== 'REGENERATE' && target
          ? readSkillRequirements(target.skillRequirements)
          : null) ??
        (await resolveSkillRequirementsInTransaction(database, execution, {
          scope: 'CLASS',
          nativeLang: course.nativeLang,
          targetLang: course.targetLang,
          level: (target && !target.sourceUrl && !target.sourceTitle && !target.courseNotesOnly
            ? target.lesson.level
            : course.currentLevel) as CefrLevel,
        }));
      const initialA1Class =
        requirements.level === 'A1' &&
        !(await database.courseClass.findFirst({
          where: {
            courseId,
            status: 'PASSED',
            courseNotesOnly: false,
            skillRequirements: { path: ['level'], equals: 'A1' },
            ...(target ? { createdAt: { lt: target.createdAt } } : {}),
          },
          select: { id: true },
        }));
      const id = newClassPreparationId(initialA1Class);
      const payload = classPreparationPayload.parse({
        courseId,
        operationId: id,
        ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
        ...(input.topic ? { topic: input.topic } : {}),
        ...(input.courseNotesOnly ? { courseNotesOnly: true } : {}),
      });
      const grantSpec: DelegationGrant = {
        id,
        revision,
        instanceId: ownership.instanceId,
        subject: { id: `profile:${actor.userId}`, generation: userScope.generation },
        resource: { id: `course:${courseId}`, generation: courseScope.generation },
        operationId: id,
        action: 'class-parent-provider-request',
        expiresAt: availableAt + 86_400_000,
        maxRequests: maxProviderRequests ?? 1000,
      };
      const speechFingerprint = await learningSpeechFingerprint(
        database,
        execution.authorize,
        requirements,
        execution.signal
      );
      let retry: NonNullable<NonNullable<ClassPreparation['intent']>['retry']> | undefined;
      let retrySkill: 'GRAMMAR' | 'READING' | 'LISTENING' | undefined;
      if (input.intent?.retry) {
        if (input.intent.kind !== 'REPAIR' || !target)
          throw new PreparationConflictError('A quiz retry requires an owned class repair.');
        const request = { ...input.intent.retry, expectedAttempt: input.intent.expectedAttempt };
        const previous = current?.intent?.retry;
        if (
          previous &&
          previous.sectionId === request.sectionId &&
          previous.expectedAttempt === request.expectedAttempt &&
          previous.expectedRevision === request.expectedRevision &&
          current?.intent?.classId === target.id &&
          current.intent.attempt === target.attempt &&
          ['QUEUED', 'RUNNING', 'CANCELLING', 'UNRESOLVED', 'COMPLETED'].includes(current.status)
        ) {
          const skill = current.intent.skills[0];
          if (
            current.intent.skills.length !== 1 ||
            (skill !== 'GRAMMAR' && skill !== 'READING' && skill !== 'LISTENING')
          )
            throw new PreparationConflictError('The admitted quiz retry target changed.');
          retry = previous;
          retrySkill = skill;
        } else {
          const captured = captureClassQuizRetry(target, requirements, request);
          retry = {
            sectionId: request.sectionId,
            expectedAttempt: request.expectedAttempt,
            expectedRevision: request.expectedRevision,
            context: captured.context,
            ...(captured.skill === 'READING'
              ? { readingVocabulary: z.json().parse(target.readingVocabulary) }
              : {}),
          };
          retrySkill = captured.skill;
        }
      }
      const proposed: ClassPreparation = {
        id,
        courseId,
        userId: actor.userId,
        instanceId: ownership.instanceId,
        courseCreatedAt: courseScope.generation,
        userCreatedAt: userScope.generation,
        createdAt: now,
        availableAt,
        expiresAt: availableAt + 86_400_000,
        updatedAt: now,
        selection,
        grant: delegationGrantBinding(grantSpec),
        maxProviderRequests,
        ...(input.subscriptionReservePercent === undefined
          ? {}
          : { subscriptionReservePercent: input.subscriptionReservePercent }),
        ...(normalizedReviewMode === undefined ? {} : { reviewMode: normalizedReviewMode }),
        ...(input.reviewEffort === undefined ? {} : { reviewEffort: input.reviewEffort }),
        ...(resumed
          ? { subscriptionReplayRoot: resumed.subscriptionReplayRoot ?? resumed.id }
          : {}),
        timeZone,
        deferAudio: input.deferAudio === true,
        inputFingerprint: createHash('sha256')
          .update(
            JSON.stringify({
              inputFingerprint,
              requirements,
              speechFingerprint,
              intent: input.intent
                ? {
                    kind: input.intent.kind,
                    classId: input.intent.classId,
                    expectedAttempt: input.intent.expectedAttempt,
                    ...(retry
                      ? {
                          retry: {
                            sectionId: retry.sectionId,
                            expectedAttempt: retry.expectedAttempt,
                            expectedRevision: retry.expectedRevision,
                            context: retry.context,
                            ...(retry.readingVocabulary !== undefined
                              ? { readingVocabulary: retry.readingVocabulary }
                              : {}),
                          },
                        }
                      : {}),
                  }
                : null,
            })
          )
          .digest('hex'),
        requirements,
        courseLevel: course.currentLevel,
        speechFingerprint,
        status: 'QUEUED',
        classId: null,
        audioEpisodeIds: [],
        result: null,
        failure: null,
      };
      if (
        input.intent &&
        current?.intent &&
        current.inputFingerprint === proposed.inputFingerprint &&
        current.userId === proposed.userId &&
        current.courseCreatedAt === proposed.courseCreatedAt &&
        current.userCreatedAt === proposed.userCreatedAt &&
        current.instanceId === proposed.instanceId &&
        current.intent.classId === input.intent.classId &&
        current.status === 'COMPLETED'
      )
        return current;
      const admitted = admitPreparation(current, proposed);
      if (admitted.id !== id) return admitted;
      if (input.intent && target) {
        if (
          input.intent.pristineSnapshot &&
          (await readPristine(database, target.id, actor.userId)).snapshot !==
            input.intent.pristineSnapshot
        )
          throw new PreparationConflictError('The pristine class changed before admission.');
        if (target.attempt !== input.intent.expectedAttempt)
          throw new PreparationConflictError(
            'The class attempt changed. Reload before starting a new regeneration.'
          );
        const attempt = await claimClassRegenerationInTransaction(
          database,
          execution,
          target.id,
          target,
          requirements
        );
        admitted.intent = {
          kind: input.intent.kind,
          classId: target.id,
          attempt,
          priorStatus: target.status,
          classFingerprint: targetFingerprint(target),
          ...(retry ? { retry } : {}),
          skills: retrySkill
            ? [retrySkill]
            : input.intent.kind === 'REPAIR'
              ? await selectClassRepairSkills(database, target, requirements, true)
              : (
                  Object.keys(requirements.skills) as Array<keyof typeof requirements.skills>
                ).filter((skill) => requirements.skills[skill].state === 'REQUIRED'),
        };
        if (input.intent.kind === 'REPAIR') {
          await requireRepairQuizFence(database);
          admitted.intent.retainedQuiz = retainedQuizReceipt(target, admitted.intent.skills);
          if (admitted.intent.skills.includes('GRAMMAR'))
            admitted.intent.grammarSourceHash = await grammarRepairSourceHash(
              database,
              target.id,
              attempt
            );
          if (admitted.intent.skills.includes('WRITING'))
            admitted.intent.writingSourceHash = await writingRepairSourceHash(
              database,
              target.id,
              attempt
            );
          if (admitted.intent.skills.includes('SPEAKING'))
            admitted.intent.speakingSourceHash = await speakingRepairSourceHash(
              database,
              target.id,
              attempt
            );
          if (admitted.intent.retry && retrySkill)
            admitted.intent.retry.sourceReceipt = {
              version: 1,
              digest: quizRetrySourceDigest(target, retrySkill, attempt),
            };
        }
        admitted.classId = target.id;
      }
      await classPreparationGrant(database, admitted).create(preparationGrantSpec(admitted));
      const storage = classPreparationBackend(database, courseId);
      const snapshot = await storage.read();
      if (
        !(await storage.compareAndSwap(snapshot?.revision ?? null, {
          revision: randomUUID(),
          state: admitted,
        }))
      )
        throw new PreparationConflictError();
      await sottoJobOutbox(database).enqueue(
        prepareJob({
          id,
          namespace: SIDEDOOR_STATE_ID,
          handler: CLASS_PREPARATION_QUEUE,
          version: 1,
          payload,
          scopes: ownership.scopes,
          delivery: { attempts: 1, priority: 0, availableAt },
        })
      );
      return admitted;
    },
    { signal: execution.signal }
  );
  if ('cleanupBlocked' in result)
    throw new PreparationConflictError('The previous preparation still needs execution cleanup.');
  return result;
}

async function reconcileKnownPreparationFailure(
  database: Prisma.TransactionClient,
  operation: ClassPreparation
) {
  const current = await validateClassPreparation(database, operation.courseId, operation.id, true);
  if (
    current.intent &&
    ((current.status === 'UNRESOLVED' &&
      (current.failure === 'generation_failed' || current.failure === 'source_unreadable')) ||
      ['FAILED', 'CANCELLED'].includes(current.status))
  )
    return settleCancelledPreparation(database, current);
  return current;
}

export async function readClassPreparation(courseId: string, userId: string) {
  return sottoTransaction(prisma, async (database) => {
    const course = await database.course.findFirst({
      where: { id: courseId, userId },
      select: { id: true },
    });
    if (!course) return null;
    const operation = await classPreparationStore(database, courseId).read();
    if (!operation) return null;
    const reconciled = await reconcileKnownPreparationFailure(database, operation);
    if (reconciled.intent) return reconciled;
    const receipt = await sottoJobOutbox(database).read(reconciled.id);
    const payload = classPreparationPayload.safeParse(receipt?.job.payload);
    if (
      receipt?.job.namespace !== SIDEDOOR_STATE_ID ||
      receipt.job.handler !== CLASS_PREPARATION_QUEUE ||
      receipt.job.version !== 1 ||
      !payload.success ||
      payload.data.courseId !== courseId ||
      payload.data.operationId !== reconciled.id
    )
      throw new PreparationConflictError('The initial preparation receipt changed.');
    return {
      ...reconciled,
      initialPreparation: {
        sourceUrl: payload.data.sourceUrl ?? null,
        topic: payload.data.topic ?? null,
        ...(payload.data.courseNotesOnly ? { courseNotesOnly: true } : {}),
      },
    };
  });
}

export async function readPreparationActivity(
  courseId: string,
  execution: SottoProviderExecution,
  options: { after?: number; limit?: number } = {}
) {
  return sottoTransaction(
    prisma,
    async (database) => {
      const identity = await execution.authorize(database);
      if (identity.userId !== execution.userId)
        throw new PreparationConflictError('The learner changed.');
      let operation = await classPreparationStore(database, courseId).read();
      if (!operation) return null;
      if (operation.userId !== identity.userId)
        throw new PreparationConflictError('Course not found.');
      operation = await reconcileKnownPreparationFailure(database, operation);
      const grant = classPreparationGrant(database, operation);
      const record = await grant.read(operation.grant);
      const privateFailure =
        operation.status === 'FAILED' &&
        operation.failure === 'generation_failed' &&
        (await readLearningFailure(database, operation));
      const failureReason = privateFailure ? learningFailureReason(privateFailure) : undefined;
      const subscriptionResetAt = privateFailure
        ? (privateFailure.subscriptionPause?.resetAt ??
          privateFailure.stages?.find((stage) => stage.subscriptionPause?.resetAt)
            ?.subscriptionPause?.resetAt)
        : undefined;
      const canResume = privateFailure
        ? await canResumeClassPreparation(database, operation, { failure: privateFailure })
        : false;
      return {
        operationId: operation.id,
        status: operation.status,
        availableAt: new Date(operation.availableAt).toISOString(),
        timeZone: operation.timeZone,
        aiProvider: operation.selection.provider,
        aiModel: operation.selection.model,
        maxProviderRequests: operation.maxProviderRequests,
        providerRequestsAdmitted:
          operation.maxProviderRequests === null ? null : record.attempts.length,
        providerRequestsCompleted: record.attempts.filter(
          (attempt) => attempt.outcome === 'succeeded'
        ).length,
        providerRequestInFlight: record.attempts.some((attempt) => attempt.outcome === 'admitted'),
        updatedAt: new Date(
          Math.max(
            operation.updatedAt,
            ...record.attempts.map((attempt) => attempt.settledAt ?? attempt.admittedAt)
          )
        ).toISOString(),
        audioRequiresReview: operation.deferAudio,
        ...(failureReason ? { failureReason } : {}),
        ...(canResume ? { canResume: true } : {}),
        ...(subscriptionResetAt ? { subscriptionResetAt } : {}),
        ...(await grant.activity(operation.grant, options)),
      };
    },
    { signal: execution.signal }
  );
}

export async function cancelClassPreparation(
  courseId: string,
  execution: SottoProviderExecution,
  terminalCleanup?: { operationId: string; classId: string }
) {
  const result = await sottoTransaction(
    prisma,
    async (database) => {
      const actor = await execution.authorize(database);
      const operation = await classPreparationStore(database, courseId).read();
      if (!operation) {
        if (terminalCleanup) throw new PreparationConflictError('The failed preparation changed.');
        return { operation: null, cleanupClass: null };
      }
      await validateClassPreparation(database, courseId, operation.id, true);
      if (actor.userId !== operation.userId)
        throw new PreparationConflictError('Course not found.');
      if (
        terminalCleanup &&
        (operation.id !== terminalCleanup.operationId ||
          operation.classId !== terminalCleanup.classId ||
          operation.intent ||
          operation.result === 'created' ||
          !['FAILED', 'CANCELLED'].includes(operation.status))
      )
        throw new PreparationConflictError('The failed preparation changed. Refresh its status.');
      await classPreparationGrant(database, operation).revoke(operation.grant);
      const cancelled = await classPreparationStore(database, courseId).transact((current) => {
        if (!current || current.id !== operation.id) throw new PreparationConflictError();
        Object.assign(current, cancelPreparation(current, Date.now()));
        return current;
      });
      const cleanup = await settlePreparationCleanup(database, cancelled);
      if (cleanup.settled && !terminalCleanup)
        await clearPreparationAgentCalls(database, cancelled);
      if (cleanup.cleanupClass) return cleanup;
      if (!terminalCleanup) return { operation: cleanup.operation, cleanupClass: null };
      if (
        !cleanup.settled ||
        (await database.courseClass.findUnique({
          where: { id: terminalCleanup.classId },
          select: { id: true },
        }))
      )
        throw new PreparationConflictError(
          'Execution cleanup is not confirmed. Check status before removing this class.'
        );
      return { operation: cleanup.operation, cleanupClass: null };
    },
    { signal: execution.signal }
  );
  if (!result.cleanupClass || !result.operation) return result.operation;
  const { deleteClassForUser } = await import('./deletion/class-deletion');
  try {
    const deleted = await deleteClassForUser(result.cleanupClass.id, execution.userId, execution, {
      operationId: result.operation.id,
      courseId,
      createdAt: result.cleanupClass.createdAt,
      attempt: result.cleanupClass.attempt,
    });
    if (!deleted) throw new PreparationConflictError('The unpublished class changed.');
  } catch (error) {
    if (error instanceof PreparationConflictError) throw error;
    const [{ PrerequisiteDeletionConflict }, { SpeakingDeletionConflict }] = await Promise.all([
      import('./help/prerequisite-deletion'),
      import('@/lib/sidedoor/jobs/stitch/speaking-grading-deletion'),
    ]);
    if (error instanceof PrerequisiteDeletionConflict || error instanceof SpeakingDeletionConflict)
      throw new PreparationConflictError('Class media cleanup is not confirmed.');
    throw error;
  }
  return result.operation;
}

export async function settleCancelledPreparation(
  database: Prisma.TransactionClient,
  operation: ClassPreparation
) {
  return (await settlePreparationCleanup(database, operation)).operation;
}

/** Acknowledgement never substitutes for execution or descendant cleanup receipts. */
export async function recoverClassPreparation(
  courseId: string,
  execution: SottoProviderExecution,
  input: { acknowledgeUnknownOutcome: true }
) {
  if (input.acknowledgeUnknownOutcome !== true)
    throw new PreparationConflictError(
      'Acknowledge that an interrupted provider request may have incurred charges.'
    );
  const result = await sottoTransaction(
    prisma,
    async (database) => {
      const actor = await execution.authorize(database);
      const operation = await classPreparationStore(database, courseId).read();
      if (!operation || actor.userId !== operation.userId || actor.userId !== execution.userId)
        throw new PreparationConflictError('Course not found.');
      await validateClassPreparation(database, courseId, operation.id, true);
      if (!['UNRESOLVED', 'CANCELLING', 'CANCELLED', 'FAILED'].includes(operation.status))
        return operation;
      await classPreparationGrant(database, operation).revoke(operation.grant);
      const recovered = await settlePreparationCleanup(database, operation);
      if (!recovered.settled) return { cleanupBlocked: true as const };
      return recovered.operation;
    },
    { signal: execution.signal }
  );
  if ('cleanupBlocked' in result)
    throw new PreparationConflictError(
      'Execution cleanup is not confirmed. Wait for active work or complete operator recovery.'
    );
  return result;
}

/** A committed publication wins over a lost acknowledgement or later failure observation. */
export async function recordClassPreparationFailure(
  database: Prisma.TransactionClient,
  operation: ClassPreparation,
  fingerprint: string,
  uncertain: boolean,
  failure: 'generation_failed' | 'source_unreadable' = 'generation_failed',
  diagnostic?: LearningFailure,
  completedStages?: readonly PreparationStage[]
) {
  const admitted = await validateClassPreparation(database, operation.courseId, operation.id, true);
  if (admitted.status === 'COMPLETED') return;
  await classPreparationGrant(database, admitted).revoke(admitted.grant);
  const failed = await classPreparationStore(database, operation.courseId).transact((current) => {
    if (!current || current.id !== operation.id) throw new PreparationConflictError();
    const cancelled = current.status === 'CANCELLING';
    Object.assign(current, {
      status: uncertain
        ? 'UNRESOLVED'
        : cancelled
          ? current.audioEpisodeIds.length > 0
            ? 'CANCELLING'
            : 'CANCELLED'
          : current.audioEpisodeIds.length > 0
            ? 'UNRESOLVED'
            : 'FAILED',
      failure: uncertain ? 'interrupted' : cancelled ? null : failure,
      updatedAt: Date.now(),
    });
    return current;
  });
  if (
    diagnostic &&
    !['CANCELLING', 'CANCELLED'].includes(admitted.status) &&
    ((['FAILED', 'UNRESOLVED'].includes(failed.status) && failed.failure === 'generation_failed') ||
      (uncertain && failed.status === 'UNRESOLVED'))
  )
    await writeLearningFailure(database, failed, fingerprint, diagnostic);
  if (!uncertain) {
    if (diagnostic && isLearningSubscriptionFailure(diagnostic)) {
      // Keep completed subscription receipts so the learner can resume after quota resets.
    } else if (
      failed.status === 'FAILED' &&
      failed.failure === 'generation_failed' &&
      !failed.intent &&
      diagnostic &&
      isLearningQualityFailure(diagnostic) &&
      completedStages?.length
    ) {
      await retainCompletedStageAgentCalls(database, failed, completedStages);
    } else {
      await clearPreparationAgentCalls(database, failed);
    }
  }
  if (
    !uncertain &&
    !(failed.intent?.kind === 'REPAIR' && failed.intent.skills.includes('SPEAKING'))
  )
    await sottoJobOutbox(database).complete(operation.id, fingerprint);
}
