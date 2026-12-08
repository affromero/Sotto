// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { runClassGenerationStages } from '@/lib/classes/generation/stages';
import {
  dispatchClassPreparationAgent,
  withClassPreparationUsage,
  type PreparationStage,
} from '@/lib/classes/preparation/usage';
import {
  isLearningQualityFailure,
  isLearningSubscriptionFailure,
} from '@/lib/classes/quality/teaching-failure-store';
import { TeachingQualityRejectionError } from '@/lib/classes/quality/teaching-quality';
import { AgentSubscriptionLimitError } from '@/lib/providers/agents/subscription-limit';
import {
  generationCleanupUnconfirmed,
  captureGenerationFailure,
} from '@/lib/classes/quality/generation-failure';

const context = { classId: 'class-fixture', attempt: 1 };

describe('class generation stage scheduling', () => {
  it('drains the active model call and blocks another call in the same preparation after quota exhaustion', async () => {
    const active = Promise.withResolvers<string>();
    const failure = new AgentSubscriptionLimitError('Fixture usage limit');
    const dispatches: string[] = [];
    await withClassPreparationUsage('paused', async () => {
      const reading = dispatchClassPreparationAgent('codex', () => active.promise);
      await expect(
        dispatchClassPreparationAgent('codex', async () => {
          throw failure;
        })
      ).rejects.toBe(failure);
      active.resolve('Reading receipt');
      await expect(reading).resolves.toBe('Reading receipt');
      await expect(
        dispatchClassPreparationAgent('codex', async () => {
          dispatches.push('same preparation');
        })
      ).rejects.toBeInstanceOf(AgentSubscriptionLimitError);
    });
    await withClassPreparationUsage('another', () =>
      dispatchClassPreparationAgent('codex', async () => dispatches.push('another preparation'))
    );
    expect(dispatches).toEqual(['another preparation']);
  });

  it('overlaps two branches while keeping a third queued', async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const writes: string[] = [];
    const run = runClassGenerationStages(
      [
        {
          stage: 'grammar',
          run: async () => {
            writes.push('grammar started');
            await first.promise;
            writes.push('grammar done');
          },
        },
        {
          stage: 'reading',
          run: async () => {
            writes.push('reading started');
            started.resolve();
            await second.promise;
            writes.push('reading done');
          },
        },
        {
          stage: 'writing',
          run: async () => {
            writes.push('writing done');
          },
        },
      ],
      context
    );
    await started.promise;
    expect(writes).toEqual(['grammar started', 'reading started']);
    first.resolve();
    second.resolve();
    await run;
    expect(writes).toEqual(
      expect.arrayContaining(['grammar done', 'reading done', 'writing done'])
    );
  });

  it('drains admitted work and leaves queued work untouched after a failure', async () => {
    const admitted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const failure = new Error('grammar rejected');
    const writes: string[] = [];
    let settled = false;
    const run = runClassGenerationStages(
      [
        {
          stage: 'grammar',
          run: async () => {
            await admitted.promise;
            throw failure;
          },
        },
        {
          stage: 'reading',
          run: async () => {
            admitted.resolve();
            await release.promise;
            writes.push('reading persisted');
          },
        },
        {
          stage: 'writing',
          run: async () => {
            writes.push('writing persisted');
          },
        },
      ],
      context
    );
    const observed = run.catch((error: unknown) => {
      settled = true;
      return error;
    });
    await admitted.promise;
    await Promise.resolve();
    expect(settled).toBe(false);
    release.resolve();
    expect(await observed).toBe(failure);
    expect(writes).toEqual(['reading persisted']);
  });

  it('retains a secondary cleanup failure with the original rejection', async () => {
    const release = Promise.withResolvers<void>();
    const original = new Error('content rejected');
    const cleanup = new Error('provider has not settled');
    cleanup.name = 'ProviderCleanupError';
    const retained: unknown[] = [];
    const run = runClassGenerationStages(
      [
        {
          stage: 'grammar',
          run: async () => {
            throw original;
          },
        },
        {
          stage: 'reading',
          run: async () => {
            await release.promise;
            throw cleanup;
          },
        },
      ],
      { ...context, onCleanupError: (error) => retained.push(error) }
    );
    const observed = run.catch((error: unknown) => error);
    release.resolve();
    expect(await observed).toBe(original);
    expect(retained).toEqual([cleanup]);
    expect(generationCleanupUnconfirmed(original)).toBe(true);
    expect(captureGenerationFailure(original).stages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stage: 'grammar' }),
        expect.objectContaining({ stage: 'reading' }),
      ])
    );
  });

  it('drains an active branch before returning cancellation and admits no queued branch', async () => {
    const controller = new AbortController();
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const writes: string[] = [];
    const run = runClassGenerationStages(
      [
        {
          stage: 'grammar',
          run: async () => {
            started.resolve();
            await release.promise;
            writes.push('settled');
          },
        },
        {
          stage: 'reading',
          run: async () => {
            controller.abort(new Error('cancelled'));
          },
        },
        {
          stage: 'writing',
          run: async () => {
            writes.push('unexpected');
          },
        },
      ],
      { ...context, signal: controller.signal }
    );
    const observed = run.catch((error: unknown) => error);
    await started.promise;
    expect(writes).toEqual([]);
    release.resolve();
    expect(await observed).toBe(controller.signal.reason);
    expect(writes).toEqual(['settled']);
  });

  it('records only passed parallel stages in completedStages when a sibling stage fails quality review', async () => {
    const completedStages = new Set<PreparationStage>();
    const rejection = new TeachingQualityRejectionError(['incorrect'], []);
    await expect(
      withClassPreparationUsage({ id: 'op-quality', completedStages }, () =>
        runClassGenerationStages(
          [
            {
              stage: 'grammar',
              run: async () => {
                throw rejection;
              },
            },
            {
              stage: 'reading',
              run: async () => {
                await Promise.resolve();
              },
            },
            {
              stage: 'writing',
              run: async () => {
                throw new Error('should not start');
              },
            },
          ],
          context
        )
      )
    ).rejects.toBe(rejection);
    expect([...completedStages]).toEqual(['reading']);
    const captured = captureGenerationFailure(rejection);
    expect(isLearningQualityFailure(captured)).toBe(true);
    expect(isLearningSubscriptionFailure(captured)).toBe(false);
  });

  it('keeps mixed quality and transport failures non-resumable while preserving subscription precedence', () => {
    expect(
      isLearningQualityFailure({
        category: 'teaching_rejected',
        stages: [
          { stage: 'grammar', category: 'teaching_rejected' },
          { stage: 'reading', category: 'generation_failed' },
        ],
      })
    ).toBe(false);

    const mixedLimit = {
      category: 'teaching_rejected' as const,
      stages: [
        { stage: 'grammar' as const, category: 'teaching_rejected' as const },
        { stage: 'reading' as const, category: 'subscription_limit' as const },
      ],
    };
    expect(isLearningSubscriptionFailure(mixedLimit)).toBe(true);
    expect(isLearningQualityFailure(mixedLimit)).toBe(false);
  });
});
