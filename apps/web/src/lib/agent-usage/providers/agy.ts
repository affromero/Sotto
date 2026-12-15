import { inspectCliUsage, type CliUsageResponse } from 'thesidedoor-core/runtime/cli-bridge';
import { ProcessExecutionError, ProcessRunner } from 'thesidedoor-core/runtime/process';
import { AccessError } from 'thesidedoor-core/access';
import { captureLocalUsageAccount } from '../account';
import { deriveOwnedCredentialKey } from '@/lib/credentials/byok-crypto';
import { logger } from '../../logger';
import {
  cliBridgeCacheKey,
  deriveBridgeAccountBinding,
  getCliBridgeClient,
  mapBridgeUsageToAgentProvider,
} from '../../agents/cli-bridge';
import type { AgentUsageCacheEntry, AgentUsageProvider, UsageProviderContext } from '../types';
import { buildProvider, ERROR_CACHE_TTL_MS } from '../utils';

const AGY_CACHE_TTL_MS = 2 * 60 * 1000;
const usageRunner = new ProcessRunner(4);

let agyCache: AgentUsageCacheEntry | null = null;

async function readAgyUsageSnapshot(
  accountDomain: string,
  signal: AbortSignal
): Promise<CliUsageResponse> {
  const bridge = getCliBridgeClient();
  if (bridge) {
    return bridge.usage('agy', { accountDomain, signal });
  }
  const secret = deriveOwnedCredentialKey();
  try {
    return await inspectCliUsage('agy', accountDomain, {
      runner: usageRunner,
      env: process.env,
      bindingSecret: secret,
      signal,
    });
  } finally {
    secret.fill(0);
  }
}

export async function captureAgySubscriptionAccount(context: UsageProviderContext) {
  const { credentials } = await captureLocalUsageAccount(context, 'agy', async (signal) => {
    const snapshot = await readAgyUsageSnapshot('sotto-class-agy', signal);
    const binding = deriveBridgeAccountBinding('class-agy-subscription', snapshot);
    return binding ? { binding } : null;
  });
  return credentials?.binding ?? null;
}

export async function getAgyUsageProvider(
  context: UsageProviderContext,
  options?: { fresh?: boolean }
): Promise<AgentUsageProvider> {
  const { admission, signal, fingerprint } = await captureLocalUsageAccount(
    context,
    'agy',
    async () => ({ target: cliBridgeCacheKey() })
  );
  const cacheKey = fingerprint();
  const now = Date.now();
  if (!options?.fresh && agyCache && agyCache.key === cacheKey && agyCache.expiresAt > now) {
    return structuredClone(agyCache.value);
  }

  const publish = async (provider: AgentUsageProvider, ttl: number) => {
    await admission.validate(signal);
    agyCache = { key: cacheKey, expiresAt: Date.now() + ttl, value: structuredClone(provider) };
    return provider;
  };

  try {
    await admission.validate(signal);
    const snapshot = await readAgyUsageSnapshot('sotto-usage-agy', signal);
    const provider = mapBridgeUsageToAgentProvider(snapshot, {
      label: 'Antigravity',
      shortLabel: 'Antigravity',
    });
    return await publish(
      provider,
      provider.status === 'ready' ? AGY_CACHE_TTL_MS : ERROR_CACHE_TTL_MS
    );
  } catch (error) {
    if (error instanceof AggregateError) throw error;
    if (error instanceof ProcessExecutionError && error.code === 'cleanup_failed') throw error;
    signal.throwIfAborted();
    if (error instanceof AccessError) throw error;
    logger.warn('Failed to fetch Antigravity usage status');
    return publish(
      buildProvider({
        id: 'agy',
        category: 'agent',
        label: 'Antigravity',
        shortLabel: 'Antigravity',
        planLabel: null,
        status: 'unavailable',
        detail: 'Antigravity usage is unreachable right now.',
        windows: [],
        credits: null,
        limitReached: false,
      }),
      ERROR_CACHE_TTL_MS
    );
  }
}
