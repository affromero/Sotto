import { describe, it, expect, vi } from 'vitest';
import { modelPresets } from 'thesidedoor-core/ai/catalog';
import {
  getCheapestModelForProvider,
  getAiProviderMeta,
  getAiProviderIdsWithPricing,
  isValidModelId,
  resolveAiModelAndProvider,
  getModelContextWindow,
  getModelMaxOutputTokens,
  type AiProviderId,
} from '@/lib/providers/ai-registry';

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe('getCheapestModelForProvider', () => {
  it('returns fast-tier model for anthropic', () => {
    expect(getCheapestModelForProvider('anthropic')).toBe('claude-haiku-4-5-20251001');
  });

  it('returns fast-tier model for openai', () => {
    expect(getCheapestModelForProvider('openai')).toBe('gpt-5-nano');
  });

  it('returns fast-tier model for google', () => {
    expect(getCheapestModelForProvider('google')).toBe('gemini-3.1-flash-lite-preview');
  });

  it('returns first model when no fast tier exists (claude-code)', () => {
    expect(getCheapestModelForProvider('claude-code')).toBe('haiku');
  });

  it('returns null for provider with no models', () => {
    expect(getCheapestModelForProvider('deepgram')).toBeNull();
    expect(getCheapestModelForProvider('assemblyai')).toBeNull();
    expect(getCheapestModelForProvider('together')).toBeNull();
    expect(getCheapestModelForProvider('local')).toBeNull();
    expect(getCheapestModelForProvider('codex')).toBeNull();
  });

  it('returns null for unknown provider', () => {
    expect(getCheapestModelForProvider('nonexistent' as AiProviderId)).toBeNull();
  });
});

describe('isValidModelId', () => {
  it('advertises image input for the Codex attachment transport', () => {
    expect(getAiProviderMeta('codex').capabilities).toEqual({
      web: true,
      vision: true,
      nativeJsonSchema: true,
    });
  });
  it('routes Standard Muse explicitly and excludes the training-eligible tier', async () => {
    expect(await resolveAiModelAndProvider({ episodeAiModel: 'muse-spark-1.3' })).toEqual({
      model: 'muse-spark-1.3',
      provider: 'meta',
    });
    expect(isValidModelId('muse-spark-1.3-contributor')).toBe(false);
    expect(getModelMaxOutputTokens('muse-spark-1.3')).toBeNull();
    expect(getAiProviderMeta('meta').capabilities).toEqual({ web: false, vision: true });
  });
  it('returns true for known Anthropic model', () => {
    expect(isValidModelId('claude-sonnet-4-6')).toBe(true);
  });

  it('returns true for known OpenAI model', () => {
    expect(isValidModelId('gpt-5-mini')).toBe(true);
  });

  it('returns true for known Google model', () => {
    expect(isValidModelId('gemini-3.1-flash-lite-preview')).toBe(true);
    expect(isValidModelId('gemini-3.1-pro-preview')).toBe(true);
  });

  it('returns true for gpt-5-nano', () => {
    expect(isValidModelId('gpt-5-nano')).toBe(true);
  });

  it('returns false for unknown model', () => {
    expect(isValidModelId('gpt-99-turbo')).toBe(false);
  });

  it('accepts dynamic CLI model selectors', () => {
    expect(isValidModelId('claude-code:claude-fable-5#effort=xhigh')).toBe(true);
    expect(isValidModelId('codex:gpt-5.5#effort=high')).toBe(true);
    expect(isValidModelId('codex')).toBe(true);
  });

  it('rejects CLI selectors with unknown effort levels', () => {
    expect(isValidModelId('codex:gpt-5.5#effort=extreme')).toBe(false);
  });

  it('returns false for empty string', () => {
    expect(isValidModelId('')).toBe(false);
  });
});

