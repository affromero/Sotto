import { describe, expect, it, vi } from 'vitest';
import type { AIProvider } from '@/lib/providers/ai';
import {
  applyPreparationReviewEffort,
  normalizePreparationReviewMode,
} from '@/lib/classes/preparation/review-policy';
import { withClassPreparationUsage } from '@/lib/classes/preparation/usage';
import {
  reviewTeachingContent,
  TeachingQualityRejectionError,
} from '@/lib/classes/quality/teaching-quality';
import { tryAcceptBalancedCriticBatch } from '@/lib/classes/quality/teaching-source/balanced-review';
import { readingSupportFixture } from '../../quality/teaching/reading-support-fixture';

vi.mock('@/lib/usage-logger', () => ({ logUsage: vi.fn() }));
vi.mock('@/lib/learning-ai', () => ({
  capturedLearningAiOptions: vi.fn(async (ai: { model: string }) => ({ model: ai.model })),
}));

const grammarItems = [
  {
    question: 'Choose the correct form of ser.\nNosotros ___ estudiantes.',
    options: ['soy', 'eres', 'somos', 'son'],
    correctIndex: 2,
    explanation: 'Use "somos" for "nosotros".',
  },
];

const readingItems = [
  {
    passageText: 'Mia wohnt in Berlin. Sie geht am Morgen zu Fuss zur Schule.',
    question: 'Wo wohnt Mia?',
    options: ['In Berlin', 'In Wien', 'In Bern', 'In Bonn'],
    correctIndex: 0,
    explanation: 'Der Text sagt, dass Mia in Berlin wohnt.',
  },
];

function makeAi(provider: string, model: string) {
  return {
    provider,
    model,
    execution: {
      userId: 'user-1',
      authorize: async () => ({ userId: 'user-1' }),
    },
  };
}

describe('preparation review policy helpers', () => {
  it('normalizes thorough mode to undefined and keeps balanced explicit', () => {
    expect(normalizePreparationReviewMode(undefined)).toBeUndefined();
    expect(normalizePreparationReviewMode('thorough')).toBeUndefined();
    expect(normalizePreparationReviewMode('balanced')).toBe('balanced');
  });

  it('overrides reasoning effort only for matching codex and claude-code models', () => {
    expect(applyPreparationReviewEffort('codex:gpt-6.1-terra#effort=high', 'codex', 'low')).toBe(
      'codex:gpt-6.1-terra#effort=low'
    );
    expect(applyPreparationReviewEffort('codex', 'codex', 'medium')).toBe('codex#effort=medium');
    expect(
      applyPreparationReviewEffort(
        'claude-code:claude-sonnet-5-5#effort=high',
        'claude-code',
        'low'
      )
    ).toBe('claude-code:claude-sonnet-5-5#effort=low');
    expect(applyPreparationReviewEffort('gpt-5.4', 'openai', 'low')).toBe('gpt-5.4');
    expect(applyPreparationReviewEffort('claude-code:opus', 'codex', 'low')).toBe(
      'claude-code:opus'
    );
    expect(
      applyPreparationReviewEffort('codex:gpt-6.1-terra#effort=high', 'codex', undefined)
    ).toBe('codex:gpt-6.1-terra#effort=high');
  });
});

