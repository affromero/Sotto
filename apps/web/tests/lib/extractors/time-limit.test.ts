import { describe, expect, it } from 'vitest';
import { runWithin } from '@/lib/extractors/time-limit';

describe('time limit for reading a page', () => {
  it('returns the result of the code', () => {
    expect(runWithin(1000, () => ({ words: 3 }))).toEqual({ words: 3 });
  });

  it('passes on an error of the code', () => {
    const error = new TypeError('unexpected markup');

    expect(() =>
      runWithin(1000, () => {
        throw error;
      })
    ).toThrow(error);
  });

  it('stops code that never ends and keeps working afterwards', () => {
    const stopped = () =>
      runWithin(50, () => {
        for (;;);
      });

    expect(stopped).toThrow(new Error('Reading the page took longer than 0.05 seconds'));
    expect(runWithin(1000, () => 'next page')).toBe('next page');
  });
});
