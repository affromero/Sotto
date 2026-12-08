import { loadPrompt } from '../../../prompt-loader';

type SectionQuizSkill = 'grammar' | 'reading' | 'vocabulary';

export function sectionQuizRequirements(skill: SectionQuizSkill): string {
  return loadPrompt(`class/section-quiz/skill-${skill}.md`).trim();
}