describe('balanced review mode and review effort integration', () => {
  it('skips adjudicator on a clean critic batch in balanced mode and applies reviewEffort without mutating ai.model', async () => {
    const ai = makeAi('codex', 'codex:gpt-6.1-terra#effort=high');
    const observedCalls: Array<{ schema?: string; model?: string }> = [];
    const provider: AIProvider = {
      async generateResponse(_system, _messages, opts) {
        observedCalls.push({ schema: opts?.jsonSchema?.name, model: opts?.model });
        return {
          model: opts?.model ?? ai.model,
          content: JSON.stringify({ items: [{ index: 0, findings: [] }] }),
          inputTokens: 100,
          outputTokens: 20,
        };
      },
      async *streamResponse() {},
    };

    await withClassPreparationUsage(
      { id: 'op-balanced', reviewMode: 'balanced', reviewEffort: 'low' },
      () =>
        reviewTeachingContent({
          ai,
          provider,
          userId: 'user-1',
          level: 'A1',
          nativeLang: 'ru',
          targetLang: 'es',
          kind: 'explanations',
          sectionSkill: 'GRAMMAR',
          lessonContext: {
            title: 'Present tense of ser',
            objective: 'Use ser with subject pronouns',
            grammarPoints: ['ser'],
          },
          items: grammarItems,
        })
    );

    expect(observedCalls).toEqual([
      { schema: 'class_teaching_critic', model: 'codex:gpt-6.1-terra#effort=low' },
    ]);
    expect(ai.model).toBe('codex:gpt-6.1-terra#effort=high');
  });

  it('still runs adjudicator in thorough mode when critic reports zero findings', async () => {
    const ai = makeAi('codex', 'codex:gpt-6.1-terra#effort=high');
    const observedSchemas: Array<string | undefined> = [];
    const provider: AIProvider = {
      async generateResponse(_system, _messages, opts) {
        const schema = opts?.jsonSchema?.name;
        observedSchemas.push(schema);
        if (schema === 'class_teaching_critic') {
          return {
            model: ai.model,
            content: JSON.stringify({ items: [{ index: 0, findings: [] }] }),
            inputTokens: 100,
            outputTokens: 20,
          };
        }
        return {
          model: ai.model,
          content: JSON.stringify({
            items: [{ index: 0, criticDecisions: [], newFindings: [] }],
          }),
          inputTokens: 100,
          outputTokens: 20,
        };
      },
      async *streamResponse() {},
    };

    await withClassPreparationUsage({ id: 'op-thorough', reviewMode: 'thorough' }, () =>
      reviewTeachingContent({
        ai,
        provider,
        userId: 'user-1',
        level: 'A1',
        nativeLang: 'ru',
        targetLang: 'es',
        kind: 'explanations',
        sectionSkill: 'GRAMMAR',
        lessonContext: {
          title: 'Present tense of ser',
          objective: 'Use ser with subject pronouns',
          grammarPoints: ['ser'],
        },
        items: grammarItems,
      })
    );

    expect(observedSchemas).toEqual(['class_teaching_critic', 'class_teaching_adjudicator']);
  });

  it('runs adjudicator in balanced mode when critic flags a finding and respects dismissal or rejection', async () => {
    const ai = makeAi('codex', 'codex:gpt-6.1-terra#effort=medium');
    const runWithDecision = async (decision: 'dismissed' | 'supported') => {
      const observedSchemas: Array<string | undefined> = [];
      const provider: AIProvider = {
        async generateResponse(_system, _messages, opts) {
          const schema = opts?.jsonSchema?.name;
          observedSchemas.push(schema);
          if (schema === 'class_teaching_critic') {
            return {
              model: ai.model,
              content: JSON.stringify({
                items: [
                  {
                    index: 0,
                    findings: [
                      {
                        sourcePartIndex: 0,
                        issue: 'unnatural',
                        rule: 'natural_wording',
                        defect: 'Stem sounds stiff.',
                        remedy: { kind: 'correction', text: 'Rephrase the stem naturally.' },
                      },
                    ],
                  },
                ],
              }),
              inputTokens: 100,
              outputTokens: 40,
            };
          }
          return {
            model: ai.model,
            content: JSON.stringify({
              items: [
                {
                  index: 0,
                  criticDecisions: [
                    {
                      findingIndex: 0,
                      decision,
                      reason:
                        decision === 'dismissed'
                          ? 'The stem is natural everyday Spanish.'
                          : 'The stem violates standard Spanish collocation.',
                    },
                  ],
                  newFindings: [],
                },
              ],
            }),
            inputTokens: 100,
            outputTokens: 40,
          };
        },
        async *streamResponse() {},
      };

      const outcome = await withClassPreparationUsage(
        { id: `op-balanced-${decision}`, reviewMode: 'balanced' },
        () =>
          reviewTeachingContent({
            ai,
            provider,
            userId: 'user-1',
            level: 'A1',
            nativeLang: 'ru',
            targetLang: 'es',
            kind: 'explanations',
            sectionSkill: 'GRAMMAR',
            lessonContext: {
              title: 'Present tense of ser',
              objective: 'Use ser with subject pronouns',
              grammarPoints: ['ser'],
            },
            items: grammarItems,
          })
      ).catch((err: unknown) => err);
      return { observedSchemas, outcome };
    };

    const dismissed = await runWithDecision('dismissed');
    expect(dismissed.observedSchemas).toEqual([
      'class_teaching_critic',
      'class_teaching_adjudicator',
    ]);
    expect(dismissed.outcome).toBeUndefined();

    const supported = await runWithDecision('supported');
    expect(supported.observedSchemas).toEqual([
      'class_teaching_critic',
      'class_teaching_adjudicator',
    ]);
    expect(supported.outcome).toBeInstanceOf(TeachingQualityRejectionError);
  });

  it('skips reading adjudicator in balanced mode only when critic answerSupport is valid and no passage review is pending', async () => {
    const ai = makeAi('codex', 'codex:gpt-6.1-terra#effort=medium');
    const observedSchemas: Array<string | undefined> = [];
    const provider: AIProvider = {
      async generateResponse(_system, messages, opts) {
        const schema = opts?.jsonSchema?.name;
        observedSchemas.push(schema);
        const input = JSON.parse(String(messages[0].content)) as {
          items: Array<{
            index: number;
            content: { correctIndex: number };
            sourceParts: Array<{ index: number; fieldPath: string[] }>;
          }>;
        };
        if (schema === 'class_teaching_critic') {
          return {
            model: ai.model,
            content: JSON.stringify({
              items: input.items.map((item) => ({
                index: item.index,
                answerSupport: readingSupportFixture(item),
                findings: [],
              })),
            }),
            inputTokens: 100,
            outputTokens: 60,
          };
        }
        throw new Error('Adjudicator should be skipped when reading critic support is clean');
      },
      async *streamResponse() {},
    };

    await withClassPreparationUsage({ id: 'op-balanced-reading', reviewMode: 'balanced' }, () =>
      reviewTeachingContent({
        ai,
        provider,
        userId: 'user-1',
        level: 'A1',
        nativeLang: 'en',
        targetLang: 'de',
        kind: 'explanations',
        sectionSkill: 'READING',
        lessonContext: {
          title: 'Mia in Berlin',
          objective: 'Understand where Mia lives',
          grammarPoints: ['wohnen'],
        },
        items: readingItems,
      })
    );
    expect(observedSchemas).toEqual(['class_teaching_critic']);

    // Never skips for listening or when a passage review requires passageConcernDecisions.
    const cleanCritic = { items: [{ index: 0, findings: [] }] };
    expect(
      tryAcceptBalancedCriticBatch(cleanCritic, readingItems, {
        reading: false,
        passageConcernCount: 0,
        hasPassageReview: false,
        listening: true,
      })
    ).toBeNull();
    expect(
      tryAcceptBalancedCriticBatch(cleanCritic, readingItems, {
        reading: true,
        passageConcernCount: 0,
        hasPassageReview: true,
        listening: false,
      })
    ).toBeNull();
  });
});
