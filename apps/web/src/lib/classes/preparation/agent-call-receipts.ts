import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '@/generated/prisma/client';
import { prismaUnfiltered as prisma } from '@/lib/prisma';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { isDurableQueueCleanupFailure } from '@/lib/sidedoor/jobs/core/durable-queue';
import type { SottoProviderExecution } from '@/lib/sidedoor/credentials/runtime/provider-execution';
import { captureClaudeSubscriptionAccount } from '@/lib/agent-usage/providers/claude-code';
import { captureCodexSubscriptionAccount } from '@/lib/agent-usage/providers/codex';
import { captureAgySubscriptionAccount } from '@/lib/agent-usage/providers/agy';
import { isAgentSubscriptionLimit } from '@/lib/providers/agents/subscription-limit';
import type { AIOptions, AIResponse, ChatMessage } from '@/lib/providers/ai';
import type { AgentProviderId } from '@/lib/agent-models/id';
import { PreparationConflictError, type ClassPreparation } from '../preparation-state';
import { PREPARATION_STAGES, type PreparationStage } from './usage';

const MAX_CALLS = 256;
const MAX_RESPONSE_BYTES = 1024 * 1000;
const RECEIPT_LIFETIME_MS = 8 * 86_400_000;
const receiptSchema = z
  .object({ model: z.string().min(1).max(300), content: z.string().min(1) })
  .strict();

export type PreparationAgentRequest = {
  provider: AgentProviderId;
  system: string;
  messages: ChatMessage[];
  options?: AIOptions;
};

export async function capturePreparationSubscriptionAccount(
  operation: ClassPreparation,
  execution: SottoProviderExecution
) {
  if (operation.selection.provider === 'codex') return captureCodexSubscriptionAccount(execution);
  if (operation.selection.provider === 'agy') return captureAgySubscriptionAccount(execution);
  if (operation.selection.provider === 'claude-code')
    return captureClaudeSubscriptionAccount({
      ...execution,
      learningSelection: operation.selection,
    });
  return null;
}

export async function clearPreparationAgentCalls(
  database: Prisma.TransactionClient,
  operation: ClassPreparation
) {
  await database.classPreparationAgentCall.deleteMany({
    where: {
      courseId: operation.courseId,
      rootId: operation.subscriptionReplayRoot ?? operation.id,
    },
  });
}

/**
 * Retain only receipts from stages that finished cleanly; fail closed when any
 * interrupted call left an unsettled null-response fence.
 */
export async function retainCompletedStageAgentCalls(
  database: Prisma.TransactionClient,
  operation: ClassPreparation,
  completedStages: readonly PreparationStage[]
): Promise<boolean> {
  const scope = {
    courseId: operation.courseId,
    rootId: operation.subscriptionReplayRoot ?? operation.id,
  };
  const unsettled = await database.classPreparationAgentCall.findFirst({
    where: { ...scope, response: { equals: Prisma.DbNull } },
    select: { requestKey: true },
  });
  if (unsettled) return false;
  const retainedStages = [...new Set(completedStages)].filter((stage) =>
    PREPARATION_STAGES.includes(stage)
  );
  if (!retainedStages.length) {
    await database.classPreparationAgentCall.deleteMany({ where: scope });
    return false;
  }
  await database.classPreparationAgentCall.deleteMany({
    where: { ...scope, stage: { notIn: retainedStages } },
  });
  return (await database.classPreparationAgentCall.count({ where: scope })) > 0;
}

export async function hasResumablePreparationAgentCalls(
  database: Prisma.TransactionClient,
  operation: ClassPreparation,
  binding?: string,
  options: { requireSavedCalls?: boolean } = {}
): Promise<boolean> {
  if (operation.intent || operation.result === 'created' || operation.status !== 'FAILED')
    return false;
  const scope = {
    courseId: operation.courseId,
    rootId: operation.subscriptionReplayRoot ?? operation.id,
  };
  const count = await database.classPreparationAgentCall.count({ where: scope });
  const blocked = await database.classPreparationAgentCall.findFirst({
    where: {
      ...scope,
      OR: [
        ...(binding ? [{ accountBinding: { not: binding } }] : []),
        { response: { equals: Prisma.DbNull } },
        { createdAt: { lt: new Date(Date.now() - RECEIPT_LIFETIME_MS) } },
      ],
    },
    select: { requestKey: true },
  });
  return (
    (options.requireSavedCalls
      ? count > 0
      : count > 0 || operation.subscriptionReservePercent !== undefined) && !blocked
  );
}

