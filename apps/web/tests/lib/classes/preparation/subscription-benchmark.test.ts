// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { Job } from 'bullmq';
import { expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { readPreparationActivity, requestClassPreparation } from '@/lib/classes/preparation';
import { subscriptionReserveStop } from '@/lib/classes/preparation/subscription-reserve';
import { getCodexUsageProvider } from '@/lib/agent-usage/providers/codex';
import { getClaudeUsageProvider } from '@/lib/agent-usage/providers/claude-code';
import { getAgentProviderForModelId } from '@/lib/agent-models/id';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { sottoJobOutbox } from '@/lib/sidedoor/jobs/core/job-delivery';
import { processClassPreparation } from '@/workers/classes/class-preparation.worker';
import { loadCurriculum } from '../../../../prisma/curricula/schema';
import { seedCurriculum } from '../../../../prisma/curricula/seed';
import { createSharedTestInstance } from '../../../helpers/setup/shared-instance';

const boundary = vi.hoisted(() => ({ database: null as PrismaClient | null }));
vi.mock('@/lib/prisma', async () => {
  const { prismaTestBoundary } = await import('../../../helpers/setup/shared-instance');
  const database = prismaTestBoundary(boundary);
  return { prisma: database, prismaUnfiltered: database };
});

const benchmarkModel = process.env.SOTTO_SUBSCRIPTION_BENCHMARK_MODEL;
const reservePercent = 30;
const maxResumeChecks = 12;

it.runIf(Boolean(benchmarkModel))(
  'measures two consecutive German classes with subscription speech disabled',
  async () => {
    const provider = getAgentProviderForModelId(benchmarkModel ?? '');
    if (!provider || !benchmarkModel)
      throw new Error('Choose an explicit Codex or Claude Code model.');
    const level = process.env.SOTTO_SUBSCRIPTION_BENCHMARK_LEVEL ?? 'A1';
    if (level !== 'A1' && level !== 'A2') throw new Error('Choose A1 or A2 for this benchmark.');
    const authored = loadCurriculum('de-from-en');
    const benchmarkLessons = authored.lessons
      .filter((lesson) => lesson.level === level)
      .sort((first, second) => first.order - second.order)
      .slice(0, 2);
    const instance = await createSharedTestInstance('subscription_benchmark');
    const directory = await mkdtemp(join(tmpdir(), 'sotto-subscription-benchmark-'));
    boundary.database = instance.database;
    try {
      vi.stubEnv('BYOK_ENCRYPTION_KEY', 'f'.repeat(64));
      vi.stubEnv('SIDEDOOR_EXECUTION_DIR', join(directory, 'executions'));
      const { ownerId } = await instance.reset();
      const execution = { userId: ownerId, authorize: async () => ({ userId: ownerId }) };
      await instance.database.user.update({
        where: { id: ownerId },
        data: {
          preferredAiProvider: provider,
          preferredAiModel: benchmarkModel,
          preferredTtsProvider: 'disabled',
        },
      });
      const { curriculumId } = await seedCurriculum(instance.database, authored);
      const course = await instance.database.course.create({
        data: {
          userId: ownerId,
          nativeLang: 'en',
          targetLang: 'de',
          currentLevel: level,
          curriculumId,
        },
      });
      const lookup = provider === 'codex' ? getCodexUsageProvider : getClaudeUsageProvider;
      const meter = async () => {
        const status = await lookup(execution, { fresh: true });
        return status.windows.map(({ label, usedPercent }) => ({ label, usedPercent }));
      };
      const run = async (operationId: string) => {
        const parent = await sottoTransaction(instance.database, (database) =>
          sottoJobOutbox(database).read(operationId)
        );
        if (!parent) throw new Error('Missing benchmark preparation.');
        await processClassPreparation({
          id: operationId,
          name: 'class-preparation.v1',
          data: { operationId, fingerprint: parent.fingerprint },
        } as Job<unknown>);
        return readPreparationActivity(course.id, execution);
      };
      expect(benchmarkLessons).toHaveLength(2);
      for (const [index, lesson] of benchmarkLessons.entries()) {
        const before = await meter();
        const initial = await requestClassPreparation(course.id, execution, {
          subscriptionReservePercent: reservePercent,
        });
        const operationIds = [initial.id];
        const started = performance.now();
        let activity = await run(initial.id);
        for (let check = 0; activity?.canResume && check < maxResumeChecks; check += 1) {
          await setTimeout(5_000);
          const status = await lookup(execution, { fresh: true });
          const stop = subscriptionReserveStop(status, benchmarkModel, reservePercent);
          if (stop?.reason === 'reserve') break;
          if (stop) continue;
          const resumed = await requestClassPreparation(course.id, execution, {
            resumeOperationId: activity.operationId,
          });
          operationIds.push(resumed.id);
          activity = await run(resumed.id);
        }
        const after = await meter();
        const records = await instance.database.apiUsageLog.findMany({
          where: {
            userId: ownerId,
            service: provider,
            OR: operationIds.map((id) => ({
              metadata: { path: ['classPreparationId'], equals: id },
            })),
          },
          select: { inputTokens: true, outputTokens: true },
        });
        const measurement = {
          ordinal: index + 1,
          level,
          lesson: lesson.slug,
          model: benchmarkModel,
          status: activity?.status,
          failure: activity?.failureReason,
          elapsedSeconds: Math.round((performance.now() - started) / 1000),
          before,
          after,
          preparationRuns: operationIds.length,
          usageRecords: records.length,
          reportedInputTokens: records.reduce((sum, item) => sum + (item.inputTokens ?? 0), 0),
          reportedOutputTokens: records.reduce((sum, item) => sum + (item.outputTokens ?? 0), 0),
        };
        process.stdout.write(`Subscription benchmark ${JSON.stringify(measurement)}\n`);
        expect(activity?.status, activity?.failureReason).toBe('COMPLETED');
        const completed = await instance.database.courseClass.findUniqueOrThrow({
          where: { id: operationIds.at(-1)! },
          include: { lesson: { select: { slug: true } } },
        });
        expect(completed.status).toBe('AVAILABLE');
        expect(completed.lesson.slug).toBe(lesson.slug);
        if (index === 0) {
          // A completed assessment also releases the course’s active class slot.
          await instance.database.$transaction(async (database) => {
            await database.courseClass.update({
              where: { id: completed.id },
              data: { status: 'PASSED', passedAt: new Date() },
            });
            await database.course.update({
              where: { id: course.id, activeClassId: completed.id },
              data: { activeClassId: null },
            });
          });
        }
      }
    } finally {
      boundary.database = null;
      vi.unstubAllEnvs();
      await instance.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  1_500_000
);
