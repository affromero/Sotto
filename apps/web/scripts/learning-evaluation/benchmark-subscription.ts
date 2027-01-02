import {
  CliBridgeError,
  LocalCliExecutor,
  type CliExecStreamEvent,
  type CliStatusResponse,
  type CliUsageResponse,
} from 'thesidedoor-core/runtime/cli-bridge';
import { formatAgentModelId, parseAgentModelId } from '@/lib/agent-models/id';
import { mapBridgeUsageToAgentProvider, toBridgeEffort } from '@/lib/agents/cli-bridge';
import { subscriptionReserveStop } from '@/lib/classes/preparation/subscription-reserve';
import { reportsAgentSubscriptionLimit } from '@/lib/providers/agents/subscription-limit';
import { BenchmarkError, type Runner, type Reply } from './benchmark-exchange';

type Client = Pick<LocalCliExecutor, 'status' | 'models' | 'usage' | 'exec'>;
type Done = Extract<CliExecStreamEvent, { type: 'done' }>;
const reserve = 30;
const deadline = (signal: AbortSignal, ms: number) =>
  AbortSignal.any([signal, AbortSignal.timeout(ms)]);

function subscriptionVersion(status: CliStatusResponse, expected: string) {
  if (
    status.provider !== expected ||
    status.readiness !== 'ready' ||
    status.authMode !== 'subscription' ||
    !status.version ||
    !/^[a-zA-Z0-9 .()+_-]{1,80}$/.test(status.version)
  )
    throw new BenchmarkError('A signed-in subscription and a known client version are required.');
  return status.version;
}

function localClient(provider: CliStatusResponse['provider']): Client {
  const external = [
    'OPENAI_API_KEY',
    'CODEX_API_KEY',
    'OPENAI_BASE_URL',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_BASE_URL',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'CLAUDE_CODE_USE_VERTEX',
    'CLAUDE_CODE_USE_BEDROCK',
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'SIDEDOOR_CLI_BRIDGE_URL',
    'SIDEDOOR_CLI_BRIDGE_SOCKET',
  ];
  if (external.some((name) => process.env[name]))
    throw new BenchmarkError('Run from a clean shell without API credentials or a remote bridge.');
  const names = [
    'HOME',
    'USER',
    'LOGNAME',
    'PATH',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'CODEX_HOME',
    'AGY_HOME',
    'ANTIGRAVITY_HOME',
  ];
  return new LocalCliExecutor({
    allowedProviders: [provider],
    allowWebSearch: false,
    env: Object.fromEntries(names.map((name) => [name, process.env[name]])),
  });
}

// Antigravity reports quota by family, with one short and one weekly
// allowance per group. Require the full pair before matching it to a model.
function antigravityLimits(limits: CliUsageResponse, model: string): CliUsageResponse {
  const gemini = 'Gemini Models';
  const shared = 'Claude and GPT models';
  const group = model.startsWith('gemini-') ? gemini : /^(claude|gpt)-/.test(model) ? shared : null;
  const selected = limits.windows.filter((window) => window.subscriptionModel === group);
  if (
    !group ||
    limits.windows.some(
      (window) =>
        window.subscriptionScope !== 'model' ||
        (window.subscriptionModel !== gemini && window.subscriptionModel !== shared)
    ) ||
    selected.length !== 2 ||
    ![5 * 3600, 7 * 86400].every((duration) =>
      selected.some((window) => window.limitWindowSeconds === duration)
    )
  )
    throw new BenchmarkError('Cannot verify both Antigravity usage windows for this model.');
  return {
    ...limits,
    windows: selected.map((window) => ({ ...window, subscriptionModel: model })),
  };
}

function failure(error: unknown, signal: AbortSignal): Reply {
  const code = error instanceof CliBridgeError ? error.code : undefined;
  if (signal.aborted || code === 'aborted') return { calls: 1, error: 'cancelled' };
  if (code === 'timeout' || (error instanceof Error && error.name === 'TimeoutError'))
    return { calls: 1, error: 'timeout' };
  if (code === 'output_limit') return { calls: 1, error: 'truncated' };
  if (code === 'unauthorized' || code === 'forbidden') return { calls: 1, error: 'access' };
  if (error instanceof Error && reportsAgentSubscriptionLimit(error.message))
    return { calls: 1, error: 'quota' };
  return { calls: 1, error: 'client' };
}