/** Only completed dispatches can be replayed. An interrupted dispatch leaves a fence. */
export async function createPreparationAgentJournal(
  operation: ClassPreparation,
  execution: SottoProviderExecution
) {
  const { provider } = operation.selection;
  if (
    operation.intent ||
    (provider !== 'codex' && provider !== 'claude-code' && provider !== 'agy')
  )
    return undefined;
  const rootId = operation.subscriptionReplayRoot ?? operation.id;
  const binding = await capturePreparationSubscriptionAccount(operation, execution);
  if (!binding) {
    if (operation.subscriptionReplayRoot)
      throw new PreparationConflictError('The original subscription account is unavailable.');
    return undefined;
  }
  const scope = { courseId: operation.courseId, rootId };
  const verifyBinding = async () => {
    if ((await capturePreparationSubscriptionAccount(operation, execution)) !== binding)
      throw new PreparationConflictError('The subscription account changed during preparation.');
  };
  await sottoTransaction(
    prisma,
    async (database) => {
      await execution.authorize(database);
      const retained = await database.classPreparationAgentCall.findFirst({
        where: {
          ...scope,
          OR: [
            { accountBinding: { not: binding } },
            { response: { equals: Prisma.DbNull } },
            { createdAt: { lt: new Date(Date.now() - RECEIPT_LIFETIME_MS) } },
          ],
        },
        select: { requestKey: true },
      });
      if (retained)
        throw new PreparationConflictError(
          'Saved model work has an unresolved result or a changed account.'
        );
      await database.classPreparationAgentCall.deleteMany({
        where: { courseId: operation.courseId, rootId: { not: rootId } },
      });
    },
    { signal: execution.signal }
  );

  const occurrences = new Map<string, number>();
  let admissions = 0;
  return async (
    stage: PreparationStage,
    request: PreparationAgentRequest,
    dispatch: () => Promise<AIResponse>
  ): Promise<AIResponse> => {
    if (request.provider !== provider) return dispatch();
    if (!PREPARATION_STAGES.includes(stage))
      throw new PreparationConflictError('Unsupported class preparation stage.');
    const model = request.options?.model ?? operation.selection.model;
    const admission = ++admissions;
    if (admission > MAX_CALLS + 1) return dispatch();
    const options = request.options;
    const input = createHash('sha256')
      .update(
        JSON.stringify({
          version: 1,
          provider,
          model,
          stage,
          system: request.system,
          messages: request.messages,
          jsonSchema: options?.jsonSchema,
          useWebSearch: options?.useWebSearch,
          maxTokens: options?.maxTokens,
          maxOutputBytes: options?.maxOutputBytes,
          temperature: options?.temperature,
        })
      )
      .digest('hex');
    const ordinal = occurrences.get(input) ?? 0;
    occurrences.set(input, ordinal + 1);
    const requestKey = createHash('sha256').update(`${input}:${ordinal}`).digest('hex');
    const where = { courseId_rootId_requestKey: { ...scope, requestKey } };
    await verifyBinding();
    const prior = await sottoTransaction(
      prisma,
      async (database) => {
        await execution.authorize(database);
        const existing = await database.classPreparationAgentCall.findUnique({ where });
        if (existing) {
          if (!existing.response || existing.accountBinding !== binding || existing.stage !== stage)
            throw new PreparationConflictError('An earlier model call could not be verified.');
          return receiptSchema.parse(existing.response);
        }
        await database.classPreparationAgentCall.create({
          data: { ...scope, requestKey, stage, operationId: operation.id, accountBinding: binding },
        });
        return null;
      },
      { signal: execution.signal }
    );
    if (prior) return { ...prior, inputTokens: null, outputTokens: null };

    let result: AIResponse;
    try {
      result = await dispatch();
    } catch (error) {
      if (
        isAgentSubscriptionLimit(error) &&
        !isDurableQueueCleanupFailure(error) &&
        !execution.signal?.aborted
      ) {
        await sottoTransaction(
          prisma,
          async (database) => {
            await execution.authorize(database);
            await database.classPreparationAgentCall.delete({ where });
          },
          { signal: execution.signal }
        );
      }
      throw error;
    }
    const parsed = receiptSchema.safeParse({ content: result.content, model: result.model });
    // Leave a replay fence while allowing the current generation to use the result.
    if (
      admission > MAX_CALLS ||
      !parsed.success ||
      Buffer.byteLength(JSON.stringify(parsed.data)) > MAX_RESPONSE_BYTES
    )
      return result;
    const response = parsed.data;
    await verifyBinding();
    await sottoTransaction(
      prisma,
      async (database) => {
        await execution.authorize(database);
        await database.classPreparationAgentCall.update({ where, data: { response } });
      },
      { signal: execution.signal }
    );
    return result;
  };
}
