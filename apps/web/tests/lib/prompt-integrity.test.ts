/**
 * Prompt Integrity Tests
 *
 * Structural tests that verify the prompt .md files and their TypeScript consumers
 * stay in sync. These read REAL files from disk — they catch:
 *   - Missing or orphaned .md files
 *   - Variable contract drift ({{VAR}} in .md without matching loadAndRender key)
 *   - Empty or malformed prompt files
 *   - Shared fragments containing expected safety/realism content
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import * as globModule from 'glob';
import { loadAndRender } from '@/lib/prompt-loader';
import { sectionReviewSchema } from '@/lib/classes/section-quality';

type GlobSync = (
  pattern: string,
  options?: { cwd?: string; ignore?: string | string[] }
) => string[];

const globSyncCandidate =
  (globModule as { sync?: GlobSync }).sync ??
  (globModule as unknown as { default?: { sync?: GlobSync } }).default?.sync;

if (!globSyncCandidate) {
  throw new Error('glob.sync is not available');
}

const globSync: GlobSync = globSyncCandidate;

const PROMPTS_DIR = join(__dirname, '../../prompts');

// ── Helper ────────────────────────────────────────────────────

/** Extract all {{VAR}} placeholder names from a template string. */
function extractPlaceholders(content: string): string[] {
  const matches = content.matchAll(/\{\{(\w+)\}\}/g);
  return [...new Set([...matches].map((m) => m[1]))].sort();
}

// ── All expected .md files ────────────────────────────────────

const EXPECTED_FILES = [
  'shared/content-safety.md',
  'shared/input-sanitization.md',
  'shared/voice-realism-full.md',
  'shared/voice-realism-learning.md',
  'shared/voice-realism-short.md',
  'shared/audience/kids.md',
  'shared/audience/teens.md',
  'shared/audience/family.md',
  'shared/audience/general.md',
  'shared/audience/mature.md',
  'shared/bias-guidance.md',
  'topic-assessor.md',
  'placement/placement-probe.md',
  'placement/deduce-from-notes.md',
  'class/generate-class-intro.md',
  'class/generate-class-teaching.md',
  'class/repair-class-intro.md',
  'class/review-class-intro.md',
  'class/intro-review/role-critic.md',
  'class/intro-review/role-adjudicator.md',
  'class/generate-listening-quiz.md',
  'class/generate-section-quiz.md',
  'class/section-quiz/skill-grammar.md',
  'class/section-quiz/skill-reading.md',
  'class/section-quiz/skill-vocabulary.md',
  'class/review-section-quiz.md',
  'class/review-teaching-content.md',
  'class/teaching-review/kind-teaching.md',
  'class/teaching-review/kind-grammar.md',
  'class/teaching-review/kind-vocabulary-recall.md',
  'class/teaching-review/kind-writing.md',
  'class/teaching-review/kind-speaking.md',
  'class/teaching-review/kind-vocabulary.md',
  'class/teaching-review/role-critic.md',
  'class/teaching-review/role-adjudicator.md',
  'class/teaching-review/role-adjudicator-vocabulary-recall.md',
  'class/review-teaching-novel-findings.md',
  'class/review-reading-teaching-content.md',
  'class/reading-review/role-critic.md',
  'class/reading-review/role-adjudicator.md',
  'class/review-listening-passage.md',
  'class/review-listening-teaching-content.md',
  'class/review-reading-vocabulary.md',
  'class/review-reading-vocabulary-counterfactual.md',
  'class/level-source.md',
  'import/import-metadata.md',
  'import/transcript-diarization.md',
  'verification/reference-validator.md',
  'verification/reference-verification-ai.md',
  'verification/script-verifier-base.md',
  'verification/script-verifier-previous-feedback.md',
  'verification/script-verifier-incremental.md',
  'verification/script-verifier-output-format.md',
  'interaction/qa-assistant.md',
  'interaction/incorporate-segment.md',
  'generation/script-generator.md',
  'generation/learning-script-generator.md',
  'generation/repair-learning-script.md',
  'generation/monologue-guidelines.md',
  'generation/dialogue-guidelines.md',
  'generation/eli5-section.md',
  'generation/script-from-outline.md',
  'generation/script-revision-factcheck.md',
  'generation/script-revision-user.md',
  'planning/creative-outline.md',
  'research/angle-discovery.md',
  'research/fact-extraction.md',
  'research/source-discovery.md',
  'audio/voice-assigner.md',
  'audio/tts-tag-converter.md',
  'demo/walkthrough.md',
  'speaking/pronunciation-rubric.md',
  'speaking/generate-speaking-prompts.md',
  'writing/generate-writing-prompts.md',
  'writing/generate-translation-prompts.md',
  'writing/grade-writing.md',
  'curriculum/generate-curriculum.md',
  'curriculum/generate-level-lessons.md',
  'live/extract-vocab.md',
  'live/extract-reading-vocab.md',
  'live/extract-source-vocab.md',
  'live/repair-source-vocab.md',
  'live/index-source-vocab.md',
  'live/extract-learning-targets.md',
  'exams/exam-feedback.md',
];

