import { describe, expect, it } from 'vitest';
import { loadAndRender } from '@/lib/prompt-loader';
import { genericTeachingReviewVariables } from '@/lib/classes/quality/teaching-source/prompt-fragments';

function renderGenericReviewPrompt(
  kind: 'teaching' | 'explanations' | 'writing' | 'speaking' | 'vocabulary',
  role: 'critic' | 'adjudicator',
  exerciseMode?: 'vocabulary_recall'
) {
  return loadAndRender('class/review-teaching-content.md', {
    KIND: kind,
    LEVEL: 'A1',
    TARGET: 'es',
    NATIVE: 'ru',
    LANGUAGE_POLICY: 'A1 scaffolding.',
    TEACHING_REVIEW_ROLE: role,
    OUTPUT_SCHEMA_INSTRUCTIONS: 'Use the supplied structured output schema.',
    ...genericTeachingReviewVariables(kind, role, exerciseMode),
  });
}

describe('generic teaching review prompt fragments', () => {
  it('sends only grammar and active role rules for grammar explanation reviews', () => {
    const critic = renderGenericReviewPrompt('explanations', 'critic');
    const adjudicator = renderGenericReviewPrompt('explanations', 'adjudicator');

    expect(critic).toContain('For grammar exercise items');
    expect(critic).toContain('Critic role:');
    expect(critic).not.toContain('Adjudicator role:');
    expect(critic).not.toContain('For writing items');
    expect(critic).not.toContain('For speaking items');
    expect(critic).not.toContain('For vocabulary_recall only');
    expect(critic).not.toContain('For listening items');
    expect(critic).not.toContain('For intro items');

    expect(adjudicator).toContain('For grammar exercise items');
    expect(adjudicator).toContain('Adjudicator role:');
    expect(adjudicator).not.toContain('Critic role:');
    expect(adjudicator).not.toContain('wordingEvidence');
  });

  it('includes vocabulary_recall wordingEvidence rules only on vocabulary_recall adjudicator calls', () => {
    const critic = renderGenericReviewPrompt('explanations', 'critic', 'vocabulary_recall');
    const adjudicator = renderGenericReviewPrompt(
      'explanations',
      'adjudicator',
      'vocabulary_recall'
    );

    expect(critic).toContain('For vocabulary_recall only');
    expect(critic).not.toContain('For grammar exercise items');
    expect(critic).not.toContain('wordingEvidence');

    expect(adjudicator).toContain('For vocabulary_recall only');
    expect(adjudicator).toContain('wordingEvidence');
    expect(adjudicator).not.toContain('For writing items');
  });

  it('isolates teaching, writing, speaking, and vocabulary guidance to their own kinds', () => {
    const teaching = renderGenericReviewPrompt('teaching', 'critic');
    expect(teaching).toContain('For teaching units');
    expect(teaching).not.toContain('For writing items');
    expect(teaching).not.toContain('For speaking items');

    const writing = renderGenericReviewPrompt('writing', 'adjudicator');
    expect(writing).toContain('For writing items');
    expect(writing).toContain('Writing modelAnswer and correctionDelta');
    expect(writing).not.toContain('For speaking items');
    expect(writing).not.toContain('For teaching units');

    const speaking = renderGenericReviewPrompt('speaking', 'critic');
    expect(speaking).toContain('For speaking items');
    expect(speaking).not.toContain('For writing items');
    expect(speaking).not.toContain('For grammar exercise items');

    const vocabulary = renderGenericReviewPrompt('vocabulary', 'adjudicator');
    expect(vocabulary).toContain('For vocabulary items, verify the lemma');
    expect(vocabulary).not.toContain('For speaking items');
    expect(vocabulary).not.toContain('For writing items');
  });

  it('materially shrinks rendered prompt size compared to the unsplit prompt', () => {
    const grammarCritic = renderGenericReviewPrompt('explanations', 'critic');
    const teachingCritic = renderGenericReviewPrompt('teaching', 'critic');
    const speakingCritic = renderGenericReviewPrompt('speaking', 'critic');

    expect(Buffer.byteLength(grammarCritic, 'utf8')).toBeLessThan(12_000);
    expect(Buffer.byteLength(teachingCritic, 'utf8')).toBeLessThan(10_500);
    expect(Buffer.byteLength(speakingCritic, 'utf8')).toBeLessThan(9_000);
  });
});
