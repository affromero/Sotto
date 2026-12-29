import { beforeEach, describe, expect, it, vi } from 'vitest';
import { blockedProviderExecution } from '../../../helpers/runtime/provider-execution';

const boundary = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock('@/lib/providers/ai', () => ({
  createAIProvider: () => ({ generateResponse: boundary.generate }),
}));
vi.mock('@/lib/learning-ai', () => ({
  resolveCapturedLearningAi: async (...args: [string, unknown]) => ({
    provider: 'fixture',
    model: 'fixture',
    execution: args[1],
  }),
  capturedLearningAiOptions: async () => ({ model: 'fixture' }),
}));
vi.mock('@/lib/usage-logger', () => ({ logUsage: vi.fn() }));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { generateSectionQuestions, type GeneratedQuestion } from '@/lib/class-generation';
import { SectionQualityError } from '@/lib/classes/section-quality';
import {
  selectSectionQuestionRepair,
  mergeSectionQuestionRepair,
} from '@/lib/classes/quality/section-repair/selection';
import { orderQuizChoices } from '@/lib/classes/quiz/choice-order';
import { readingSupportFixture } from '../quality/teaching/reading-support-fixture';

const PASSAGE = 'En el mercado, Elena compra fruta fresca cada sábado y habla con su amiga Sofía.';

function grammarFixture(index: number, label = 'initial') {
  return {
    taskContext: `Completa la oración ${index} (${label}).`,
    question: `Elena _____ fruta ${index} (${label}).`,
    options: ['compra', 'compran', 'compras', 'compramos'],
    correctIndex: 0,
    explanation: `Con Elena se usa compra (${label}).`,
    passageRef: '',
  };
}

function readingFixture(index: number, label = 'initial') {
  return {
    question: `Pregunta ${index} (${label}): ¿qué compra Elena?`,
    options: ['Fruta fresca', 'Pan', 'Leche', 'Queso'],
    correctIndex: 0,
    explanation: `El texto dice que Elena compra fruta fresca (${label}).`,
    passageRef: 'el mercado',
  };
}

beforeEach(() => {
  boundary.generate.mockReset();
});

