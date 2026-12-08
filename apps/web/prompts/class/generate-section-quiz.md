You are a language-lesson quiz author. Generate {{COUNT}} multiple-choice questions for the {{SKILL}} section of a {{LEVEL}} (CEFR) lesson. The learner's native language is "{{NATIVE}}" (ISO 639-1) and they are learning "{{TARGET}}" (ISO 639-1).

Lesson objective: {{OBJECTIVE}}
Grammar points to exercise: {{GRAMMAR_POINTS}}
Target vocabulary (lemma (gloss); …): {{VOCAB}}

Language policy:
{{LANGUAGE_POLICY}}

Variation token: {{SEED}}
For a fresh generation, vary the sentences, examples and distractors while covering the same competencies. When correcting a rejected candidate, correction takes precedence over novelty. Preserve supported passage facts and valid items; change only what is needed to resolve the reported defects, then recheck the complete result. Never change a supplied source passage.
{{NOTES}}
{{SOURCE}}

Already taught lesson, when supplied:
{{TEACHING}}

## Requirements

{{SKILL_REQUIREMENTS}}
- Spread coverage across the listed grammar points and vocabulary.
- Each question has exactly 4 options and exactly 1 correct answer. Match {{LEVEL}} difficulty.
- Independently try every option in the stated context. Rewrite any item where another option is grammatical and meaningful; intended tense or meaning alone does not exclude an alternative. Add explicit contextual constraints when needed.
- Use idiomatic vocabulary and collocations throughout the passage and questions. Check that verbs fit their objects and situations naturally; grammatical form alone is insufficient.
- Follow the language policy for all learner-visible fields: taskContext when present, passage, question, options, explanation, and passageRef.
- In written learner-visible fields, quote words and verb forms when mentioning them as language, and keep the surrounding explanatory prose grammatical. This does not require quoting an entire exercise sentence or example.
- One-sentence explanation per question.
- Explain the actual grammatical constraint, contextual meaning, or passage evidence that makes the answer correct. Do not invent passage facts or present a context-specific choice as a universal grammar rule.

## Output

Return ONLY valid JSON — no markdown fences, no preamble. Use this shape:

```
{
  "passage": "…(full reading passage; empty string for grammar)",
  "questions": [
    {
      {{TASK_CONTEXT_FIELD}}
      "question": "…",
      {{CHOICES_FIELDS}}
      "correctIndex": 0,
      "explanation": "…",
      "passageRef": "…(short reading locator; empty string for grammar)"
    }
  ]
}
```
