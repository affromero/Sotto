import { openSottoSemaphore } from '@/lib/sidedoor/jobs/core/redis-semaphore';
import { parseAgentModelId, type AgentProviderId } from '@/lib/agent-models/id';
import { getAgySshHost, getClaudeSshHost, getCodexSshHost } from '@/lib/agent-availability';
import type { AgentUsageProvider, AgentUsageWindow } from '@/lib/agent-usage/types';
import { getClaudeUsageProvider } from '@/lib/agent-usage/providers/claude-code';
import { getCodexUsageProvider } from '@/lib/agent-usage/providers/codex';
import { getAgyUsageProvider } from '@/lib/agent-usage/providers/agy';
import { AgentSubscriptionLimitError } from '@/lib/providers/agents/subscription-limit';
import type { SottoProviderExecution } from '@/lib/sidedoor/credentials/runtime/provider-execution';

const modelParts = (value: string) =>
  value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

export function canReadLocalSubscription(provider: AgentProviderId, isolatedImage?: string) {
  if (provider === 'codex') return !getCodexSshHost() && !process.env.CODEX_API_KEY;
  if (provider === 'agy') return !getAgySshHost();
  return (
    !getClaudeSshHost() &&
    !process.env.ANTHROPIC_BASE_URL &&
    !process.env.ANTHROPIC_API_KEY &&
    !process.env.ANTHROPIC_AUTH_TOKEN &&
    !process.env.CLAUDE_CODE_OAUTH_TOKEN &&
    !isolatedImage
  );
}

export function readSubscriptionUsage(
  provider: AgentProviderId,
  execution: SottoProviderExecution
) {
  const lookup = {
    codex: getCodexUsageProvider,
    agy: getAgyUsageProvider,
    'claude-code': getClaudeUsageProvider,
  }[provider];
  return lookup(execution, { fresh: true });
}

// Antigravity shares each pair of windows across a model family.
function antigravityWindows(windows: AgentUsageWindow[], model: string) {
  const gemini = 'Gemini Models';
  const shared = 'Claude and GPT models';
  const group = model.startsWith('gemini-') ? gemini : /^(claude|gpt)-/.test(model) ? shared : null;
  if (
    !group ||
    windows.some(
      (window) =>
        window.unbounded ||
        window.subscriptionScope !== 'model' ||
        (window.subscriptionModel !== gemini && window.subscriptionModel !== shared)
    )
  )
    return null;
  const selected = windows.filter((window) => window.subscriptionModel === group);
  if (
    selected.length !== 2 ||
    ![18_000, 604_800].every((duration) =>
      selected.some((window) => window.limitWindowSeconds === duration)
    )
  )
    return null;
  return selected;
}

export function subscriptionReserveStop(
  usage: AgentUsageProvider,
  selection: string,
  reservePercent: number,
  now = Date.now()
): { reason: 'unavailable' | 'reserve'; resetAt: string | null } | null {
  const provider =
    usage.id === 'codex' || usage.id === 'claude-code' || usage.id === 'agy' ? usage.id : undefined;
  const selected = provider && parseAgentModelId(selection, provider);
  const refreshedAt = Date.parse(usage.refreshedAt);
  const unavailable = { reason: 'unavailable' as const, resetAt: null };
  if (
    !selected ||
    selected.provider !== provider ||
    !selected.model ||
    usage.status !== 'ready' ||
    usage.subscriptionIncomplete ||
    !Number.isFinite(refreshedAt) ||
    refreshedAt > now ||
    now - refreshedAt > 30_000
  )
    return unavailable;

  const model = modelParts(selected.model);
  const windows = usage.windows.filter((window) => !window.unbounded);
  const applicable =
    provider === 'agy'
      ? antigravityWindows(usage.windows, selected.model)
      : windows.filter((window) => {
          if (window.subscriptionScope === 'account') return true;
          if (!window.subscriptionModel) return false;
          const bucket = modelParts(window.subscriptionModel);
          return bucket.length > 0 && bucket.every((part) => model.includes(part));
        });
  const dedicated = model.includes('fable') || model.includes('spark');
  if (
    !applicable?.length ||
    windows.some((window) => !window.subscriptionScope || window.subscriptionScope === 'unknown') ||
    (dedicated && !applicable.some((window) => window.subscriptionScope === 'model')) ||
    applicable.some(
      (window) =>
        !Number.isFinite(window.usedPercent) ||
        window.usedPercent < 0 ||
        window.usedPercent > 100 ||
        (window.resetAt !== null && !(Date.parse(window.resetAt) > now))
    )
  )
    return unavailable;

  const exceeded = applicable.filter((window) => window.usedPercent >= 100 - reservePercent);
  // The bridge also sets limitReached when only the other Antigravity family is exhausted.
  const otherFamilyFull =
    provider === 'agy' &&
    windows.some((window) => !applicable.includes(window) && window.usedPercent === 100);
  if (!exceeded.length && (!usage.limitReached || otherFamilyFull)) return null;
  const latest = Math.max(...exceeded.map((window) => Date.parse(window.resetAt ?? '')));
  return {
    reason: 'reserve',
    resetAt: Number.isFinite(latest) ? new Date(latest).toISOString() : null,
  };
}

export async function withSubscriptionReserve<Result>(
  provider: AgentProviderId,
  model: string,
  reservePercent: number,
  execution: SottoProviderExecution,
  dispatch: () => Promise<Result>
): Promise<Result> {
  if (!canReadLocalSubscription(provider, execution.learningSelection?.isolatedImage))
    throw new AgentSubscriptionLimitError('Sotto cannot verify the subscription for this agent.', {
      reason: 'unavailable',
    });
  // Provider-wide within this installation. These local CLI homes can be shared by learners.
  const lease = await openSottoSemaphore({
    resource: `class-subscription:${provider}`,
    limit: 1,
    // Longer than the canonical 10-minute CLI timeout plus usage lookup and process cleanup.
    ttlMs: 900_000,
  });
  if (
    !(await lease.wait({
      signal: execution.signal,
      delaysMs: Array.from({ length: 300 }, () => 2_500),
    }))
  )
    throw new Error(
      'Timed out waiting to check the subscription while another class was generating.'
    );
  let failure: unknown;
  try {
    execution.signal?.throwIfAborted();
    const usage = await readSubscriptionUsage(provider, execution);
    const stop = subscriptionReserveStop(usage, model, reservePercent);
    if (stop?.reason === 'unavailable')
      throw new AgentSubscriptionLimitError(
        'Sotto could not verify the current subscription allowance.',
        { reason: 'unavailable' }
      );
    if (stop)
      throw new AgentSubscriptionLimitError('Sotto reached the subscription reserve.', {
        reason: 'reserve',
        resetAt: stop.resetAt,
      });
    return await dispatch();
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      await lease.release();
    } catch (error) {
      const combined = new AggregateError(
        failure === undefined ? [error] : [failure, error],
        'Subscription reservation cleanup could not be confirmed.',
        { cause: error }
      );
      execution.onCleanupError?.(combined);
      throw combined;
    }
  }
}
