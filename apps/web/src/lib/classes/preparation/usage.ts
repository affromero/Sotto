import { AsyncLocalStorage } from 'node:async_hooks';
import type { TokenUsage } from 'thesidedoor-core/ai';
import { reportedUsageFromGenerationError } from 'thesidedoor-core/ai/usage';
import type { AIResponse } from '@/lib/providers/ai';
import { logger } from '@/lib/logger';
import type { PreparationAgentRequest } from './agent-call-receipts';
import {
  AgentSubscriptionLimitError,
  isAgentSubscriptionLimit,
} from '@/lib/providers/agents/subscription-limit';
import type { PreparationReviewEffort, PreparationReviewMode } from './review-policy';

export const PREPARATION_STAGES = [
  'setup',
  'intro',
  'teaching',
  'grammar',
  'reading',
  'listening',
  'writing',
  'speaking',
] as const;
export type PreparationStage = (typeof PREPARATION_STAGES)[number];

type AgentProvider = 'claude-code' | 'codex' | 'agy';
type SubscriptionAdmission = <Result>(
  provider: AgentProvider,
  dispatch: () => Promise<Result>,
  model?: string
) => Promise<Result>;
type Replay = (
  stage: PreparationStage,
  request: PreparationAgentRequest,
  dispatch: () => Promise<AIResponse>
) => Promise<AIResponse>;

const usage = new AsyncLocalStorage<{
  operationId: string;
  limited: Set<AgentProvider>;
  admission?: SubscriptionAdmission;
  replay?: Replay;
  completedStages?: Set<PreparationStage>;
  reviewMode?: PreparationReviewMode;
  reviewEffort?: PreparationReviewEffort;
  stage: PreparationStage;
  step?: ReturnType<typeof listeningStep>;
}>();

export function withClassPreparationUsage<Args extends unknown[], Result>(
  operation:
    | string
    | {
        id: string;
        admission?: SubscriptionAdmission;
        replay?: Replay;
        completedStages?: Set<PreparationStage>;
        reviewMode?: PreparationReviewMode;
        reviewEffort?: PreparationReviewEffort;
      },
  run: (...args: Args) => Result,
  ...args: Args
): Result {
  const context =
    typeof operation === 'string'
      ? { operationId: operation }
      : {
          operationId: operation.id,
          admission: operation.admission,
          replay: operation.replay,
          completedStages: operation.completedStages,
          reviewMode: operation.reviewMode,
          reviewEffort: operation.reviewEffort,
        };
  return usage.run({ ...context, limited: new Set(), stage: 'setup' }, run, ...args);
}

export function currentClassPreparationReviewMode(): PreparationReviewMode {
  return usage.getStore()?.reviewMode ?? 'thorough';
}

export function currentClassPreparationReviewEffort(): PreparationReviewEffort | undefined {
  return usage.getStore()?.reviewEffort;
}

export function withClassPreparationStage<Result>(
  stage: PreparationStage,
  run: () => Result
): Result {
  const preparation = usage.getStore();
  return preparation ? usage.run({ ...preparation, stage }, run) : run();
}

export function markClassPreparationStageCompleted(stage: PreparationStage): void {
  usage.getStore()?.completedStages?.add(stage);
}

export function dispatchClassPreparationResponse(
  request: PreparationAgentRequest,
  dispatch: () => Promise<AIResponse>
): Promise<AIResponse> {
  const preparation = usage.getStore();
  if (!preparation) return dispatch();
  const observe = async () => {
    const started = performance.now();
    let measured: TokenUsage | undefined;
    let outcome = 'failed';
    try {
      const result = await dispatch();
      measured = result;
      outcome = 'succeeded';
      return result;
    } catch (error) {
      measured = reportedUsageFromGenerationError(error);
      throw error;
    } finally {
      logger.info('Class preparation model call settled', {
        operationId: preparation.operationId,
        stage: preparation.stage,
        provider: request.provider,
        model: request.options?.model ?? null,
        outcome,
        durationMs: Math.round(performance.now() - started),
        inputTokens: measured?.inputTokens ?? null,
        outputTokens: measured?.outputTokens ?? null,
        cachedInputTokens: measured?.cachedInputTokens ?? null,
        reasoningTokens: measured?.reasoningTokens ?? null,
      });
    }
  };
  const admit = () =>
    dispatchClassPreparationAgent(request.provider, observe, request.options?.model);
  return preparation.replay ? preparation.replay(preparation.stage, request, admit) : admit();
}

export function currentClassPreparationId(): string | undefined {
  return usage.getStore()?.operationId;
}

function listeningStep(name: string | undefined) {
  switch (name) {
    case undefined:
      return 'script';
    case 'learning_script_turn_repair':
      return 'script_repair';
    case 'class_listening_quiz':
      return 'quiz';
    case 'class_section_quality':
      return 'quiz_review';
    case 'class_teaching_critic':
      return 'critic';
    case 'class_teaching_adjudicator':
      return 'adjudicator';
    case 'class_teaching_novel_finding_corroboration':
      return 'corroboration';
    default:
      return 'other';
  }
}

/** Bind an allowlisted operation to this HTTP attempt only. Provider
 * messages, user-defined schema names and lesson content stay private. */
export function preparationFetch(
  send: typeof fetch | undefined,
  schemaName?: string
): typeof fetch | undefined {
  const preparation = usage.getStore();
  if (!send || preparation?.stage !== 'listening') return send;
  const context: typeof preparation = { ...preparation, step: listeningStep(schemaName) };
  return (input, init) => usage.run(context, () => send(input, init));
}

export function currentListeningStep() {
  const preparation = usage.getStore();
  return preparation?.stage === 'listening' ? preparation.step : undefined;
}

export function currentClassPreparationStage(): PreparationStage | undefined {
  return usage.getStore()?.stage;
}

/** Let admitted parallel calls settle while blocking new calls after known exhaustion. */
export async function dispatchClassPreparationAgent<Result>(
  provider: AgentProvider,
  dispatch: () => Promise<Result>,
  model?: string
): Promise<Result> {
  const preparation = usage.getStore();
  if (!preparation) return dispatch();
  const invoke = () => {
    if (preparation.limited.has(provider))
      throw new AgentSubscriptionLimitError('The AI subscription reached a usage limit.');
    return dispatch();
  };
  try {
    return await (preparation.admission
      ? preparation.admission(provider, invoke, model)
      : invoke());
  } catch (error) {
    if (isAgentSubscriptionLimit(error)) preparation.limited.add(provider);
    throw error;
  }
}
