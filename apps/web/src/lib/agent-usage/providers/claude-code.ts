import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'os';
import path from 'path';
import { AccessError } from 'thesidedoor-core/access';
import { ProcessExecutionError, ProcessRunner } from 'thesidedoor-core/runtime/process';
import { captureLocalUsageAccount } from '../account';
import { logger } from '../../logger';
import { minimalAgentEnvironment } from '../../agent-invocation';
import { getClaudeSshHost } from '../../agent-availability';
import { installCurrentProviderCredentialSnapshot } from '../../agent-credentials';
import { getClaudeSharedCredentialsPath } from '../../agent-credentials/claude-shared';
import { deriveOwnedCredentialKey } from '@/lib/credentials/byok-crypto';
import {
  cliBridgeCacheKey,
  deriveBridgeAccountBinding,
  getCliBridgeClient,
  mapBridgeUsageToAgentProvider,
} from '@/lib/agents/cli-bridge';
import type {
  AgentUsageCacheEntry,
  AgentUsageProvider,
  AgentUsageWindow,
  UsageProviderContext,
} from '../types';
import {
  buildProvider,
  capitalizePlan,
  ERROR_CACHE_TTL_MS,
  execFileText,
  formatResetAt,
  friendlyReset,
  getNumber,
  getRecord,
  getString,
  isRecord,
  readJson,
  resetInFromTimestamp,
  usageWindow,
} from '../utils';

interface ClaudeCredentials {
  json: string;
  expiresAt: number | null;
  subscriptionType: string | null;
}

const CLAUDE_CACHE_TTL_MS = 5 * 60 * 1000;
const CLAUDE_TIMEOUT_MS = 10_000;
const usageRunner = new ProcessRunner(4);

let claudeCache: AgentUsageCacheEntry | null = null;

function parseClaudeCredentials(value: unknown): ClaudeCredentials | null {
  const oauth = getRecord(value, 'claudeAiOauth');
  const accessToken = getString(oauth?.accessToken);
  if (!accessToken) return null;
  return {
    // The usage lookup must never rotate the generation account's refresh token.
    json: JSON.stringify({
      claudeAiOauth: {
        accessToken,
        expiresAt: oauth?.expiresAt,
        scopes: oauth?.scopes,
        subscriptionType: oauth?.subscriptionType,
        rateLimitTier: oauth?.rateLimitTier,
      },
    }),
    expiresAt: getNumber(oauth?.expiresAt),
    subscriptionType: getString(oauth?.subscriptionType),
  };
}

async function getClaudeCredentials(signal?: AbortSignal): Promise<ClaudeCredentials | null> {
  signal?.throwIfAborted();
  installCurrentProviderCredentialSnapshot('claude-code');
  const shared = getClaudeSharedCredentialsPath();
  if (shared) return parseClaudeCredentials(await readJson(shared, signal));

  if (process.platform === 'darwin') {
    const keychainJson = await execFileText(
      'security',
      ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
      3000,
      signal
    );
    if (keychainJson) {
      try {
        const parsed = parseClaudeCredentials(JSON.parse(keychainJson) as unknown);
        if (parsed) return parsed;
      } catch {
        logger.warn('Failed to parse Claude Code credentials from macOS Keychain');
      }
    }
  }

  const claudeHome = path.join(homedir(), '.claude');
  const fileCredentials = await readJson(path.join(claudeHome, '.credentials.json'), signal);
  return parseClaudeCredentials(fileCredentials);
}

export async function captureClaudeSubscriptionAccount(context: UsageProviderContext) {
  if (
    getClaudeSshHost() ||
    process.env.ANTHROPIC_BASE_URL ||
    process.env.ANTHROPIC_API_KEY ||
    process.env.ANTHROPIC_AUTH_TOKEN ||
    process.env.CLAUDE_CODE_OAUTH_TOKEN ||
    context.learningSelection?.isolatedImage
  )
    return null;
  const bridge = getCliBridgeClient();
  if (bridge) {
    const { credentials } = await captureLocalUsageAccount(
      context,
      'claude-code',
      async (signal) => {
        const snapshot = await bridge.usage('claude-code', {
          accountDomain: 'sotto-class-claude',
          signal,
        });
        const binding = deriveBridgeAccountBinding('class-claude-subscription', snapshot);
        return binding ? { binding } : null;
      }
    );
    return credentials?.binding ?? null;
  }
  const { credentials } = await captureLocalUsageAccount(
    context,
    'claude-code',
    getClaudeCredentials
  );
  if (!credentials) return null;
  // No stable account ID is guaranteed in the local OAuth file. A replaced OAuth
  // credential invalidates response replay even if it belongs to the same person.
  const key = deriveOwnedCredentialKey();
  try {
    return createHmac('sha256', key)
      .update('class-claude-subscription\0')
      .update(credentials.json)
      .digest('hex');
  } finally {
    key.fill(0);
  }
}

