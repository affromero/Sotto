import { createHmac } from 'node:crypto';
import {
  CliBridgeClient,
  CliBridgeError,
  isCliBridgeCleanupError,
  resolveCliBridgeConfig,
  type CliAttachmentInput,
  type CliAttachmentMimeType,
  type CliEffortLevel,
  type CliUsageResponse,
} from 'thesidedoor-core/runtime/cli-bridge';
import type { TokenUsage } from 'thesidedoor-core/ai';
import type { AgentEffortLevel } from '@/lib/agent-models/id';
import { deriveOwnedCredentialKey } from '@/lib/credentials/byok-crypto';
import type { ImageContentPart } from '@/lib/providers/ai';
import type { AgentUsageProvider, AgentUsageWindow } from '@/lib/agent-usage/types';
import {
  capitalizePlan,
  friendlyReset,
  resetInFromTimestamp,
  usageWindow,
} from '@/lib/agent-usage/utils';

export { CliBridgeError, isCliBridgeCleanupError };

const DATA_URL_RE = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/;

export function isCliBridgeConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(env.SIDEDOOR_CLI_BRIDGE_SOCKET?.trim() || env.SIDEDOOR_CLI_BRIDGE_URL?.trim());
}

/**
 * Return a configured host CLI bridge client, or null when no bridge env vars are set.
 * Fails closed when a bridge endpoint is configured without a valid token or scheme.
 */
export function getCliBridgeClient(
  env: Record<string, string | undefined> = process.env
): CliBridgeClient | null {
  const config = resolveCliBridgeConfig(env);
  return config ? new CliBridgeClient(config) : null;
}

export function cliBridgeCacheKey(env: Record<string, string | undefined> = process.env): string {
  const socket = env.SIDEDOOR_CLI_BRIDGE_SOCKET?.trim() ?? '';
  const url = env.SIDEDOOR_CLI_BRIDGE_URL?.trim() ?? '';
  if (!socket && !url) return 'direct';
  return `bridge:${socket || url}`;
}

export function toBridgeAttachments(images?: readonly ImageContentPart[]): CliAttachmentInput[] {
  if (!images?.length) return [];
  return images.map((image) => {
    const match = DATA_URL_RE.exec(image.url);
    if (!match) {
      throw new Error('CLI image attachments must be base64 data URLs (PNG, JPEG, GIF, or WebP).');
    }
    return {
      mimeType: match[1] as CliAttachmentMimeType,
      base64: match[2],
      ...(image.documentPage !== undefined ? { documentPage: image.documentPage } : {}),
    };
  });
}

export function toBridgeEffort(effort?: AgentEffortLevel): CliEffortLevel | undefined {
  if (!effort) return undefined;
  if (effort === 'ultra') {
    throw new Error('The host CLI bridge does not support the "ultra" reasoning effort.');
  }
  return effort;
}

export function normalizeBridgeUsage(usage: {
  inputTokens?: number | null;
  outputTokens?: number | null;
  cachedInputTokens?: number | null;
  cacheWriteTokens?: number | null;
  reasoningTokens?: number | null;
}): TokenUsage {
  return {
    inputTokens: usage.inputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
    ...(usage.cachedInputTokens !== undefined
      ? { cachedInputTokens: usage.cachedInputTokens }
      : {}),
    ...(usage.cacheWriteTokens !== undefined ? { cacheWriteTokens: usage.cacheWriteTokens } : {}),
    ...(usage.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
  };
}

export function deriveBridgeAccountBinding(
  purpose: string,
  response: CliUsageResponse
): string | null {
  if (response.authMode !== 'subscription' || !response.accountBinding) return null;
  const key = deriveOwnedCredentialKey();
  try {
    return createHmac('sha256', key)
      .update(JSON.stringify([purpose, response.provider, response.accountBinding]))
      .digest('hex');
  } finally {
    key.fill(0);
  }
}

export function mapBridgeUsageToAgentProvider(
  response: CliUsageResponse,
  meta: { label: string; shortLabel: string },
  now = new Date()
): AgentUsageProvider {
  const windows: AgentUsageWindow[] = response.windows.map((entry) => {
    const resetSeconds = entry.resetAt ? Date.parse(entry.resetAt) / 1000 : null;
    const validResetSeconds =
      resetSeconds !== null && Number.isFinite(resetSeconds) ? resetSeconds : null;
    const isWeekly =
      entry.limitWindowSeconds !== null && entry.limitWindowSeconds >= 6 * 24 * 60 * 60;
    const resetIn = isWeekly
      ? friendlyReset(validResetSeconds)
      : resetInFromTimestamp(validResetSeconds, now);
    return {
      ...usageWindow({
        label: entry.label,
        usedPercent: entry.usedPercent,
        resetIn,
        resetAt: entry.resetAt,
        limitWindowSeconds: entry.limitWindowSeconds,
        unbounded: entry.unbounded,
      }),
      subscriptionScope: entry.subscriptionScope,
      ...(entry.subscriptionModel ? { subscriptionModel: entry.subscriptionModel } : {}),
    };
  });

  const needsAuth =
    response.status !== 'ready' &&
    response.authMode === 'unknown' &&
    /not authenticated|not logged in|sign in|login/i.test(response.error ?? '');
  const status =
    response.status === 'ready' ? 'ready' : needsAuth ? 'action_required' : 'unavailable';
  const detail =
    response.error ||
    (status === 'ready'
      ? `${meta.label} usage windows are current.`
      : status === 'action_required'
        ? `${meta.label} is not authenticated on the host bridge.`
        : `${meta.label} usage is unavailable right now.`);

  return {
    id: response.provider,
    refreshedAt: response.refreshedAt,
    category: 'agent',
    label: meta.label,
    shortLabel: meta.shortLabel,
    planLabel: capitalizePlan(response.planLabel),
    status,
    detail,
    windows,
    credits: null,
    limitReached: response.limitReached,
    ...(response.subscriptionIncomplete ||
    response.windows.some(
      ({ usedPercent }) => !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100
    )
      ? { subscriptionIncomplete: true }
      : {}),
  };
}
