// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { normalizeAgentModelId, parseAgentModelId } from '@/lib/agent-models/id';
import { getClaudeUsageProvider } from '@/lib/agent-usage/providers/claude-code';
import { getCodexUsageProvider } from '@/lib/agent-usage/providers/codex';
import { generateClassTeaching } from '@/lib/classes/lesson/teaching';
import { withSubscriptionReserve } from '@/lib/classes/preparation/subscription-reserve';
import { withClassPreparationUsage } from '@/lib/classes/preparation/usage';
import { generationAttemptFailures } from '@/lib/classes/quality/generation-structure';
import { loadCurriculum } from '../../../../../prisma/curricula/schema';
import { createSharedTestInstance } from '../../../../helpers/setup/shared-instance';

const boundary = vi.hoisted(() => ({ database: null as PrismaClient | null }));
vi.mock('@/lib/prisma', async () => {
  const { prismaTestBoundary } = await import('../../../../helpers/setup/shared-instance');
  const database = prismaTestBoundary(boundary);
  return { prisma: database, prismaUnfiltered: database };
});

// Reference expectations are for the evaluator and are never sent to the model.
const dataset = {
  id: 'de-a2-teaching-v2',
  cases: [
    {
      slug: 'a2-home-living',
      reference: 'https://grammis.ids-mannheim.de/progr%40mm/6858',
      criteria: [
        'Describe a home, its rooms, and furniture in meaningful context.',
        'Use dative for location with a two-way preposition. Do not teach that movement alone determines case.',
        'Keep the governed cases distinct when a sentence uses es gibt and a separate location phrase.',
      ],
    },
    {
      slug: 'a2-transport-directions',
      reference: 'https://grammis.ids-mannheim.de/progr%40mm/6861',
      criteria: [
        'Teach asking for directions. Guided practice asks the learner to give usable directions on foot and by public transport.',
        'Identify the word order of the clause actually quoted, including verb-first in any yes/no main question.',
        'If an embedded wh-question is used, distinguish its finite verb from the main-clause verb.',
        'When explaining German case, distinguish the route from its destination and state the case rule for the actual preposition and use.',
      ],
    },
  ],
};

const model = process.env.SOTTO_TEACHING_BENCHMARK_MODEL;
const requestedCase = process.env.SOTTO_TEACHING_BENCHMARK_CASE;
const lessons = loadCurriculum('de-from-en').lessons;

it('binds every teaching benchmark case to a distinct shipped A2 lesson', () => {
  const slugs = dataset.cases.map(({ slug }) => slug);
  expect(new Set(slugs).size).toBe(slugs.length);
  for (const slug of slugs)
    expect(lessons.find((lesson) => lesson.slug === slug)?.level).toBe('A2');
  if (model && requestedCase) expect(slugs).toContain(requestedCase);
});

for (const entry of dataset.cases) {
  it.runIf(Boolean(model && (!requestedCase || requestedCase === entry.slug)))(
    `checks production teaching for ${entry.slug}`,
    async () => {
      const selection = parseAgentModelId(model);
      if (!selection?.model || !model || normalizeAgentModelId(selection.provider, model) !== model)
        throw new Error('Choose an explicit local Codex or Claude model with its provider prefix.');
      const { provider } = selection;
      const reserve = process.env.SOTTO_TEACHING_BENCHMARK_RESERVE ?? '30';
      if (!/^(?:0|[1-9][0-9]?)$/.test(reserve))
        throw new Error('Choose an integer benchmark reserve between 0 and 99.');
      const reservePercent = Number(reserve);
      const lesson = lessons.find(({ slug }) => slug === entry.slug);
      if (!lesson) throw new Error(`Missing benchmark lesson ${entry.slug}`);
      const instance = await createSharedTestInstance('teaching_benchmark');
      boundary.database = instance.database;
      try {
        vi.stubEnv('BYOK_ENCRYPTION_KEY', 'f'.repeat(64));
        const { ownerId } = await instance.reset();
        const execution = {
          userId: ownerId,
          authorize: async () => ({ userId: ownerId }),
          signal: AbortSignal.timeout(480_000),
        };
        await instance.database.user.update({
          where: { id: ownerId },
          data: { preferredAiProvider: provider, preferredAiModel: model },
        });
        const id = randomUUID();
        const lookup = provider === 'codex' ? getCodexUsageProvider : getClaudeUsageProvider;
        const meter = async () => {
          const result = await lookup(execution, { fresh: true });
          return result.windows.map(({ label, usedPercent }) => ({ label, usedPercent }));
        };
        const before = await meter();
        const testedAt = new Date().toISOString();
        const started = performance.now();
        let dispatched = 0;
        try {
          const teaching = await withClassPreparationUsage(
            {
              id,
              admission: (selectedProvider, dispatch, selectedModel) => {
                if (
                  selectedProvider !== provider ||
                  normalizeAgentModelId(provider, selectedModel) !== model
                )
                  throw new Error('The benchmark request changed its model selection.');
                const boundedDispatch = () => {
                  if (dispatched >= 6) throw new Error('Teaching benchmark reached six requests.');
                  dispatched += 1;
                  return dispatch();
                };
                return reservePercent === 0
                  ? boundedDispatch()
                  : withSubscriptionReserve(
                      provider,
                      model,
                      reservePercent,
                      execution,
                      boundedDispatch
                    );
              },
            },
            () =>
              generateClassTeaching({
                userId: ownerId,
                execution,
                level: lesson.level,
                nativeLang: 'en',
                targetLang: 'de',
                title: lesson.title,
                objective: lesson.objective,
                grammarPoints: lesson.grammarPoints,
                targetVocab: lesson.targetVocab,
              })
          );
          process.stdout.write(`Teaching assessment ${JSON.stringify({ ...entry, teaching })}\n`);
        } catch (error) {
          const attempts = generationAttemptFailures(error);
          if (attempts) process.stdout.write(`Teaching rejection ${JSON.stringify(attempts)}\n`);
          throw error;
        } finally {
          const usage = await instance.database.apiUsageLog.findMany({
            where: {
              userId: ownerId,
              service: provider,
              metadata: { path: ['classPreparationId'], equals: id },
            },
            select: { category: true, modelId: true, inputTokens: true, outputTokens: true },
            orderBy: { createdAt: 'asc' },
          });
          process.stdout.write(
            `Teaching benchmark ${JSON.stringify({
              dataset: dataset.id,
              testedAt,
              lesson: entry.slug,
              model,
              reservePercent,
              dispatched,
              elapsedSeconds: Math.round((performance.now() - started) / 1000),
              before,
              after: await meter(),
              usage,
            })}\n`
          );
        }
      } finally {
        boundary.database = null;
        vi.unstubAllEnvs();
        await instance.close();
      }
    },
    510_000
  );
}
