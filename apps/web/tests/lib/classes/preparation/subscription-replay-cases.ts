import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  classPreparationStore,
  readPreparationActivity,
  recordClassPreparationFailure,
  requestClassPreparation,
  validateClassPreparation,
} from '@/lib/classes/preparation';
import { createPreparationAgentJournal } from '@/lib/classes/preparation/agent-call-receipts';
import { resetClaudeRuntimeForTests } from '@/lib/agent-credentials/claude-shared';
import { captureGenerationFailure } from '@/lib/classes/quality/generation-failure';
import { AgentSubscriptionLimitError } from '@/lib/providers/agents/subscription-limit';
import { TeachingQualityRejectionError } from '@/lib/classes/quality/teaching-quality';
import type { PreparationStage } from '@/lib/classes/preparation/usage';
import type { SottoProviderExecution } from '@/lib/sidedoor/credentials/runtime/provider-execution';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { sottoJobOutbox } from '@/lib/sidedoor/jobs/core/job-delivery';
import type { SharedTestInstance } from '../../../helpers/setup/shared-instance';
import type { ClassPreparation } from '@/lib/classes/preparation-state';

export function registerSubscriptionReplayTests(
  context: () => {
    instance: SharedTestInstance;
    courseId: string;
    execution: SottoProviderExecution;
    lesson: () => Promise<{ id: string }>;
  }
) {
  it.each([
    ['codex', 'codex:gpt-5.4-mini#effort=low'],
    ['claude-code', 'claude-code:sonnet#effort=low'],
  ] as const)(
    'resumes an exact completed %s call and fences an uncertain result',
    async (provider, model) => {
      const { instance, courseId, execution, lesson } = context();
      const directory = await mkdtemp(join(tmpdir(), 'sotto-subscription-replay-'));
      try {
        resetClaudeRuntimeForTests();
        vi.stubEnv('CODEX_HOME', directory);
        vi.stubEnv('CODEX_SSH_HOST', '');
        vi.stubEnv('CODEX_API_KEY', '');
        vi.stubEnv('CLAUDE_CODE_SSH_HOST', '');
        vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', '');
        vi.stubEnv('CLAUDE_HOME', directory);
        vi.stubEnv('CLAUDE_CODE_CREDENTIALS_JSON', '');
        vi.stubEnv('ANTHROPIC_API_KEY', '');
        vi.stubEnv('ANTHROPIC_AUTH_TOKEN', '');
        vi.stubEnv('ANTHROPIC_BASE_URL', '');
        const bindAccount = async (id: string) => {
          await writeFile(
            join(directory, 'auth.json'),
            JSON.stringify({
              auth_mode: 'chatgpt',
              tokens: { account_id: id, access_token: 'fixture-token' },
            })
          );
          await writeFile(
            join(directory, '.credentials.json'),
            JSON.stringify({ claudeAiOauth: { accessToken: id } })
          );
        };
        await bindAccount('fixture');
        await instance.database.user.update({
          where: { id: execution.userId },
          data: { preferredAiProvider: provider, preferredAiModel: model },
        });
        const start = async (operation: ClassPreparation) => {
          await sottoTransaction(instance.database, (database) =>
            classPreparationStore(database, courseId).transact((current) => {
              if (current?.id !== operation.id) throw new Error('Preparation missing');
              current.status = 'RUNNING';
            })
          );
          return createPreparationAgentJournal(
            { ...operation, status: 'RUNNING' },
            {
              ...execution,
              authorize: async (database) => {
                const actor = await execution.authorize(database);
                await validateClassPreparation(database, courseId, operation.id);
                return actor;
              },
            }
          );
        };
        const stop = async (operation: ClassPreparation, error: Error) => {
          await sottoTransaction(instance.database, async (database) => {
            const parent = await sottoJobOutbox(database).read(operation.id);
            if (!parent) throw new Error('Preparation parent missing');
            await recordClassPreparationFailure(
              database,
              operation,
              parent.fingerprint,
              false,
              'generation_failed',
              captureGenerationFailure(error)
            );
          });
        };
        const result = { model, content: 'Eine Übung', inputTokens: 42, outputTokens: 8 };
        const operation = await requestClassPreparation(courseId, execution);
        const unfinished = await instance.database.courseClass.create({
          data: { courseId, lessonId: (await lesson()).id, order: 1, status: 'GENERATING' },
        });
        const previous = await sottoTransaction(instance.database, (database) =>
          classPreparationStore(database, courseId).transact((current) => {
            if (current?.id !== operation.id) throw new Error('Preparation missing');
            current.classId = unfinished.id;
            return current;
          })
        );
        const journal = await start(previous);
        if (!journal) throw new Error('The test subscription account could not be bound.');
        const request = {
          provider,
          system: 'Bewerte die Übung.',
          messages: [],
          options: { model },
        };
        await expect(journal('grammar', request, async () => result)).resolves.toEqual(result);
        const limit = new AgentSubscriptionLimitError('Fixture usage limit');
        await expect(
          journal('reading', request, async () => {
            throw limit;
          })
        ).rejects.toBe(limit);
        await stop(previous, limit);
        expect(await readPreparationActivity(courseId, execution)).toMatchObject({
          canResume: true,
        });

        await bindAccount('other-account');
        await expect(
          requestClassPreparation(courseId, execution, { resumeOperationId: previous.id })
        ).rejects.toThrow('saved preparation changed');
        const findUnfinished = () =>
          instance.database.courseClass.findUnique({ where: { id: unfinished.id } });
        await expect(findUnfinished()).resolves.not.toBeNull();
        await bindAccount('fixture');

        const resumed = await requestClassPreparation(courseId, execution, {
          resumeOperationId: previous.id,
        });
        expect(resumed.subscriptionReplayRoot).toBe(previous.id);
        await expect(findUnfinished()).resolves.toBeNull();
        const reloaded = await start(resumed);
        if (!reloaded) throw new Error('The resumed preparation did not load its journal.');
        expect(
          await reloaded('grammar', request, async () => {
            throw new Error('Unexpected replay billing');
          })
        ).toEqual({ ...result, inputTokens: null, outputTokens: null });
        expect(await reloaded('reading', request, async () => result)).toEqual(result);

        const unknown = new Error('Outcome unavailable');
        await expect(
          reloaded('writing', request, async () => {
            throw unknown;
          })
        ).rejects.toBe(unknown);
        await stop(resumed, limit);
        expect(await readPreparationActivity(courseId, execution)).not.toHaveProperty('canResume');
        await expect(
          requestClassPreparation(courseId, execution, { resumeOperationId: resumed.id })
        ).rejects.toThrow('no verified model work to resume');
      } finally {
        resetClaudeRuntimeForTests();
        await rm(directory, { recursive: true, force: true });
      }
    }
  );

  it('retains passed stages and drops only the failed stage on teaching rejection', async () => {
    const { instance, courseId, execution, lesson } = context();
    const directory = await mkdtemp(join(tmpdir(), 'sotto-quality-stage-replay-'));
    try {
      resetClaudeRuntimeForTests();
      vi.stubEnv('CODEX_HOME', directory);
      vi.stubEnv('CODEX_SSH_HOST', '');
      vi.stubEnv('CODEX_API_KEY', '');
      await writeFile(
        join(directory, 'auth.json'),
        JSON.stringify({
          auth_mode: 'chatgpt',
          tokens: { account_id: 'fixture-quality', access_token: 'fixture-token' },
        })
      );
      const model = 'codex:gpt-5.4-mini#effort=low';
      await instance.database.user.update({
        where: { id: execution.userId },
        data: { preferredAiProvider: 'codex', preferredAiModel: model },
      });

      const start = async (operation: ClassPreparation) => {
        await sottoTransaction(instance.database, (database) =>
          classPreparationStore(database, courseId).transact((current) => {
            if (current?.id !== operation.id) throw new Error('Preparation missing');
            current.status = 'RUNNING';
          })
        );
        return createPreparationAgentJournal(
          { ...operation, status: 'RUNNING' },
          {
            ...execution,
            authorize: async (database) => {
              const actor = await execution.authorize(database);
              await validateClassPreparation(database, courseId, operation.id);
              return actor;
            },
          }
        );
      };
      const stop = async (
        operation: ClassPreparation,
        error: Error,
        completedStages: PreparationStage[]
      ) => {
        await sottoTransaction(instance.database, async (database) => {
          const parent = await sottoJobOutbox(database).read(operation.id);
          if (!parent) throw new Error('Preparation parent missing');
          await recordClassPreparationFailure(
            database,
            operation,
            parent.fingerprint,
            false,
            'generation_failed',
            captureGenerationFailure(error),
            completedStages
          );
        });
      };

      const operation = await requestClassPreparation(courseId, execution, {
        reviewMode: 'balanced',
        reviewEffort: 'low',
      });
      expect(operation.reviewMode).toBe('balanced');
      expect(operation.reviewEffort).toBe('low');
      const unfinished = await instance.database.courseClass.create({
        data: { courseId, lessonId: (await lesson()).id, order: 1, status: 'GENERATING' },
      });
      const previous = await sottoTransaction(instance.database, (database) =>
        classPreparationStore(database, courseId).transact((current) => {
          if (current?.id !== operation.id) throw new Error('Preparation missing');
          current.classId = unfinished.id;
          return current;
        })
      );
      const journal = await start(previous);
      if (!journal) throw new Error('Expected subscription journal.');
      const request = {
        provider: 'codex' as const,
        system: 'Generate content.',
        messages: [],
        options: { model },
      };
      const introResult = { model, content: 'Intro passed', inputTokens: 10, outputTokens: 5 };
      const readingResult = { model, content: 'Reading passed', inputTokens: 20, outputTokens: 8 };
      const grammarBad = { model, content: 'Grammar failed', inputTokens: 30, outputTokens: 9 };
      const grammarFixed = { model, content: 'Grammar passed', inputTokens: 25, outputTokens: 7 };

      await journal('intro', request, async () => introResult);
      await journal('reading', request, async () => readingResult);
      await journal('grammar', request, async () => grammarBad);

      await stop(previous, new TeachingQualityRejectionError(['incorrect'], []), [
        'setup',
        'intro',
        'reading',
      ]);

      expect(await readPreparationActivity(courseId, execution)).toMatchObject({
        canResume: true,
      });

      await expect(
        requestClassPreparation(courseId, execution, {
          resumeOperationId: previous.id,
          reviewMode: 'thorough',
        })
      ).rejects.toThrow(/without changing its source or review settings/i);

      const resumed = await requestClassPreparation(courseId, execution, {
        resumeOperationId: previous.id,
      });
      expect(resumed.subscriptionReplayRoot).toBe(previous.id);
      expect(resumed.reviewMode).toBe('balanced');
      expect(resumed.reviewEffort).toBe('low');
      const reloaded = await start(resumed);
      if (!reloaded) throw new Error('Expected resumed journal.');

      expect(
        await reloaded('intro', request, async () => {
          throw new Error('Intro should replay without billing');
        })
      ).toEqual({ ...introResult, inputTokens: null, outputTokens: null });
      expect(
        await reloaded('reading', request, async () => {
          throw new Error('Reading should replay without billing');
        })
      ).toEqual({ ...readingResult, inputTokens: null, outputTokens: null });
      expect(await reloaded('grammar', request, async () => grammarFixed)).toEqual(grammarFixed);

      await stop(resumed, new TeachingQualityRejectionError(['level'], []), []);
      expect(await readPreparationActivity(courseId, execution)).not.toHaveProperty('canResume');
    } finally {
      resetClaudeRuntimeForTests();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
