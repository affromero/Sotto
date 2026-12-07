// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { Job } from 'bullmq';
import type { TokenUsage } from 'thesidedoor-core/ai';
import { knownTokenSum, reportedUsageFromGenerationError } from 'thesidedoor-core/ai/usage';
import { expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { readPreparationActivity, requestClassPreparation } from '@/lib/classes/preparation';
import { subscriptionReserveStop } from '@/lib/classes/preparation/subscription-reserve';
import { getCodexUsageProvider } from '@/lib/agent-usage/providers/codex';
import { getClaudeUsageProvider } from '@/lib/agent-usage/providers/claude-code';
import { normalizeAgentModelId, parseAgentModelId } from '@/lib/agent-models/id';
import { classPreparationStore } from '@/lib/classes/preparation/runtime';
import { readLearningFailure } from '@/lib/classes/quality/teaching-failure-store';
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
const maxRequestsPerClass = 48;
const maxResumeChecks = 12;

const requests = vi.hoisted(() => ({ count: 0, capBlocked: false, usage: [] as TokenUsage[] }));

async function measureRequest<Result extends TokenUsage>(execute: () => Promise<Result>) {
  if (requests.count >= maxRequestsPerClass) {
    requests.capBlocked = true;
    throw new Error('Subscription benchmark reached the per-class call cap.');
  }
  requests.count += 1;
  try {
    const result = await execute();
    const { inputTokens, outputTokens, cachedInputTokens } = result;
    requests.usage.push({ inputTokens, outputTokens, cachedInputTokens });
    return result;
  } catch (error) {
    const usage = reportedUsageFromGenerationError(error);
    if (usage) requests.usage.push(usage);
    throw error;
  }
}

function rejectStream(): never {
  throw new Error('The bounded text benchmark does not support streaming requests.');
}

vi.mock('@/lib/claude-code-client', async (load) => {
  const client = await load<typeof import('@/lib/claude-code-client')>();
  return {
    ...client,
    executeClaudeCode(...args: Parameters<typeof client.executeClaudeCode>) {
      return measureRequest(() => client.executeClaudeCode(...args));
    },
    streamClaudeCode: rejectStream,
  };
});

vi.mock('@/lib/codex-client', async (load) => {
  const client = await load<typeof import('@/lib/codex-client')>();
  return {
    ...client,
    executeCodex(...args: Parameters<typeof client.executeCodex>) {
      return measureRequest(() => client.executeCodex(...args));
    },
    streamCodex: rejectStream,
  };
});

it('stops before dispatching a forty-ninth request', async () => {
  requests.count = 0;
  requests.capBlocked = false;
  requests.usage = [];
  const run = async () => ({ inputTokens: 1, outputTokens: 1 });
  await Promise.all(Array.from({ length: maxRequestsPerClass }, () => measureRequest(run)));
  await expect(measureRequest(run)).rejects.toThrow('per-class call cap');
  expect(requests.capBlocked).toBe(true);
  expect(requests.usage).toHaveLength(maxRequestsPerClass);
});

it.runIf(Boolean(benchmarkModel))(
  'measures two consecutive German classes with subscription speech disabled',
  async () => {
    const selection = parseAgentModelId(benchmarkModel);
    if (
      !benchmarkModel ||
      !selection?.model ||
      normalizeAgentModelId(selection.provider, benchmarkModel) !== benchmarkModel
    )
      throw new Error('Choose an explicit Codex or Claude Code model.');
    const { provider } = selection;
    const level = process.env.SOTTO_SUBSCRIPTION_BENCHMARK_LEVEL ?? 'A1';
    if (level !== 'A1' && level !== 'A2') throw new Error('Choose A1 or A2 for this benchmark.');
    const reserveMode = process.env.SOTTO_SUBSCRIPTION_BENCHMARK_RESERVE ?? '30';
    if (reserveMode !== '0' && reserveMode !== '30')
      throw new Error('Choose 30 for the benchmark reserve or 0 for an authorized disposable run.');
    const reservePercent = reserveMode === '30' ? 30 : undefined;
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
        requests.count = 0;
        requests.capBlocked = false;
        requests.usage = [];
        const before = await meter();
        const initial = await requestClassPreparation(course.id, execution, {
          subscriptionReservePercent: reservePercent,
        });
        const operationIds = [initial.id];
        const testedAt = new Date().toISOString();
        const started = performance.now();
        let activity = await run(initial.id);
        for (
          let check = 0;
          reservePercent !== undefined &&
          activity?.canResume &&
          check < maxResumeChecks &&
          requests.count < maxRequestsPerClass;
          check += 1
        ) {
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
        const records = requests.usage;
        const sum = (field: 'inputTokens' | 'outputTokens' | 'cachedInputTokens') => {
          const reported = records.flatMap((record) => record[field] ?? []);
          return reported.length ? knownTokenSum(...reported) : null;
        };
        const failure = await sottoTransaction(instance.database, async (database) => {
          if (activity?.status !== 'FAILED') return null;
          const operation = await classPreparationStore(database, course.id).read();
          return operation ? readLearningFailure(database, operation) : null;
        });
        const measurement = {
          testedAt,
          ordinal: index + 1,
          level,
          lesson: lesson.slug,
          model: benchmarkModel,
          status: activity?.status,
          failure: activity?.failureReason,
          failureCategory: failure?.category,
          failedStages: failure?.stages?.map(({ stage, category, protocolEvidence }) => ({
            stage,
            category,
            protocol: protocolEvidence?.map(({ role, reason, pathCodes, schemaIssues }) => ({
              role,
              reason,
              pathCodes,
              schemaIssues,
            })),
          })),
          elapsedSeconds: Math.round((performance.now() - started) / 1000),
          reservePercent: reservePercent ?? 0,
          requestCap: maxRequestsPerClass,
          capBlocked: requests.capBlocked,
          dispatchedRequests: requests.count,
          before,
          after,
          preparationRuns: operationIds.length,
          usageRecords: records.length,
          inputUsageRecords: records.filter((record) => record.inputTokens != null).length,
          outputUsageRecords: records.filter((record) => record.outputTokens != null).length,
          reportedInputTokens: sum('inputTokens'),
          reportedOutputTokens: sum('outputTokens'),
          reportedCachedInputTokens: sum('cachedInputTokens'),
        };
        process.stdout.write(`Subscription benchmark ${JSON.stringify(measurement)}\n`);
        expect(activity?.status, activity?.failureReason).toBe('COMPLETED');
        const completed = await instance.database.courseClass.findUniqueOrThrow({
          where: { id: operationIds.at(-1)! },
          include: { lesson: { select: { slug: true } } },
        });
        expect(completed.status).toBe('AVAILABLE');
        expect(completed.lesson.slug).toBe(lesson.slug);
        process.stdout.write(
          `Benchmark reviewed teaching ${JSON.stringify({
            lesson: lesson.slug,
            seed: completed.adaptiveSeed,
          })}\n`
        );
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
