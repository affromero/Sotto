import { afterEach, describe, expect, it, vi } from 'vitest';
import { speechRetryDeadline, SpeechRetryError } from '@/lib/providers/speech/retry-window';

describe('speech Retry-After', () => {
  const now = Date.UTC(2026, 0, 1);
  afterEach(() => vi.useRealTimers());

  it.each([
    null,
    '',
    '0',
    '-1',
    '1.5',
    '1e3',
    '1 minute',
    'Invalid Date',
    'Thu, 01 Jan 2026 00:00:00 GMT',
    'Wed, 31 Dec 2025 23:59:59 GMT',
    '2026-01-02',
  ])('ignores expired or invalid delays (%s)', (value) => {
    expect(speechRetryDeadline(value, now)).toBeNull();
  });

  it('accepts seconds and HTTP dates and bounds both at one day', () => {
    expect(speechRetryDeadline(' 0012 ', now)).toBe(now + 12_000);
    expect(speechRetryDeadline('Thu, 01 Jan 2026 00:00:07 GMT', now)).toBe(now + 7_000);
    expect(speechRetryDeadline('9'.repeat(500), now)).toBe(now + 86_400_000);
    expect(speechRetryDeadline('Sat, 03 Jan 2026 00:00:00 GMT', now)).toBe(now + 86_400_000);
  });

  it('rounds up the remaining wait for clients', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    expect(new SpeechRetryError(now + 1).retryAfter).toBe(1);
    expect(new SpeechRetryError(now + 1001).retryAfter).toBe(2);
  });
});