// ── Variable contracts: template → expected placeholder names ──
// Each entry documents which {{VAR}} placeholders a template MUST contain.
// If a .md file gains or loses a placeholder, these tests will catch it.

const VARIABLE_CONTRACTS: Record<string, string[]> = {
  'generation/learning-script-generator.md': [
    'AUDIENCE',
    'AUDIENCE_LEVEL',
    'BIAS_GUIDANCE',
    'CONTENT_SAFETY',
    'DEPTH',
    'DURATION_TARGET',
    'FOCUS_AREAS',
    'HOST_SPEAKER',
    'LANGUAGE_INSTRUCTION',
    'MAX_DIALOGUE_TURN_WORDS',
    'SPEAKER_COUNT',
    'SPEAKER_SECTION',
    'TONE',
    'VOCABULARY_INSTRUCTION',
    'VOICE_REALISM',
    'WORD_COUNT_IDEAL',
    'WORD_COUNT_MAX',
    'WORD_COUNT_MIN',
  ],
  'generation/repair-learning-script.md': [
    'AUDIENCE_LEVEL',
    'CONTENT_SAFETY',
    'LANGUAGE_INSTRUCTION',
    'MAX_DIALOGUE_TURN_WORDS',
  ],
  'class/review-teaching-novel-findings.md': [
    'EXAMPLE_MEANING_POLICY',
    'GRAMMAR_POINTS',
    'GRAMMAR_RULE_POLICY',
    'INTRO_FIELD_ROLE_POLICY',
    'KIND',
    'LANGUAGE_POLICY',
    'LEVEL',
    'OBJECTIVE',
    'OUTPUT_SCHEMA_INSTRUCTIONS',
    'TARGET',
    'TITLE',
  ],
  'class/review-class-intro.md': [
    'EXAMPLE_MEANING_POLICY',
    'GRAMMAR_POINTS',
    'GRAMMAR_RULE_POLICY',
    'INTRO_FIELD_ROLE_POLICY',
    'INTRO_REVIEW_ROLE',
    'LANGUAGE_POLICY',
    'LEVEL',
    'NATIVE',
    'OBJECTIVE',
    'OUTPUT_SCHEMA_INSTRUCTIONS',
    'ROLE_INSTRUCTIONS',
    'TARGET',
    'TITLE',
  ],
  'class/review-reading-vocabulary-counterfactual.md': [
    'LEVEL',
    'OUTPUT_SCHEMA_INSTRUCTIONS',
    'TARGET',
  ],
  'class/review-reading-vocabulary.md': [
    'LANGUAGE_POLICY',
    'LEVEL',
    'NATIVE',
    'OUTPUT_SCHEMA_INSTRUCTIONS',
    'TARGET',
  ],
  'class/review-teaching-content.md': [
    'KIND',
    'KIND_GUIDANCE',
    'LANGUAGE_POLICY',
    'LEVEL',
    'NATIVE',
    'OUTPUT_SCHEMA_INSTRUCTIONS',
    'ROLE_INSTRUCTIONS',
    'TARGET',
    'TEACHING_REVIEW_ROLE',
  ],
  'class/review-reading-teaching-content.md': [
    'LANGUAGE_POLICY',
    'LEVEL',
    'NATIVE',
    'OUTPUT_SCHEMA_INSTRUCTIONS',
    'ROLE_INSTRUCTIONS',
    'TARGET',
    'TEACHING_REVIEW_ROLE',
  ],
  'class/review-listening-passage.md': [
    'LANGUAGE_POLICY',
    'LEVEL',
    'OUTPUT_SCHEMA_INSTRUCTIONS',
    'TARGET',
  ],
  'class/review-listening-teaching-content.md': [
    'LANGUAGE_POLICY',
    'LEVEL',
    'NATIVE',
    'OUTPUT_SCHEMA_INSTRUCTIONS',
    'TARGET',
    'TEACHING_REVIEW_ROLE',
  ],
  'class/repair-class-intro.md': [
    'EXAMPLE_MEANING_POLICY',
    'GRAMMAR_POINTS',
    'GRAMMAR_RULE_POLICY',
    'INTRO_FIELD_ROLE_POLICY',
    'LANGUAGE_POLICY',
    'LEVEL',
    'NATIVE',
    'NOTES',
    'OBJECTIVE',
    'OUTPUT_SCHEMA_INSTRUCTIONS',
    'REPAIR_MODE_POLICY',
    'SOURCE',
    'TARGET',
    'TITLE',
    'VOCAB',
  ],
  'class/review-section-quiz.md': [
    'LANGUAGE_POLICY',
    'LEVEL',
    'NATIVE',
    'OUTPUT_SCHEMA_INSTRUCTIONS',
    'SKILL',
    'TARGET',
  ],
  'live/extract-vocab.md': ['LEVEL', 'MAX', 'NATIVE', 'TARGET'],
  'live/extract-reading-vocab.md': ['LEVEL', 'MAX', 'MAX_QUESTION_INDEX', 'NATIVE', 'TARGET'],
  'live/extract-source-vocab.md': ['LEVEL', 'MAX', 'NATIVE', 'TARGET'],
  'live/repair-source-vocab.md': ['LEVEL', 'MAX', 'NATIVE', 'TARGET'],
  'live/index-source-vocab.md': ['MAX', 'NATIVE', 'TARGET'],
  'live/extract-learning-targets.md': ['LEVEL', 'MAX_GRAMMAR', 'MAX_VOCAB', 'NATIVE', 'TARGET'],
  'exams/exam-feedback.md': ['EXAM_NAME', 'LEVEL', 'OVERALL', 'SECTIONS'],
  'generation/script-generator.md': [
    'AUDIENCE',
    'AUDIENCE_GUIDANCE',
    'AUDIENCE_LEVEL',
    'BIAS_GUIDANCE',
    'CONTENT_SAFETY',
    'DEPTH',
    'DURATION_TARGET',
    'ELI5_SECTION',
    'EXPERT_SPEAKER',
    'FOCUS_AREAS',
    'HOST_SPEAKER',
    'LANGUAGE_INSTRUCTION',
    'MIN_REFERENCE_COUNT',
    'MIN_SERIOUS_PERCENT',
    'SERIOUS_RATIO_NOTE',
    'SPEAKER_COUNT',
    'SPEAKER_SECTION',
    'TONE_GUIDANCE',
    'VOCABULARY_INSTRUCTION',
    'VOICE_DELIVERY_GUIDELINES',
    'VOICE_REALISM',
    'WORD_COUNT_IDEAL',
    'WORD_COUNT_MAX',
    'WORD_COUNT_MIN',
  ].sort(),
  'generation/script-revision-factcheck.md': [
    'AUDIENCE',
    'AUDIENCE_GUIDANCE',
    'AUDIENCE_LEVEL',
    'BIAS_GUIDANCE',
    'CONTENT_SAFETY',
    'DEPTH',
    'DURATION_TARGET',
    'FOCUS_AREAS',
    'MIN_REFERENCE_COUNT',
    'MIN_SERIOUS_PERCENT',
    'SERIOUS_RATIO_NOTE',
    'SPEAKER_SECTION',
    'TONE_GUIDANCE',
    'VOICE_REALISM',
    'WEB_SEARCH_GUIDANCE',
    'WORD_COUNT_IDEAL',
    'WORD_COUNT_MAX',
    'WORD_COUNT_MIN',
  ].sort(),
  'generation/script-revision-user.md': [
    'AUDIENCE',
    'AUDIENCE_GUIDANCE',
    'AUDIENCE_LEVEL',
    'BIAS_GUIDANCE',
    'CONTENT_SAFETY',
    'DURATION_TARGET',
    'FOCUS_AREAS',
    'SPEAKER_SECTION',
    'TONE_GUIDANCE',
    'VOICE_REALISM',
    'WORD_COUNT_IDEAL',
    'WORD_COUNT_MAX',
    'WORD_COUNT_MIN',
  ].sort(),
  'shared/bias-guidance.md': ['SOURCE_BIAS', 'SOURCE_NAME'].sort(),
  'interaction/qa-assistant.md': ['LANGUAGE_LABEL'],
  'interaction/incorporate-segment.md': ['ACTIVE_SPEAKER', 'LANGUAGE_LABEL'],
  'verification/script-verifier-base.md': ['AUDIENCE_LEVEL', 'ATTEMPT_NUMBER'].sort(),
  'verification/script-verifier-previous-feedback.md': ['PREVIOUS_FEEDBACK'],
  'verification/script-verifier-incremental.md': [
    'CARRIED_CLAIMS',
    'CHANGED_LIST',
    'UNCHANGED_INDICES',
  ].sort(),
  'audio/voice-assigner.md': ['SPEAKERS', 'SPEAKER_COUNT', 'VOICE_CATALOG'].sort(),
  'speaking/pronunciation-rubric.md': [
    'ALIGNMENT_SUMMARY',
    'TARGET',
    'TARGET_PHRASE',
    'TIMING_EVIDENCE',
    'TRANSCRIPT',
  ].sort(),
  'speaking/generate-speaking-prompts.md': [
    'COUNT',
    'LANGUAGE_POLICY',
    'LEVEL',
    'NATIVE',
    'NOTES',
    'OBJECTIVE',
    'TARGET',
    'VOCAB',
  ].sort(),
  'audio/tts-tag-converter.md': ['PROVIDER_DOCS', 'PROVIDER_NAME', 'TURNS_JSON'].sort(),
  'demo/walkthrough.md': [
    'APP_SELECTORS',
    'DURATION_TARGET',
    'FEATURES',
    'INTERCEPTOR_CATALOG',
    'PRODUCT_CONTEXT',
    'VOICE_COMPARISON',
  ].sort(),
  'generation/script-from-outline.md': [
    'AUDIENCE_GUIDANCE',
    'BEATS_JSON',
    'CONTENT_SAFETY',
    'DRIVING_QUESTION',
    'DURATION_MINUTES',
    'EVIDENCE_JSON',
    'LISTENER_PROMISE',
    'SOURCES_JSON',
    'SPEAKERS_JSON',
    'THESIS',
    'TONE',
    'TOPIC',
    'VOICE_REALISM',
    'WORD_COUNT_MAX',
    'WORD_COUNT_MIN',
  ].sort(),
  'planning/creative-outline.md': [
    'AUDIENCE_LEVEL',
    'DURATION_MINUTES',
    'EVIDENCE_COUNT',
    'EVIDENCE_JSON',
    'FRAMEWORK',
    'FRAMEWORK_INSTRUCTIONS',
    'RECOMMENDED_ANGLE',
    'SOURCE_COUNT',
    'SPEAKERS_JSON',
    'TONE',
    'TOPIC',
    'WORD_COUNT',
  ].sort(),
  'research/angle-discovery.md': ['EVIDENCE_JSON', 'TOPIC', 'TOPIC_SUMMARY'].sort(),
  'research/fact-extraction.md': ['SOURCES_JSON', 'TOPIC'].sort(),
  'research/source-discovery.md': [
    'DEPTH',
    'DEPTH_DESCRIPTION',
    'MIN_SERIOUS_COUNT',
    'SOURCE_CONTENT',
    'SOURCE_COUNT',
    'TOPIC',
  ].sort(),
  'placement/placement-probe.md': [
    'COUNT',
    'LEVELS',
    'NATIVE',
    'NOTES',
    'PER_BAND',
    'SKILLS',
    'TARGET',
  ].sort(),
  'placement/deduce-from-notes.md': ['CONTENT', 'NATIVE', 'TARGET'].sort(),
  'class/generate-listening-quiz.md': [
    'COUNT',
    'LANGUAGE_POLICY',
    'LESSON_CONTEXT',
    'LEVEL',
    'NATIVE',
    'NOTES',
    'TARGET',
    'TRANSCRIPT',
  ].sort(),
  'class/generate-section-quiz.md': [
    'CHOICES_FIELDS',
    'COUNT',
    'GRAMMAR_POINTS',
    'LANGUAGE_POLICY',
    'LEVEL',
    'NATIVE',
    'NOTES',
    'OBJECTIVE',
    'SEED',
    'SKILL',
    'SKILL_REQUIREMENTS',
    'SOURCE',
    'TARGET',
    'TASK_CONTEXT_FIELD',
    'TEACHING',
    'VOCAB',
  ].sort(),
  'class/generate-class-teaching.md': [
    'GRAMMAR_POINTS',
    'LANGUAGE_POLICY',
    'LEVEL',
    'NOTES',
    'OBJECTIVE',
    'READING_BUDGET',
    'SOURCE',
    'TARGET',
    'TEACHING_SCHEMA',
    'TITLE',
    'VOCABULARY',
  ],
  'class/generate-class-intro.md': [
    'INTRO_EXAMPLE',
    'INTRO_FIELD_ROLE_POLICY',
    'EXAMPLE_MEANING_POLICY',
    'GRAMMAR_POINTS',
    'GRAMMAR_RULE_POLICY',
    'LANGUAGE_POLICY',
    'LEVEL',
    'NATIVE',
    'NOTES',
    'OBJECTIVE',
    'OUTPUT_SCHEMA_INSTRUCTIONS',
    'SOURCE',
    'TARGET',
    'TITLE',
    'VOCAB',
  ].sort(),
  'class/level-source.md': ['LEVEL', 'NATIVE', 'SOURCE', 'TARGET', 'TITLE'].sort(),
  'writing/generate-writing-prompts.md': [
    'COUNT',
    'LANGUAGE_POLICY',
    'LEVEL',
    'NATIVE',
    'NOTES',
    'OBJECTIVE',
    'TARGET',
    'VOCAB',
  ].sort(),
  'writing/grade-writing.md': ['ASSESSMENT_CRITERIA', 'LEVEL', 'NATIVE', 'TARGET'].sort(),
  'writing/generate-translation-prompts.md': [
    'COUNT',
    'LANGUAGE_POLICY',
    'LEVEL',
    'NATIVE',
    'NOTES',
    'OBJECTIVE',
    'TARGET',
    'TEACHING',
    'VOCAB',
  ],
  'curriculum/generate-curriculum.md': ['NATIVE', 'TARGET'].sort(),
  'curriculum/generate-level-lessons.md': ['LEVEL', 'NATIVE', 'TARGET'].sort(),
};

