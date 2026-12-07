import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@/generated/prisma/client';
import { sottoJobOutbox } from '@/lib/sidedoor/jobs/core/job-delivery';
import { sottoJobExecutions } from '@/lib/sidedoor/jobs/core/job-execution-lifetime';
import { settlePreparationAudio } from '../preparation-audio-settlement';
import { PreparationConflictError, type ClassPreparation } from '../preparation-state';
import {
  hasUnsettledClassSpeakingReferenceWrites,
  hasUnsettledSpeakingReferenceWrites,
} from '../speaking/speaking-write-settlement';
import { requireStageGuard } from '../staging/stage-guard';
import { isEmptyLegacyPreparationCleanup } from './legacy-cleanup';
import { classPreparationStore } from './runtime';

export async function settlePreparationCleanup(
  database: Prisma.TransactionClient,
  operation: ClassPreparation
): Promise<{
  operation: ClassPreparation;
  settled: boolean;
  cleanupClass?: { id: string; createdAt: number; attempt: number; deleted: boolean };
}> {
  if (!['CANCELLING', 'CANCELLED', 'UNRESOLVED', 'FAILED'].includes(operation.status))
    return { operation, settled: false };
  const record = await sottoJobOutbox(database).read(operation.id);
  if (!record) throw new PreparationConflictError('The preparation receipt is missing.');
  const executions = sottoJobExecutions(database);
  if (await executions.blockingStatus(operation.id, record.fingerprint))
    return { operation, settled: false };
  await executions.requireParentDrained(operation.id, record.fingerprint);
  const audio = await settlePreparationAudio(database, operation);
  if (!audio.settled) return { operation, settled: false };
  if (
    operation.intent?.kind === 'REPAIR' &&
    operation.intent.skills.includes('SPEAKING') &&
    ((await database.classSpeakingStage.findUnique({
      where: { operationId: operation.id },
      select: { sectionId: true },
    })) !== null ||
      (await hasUnsettledSpeakingReferenceWrites(database, operation.courseId)))
  ) {
    const unresolved = await classPreparationStore(database, operation.courseId).transact(
      (current) => {
        if (!current || current.id !== operation.id) throw new PreparationConflictError();
        current.status = 'UNRESOLVED';
        current.updatedAt = Date.now();
        return current;
      }
    );
    return { operation: unresolved, settled: false };
  }
  if (operation.intent) {
    const intent = operation.intent;
    await database.$queryRaw`
      SELECT cls.id FROM "CourseClass" cls
      JOIN "Course" course ON course.id = cls."courseId"
      WHERE cls.id = ${intent.classId} AND course.id = ${operation.courseId}
        AND course."userId" = ${operation.userId}
      FOR UPDATE OF cls
    `;
    const pending =
      intent.retry &&
      (await database.courseClass.findFirst({
        where: {
          id: intent.classId,
          courseId: operation.courseId,
          attempt: intent.attempt,
          status: 'GENERATING',
        },
        select: { id: true, readingVocabulary: true },
      }));
    if (pending && intent.retry) {
      const original = await database.classSection.findFirst({
        where: { id: intent.retry.sectionId, classId: pending.id, skill: { in: intent.skills } },
        select: { id: true },
      });
      if (!original || !['AVAILABLE', 'IN_PROGRESS'].includes(intent.priorStatus))
        throw new PreparationConflictError('The original quiz retry material changed.');
      for (const skill of ['GRAMMAR', 'READING'] as const)
        if (intent.skills.includes(skill)) await requireStageGuard(database, skill);
      // Updates lock a stage before its trigger locks the section. Lock existing
      // stages first, then sections, and recheck under the same snapshot. A stage
      // inserted outside that snapshot is treated as unowned during cleanup.
      if (intent.skills.includes('GRAMMAR'))
        await database.$queryRaw`SELECT g."sectionId" FROM "ClassGrammarStage" g JOIN "ClassSection" s ON s.id = g."sectionId" WHERE s."classId" = ${pending.id} AND s.attempt = ${intent.attempt} ORDER BY g."sectionId" FOR UPDATE OF g`;
      if (intent.skills.includes('READING'))
        await database.$queryRaw`SELECT r."sectionId" FROM "ClassReadingStage" r JOIN "ClassSection" s ON s.id = r."sectionId" WHERE s."classId" = ${pending.id} AND s.attempt = ${intent.attempt} ORDER BY r."sectionId" FOR UPDATE OF r`;
      await database.$queryRaw`SELECT id FROM "ClassSection" WHERE "classId" = ${pending.id} AND attempt = ${intent.attempt} ORDER BY id FOR UPDATE`;
      if (intent.skills.includes('GRAMMAR'))
        await database.$queryRaw`SELECT g."sectionId" FROM "ClassGrammarStage" g JOIN "ClassSection" s ON s.id = g."sectionId" WHERE s."classId" = ${pending.id} AND s.attempt = ${intent.attempt} ORDER BY g."sectionId" FOR UPDATE OF g`;
      if (intent.skills.includes('READING'))
        await database.$queryRaw`SELECT r."sectionId" FROM "ClassReadingStage" r JOIN "ClassSection" s ON s.id = r."sectionId" WHERE s."classId" = ${pending.id} AND s.attempt = ${intent.attempt} ORDER BY r."sectionId" FOR UPDATE OF r`;
      const candidates = await database.classSection.findMany({
        where: {
          classId: pending.id,
          attempt: intent.attempt,
          skill: { in: intent.skills },
        },
        include: { readingStage: true, grammarStage: true },
      });
      const unowned = candidates.some((section) => {
        const stage =
          section.skill === 'READING'
            ? section.readingStage
            : section.skill === 'GRAMMAR'
              ? section.grammarStage
              : null;
        return (
          !section.withdrawn ||
          !stage ||
          stage.operationId !== operation.id ||
          stage.incarnationId !== section.incarnationId ||
          stage.version !== 1
        );
      });
      const legacyVocabularyChanged =
        (!intent.retainedQuiz || !intent.retry.sourceReceipt) &&
        intent.retry.readingVocabulary !== undefined &&
        !isDeepStrictEqual(pending.readingVocabulary, intent.retry.readingVocabulary);
      if (unowned || candidates.length > 1 || legacyVocabularyChanged) {
        const unresolved = await classPreparationStore(database, operation.courseId).transact(
          (current) => {
            if (!current || current.id !== operation.id) throw new PreparationConflictError();
            current.status = 'UNRESOLVED';
            current.updatedAt = Date.now();
            return current;
          }
        );
        return { operation: unresolved, settled: false };
      }
    }
    await database.courseClass.updateMany({
      where: {
        id: operation.intent.classId,
        courseId: operation.courseId,
        attempt: operation.intent.attempt,
        status: 'GENERATING',
      },
      data: intent.retry
        ? {
            status: intent.priorStatus as 'AVAILABLE' | 'IN_PROGRESS',
            progressRevision: { increment: 1 },
          }
        : { status: 'FAILED', failedAt: new Date() },
    });
  }
  let cleanupClass:
    { id: string; createdAt: number; attempt: number; deleted: boolean } | undefined;
  if (!operation.intent && operation.classId && operation.result !== 'created') {
    const unpublished = await database.courseClass.findFirst({
      where: { id: operation.classId, courseId: operation.courseId },
      select: { id: true, createdAt: true, attempt: true, status: true },
    });
    if (unpublished) {
      if (unpublished.status !== 'GENERATING') return { operation, settled: false };
      if (
        await hasUnsettledClassSpeakingReferenceWrites(database, operation.courseId, unpublished.id)
      )
        return { operation, settled: false };
      cleanupClass = {
        id: unpublished.id,
        createdAt: unpublished.createdAt.getTime(),
        attempt: unpublished.attempt,
        deleted: false,
      };
    } else {
      const { readPreparationClassCleanup } = await import('../help/prerequisite-deletion');
      const receipt = await readPreparationClassCleanup(
        database,
        operation.classId,
        operation.userId,
        operation.id
      );
      if (!receipt) {
        if (!(await isEmptyLegacyPreparationCleanup(database, operation)))
          return { operation, settled: false };
      } else cleanupClass = { ...receipt, deleted: true };
    }
  }
  await sottoJobOutbox(database).complete(operation.id, record.fingerprint);
  const settled = await classPreparationStore(database, operation.courseId).transact((current) => {
    if (!current || current.id !== operation.id) throw new PreparationConflictError();
    if (current.status !== 'FAILED')
      current.status =
        current.status === 'UNRESOLVED' &&
        (current.failure === 'generation_failed' || current.failure === 'source_unreadable')
          ? 'FAILED'
          : 'CANCELLED';
    current.updatedAt = Date.now();
    return current;
  });
  return {
    operation: settled,
    settled: !cleanupClass || cleanupClass.deleted,
    ...(cleanupClass ? { cleanupClass } : {}),
  };
}