function decoded(event: Done, model: string, provider: string): Reply {
  if (!event.ok || event.model !== model || event.exitCode !== 0 || !event.finalText)
    return { calls: 1, error: 'client' };
  if (event.finalText.length > 65536) return { calls: 1, error: 'truncated' };
  const reply = { calls: 1 as const, output: event.finalText };
  const u = event.usage;
  if (u?.inputTokens == null || u.outputTokens == null) return reply;
  // This client can report cache reads separately from input. The bridge does
  // not retain that distinction or the lifetime of cache writes.
  if ((provider === 'agy' && u.cachedInputTokens !== 0) || u.cacheWriteTokens) return reply;
  return {
    ...reply,
    usage: {
      input: u.inputTokens,
      output: u.outputTokens,
      ...(u.cachedInputTokens != null ? { cached: u.cachedInputTokens } : {}),
      ...(u.reasoningTokens != null ? { reasoning: u.reasoningTokens } : {}),
    },
  };
}

export async function subscription(
  selection: string,
  signal: AbortSignal,
  makeClient = localClient
): Promise<Runner> {
  const parsed = parseAgentModelId(selection);
  if (
    !parsed?.model ||
    formatAgentModelId(parsed.provider, parsed.model, parsed.effort) !== selection ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(parsed.model)
  )
    throw new BenchmarkError('Name the exact subscription provider, model and effort.');
  const { provider, model } = parsed;
  const effort = toBridgeEffort(parsed.effort ?? undefined);
  const client = makeClient(provider);
  const version = subscriptionVersion(
    await client.status(provider, deadline(signal, 20000)),
    provider
  );
  const catalog = await client.models(provider, deadline(signal, 30000));
  const offer = catalog.models.find((item) => item.id === model);
  if (
    catalog.error ||
    catalog.provider !== provider ||
    catalog.version !== version ||
    !offer ||
    (provider !== 'agy' && (!effort || !offer.effortOptions.includes(effort)))
  )
    throw new BenchmarkError('The requested model and effort are unavailable in this client.');
  let binding: string | null = null;
  return {
    system: {
      model: provider + ':' + model,
      mode: 'subscription',
      effort: effort ?? offer.defaultEffort ?? 'default',
      client: 'Sotto local ' + provider + ' ' + version,
      settings: 'Sotto CLI bridge v1, one request, 90 seconds, no web search, 30% reserve',
    },
    async admit(signal) {
      const control = deadline(signal, 30000);
      if (subscriptionVersion(await client.status(provider, control), provider) !== version)
        throw new BenchmarkError('The client changed during the run.');
      const limits = await client.usage(provider, 'tutor-evaluation', control);
      if (
        limits.error ||
        limits.status !== 'ready' ||
        limits.windows.some(
          (window) =>
            !Number.isFinite(window.usedPercent) ||
            window.usedPercent < 0 ||
            window.usedPercent > 100
        )
      )
        throw new BenchmarkError(
          'Cannot read subscription usage. Check the local CLI and run --check again.'
        );
      if (
        limits.provider !== provider ||
        limits.authMode !== 'subscription' ||
        !limits.accountBinding?.trim() ||
        (binding !== null && limits.accountBinding !== binding)
      )
        throw new BenchmarkError('Cannot verify the same subscription.');
      binding = limits.accountBinding;
      const reading = provider === 'agy' ? antigravityLimits(limits, model) : limits;
      const usage = mapBridgeUsageToAgentProvider(reading, {
        label: provider,
        shortLabel: provider,
      });
      const stop = subscriptionReserveStop(
        { ...usage, refreshedAt: limits.refreshedAt },
        selection,
        reserve
      );
      if (stop)
        throw new BenchmarkError(
          stop.reason === 'reserve'
            ? 'Stopped at the 30% subscription reserve.'
            : 'A fresh usage reading is required.'
        );
    },
    async answer(prompt, signal) {
      try {
        const events = client.exec(
          {
            provider,
            model,
            effort,
            prompt,
            streaming: false,
            useWebSearch: false,
            timeoutMs: 90000,
            maxOutputBytes: 65536,
          },
          deadline(signal, 90000)
        );
        let result: Reply | undefined;
        for await (const event of events) {
          if (event.type === 'failure' || result) return { calls: 1, error: 'client' };
          if (event.type === 'done') result = decoded(event, model, provider);
        }
        return result ?? { calls: 1, error: 'client' };
      } catch (error) {
        return failure(error, signal);
      }
    },
  };
}