// Templates that are static (no placeholders)
const STATIC_TEMPLATES = EXPECTED_FILES.filter((f) => !VARIABLE_CONTRACTS[f]);

// ── Tests ─────────────────────────────────────────────────────

describe('prompt file existence', () => {
  it.each(EXPECTED_FILES)('%s exists and is non-empty', (file: string) => {
    const fullPath = join(PROMPTS_DIR, file);
    expect(existsSync(fullPath)).toBe(true);
    const content = readFileSync(fullPath, 'utf-8');
    expect(content.trim().length).toBeGreaterThan(0);
  });

  it('no orphaned .md files outside expected set', () => {
    const actual = new Set(globSync('**/*.md', { cwd: PROMPTS_DIR }));
    const expected = new Set(EXPECTED_FILES);
    const orphaned = [...actual].filter((f) => !expected.has(f));
    expect(orphaned).toEqual([]);
  });
});

describe('listening quiz evidence contract', () => {
  it('requires explicit support for causal and temporal claims', () => {
    const prompt = readFileSync(join(PROMPTS_DIR, 'class/generate-listening-quiz.md'), 'utf-8');
    expect(prompt).toContain(
      'Two events occurring near each other do not establish that one caused the other.'
    );
    expect(prompt).toContain("Preserve the transcript's sequence and certainty.");
  });
});

