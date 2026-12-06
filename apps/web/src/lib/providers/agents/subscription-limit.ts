export class AgentSubscriptionLimitError extends Error {
  readonly reason: 'exhausted' | 'reserve' | 'unavailable';
  readonly resetAt: string | null;

  constructor(
    message: string,
    options?: ErrorOptions & {
      reason?: 'reserve' | 'unavailable';
      resetAt?: string | null;
    }
  ) {
    super(message, options);
    this.name = 'AgentSubscriptionLimitError';
    this.reason = options?.reason ?? 'exhausted';
    this.resetAt = options?.resetAt ?? null;
  }
}

/** Match explicit exhaustion messages from a failed CLI turn. A 429 alone is ambiguous. */
export function reportsAgentSubscriptionLimit(diagnostic: string): boolean {
  return /\b(?:usage_limit_reached|usage limit (?:reached|exceeded)|quota exhausted|you(?:['’]ve| have) (?:hit|reached) your (?:usage )?limit|you(?:['’]re| are) out of (?:extra )?usage)\b/i.test(
    diagnostic
  );
}

export function findAgentSubscriptionLimit(
  error: unknown
): AgentSubscriptionLimitError | undefined {
  const seen = new Set<Error>();
  const pending = [error];
  while (pending.length) {
    const current = pending.pop();
    if (!(current instanceof Error) || seen.has(current)) continue;
    if (current instanceof AgentSubscriptionLimitError) return current;
    seen.add(current);
    pending.push(Object.getOwnPropertyDescriptor(current, 'cause')?.value);
    if (current instanceof AggregateError) {
      const errors: unknown = Object.getOwnPropertyDescriptor(current, 'errors')?.value;
      if (Array.isArray(errors)) for (const cause of errors) pending.push(cause);
    }
  }
  return undefined;
}

export function isAgentSubscriptionLimit(error: unknown): boolean {
  return findAgentSubscriptionLimit(error) !== undefined;
}
