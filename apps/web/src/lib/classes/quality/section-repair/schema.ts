export const QUESTIONS_PER_SECTION = 5;

const CLASS_SECTION_QUIZ_JSON_SCHEMA = {
  name: 'class_section_questions',
  schema: {
    type: 'object',
    properties: {
      passage: { type: 'string' },
      questions: {
        type: 'array',
        minItems: 1,
        maxItems: QUESTIONS_PER_SECTION,
        items: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            options: {
              type: 'array',
              minItems: 4,
              maxItems: 4,
              items: { type: 'string' },
            },
            correctIndex: { type: 'integer', minimum: 0, maximum: 3 },
            explanation: { type: 'string' },
            passageRef: { type: 'string' },
          },
          required: ['question', 'options', 'correctIndex', 'explanation', 'passageRef'],
          additionalProperties: false,
        },
      },
    },
    required: ['passage', 'questions'],
    additionalProperties: false,
  },
} as const;

export function sectionQuizSchema(
  requireTaskContext: boolean,
  vocabularyTargets: readonly number[],
  sectionRepairIndices: readonly number[] = []
) {
  if (!requireTaskContext && !vocabularyTargets.length && !sectionRepairIndices.length)
    return CLASS_SECTION_QUIZ_JSON_SCHEMA;
  const question = CLASS_SECTION_QUIZ_JSON_SCHEMA.schema.properties.questions.items;
  const properties: Record<string, unknown> = { ...question.properties };
  const required: string[] = [...question.required];
  if (requireTaskContext) {
    properties.taskContext = { type: 'string', minLength: 1, maxLength: 400, pattern: '^[^_]+$' };
    required.push('taskContext');
  }
  if (vocabularyTargets.length) {
    delete properties.options;
    required.splice(required.indexOf('options'), 1);
    properties.targetIndex = { type: 'integer', enum: [...vocabularyTargets] };
    properties.distractors = {
      type: 'array',
      minItems: 3,
      maxItems: 3,
      items: { type: 'string' },
    };
    required.push('targetIndex', 'distractors');
  } else if (sectionRepairIndices.length) {
    properties.questionIndex = { type: 'integer', enum: [...sectionRepairIndices] };
    required.push('questionIndex');
  }
  const exactCount = vocabularyTargets.length || sectionRepairIndices.length;
  return {
    ...CLASS_SECTION_QUIZ_JSON_SCHEMA,
    schema: {
      ...CLASS_SECTION_QUIZ_JSON_SCHEMA.schema,
      properties: {
        ...CLASS_SECTION_QUIZ_JSON_SCHEMA.schema.properties,
        questions: {
          ...CLASS_SECTION_QUIZ_JSON_SCHEMA.schema.properties.questions,
          ...(exactCount ? { minItems: exactCount, maxItems: exactCount } : {}),
          items: {
            ...question,
            properties,
            required,
          },
        },
      },
    },
  };
}

export function buildSectionRepairJsonPrompt(
  content: string,
  previousError: string,
  count: number,
  vocabulary: boolean,
  sectionRepairIndices: readonly number[] = [],
  preserveReadingPassage = false
): string {
  return [
    'Repair the malformed response below into ONLY valid JSON matching the class_section_questions schema.',
    `Parser error: ${previousError}`,
    '',
    'Rules:',
    '- Preserve the educational meaning where possible.',
    preserveReadingPassage
      ? '- Return an empty top-level `passage` string; the approved reading passage is preserved by the application.'
      : '- Return one top-level `passage` string. Use an empty string for grammar.',
    `- Return exactly ${count} ${count === 1 ? 'question' : 'questions'}.`,
    vocabulary
      ? '- Each question must select one targetIndex, include exactly 3 distractors and a correctIndex from 0 to 3, without an options field.'
      : sectionRepairIndices.length
        ? `- Each question must select one questionIndex from ${JSON.stringify(sectionRepairIndices)} exactly once, with 4 options and a 0-based correctIndex.`
        : '- Each question must have exactly 4 options and a 0-based correctIndex.',
    '- Include passageRef as a short anchor to the reading passage, or an empty string for grammar.',
    '- No markdown fences, prose, comments, or trailing commas.',
    '',
    'Malformed response:',
    content,
  ].join('\n');
}
