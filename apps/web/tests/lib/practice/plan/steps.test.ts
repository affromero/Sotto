import { describe, expect, it } from 'vitest';
import { planSteps } from '@/lib/practice/plan/steps';

const empty = { READING: 0, LISTENING: 0, WRITING: 0, SPEAKING: 0, GRAMMAR: 0, VOCAB: 0 };
const history = { counts: empty, communicative: 0 };

describe('short practice plans', () => {
  it('offers one accessible task per area on a fresh course without audio or words', () => {
    expect(planSteps(history, {}, ['READING', 'WRITING', 'GRAMMAR'])).toEqual([
      { kind: 'READING', due: 0 },
      { kind: 'WRITING', due: 0 },
      { kind: 'GRAMMAR', due: 0 },
    ]);
  });
  it('keeps due work first even when it is already the most practiced area', () => {
    const due = { VOCAB: 4, GRAMMAR: 3, SPEAKING: 6, FULL: 13 };
    expect(
      planSteps({ ...history, counts: { ...empty, VOCAB: 18 } }, due, [
        'GRAMMAR',
        'READING',
        'WRITING',
        'VOCAB',
      ])
    ).toEqual([
      { kind: 'VOCAB', due: 4 },
      { kind: 'GRAMMAR', due: 3 },
      { kind: 'READING', due: 0 },
    ]);
  });
  it('distinguishes communicating from pronunciation work and varies the skill within an area', () => {
    const counts = { ...empty, READING: 1, SPEAKING: 4 };
    const available = ['LISTENING', 'READING', 'WRITING', 'SPEAKING', 'GRAMMAR'] as const;
    expect(planSteps({ counts, communicative: 0 }, {}, available).map((step) => step.kind)).toEqual(
      ['WRITING', 'LISTENING', 'GRAMMAR']
    );
    expect(planSteps({ counts, communicative: 4 }, {}, available).map((step) => step.kind)).toEqual(
      ['GRAMMAR', 'LISTENING', 'WRITING']
    );
  });
});
