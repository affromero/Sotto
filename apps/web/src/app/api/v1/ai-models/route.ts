import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/api-keys';
import { listAiProviders } from '@/lib/byok';
import { getAiProviderMeta, type AiProviderId } from '@/lib/providers/ai-registry';
import { getAutoModelConfig, resolveDisabledSystemAiProviders } from '@/lib/auto-model-config';
import { isAgyAvailable, isClaudeAvailable, isCodexAvailable } from '@/lib/agent-availability';
import { getAgentModelOffering, type AgentModelOffering } from '@/lib/agent-models';

import { errorResponse } from '@/lib/api-response';

const CACHE_HEADERS = { 'Cache-Control': 'private, max-age=60, stale-while-revalidate=300' };

/** Sort models: providers alphabetically by group, models alphabetically within each provider. */
function sortModels<T extends { group: string; displayName: string }>(models: T[]): T[] {
  return [...models].sort(
    (a, b) => a.group.localeCompare(b.group) || a.displayName.localeCompare(b.displayName)
  );
}

function agentModelRows(
  offering: AgentModelOffering,
  provider: 'claude-code' | 'codex' | 'agy',
  group: string,
  autoConfig: Awaited<ReturnType<typeof getAutoModelConfig>>
) {
  return offering.models.map((m) => ({
    id: m.id,
    displayName: m.displayName,
    tier: m.tier,
    isDefault: autoConfig.model.aiProvider === provider && m.id === autoConfig.model.aiModel,
    group,
    hint: group,
  }));
}

export async function GET(request: NextRequest) {
  const authResult = await authenticateRequest(request);
  if (!authResult) {
    return errorResponse('Unauthorized', 401);
  }

  const [aiKeys, claudeAvailable, codexAvailable, agyAvailable, autoConfig] = await Promise.all([
    listAiProviders(authResult.userId),
    isClaudeAvailable(),
    isCodexAvailable(),
    isAgyAvailable(),
    getAutoModelConfig(),
  ]);
  const validKeys = aiKeys.filter((k) => k.isValid);
  const disabledSystemProviders = resolveDisabledSystemAiProviders(autoConfig);
  const [claudeOffering, codexOffering, agyOffering] = await Promise.all([
    claudeAvailable && !disabledSystemProviders.has('claude-code')
      ? getAgentModelOffering('claude-code', { autoConfig })
      : null,
    codexAvailable && !disabledSystemProviders.has('codex')
      ? getAgentModelOffering('codex', { autoConfig })
      : null,
    agyAvailable && !disabledSystemProviders.has('agy')
      ? getAgentModelOffering('agy', { autoConfig })
      : null,
  ]);
  const claudeCodeModels = claudeOffering
    ? agentModelRows(claudeOffering, 'claude-code', 'Claude Code (Local)', autoConfig)
    : [];
  const codexModels = codexOffering
    ? agentModelRows(codexOffering, 'codex', 'Codex (Local)', autoConfig)
    : [];
  const agyModels = agyOffering
    ? agentModelRows(agyOffering, 'agy', 'Antigravity (Local)', autoConfig)
    : [];
  const isByok = validKeys.length > 0;
  const modelsById = new Map<
    string,
    {
      id: string;
      displayName: string;
      tier: string;
      isDefault: boolean;
      group: string;
      hint: string;
    }
  >();

  for (const key of validKeys) {
    const provider = getAiProviderMeta(key.provider as AiProviderId);
    for (const model of provider.models) {
      modelsById.set(model.id, {
        id: model.id,
        displayName: model.displayName,
        tier: model.tier,
        isDefault:
          key.provider === autoConfig.model.aiProvider && model.id === autoConfig.model.aiModel,
        group: provider.displayName,
        hint: provider.displayName,
      });
    }
  }

  if (autoConfig.model.aiProvider === 'local' && autoConfig.model.aiModel) {
    modelsById.set(autoConfig.model.aiModel, {
      id: autoConfig.model.aiModel,
      displayName: autoConfig.model.aiModel.replace(/^local:/, ''),
      tier: 'local',
      isDefault: true,
      group: 'Local',
      hint: 'Local',
    });
  }

  return NextResponse.json(
    {
      provider: validKeys[0]?.provider ?? autoConfig.model.aiProvider,
      readOnly: false,
      isByok,
      models: sortModels([
        ...modelsById.values(),
        ...claudeCodeModels,
        ...codexModels,
        ...agyModels,
      ]),
      agentModelDiscovery: {
        'claude-code': claudeOffering
          ? {
              source: claudeOffering.source,
              error: claudeOffering.error,
              capabilities: getAiProviderMeta('claude-code').capabilities,
            }
          : null,
        codex: codexOffering
          ? {
              source: codexOffering.source,
              error: codexOffering.error,
              capabilities: getAiProviderMeta('codex').capabilities,
            }
          : null,
        agy: agyOffering
          ? {
              source: agyOffering.source,
              error: agyOffering.error,
              capabilities: getAiProviderMeta('agy').capabilities,
            }
          : null,
      },
    },
    { headers: CACHE_HEADERS }
  );
}