describe('getAiProviderIdsWithPricing', () => {
  it('enriches app pricing without changing shared presets for another consumer', () => {
    expect(getAiProviderMeta('anthropic').models[0]?.pricing).toEqual({
      inputPerMTok: 1,
      outputPerMTok: 5,
    });
    expect(modelPresets('anthropic')[0]).not.toHaveProperty('pricing');
    expect(getAiProviderMeta('anthropic').defaultModel).toBe('claude-haiku-4-5-20251001');
  });
  it('returns only providers whose models have pricing data', () => {
    const ids = getAiProviderIdsWithPricing();
    expect(ids).toContain('anthropic');
    expect(ids).toContain('openai');
    expect(ids).toContain('google');
    expect(ids).not.toContain('claude-code');
    expect(ids).not.toContain('together');
    expect(ids).not.toContain('deepgram');
    expect(ids).not.toContain('assemblyai');
  });
});

describe('getModelContextWindow', () => {
  it('returns context window for Anthropic model', () => {
    expect(getModelContextWindow('claude-sonnet-4-6')).toBe(200_000);
  });

  it('returns context window for OpenAI model', () => {
    expect(getModelContextWindow('gpt-5-mini')).toBe(400_000);
  });

  it('returns context window for Google model', () => {
    expect(getModelContextWindow('gemini-3.1-flash-lite-preview')).toBe(1_000_000);
  });

  it('returns null for unknown model', () => {
    expect(getModelContextWindow('nonexistent')).toBeNull();
  });
});

describe('getModelMaxOutputTokens', () => {
  it('returns max output for Opus (128K)', () => {
    expect(getModelMaxOutputTokens('claude-opus-4-6')).toBe(128_000);
  });

  it('returns max output for Haiku (64K)', () => {
    expect(getModelMaxOutputTokens('claude-haiku-4-5-20251001')).toBe(64_000);
  });

  it('returns max output for OpenAI model (128K)', () => {
    expect(getModelMaxOutputTokens('gpt-5-nano')).toBe(128_000);
  });

  it('returns null for unknown model', () => {
    expect(getModelMaxOutputTokens('nonexistent')).toBeNull();
  });
});

describe('resolveAiModelAndProvider — explicit model routing', () => {
  it('rejects an unknown episode model before checking BYOK routing', async () => {
    await expect(
      resolveAiModelAndProvider({
        episodeAiModel: 'nonexistent-model-xyz',
        aiKey: { provider: 'openai', apiKey: 'sk-test' },
      })
    ).rejects.toThrow(
      'Unknown AI model "nonexistent-model-xyz". Choose a registered model before generation.'
    );
  });

  it('rejects an unknown episode model before checking auto-model routing', async () => {
    await expect(
      resolveAiModelAndProvider({
        episodeAiModel: 'nonexistent-model-xyz',
      })
    ).rejects.toThrow(
      'Unknown AI model "nonexistent-model-xyz". Choose a registered model before generation.'
    );
  });

  it('returns known model with its provider when episodeAiModel is valid', async () => {
    const result = await resolveAiModelAndProvider({
      episodeAiModel: 'gpt-5-mini',
    });

    expect(result.provider).toBe('openai');
    expect(result.model).toBe('gpt-5-mini');
  });

  it('keeps claude-code composite models routed to local Claude Code', async () => {
    const result = await resolveAiModelAndProvider({
      episodeAiModel: 'claude-code:sonnet',
    });

    expect(result.provider).toBe('claude-code');
    expect(result.model).toBe('claude-code:sonnet');
  });

  it('keeps codex composite models routed to local Codex', async () => {
    const result = await resolveAiModelAndProvider({
      episodeAiModel: 'codex:gpt-5.5#effort=xhigh',
    });

    expect(result.provider).toBe('codex');
    expect(result.model).toBe('codex:gpt-5.5#effort=xhigh');
  });

  it('keeps local: prefixed models routed to the local provider without registry lookup', async () => {
    const result = await resolveAiModelAndProvider({
      episodeAiModel: 'local:qwen3',
    });

    expect(result.provider).toBe('local');
    expect(result.model).toBe('local:qwen3');
  });

  it('uses a BYOK provider default model when no explicit model is set', async () => {
    const result = await resolveAiModelAndProvider({
      aiKey: { provider: 'openai', apiKey: 'sk-test' },
    });

    expect(result.provider).toBe('openai');
    expect(result.model).toBe('gpt-5.4');
  });

  it('rejects missing model and key instead of falling back to auto config', async () => {
    await expect(resolveAiModelAndProvider({})).rejects.toThrow(
      'AI model is required when no AI key is configured.'
    );
  });
});
