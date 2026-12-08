import {
  teachingAdjudicatorSchema,
  type TeachingAdjudicator,
  type TeachingCritic,
} from '../teaching-review-protocol';
import { readingAnswerSupportFailure } from './reading-answer-support';

/**
 * In balanced review mode, skip the second-pass adjudicator only when the critic
 * inspected every item in the batch, reported zero findings, no passage concerns
 * require adjudication, and (for reading) every item's answerSupport passes strict
 * key/constraint/explanation validation. Listening always runs the adjudicator
 * because the listening critic audits only item 0.
 */
export function tryAcceptBalancedCriticBatch(
  critic: TeachingCritic,
  fields: readonly unknown[],
  options: {
    reading: boolean;
    passageConcernCount: number;
    hasPassageReview: boolean;
    listening: boolean;
  }
): TeachingAdjudicator | null {
  if (options.listening || options.hasPassageReview || options.passageConcernCount > 0) {
    return null;
  }
  if (critic.items.length !== fields.length) return null;
  const seen = new Set<number>();
  for (const row of critic.items) {
    if (
      !Number.isInteger(row.index) ||
      row.index < 0 ||
      row.index >= fields.length ||
      seen.has(row.index)
    ) {
      return null;
    }
    seen.add(row.index);
    if (row.findings.length > 0) return null;
    if (options.reading) {
      if (!row.answerSupport) return null;
      const item = fields[row.index] as { correctIndex?: unknown };
      if (typeof item?.correctIndex !== 'number') return null;
      if (readingAnswerSupportFailure(row.answerSupport, item.correctIndex)) return null;
    }
  }
  const ordered = [...critic.items].sort((left, right) => left.index - right.index);
  return teachingAdjudicatorSchema.parse({
    items: ordered.map((row) => ({
      index: row.index,
      ...(options.reading && row.answerSupport ? { answerSupport: row.answerSupport } : {}),
      acceptable: true,
      issues: [],
      feedback: [],
      criticDecisions: [],
      findings: [],
    })),
  });
}

export async function resolveBalancedOrAdjudicated<T extends { adjudicator: TeachingAdjudicator }>(
  balancedMode: boolean,
  critic: TeachingCritic,
  fields: readonly unknown[],
  options: {
    reading: boolean;
    passageConcernCount: number;
    hasPassageReview: boolean;
    listening: boolean;
  },
  adjudicate: () => Promise<T>
): Promise<{ adjudicator: TeachingAdjudicator } | T> {
  if (balancedMode) {
    const accepted = tryAcceptBalancedCriticBatch(critic, fields, options);
    if (accepted) return { adjudicator: accepted };
  }
  return adjudicate();
}