describe('variable contracts', () => {
  for (const [file, expectedVars] of Object.entries(VARIABLE_CONTRACTS)) {
    it(`${file} contains exactly the expected {{VAR}} placeholders`, () => {
      const content = readFileSync(join(PROMPTS_DIR, file), 'utf-8');
      const actualVars = extractPlaceholders(content);
      expect(actualVars).toEqual(expectedVars);
    });
  }
});

describe('static templates have no placeholders', () => {
  it.each(STATIC_TEMPLATES)('%s contains no {{VAR}} placeholders', (file) => {
    const content = readFileSync(join(PROMPTS_DIR, file), 'utf-8');
    const vars = extractPlaceholders(content);
    expect(vars).toEqual([]);
  });
});

describe('shared fragment content', () => {
  it('content-safety.md contains safety instructions', () => {
    const content = readFileSync(join(PROMPTS_DIR, 'shared/content-safety.md'), 'utf-8');
    expect(content).toContain('Content Safety');
    expect(content).toContain('must refuse');
  });

  it('input-sanitization.md contains injection defense', () => {
    const content = readFileSync(join(PROMPTS_DIR, 'shared/input-sanitization.md'), 'utf-8');
    expect(content).toContain('Input Handling');
    expect(content).toContain('override attempts');
  });

  it('voice-realism-full.md contains speech guidance', () => {
    const content = readFileSync(join(PROMPTS_DIR, 'shared/voice-realism-full.md'), 'utf-8');
    expect(content).toContain('disfluenc');
    expect(content.length).toBeGreaterThan(500);
  });

  it('voice-realism-short.md is shorter than full version', () => {
    const full = readFileSync(join(PROMPTS_DIR, 'shared/voice-realism-full.md'), 'utf-8');
    const short = readFileSync(join(PROMPTS_DIR, 'shared/voice-realism-short.md'), 'utf-8');
    expect(short.length).toBeLessThan(full.length);
  });

  it('all 5 audience files exist and contain guidance', () => {
    for (const audience of ['kids', 'teens', 'family', 'general', 'mature']) {
      const content = readFileSync(join(PROMPTS_DIR, `shared/audience/${audience}.md`), 'utf-8');
      expect(content.trim().length).toBeGreaterThan(10);
    }
  });

  it('mature audience guidance sets boundaries', () => {
    const content = readFileSync(join(PROMPTS_DIR, 'shared/audience/mature.md'), 'utf-8');
    // Should allow frank discussion but draw safety lines
    expect(content.toLowerCase()).toMatch(/frank|adult|mature/);
  });
});

