import { type AtomicStateBackend, OptimisticStateStore } from 'thesidedoor-core/storage/optimistic';
import { z } from 'zod';

// A bad provider clock or an implausible delay must not disable speech indefinitely.
const MAX_DELAY_MS = 24 * 60 * 60 * 1000;
const windowSchema = z.object({ retryAt: z.int().nonnegative() }).strict();

/** Interpret the delay at header receipt, even if consuming the body takes time. */
export function speechRetryDeadline(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const value = header.trim();
  if (/^\d+$/.test(value)) {
    const delay = Math.min(Number(value) * 1000, MAX_DELAY_MS);
    return delay > 0 ? now + delay : null;
  }
  const date = new Date(value);
  if (date.toUTCString() !== value || !Number.isFinite(date.getTime())) return null;
  return date.getTime() > now ? Math.min(date.getTime(), now + MAX_DELAY_MS) : null;
}

export class SpeechRetryError extends Error {
  readonly code = 'SPEECH_RATE_LIMITED';
  readonly retryAfter: number;

  constructor(retryAt: number, options?: ErrorOptions) {
    const seconds = Math.max(1, Math.ceil((retryAt - Date.now()) / 1000));
    super(
      `Speech rate limit reached. Try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`,
      options
    );
    this.name = 'SpeechRetryError';
    this.retryAfter = seconds;
  }
}

/** Keep one deadline per captured billing account across workers and model choices. */
export function speechRetryWindow(backend: AtomicStateBackend) {
  const store = new OptimisticStateStore({
    backend,
    parse: (value) => windowSchema.parse(value),
    initial: () => ({ retryAt: 0 }),
  });
  return {
    async assertAvailable() {
      const { retryAt } = await store.read();
      if (retryAt > Date.now()) throw new SpeechRetryError(retryAt);
    },
    async extend(deadline: number) {
      if (deadline <= Date.now()) return null;
      return store.transact((state) => {
        state.retryAt = Math.max(state.retryAt, deadline);
        return state.retryAt;
      });
    },
  };
}
