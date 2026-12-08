import { loadPrompt } from '../../../prompt-loader';

type GenericTeachingReviewKind =
  'teaching' | 'explanations' | 'writing' | 'speaking' | 'vocabulary';
type GenericTeachingReviewRole = 'critic' | 'adjudicator';

export function introReviewRoleInstructions(role: GenericTeachingReviewRole): string {
  return loadPrompt(`class/intro-review/role-${role}.md`).trim();
}

export function readingReviewRoleInstructions(role: GenericTeachingReviewRole): string {
  return loadPrompt(`class/reading-review/role-${role}.md`).trim();
}

function kindFragmentPath(
  kind: GenericTeachingReviewKind,
  exerciseMode?: 'vocabulary_recall'
): string {
  if (kind === 'explanations') {
    return exerciseMode === 'vocabulary_recall'
      ? 'class/teaching-review/kind-vocabulary-recall.md'
      : 'class/teaching-review/kind-grammar.md';
  }
  return `class/teaching-review/kind-${kind}.md`;
}

/** Return only the policy fragments needed for this content kind and reviewer role. */
export function genericTeachingReviewVariables(
  kind: GenericTeachingReviewKind,
  role: GenericTeachingReviewRole,
  exerciseMode?: 'vocabulary_recall'
): { KIND_GUIDANCE: string; ROLE_INSTRUCTIONS: string } {
  const kindGuidance = loadPrompt(kindFragmentPath(kind, exerciseMode)).trim();
  const baseRole = loadPrompt(
    role === 'critic'
      ? 'class/teaching-review/role-critic.md'
      : 'class/teaching-review/role-adjudicator.md'
  ).trim();
  const roleInstructions =
    role === 'adjudicator' && exerciseMode === 'vocabulary_recall'
      ? `${baseRole}\n\n${loadPrompt('class/teaching-review/role-adjudicator-vocabulary-recall.md').trim()}`
      : baseRole;
  return {
    KIND_GUIDANCE: kindGuidance,
    ROLE_INSTRUCTIONS: roleInstructions,
  };
}
