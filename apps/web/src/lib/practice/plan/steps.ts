import type { LearningSkill } from '@sotto/shared';

export type PlanKind = LearningSkill | 'VOCAB';
export interface PracticeCounts {
  counts: Record<PlanKind, number>;
  communicative: number;
}

const areas: Record<'input' | 'output' | 'focus', readonly PlanKind[]> = {
  input: ['READING', 'LISTENING'],
  output: ['WRITING'],
  focus: ['GRAMMAR', 'VOCAB', 'SPEAKING'],
};

export function practiceBalance({ counts, communicative }: PracticeCounts) {
  return {
    input: counts.READING + counts.LISTENING,
    output: counts.WRITING + communicative,
    focus: counts.GRAMMAR + counts.VOCAB + counts.SPEAKING - communicative,
  };
}

export interface PracticePlan extends ReturnType<typeof practiceBalance> {
  days: number;
  steps: { kind: PlanKind; due: number }[];
  passage: string | null;
  targetLang: string;
}

/** Preserve reviews first. Then vary the purpose, breaking ties by the least used skill. */
export function planSteps(
  history: PracticeCounts,
  due: Partial<Record<PlanKind, number>>,
  available: readonly PlanKind[]
): PracticePlan['steps'] {
  const balance = practiceBalance(history);
  const groups = (['input', 'output', 'focus'] as const).map((area) => ({
    total: balance[area],
    choices: areas[area].filter((kind) => available.includes(kind)),
  }));
  const reviews = groups
    .flatMap((group) => group.choices)
    .map((kind) => ({ kind, due: due[kind] ?? 0 }))
    .filter((step) => step.due > 0)
    .sort((a, b) => b.due - a.due);

  const steps = reviews.slice(0, 3);
  for (const group of groups.sort((a, b) => a.total - b.total)) {
    if (steps.length === 3) break;
    if (steps.some((step) => group.choices.includes(step.kind))) continue;
    const [kind] = group.choices.sort((a, b) => history.counts[a] - history.counts[b]);
    if (kind) steps.push({ kind, due: 0 });
  }
  return steps;
}
