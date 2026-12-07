import type { SottoProviderExecution } from '@/lib/sidedoor/credentials/runtime/provider-execution';

type AgentUsageProviderId = string;
type AgentUsageProviderCategory = 'agent' | 'audio';
type AgentUsageProviderStatus = 'ready' | 'action_required' | 'unavailable';

export interface AgentUsageWindow {
  label: string;
  usedPercent: number;
  remainingPercent: number;
  resetIn: string | null;
  resetAt: string | null;
  limitWindowSeconds: number | null;
  valueLabel?: string | null;
  unbounded?: boolean;
  /** Provider meter identity used to match a captured agent model. */
  subscriptionScope?: 'account' | 'model' | 'unknown';
  subscriptionModel?: string;
}

export interface AgentUsageCredits {
  balance: string | null;
  unlimited: boolean;
  label?: string | null;
}

export interface AgentUsageProvider {
  id: AgentUsageProviderId;
  category: AgentUsageProviderCategory;
  label: string;
  shortLabel: string;
  planLabel: string | null;
  status: AgentUsageProviderStatus;
  detail: string;
  windows: AgentUsageWindow[];
  credits: AgentUsageCredits | null;
  limitReached: boolean;
  refreshedAt: string;
  /** The provider advertised a meter without a usable current percentage. */
  subscriptionIncomplete?: true;
}

export interface AgentUsageStatus {
  providers: AgentUsageProvider[];
  refreshedAt: string;
  cacheTtlSeconds: number;
}

export interface AgentUsageCacheEntry {
  key: string;
  expiresAt: number;
  value: AgentUsageProvider;
}

export type UsageProviderContext = SottoProviderExecution;

export type UsageProviderAdapter = (
  context: UsageProviderContext
) => Promise<AgentUsageProvider | null>;
