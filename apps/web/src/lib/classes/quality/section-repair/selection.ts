import type { GeneratedQuestion } from '../../../class-generation';
import type { TeachingFailure } from '../teaching-failure';
import type { TeachingQualityRejectionError } from '../teaching-quality';

export interface SectionQuestionRepairSelection {
  questions: GeneratedQuestion[];
  rejectedIndices: number[];
  passageText?: string;
}

/**
 * Select only failed question indices for bounded partial repair when approved items
 * and any reading passage remain intact. Preserves fail-closed throws on invalid verdicts.
 */
export function selectSectionQuestionRepair(options: {
  skill: 'GRAMMAR' | 'READING';
  questions: GeneratedQuestion[];
  blindApprovedIndices: ReadonlySet<number>;
  hasGlobalBlindDefect: boolean;
  teachingRejection: TeachingQualityRejectionError | undefined;
  authenticFailure: TeachingFailure | undefined;
  teachingApproved: boolean;
  passageTextDefect: boolean;
}): SectionQuestionRepairSelection | undefined {
  const {
    skill,
    questions,
    blindApprovedIndices,
    hasGlobalBlindDefect,
    teachingRejection,
    authenticFailure,
    teachingApproved,
    passageTextDefect,
  } = options;

  let approvedIndices = new Set<number>();
  if (teachingRejection) {
    const verdict =
      authenticFailure?.reviews.length === 1 ? authenticFailure.reviews[0].verdict : undefined;
    if (
      !verdict ||
      verdict.items.length !== questions.length ||
      new Set(verdict.items.map((item) => item.index)).size !== questions.length ||
      verdict.items.some((item) => item.index < 0 || item.index >= questions.length) ||
      verdict.items.every((item) => item.acceptable && item.issues.length === 0)
    )
      throw teachingRejection;
    if (hasGlobalBlindDefect || (skill === 'READING' && passageTextDefect)) return undefined;
    for (const item of verdict.items) {
      if (item.acceptable && item.issues.length === 0 && blindApprovedIndices.has(item.index))
        approvedIndices.add(item.index);
    }
  } else if (hasGlobalBlindDefect) {
    return undefined;
  } else if ((skill === 'GRAMMAR' && teachingApproved) || skill === 'READING') {
    approvedIndices = new Set(blindApprovedIndices);
  }

  const rejectedIndices = questions
    .map((_, index) => index)
    .filter((index) => !approvedIndices.has(index));
  if (!rejectedIndices.length || rejectedIndices.length === questions.length) return undefined;
  const passageText = skill === 'READING' ? questions[0]?.passageText : undefined;
  if (skill === 'READING' && !passageText?.trim()) return undefined;
  return {
    questions: structuredClone(questions),
    rejectedIndices,
    ...(passageText ? { passageText } : {}),
  };
}

export function mergeSectionQuestionRepair(
  selection: SectionQuestionRepairSelection,
  replacements: GeneratedQuestion[],
  questionIndices: readonly number[]
): GeneratedQuestion[] {
  if (
    replacements.length !== selection.rejectedIndices.length ||
    questionIndices.length !== replacements.length ||
    new Set(questionIndices).size !== questionIndices.length ||
    questionIndices.some((index) => !selection.rejectedIndices.includes(index))
  )
    throw new Error('Section repair must replace exactly the rejected question indices.');

  return selection.questions.map((question, index) => {
    const replacementPos = questionIndices.indexOf(index);
    if (replacementPos < 0) return structuredClone(question);
    const replacement = structuredClone(replacements[replacementPos]!);
    if (selection.passageText !== undefined) replacement.passageText = selection.passageText;
    return replacement;
  });
}