export function parseClaudeUsagePayload(
  payload: unknown,
  now = new Date()
): { windows: AgentUsageWindow[]; incomplete: boolean } {
  if (!isRecord(payload) || payload.rate_limits_available !== true)
    return { windows: [], incomplete: true };
  const limits = getRecord(payload, 'rate_limits');
  if (!limits) return { windows: [], incomplete: true };
  const windows = new Map<string, AgentUsageWindow>();
  let incomplete = false;
  function addWindow(label: string, value: unknown, duration: 18_000 | 604_800, model?: string) {
    if (value == null) return;
    if (!isRecord(value)) {
      incomplete = true;
      return;
    }
    const usedPercent = getNumber(value.utilization);
    const timestamp = getString(value.resets_at);
    const reset = timestamp === null ? null : Date.parse(timestamp) / 1000;
    if (
      usedPercent === null ||
      usedPercent < 0 ||
      (reset !== null && (!Number.isFinite(reset) || reset <= now.getTime() / 1000))
    ) {
      incomplete = true;
      return;
    }
    const prior = windows.get(label);
    if (prior) {
      if (prior.usedPercent !== Math.min(100, Math.round(usedPercent))) incomplete = true;
      return;
    }
    windows.set(label, {
      ...usageWindow({
        label,
        usedPercent,
        resetIn: duration === 18_000 ? resetInFromTimestamp(reset, now) : friendlyReset(reset),
        resetAt: formatResetAt(reset),
        limitWindowSeconds: duration,
      }),
      subscriptionScope: model ? 'model' : 'account',
      ...(model ? { subscriptionModel: model } : {}),
    });
  }
  addWindow('5h', limits.five_hour, 18_000);
  addWindow('Wk', limits.seven_day, 604_800);
  addWindow('Opus Wk', limits.seven_day_opus, 604_800, 'opus');
  addWindow('Sonnet Wk', limits.seven_day_sonnet, 604_800, 'sonnet');
  if (Array.isArray(limits.model_scoped)) {
    for (const item of limits.model_scoped.slice(0, 32)) {
      if (!isRecord(item)) continue;
      const name = getString(item.display_name)?.trim();
      if (name && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(name))
        addWindow(`${name} Wk`, item, 604_800, name);
    }
  }
  return { windows: [...windows.values()], incomplete };
}

async function readClaudeUsage(
  credentials: ClaudeCredentials,
  signal: AbortSignal
): Promise<ReturnType<typeof parseClaudeUsagePayload> | null> {
  if (credentials.expiresAt !== null && credentials.expiresAt <= Date.now()) return null;
  const directory = await mkdtemp(path.join(tmpdir(), 'sotto-claude-usage-'));
  let failure: unknown;
  try {
    await writeFile(path.join(directory, '.credentials.json'), credentials.json, {
      mode: 0o600,
      flag: 'wx',
      signal,
    });
    const requestId = randomUUID();
    const { stdout } = await usageRunner.execute({
      command: 'claude',
      args: [
        '-p',
        '--safe-mode',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--tools',
        '',
        '--disable-slash-commands',
        '--no-session-persistence',
        '--strict-mcp-config',
        '--mcp-config',
        '{"mcpServers":{}}',
      ],
      cwd: directory,
      environment: minimalAgentEnvironment([], {
        HOME: directory,
        CLAUDE_CONFIG_DIR: directory,
        DISABLE_AUTOUPDATER: '1',
      }),
      input:
        JSON.stringify({
          type: 'control_request',
          request_id: requestId,
          request: { subtype: 'get_usage', skip_behaviors: true },
        }) + '\n',
      signal,
      timeoutMs: CLAUDE_TIMEOUT_MS,
      maxOutputBytes: 128 * 1024,
    });
    for (const line of stdout.trim().split('\n')) {
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isRecord(event) || event.type !== 'control_response') continue;
      const reply = getRecord(event, 'response');
      if (reply?.request_id !== requestId) continue;
      if (reply.subtype === 'success') return parseClaudeUsagePayload(reply.response);
      if (
        reply.subtype === 'error' &&
        /\b(?:not logged in|unauthorized|authentication required|oauth token expired)\b/i.test(
          getString(reply.error) ?? ''
        )
      )
        return null;
    }
    return { windows: [], incomplete: true };
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      await rm(directory, { recursive: true, force: true });
    } catch (error) {
      throw new AggregateError(
        failure === undefined ? [error] : [failure, error],
        'Claude usage credentials could not be cleaned up.'
      );
    }
  }
}

