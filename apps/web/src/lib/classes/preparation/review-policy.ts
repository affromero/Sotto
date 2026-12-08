import { z } from 'zod';
import { formatAgentModelId, parseAgentModelId } from '@/lib/agent-models/id';

const PREPARATION_REVIEW_MODES = ['thorough', 'balanced'] as const;
export type PreparationReviewMode = (typeof PREPARATION_REVIEW_MODES)[number];
export const preparationReviewModeSchema = z.enum(PREPARATION_REVIEW_MODES);

const PREPARATION_REVIEW_EFFORTS = ['low', 'medium', 'high'] as const;
export type PreparationReviewEffort = (typeof PREPARATION_REVIEW_EFFORTS)[number];
export const preparationReviewEffortSchema = z.enum(PREPARATION_REVIEW_EFFORTS);

/** Normalize the default 'thorough' mode to undefined so persisted records stay backwards-compatible. */
export function normalizePreparationReviewMode(
  mode?: PreparationReviewMode
): PreparationReviewMode | undefined {
  return mode === 'balanced' ? 'balanced' : undefined;
}

/**
 * Override reasoning effort for teaching review passes on CLI subscription models
 * without altering the admitted model family or provider identity.
 */
export function applyPreparationReviewEffort(
  aiModel: string,
  provider: string,
  effort?: PreparationReviewEffort
): string {
  if (!effort || (provider !== 'codex' && provider !== 'claude-code')) return aiModel;
  const parsed = parseAgentModelId(aiModel, provider);
  if (!parsed || parsed.provider !== provider) return aiModel;
  return formatAgentModelId(parsed.provider, parsed.model, effort);
}