describe('generation templates', () => {
  it.each([
    ['class/generate-class-teaching.md', 'every hint', 'shared words'],
    ['class/section-quiz/skill-grammar.md', 'paired conjunctions', 'modal verb'],
    ['class/section-quiz/skill-reading.md', 'timeline', 'proposal'],
    ['writing/generate-translation-prompts.md', 'worked example', 'deadline'],
  ])('checks the lesson assumptions in %s', (file, instruction, example) => {
    const prompt = readFileSync(join(PROMPTS_DIR, file), 'utf-8');
    expect(prompt).toContain(instruction);
    expect(prompt).toContain(example);
  });

  it('teaches separable command forms before guided practice asks for them', () => {
    const prompt = readFileSync(join(PROMPTS_DIR, 'class/generate-class-teaching.md'), 'utf-8');
    expect(prompt).toContain('explain where its prefix goes in a different worked example first');
    expect(prompt).toContain('use a simpler command in the guided task');
  });

  it('requests one finalized reading vocabulary verdict', () => {
    const prompt = readFileSync(join(PROMPTS_DIR, 'class/review-reading-vocabulary.md'), 'utf-8');
    expect(prompt).toContain(
      'Verify that each metadata verdict agrees with its issues and feedback.'
    );
    expect(prompt).toContain('Return exactly one final JSON object');
  });

  it('keeps counterfactual reasoning inside the review JSON', () => {
    const prompt = readFileSync(
      join(PROMPTS_DIR, 'class/review-reading-vocabulary-counterfactual.md'),
      'utf-8'
    );
    expect(prompt).toContain("Put all reasoning in each decision's reasoning field");
    expect(prompt).toContain('aim for 150 characters, with 300 as the hard limit');
    expect(prompt).toContain('Return the JSON object directly, with no preface or Markdown fence.');
  });

  it('keeps translation hints optional and withholds the answer forms', () => {
    const prompt = readFileSync(
      join(PROMPTS_DIR, 'writing/generate-translation-prompts.md'),
      'utf-8'
    );
    expect(prompt).toContain(
      'Never tell the learner to begin with an answer phrase or supply its inflected or contracted form in the task or hint.'
    );
    expect(prompt).toContain(
      'If the only useful hint would reveal that form, set guidance to null.'
    );
    expect(prompt).toContain('Apply this check to replacements as well as first drafts.');
    expect(prompt).toContain('only if the reviewed lesson teaches the ending needed');
    expect(prompt).toContain('simplify the native-language sentence');
  });

  it('renders required bounded passage evidence beside the listening review task', () => {
    const prompt = loadAndRender('class/review-section-quiz.md', {
      LEVEL: 'A2',
      TARGET: 'de',
      NATIVE: 'en',
      SKILL: 'LISTENING',
      LANGUAGE_POLICY: 'Use the target language for learner-visible content.',
      OUTPUT_SCHEMA_INSTRUCTIONS: `\`\`\`json\n${JSON.stringify(
        sectionReviewSchema([
          {
            question: 'Was hat sie gemacht?',
            options: ['Gelesen', 'Geschlafen', 'Gekocht', 'Gesungen'],
            correctIndex: 0,
            explanation: 'Sie hat gelesen.',
            passageText: 'Sie hat gelesen.',
          },
        ]).schema
      )}\n\`\`\``,
    });
    const schema = JSON.parse(/```json\s*([\s\S]*?)\s*```/.exec(prompt)![1]);
    expect(schema.required).toContain('passageFindings');
    expect(schema.properties.passageFindings.maxItems).toBe(3);
    expect(schema.properties.passageFindings.items.properties.sourcePartIndex.const).toBe(0);
    expect(schema.properties.passageFindings.items.properties.reason.maxLength).toBe(300);
    expect(schema.properties).not.toHaveProperty('passageAcceptable');
    expect(schema.properties.passageFindings.items.properties).not.toHaveProperty('quote');
    expect(prompt).toContain('sourcePartIndex');
  });
  it('script-generator.md references JSON output format', () => {
    const content = readFileSync(join(PROMPTS_DIR, 'generation/script-generator.md'), 'utf-8');
    expect(content).toContain('"speaker"');
    expect(content).toContain('"text"');
    expect(content).toContain('JSON');
  });

  it('monologue and dialogue guidelines are mutually exclusive content', () => {
    const mono = readFileSync(join(PROMPTS_DIR, 'generation/monologue-guidelines.md'), 'utf-8');
    const dial = readFileSync(join(PROMPTS_DIR, 'generation/dialogue-guidelines.md'), 'utf-8');
    expect(mono.toLowerCase()).toContain('monologue');
    expect(dial.toLowerCase()).toContain('dialogue');
    // They shouldn't be identical
    expect(mono).not.toBe(dial);
  });

  it('eli5-section.md contains ELI5 specific instructions', () => {
    const content = readFileSync(join(PROMPTS_DIR, 'generation/eli5-section.md'), 'utf-8');
    expect(content.toLowerCase()).toMatch(/eli5|explain.*(like|simple)|five.year/i);
  });

  it('revision templates reference original script', () => {
    for (const file of [
      'generation/script-revision-factcheck.md',
      'generation/script-revision-user.md',
    ]) {
      const content = readFileSync(join(PROMPTS_DIR, file), 'utf-8');
      expect(content.toLowerCase()).toContain('revis');
    }
  });
});