describe('targeted section question repair', () => {
  it('requests only the rejected grammar question index and preserves approved items', async () => {
    const requestedSchemas: Array<{
      minItems?: number;
      maxItems?: number;
      repairIndices?: number[];
    }> = [];
    const systemPrompts: string[] = [];
    const userPrompts: string[] = [];
    let attempt = 0;

    boundary.generate.mockImplementation(
      async (
        system: string,
        messages: Array<{ content: string }>,
        options: {
          jsonSchema: {
            name: string;
            schema: {
              properties?: {
                questions?: {
                  minItems?: number;
                  maxItems?: number;
                  items?: { properties?: { questionIndex?: { enum?: number[] } } };
                };
              };
            };
          };
        }
      ) => {
        const name = options.jsonSchema.name;
        if (name === 'class_section_questions') {
          const qSchema = options.jsonSchema.schema.properties?.questions;
          const repairIndices = qSchema?.items?.properties?.questionIndex?.enum;
          requestedSchemas.push({
            minItems: qSchema?.minItems,
            maxItems: qSchema?.maxItems,
            repairIndices,
          });
          systemPrompts.push(system);
          userPrompts.push(messages[0].content);
          attempt += 1;
          if (attempt === 1) {
            return {
              content: JSON.stringify({
                passage: '',
                questions: [0, 1, 2, 3, 4].map((index) => grammarFixture(index, 'initial')),
              }),
              model: 'fixture',
            };
          }
          return {
            content: JSON.stringify({
              passage: '',
              questions: (repairIndices ?? []).map((questionIndex) => ({
                questionIndex,
                ...grammarFixture(questionIndex, 'repaired'),
              })),
            }),
            model: 'fixture',
          };
        }
        const input = JSON.parse(messages[0].content);
        if (name === 'class_section_quality') {
          return {
            content: JSON.stringify({
              passageFindings: [],
              issues: [],
              questions: input.questions.map((row: { index: number }) => ({
                index: row.index,
                acceptableOptionIndices: [attempt === 1 && row.index === 2 ? 1 : 0],
                issues: [],
              })),
            }),
            model: 'fixture',
          };
        }
        return {
          content: JSON.stringify({
            items: input.items.map(({ index }: { index: number }) =>
              name === 'class_teaching_critic'
                ? { index, findings: [] }
                : { index, criticDecisions: [], newFindings: [] }
            ),
          }),
          model: 'fixture',
        };
      }
    );

    const result = await generateSectionQuestions({
      userId: 'u1',
      execution: blockedProviderExecution('u1'),
      skill: 'GRAMMAR',
      level: 'A1',
      nativeLang: 'ru',
      targetLang: 'es',
      objective: 'Use present tense verbs',
      grammarPoints: ['present tense'],
      targetVocab: [{ lemma: 'comprar', gloss: 'покупать' }],
      seed: 'grammar-repair-seed',
    });

    expect(requestedSchemas).toEqual([
      { minItems: 1, maxItems: 5, repairIndices: undefined },
      { minItems: 1, maxItems: 1, repairIndices: [2] },
    ]);
    expect(userPrompts[1]).toContain('Generate 1 grammar questions.');
    expect(systemPrompts[1]).toContain("Do not duplicate any preserved question's sentence");
    expect(result).toHaveLength(5);
    expect(result[2].question).toContain('repaired');
    for (const index of [0, 1, 3, 4]) {
      expect(result[index].question).toContain('initial');
    }
  });

  const defects = ['key', 'key and explanation', 'failed replacement'];
  it.each(defects)('repairs only rejected reading questions (%s)', async (defect) => {
    const requestedIndices: Array<number[] | undefined> = [];
    const repairPrompts: string[] = [];
    let attempt = 0;

    boundary.generate.mockImplementation(
      async (
        _system: string,
        messages: Array<{ content: string }>,
        options: {
          jsonSchema: {
            name: string;
            schema: {
              properties?: {
                questions?: {
                  items?: { properties?: { questionIndex?: { enum?: number[] } } };
                };
              };
            };
          };
        }
      ) => {
        const name = options.jsonSchema.name;
        if (name === 'class_section_questions') {
          const repairIndices =
            options.jsonSchema.schema.properties?.questions?.items?.properties?.questionIndex?.enum;
          requestedIndices.push(repairIndices);
          attempt += 1;
          if (attempt === 1) {
            return {
              content: JSON.stringify({
                passage: PASSAGE,
                questions: [0, 1, 2, 3, 4].map((index) => readingFixture(index, 'initial')),
              }),
              model: 'fixture',
            };
          }
          repairPrompts.push(messages[0].content);
          return {
            content: JSON.stringify({
              passage: '',
              questions: (repairIndices ?? []).map((questionIndex) => ({
                questionIndex,
                ...readingFixture(questionIndex, 'repaired'),
              })),
            }),
            model: 'fixture',
          };
        }
        const input = JSON.parse(messages[0].content);
        if (name === 'class_section_quality') {
          return {
            content: JSON.stringify({
              passageFindings: [],
              issues: [],
              questions: input.questions.map((row: { index: number }) => ({
                index: row.index,
                acceptableOptionIndices: [
                  row.index === 3 && (attempt === 1 || defect === 'failed replacement') ? 2 : 0,
                ],
                issues: [],
              })),
            }),
            model: 'fixture',
          };
        }
        return {
          content: JSON.stringify({
            items: input.items.map(
              (item: {
                index: number;
                content: { correctIndex: number };
                sourceParts: Array<{ index: number; fieldPath: string[] }>;
              }) => {
                const answerSupport = readingSupportFixture(item);
                if (defect !== 'key' && attempt === 1 && item.index === 1) {
                  answerSupport.explanation.status = 'unstated';
                  answerSupport.explanation.passagePartIndices = [];
                }
                return name === 'class_teaching_critic'
                  ? { index: item.index, findings: [], answerSupport }
                  : { index: item.index, criticDecisions: [], newFindings: [], answerSupport };
              }
            ),
          }),
          model: 'fixture',
        };
      }
    );

    const generation = generateSectionQuestions({
      userId: 'u1',
      execution: blockedProviderExecution('u1'),
      skill: 'READING',
      level: 'A1',
      nativeLang: 'ru',
      targetLang: 'es',
      objective: 'Read a market story',
      grammarPoints: ['present tense'],
      targetVocab: [{ lemma: 'mercado', gloss: 'рынок' }],
      seed: 'reading-repair-seed',
    });

    if (defect === 'failed replacement') {
      const error: unknown = await generation.catch((reason: unknown) => reason);
      if (!(error instanceof SectionQualityError)) throw error;
      expect(error.blindReviewFailure?.reviews).toHaveLength(2);
      expect(requestedIndices).toEqual([undefined, [1, 3]]);
      return;
    }
    const result = await generation;
    const repaired = defect === 'key' ? [3] : [1, 3];
    expect(requestedIndices).toEqual([undefined, repaired]);
    expect(repairPrompts[0]).toContain('Keep the approved reading passage unchanged');
    expect(result).toHaveLength(5);
    expect(result.every((question) => question.passageText === PASSAGE)).toBe(true);
    for (const [index, question] of result.entries()) {
      expect(question.question).toContain(repaired.includes(index) ? 'repaired' : 'initial');
    }
  });

  it('falls back to full reading regeneration when a teaching finding targets passageText', async () => {
    const requestedIndices: Array<number[] | undefined> = [];
    let attempt = 0;

    boundary.generate.mockImplementation(
      async (
        _system: string,
        messages: Array<{ content: string }>,
        options: {
          jsonSchema: {
            name: string;
            schema: {
              properties?: {
                questions?: {
                  items?: { properties?: { questionIndex?: { enum?: number[] } } };
                };
              };
            };
          };
        }
      ) => {
        const name = options.jsonSchema.name;
        if (name === 'class_section_questions') {
          const repairIndices =
            options.jsonSchema.schema.properties?.questions?.items?.properties?.questionIndex?.enum;
          requestedIndices.push(repairIndices);
          attempt += 1;
          return {
            content: JSON.stringify({
              passage: attempt === 1 ? PASSAGE : `${PASSAGE} Siempre llega temprano.`,
              questions: [0, 1, 2, 3, 4].map((index) =>
                readingFixture(index, attempt === 1 ? 'initial' : 'full-regen')
              ),
            }),
            model: 'fixture',
          };
        }
        const input = JSON.parse(messages[0].content);
        if (name === 'class_section_quality') {
          return {
            content: JSON.stringify({
              passageFindings: [],
              issues: [],
              questions: input.questions.map((row: { index: number }) => ({
                index: row.index,
                acceptableOptionIndices: [0],
                issues: [],
              })),
            }),
            model: 'fixture',
          };
        }
        return {
          content: JSON.stringify({
            items: input.items.map(
              (item: {
                index: number;
                content: { correctIndex: number };
                sourceParts: Array<{ index: number; fieldPath: string[] }>;
              }) => {
                const passageIdx =
                  item.sourceParts.find((part) => part.fieldPath[0] === 'passageText')?.index ?? 0;
                const answerSupport = readingSupportFixture(item);
                if (name === 'class_teaching_critic') {
                  return {
                    index: item.index,
                    answerSupport,
                    findings:
                      attempt === 1 && item.index === 0
                        ? [
                            {
                              sourcePartIndex: passageIdx,
                              issue: 'unnatural',
                              rule: 'Passage phrasing must be natural.',
                              defect: 'Passage phrasing needs repair.',
                              remedy: {
                                kind: 'correction',
                                text: 'Rewrite the sentence in natural Spanish.',
                              },
                            },
                          ]
                        : [],
                  };
                }
                const findings = input.criticisms.items.find(
                  (row: { index: number }) => row.index === item.index
                ).findings;
                return {
                  index: item.index,
                  answerSupport,
                  criticDecisions: findings.map((_: unknown, findingIndex: number) => ({
                    findingIndex,
                    decision: 'supported',
                    reason: 'Confirmed passage wording defect.',
                  })),
                  newFindings: [],
                };
              }
            ),
          }),
          model: 'fixture',
        };
      }
    );

    const result = await generateSectionQuestions({
      userId: 'u1',
      execution: blockedProviderExecution('u1'),
      skill: 'READING',
      level: 'A1',
      nativeLang: 'ru',
      targetLang: 'es',
      objective: 'Read a market story',
      grammarPoints: ['present tense'],
      targetVocab: [{ lemma: 'mercado', gloss: 'рынок' }],
      seed: 'reading-passage-defect',
    });

    expect(requestedIndices).toEqual([undefined, undefined]);
    expect(result[0].passageText).toContain('Siempre llega temprano.');
    expect(result.every((question) => question.question.includes('full-regen'))).toBe(true);
  });

  it('never retains a blind-approved reading question without a teaching verdict', () => {
    const questions = [0, 1].map((index) => ({ ...readingFixture(index), passageText: PASSAGE }));
    expect(
      selectSectionQuestionRepair({
        skill: 'READING',
        questions,
        blindApprovedIndices: new Set([0]),
        hasGlobalBlindDefect: false,
        teachingRejection: undefined,
        authenticFailure: undefined,
        teachingApproved: false,
        passageTextDefect: false,
      })
    ).toBeUndefined();
  });

  it('preserves original questionIndex hashing in orderQuizChoices and enforces exact merge indices', () => {
    const questions: GeneratedQuestion[] = [0, 1, 2, 3, 4].map((index) => ({
      question: `Q${index}`,
      options: ['alpha', 'beta', 'gamma', 'delta'],
      correctIndex: 0,
      explanation: `Exp ${index}`,
    }));
    const orderedFull = orderQuizChoices(questions, 'stable-seed');
    const orderedSingle = orderQuizChoices([questions[3]], 'stable-seed', [3]);
    expect(orderedSingle[0]).toEqual(orderedFull[3]);

    const selected = selectSectionQuestionRepair({
      skill: 'GRAMMAR',
      questions,
      blindApprovedIndices: new Set([0, 1, 2, 4]),
      hasGlobalBlindDefect: false,
      teachingRejection: undefined,
      authenticFailure: undefined,
      teachingApproved: true,
      passageTextDefect: false,
    })!;
    expect(selected.rejectedIndices).toEqual([3]);
    const replacement = { ...questions[3], question: 'Repaired Q3' };
    expect(mergeSectionQuestionRepair(selected, [replacement], [3])[3]).toEqual(replacement);
    expect(() => mergeSectionQuestionRepair(selected, [replacement], [2])).toThrow();
    expect(() => mergeSectionQuestionRepair(selected, [replacement], [3, 3])).toThrow();
  });
});