export async function getClaudeUsageProvider(
  context: UsageProviderContext,
  options?: { fresh?: boolean }
): Promise<AgentUsageProvider> {
  const bridge = getClaudeSshHost() ? null : getCliBridgeClient();
  if (bridge) {
    const { admission, signal, fingerprint } = await captureLocalUsageAccount(
      context,
      'claude-code',
      async () => ({ target: cliBridgeCacheKey() })
    );
    const cacheKey = fingerprint();
    const now = Date.now();
    if (
      !options?.fresh &&
      claudeCache &&
      claudeCache.key === cacheKey &&
      claudeCache.expiresAt > now
    ) {
      return structuredClone(claudeCache.value);
    }
    const publish = async (provider: AgentUsageProvider, ttl: number) => {
      await admission.validate(signal);
      claudeCache = {
        key: cacheKey,
        expiresAt: Date.now() + ttl,
        value: structuredClone(provider),
      };
      return provider;
    };
    try {
      await admission.validate(signal);
      const snapshot = await bridge.usage('claude-code', {
        accountDomain: 'sotto-usage-claude',
        signal,
      });
      const provider = mapBridgeUsageToAgentProvider(snapshot, {
        label: 'Claude Code',
        shortLabel: 'Claude',
      });
      return await publish(
        provider,
        provider.status === 'ready' ? CLAUDE_CACHE_TTL_MS : ERROR_CACHE_TTL_MS
      );
    } catch (error) {
      if (error instanceof AggregateError) throw error;
      if (error instanceof ProcessExecutionError && error.code === 'cleanup_failed') throw error;
      signal.throwIfAborted();
      if (error instanceof AccessError) throw error;
      logger.warn('Failed to fetch Claude Code usage status over host bridge');
      return publish(
        buildProvider({
          id: 'claude-code',
          category: 'agent',
          label: 'Claude Code',
          shortLabel: 'Claude',
          planLabel: null,
          status: 'unavailable',
          detail: 'Claude usage is unreachable right now.',
          windows: [],
          credits: null,
          limitReached: false,
        }),
        ERROR_CACHE_TTL_MS
      );
    }
  }
  const { credentials, admission, signal, fingerprint } = await captureLocalUsageAccount(
    context,
    'claude-code',
    getClaudeCredentials
  );
  const cacheKey = fingerprint();
  const now = Date.now();
  if (
    !options?.fresh &&
    claudeCache &&
    claudeCache.key === cacheKey &&
    claudeCache.expiresAt > now
  ) {
    return structuredClone(claudeCache.value);
  }
  const publish = async (provider: AgentUsageProvider, ttl: number) => {
    await admission.validate(signal);
    claudeCache = { key: cacheKey, expiresAt: Date.now() + ttl, value: structuredClone(provider) };
    return provider;
  };

  if (!credentials) {
    const provider = buildProvider({
      id: 'claude-code',
      category: 'agent',
      label: 'Claude Code',
      shortLabel: 'Claude',
      planLabel: null,
      status: 'action_required',
      detail: 'Claude Code is not authenticated on this server.',
      windows: [],
      credits: null,
      limitReached: false,
    });
    return publish(provider, ERROR_CACHE_TTL_MS);
  }

  try {
    // This subprocess gets the captured account and a fixed control request, not a model prompt.
    await admission.validate(signal);
    const result = await readClaudeUsage(credentials, signal);
    const windows = result?.windows ?? [];
    const provider = buildProvider({
      id: 'claude-code',
      category: 'agent',
      label: 'Claude Code',
      shortLabel: 'Claude',
      planLabel: capitalizePlan(credentials.subscriptionType),
      status: result === null ? 'action_required' : windows.length ? 'ready' : 'unavailable',
      detail:
        result === null
          ? 'Claude Code auth needs to be refreshed on this server.'
          : windows.length
            ? 'Claude Code usage windows are current.'
            : 'Claude Code did not report current usage.',
      windows,
      credits: null,
      limitReached: windows.some(
        (window) => (window.label === '5h' || window.label === 'Wk') && window.usedPercent >= 100
      ),
      ...(result?.incomplete ? { subscriptionIncomplete: true } : {}),
    });
    return await publish(provider, windows.length ? CLAUDE_CACHE_TTL_MS : ERROR_CACHE_TTL_MS);
  } catch (error) {
    if (error instanceof AggregateError) throw error;
    if (error instanceof ProcessExecutionError && error.code === 'cleanup_failed') throw error;
    signal.throwIfAborted();
    if (error instanceof AccessError) throw error;
    logger.warn('Failed to fetch Claude Code usage status');
    const provider = buildProvider({
      id: 'claude-code',
      category: 'agent',
      label: 'Claude Code',
      shortLabel: 'Claude',
      planLabel: capitalizePlan(credentials.subscriptionType),
      status: 'unavailable',
      detail: 'Claude usage is unreachable right now.',
      windows: [],
      credits: null,
      limitReached: false,
    });
    return publish(provider, ERROR_CACHE_TTL_MS);
  }
}

export function resetClaudeUsageCacheForTests(): void {
  claudeCache = null;
}