describe('verification templates', () => {
  it.each([
    'class/review-section-quiz.md',
    'class/review-teaching-content.md',
    'class/review-listening-teaching-content.md',
    'shared/voice-realism-learning.md',
  ])('%s scopes grammar claims to the actual target-language clause and constituents', (file) => {
    const content = readFileSync(join(PROMPTS_DIR, file), 'utf-8');
    expect(content).toContain('declarative clauses');
    expect(content).toContain('polar (yes/no) questions');
    expect(content).toContain('content questions with a question phrase');
    expect(content).toContain('target language');
    expect(content).toContain('literal example');
    expect(content).toContain('syntactic constituents, including multiword phrases');
    expect(content).toContain('false explanation');
  });
  it('script-verifier parts concatenate into a coherent prompt', () => {
    const base = readFileSync(join(PROMPTS_DIR, 'verification/script-verifier-base.md'), 'utf-8');
    const output = readFileSync(
      join(PROMPTS_DIR, 'verification/script-verifier-output-format.md'),
      'utf-8'
    );
    // Base should set up the task
    expect(base.toLowerCase()).toContain('verif');
    // Output format should describe the JSON response structure
    expect(output).toContain('JSON');
  });

  it('incremental verifier references pre-verified turns', () => {
    const content = readFileSync(
      join(PROMPTS_DIR, 'verification/script-verifier-incremental.md'),
      'utf-8'
    );
    expect(content).toContain('Pre-verified');
    expect(content).toContain('{{UNCHANGED_INDICES}}');
  });
});
