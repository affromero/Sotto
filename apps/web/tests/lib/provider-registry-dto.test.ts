import { describe, it, expect } from 'vitest';
import {
  getAllAiProviderClientMeta,
  getAiProviderMeta,
  isValidAiProviderId,
  type AiProviderId,
} from '@/lib/providers/ai-registry';
import {
  getAllTtsProviderClientMeta,
  getProviderMeta,
  isValidProviderId,
  type TtsProviderId,
} from '@/lib/providers/tts-registry';
import credentialForms from '../fixtures/provider-credential-forms.json';

it.each(['constructor', '__proto__', 'toString', 'unknown-provider'])(
  'rejects non-provider registry keys: %s',
  (id) => {
    expect(isValidAiProviderId(id)).toBe(false);
    expect(isValidProviderId(id)).toBe(false);
    expect(() => getAiProviderMeta(id as AiProviderId)).toThrow('Unknown AI provider');
    expect(() => getProviderMeta(id as TtsProviderId)).toThrow('Unknown TTS provider');
  }
);

it('retains valid provider selection and metadata lookup', () => {
  expect(isValidAiProviderId('openai')).toBe(true);
  expect(isValidProviderId('openai')).toBe(true);
  expect(getAiProviderMeta('openai').auth.fields).toEqual(
    credentialForms['sotto-ai'].openai.authFields
  );
  expect(getProviderMeta('openai').auth.fields).toEqual(
    credentialForms['sotto-tts'].openai.authFields
  );
});

it('offers the direct audio credit check only for adapters with a verifiable synchronous response', () => {
  for (const id of ['cartesia', 'openai', 'elevenlabs', 'fish'] as const)
    expect(getProviderMeta(id).availabilityCheck).toBe('direct_audio');
  for (const id of [
    'fal',
    'replicate',
    'hume',
    'minimax',
    'mistral',
    'google',
    'qwen',
    'local',
    'kokoro',
  ] as const)
    expect(getProviderMeta(id).availabilityCheck).toBeUndefined();
});

it('preserves every existing credential form and help link after shared catalog migration', () => {
  for (const [section, providers] of [
    ['sotto-ai', getAllAiProviderClientMeta()],
    ['sotto-tts', getAllTtsProviderClientMeta()],
  ] as const) {
    expect(
      Object.fromEntries(
        providers.map(({ id, authFields, getApiKeyUrl }) => [id, { authFields, getApiKeyUrl }])
      )
    ).toEqual(credentialForms[section]);
  }
});

describe('AI Provider Client DTO', () => {
  const meta = getAllAiProviderClientMeta();

  it('includes Meta Standard and excludes the keyless server-configured providers', () => {
    expect(
      meta.find((provider) => provider.id === 'meta')?.models.map((model) => model.id)
    ).toEqual(['muse-spark-1.3']);
    // claude-code and local are keyless, server-configured backends — never
    // surfaced in the BYOK client metadata (they have no API-key fields).
    expect(meta.map((m) => m.id)).not.toContain('claude-code');
    expect(meta.map((m) => m.id)).not.toContain('local');
  });

  it('all providers have non-empty authFields and getApiKeyUrl', () => {
    for (const provider of meta) {
      expect(provider.authFields.length).toBeGreaterThan(0);
      expect(provider.getApiKeyUrl).toBeTruthy();
    }
  });

  it('LLM providers have non-empty models, STT-only providers have empty models', () => {
    const llmProviders = meta.filter((m) =>
      ['anthropic', 'openai', 'google', 'groq', 'xai', 'deepseek', 'mistral', 'nvidia'].includes(
        m.id
      )
    );
    const sttOnlyProviders = meta.filter((m) =>
      ['together', 'deepgram', 'assemblyai', 'gladia', 'speechmatics'].includes(m.id)
    );

    for (const provider of llmProviders) {
      expect(provider.models.length).toBeGreaterThan(0);
    }
    for (const provider of sttOnlyProviders) {
      expect(provider.models).toHaveLength(0);
    }
  });

  it('all providers have a badge and a non-empty description', () => {
    for (const provider of meta) {
      expect(['optional', 'free']).toContain(provider.badge);
      expect(provider.description.length).toBeGreaterThan(0);
    }
  });

  it('DTOs are JSON-serializable', () => {
    const roundtripped = JSON.parse(JSON.stringify(meta));
    expect(roundtripped).toEqual(meta);
  });
});

describe('TTS Provider Client DTO', () => {
  const meta = getAllTtsProviderClientMeta();

  it('offers one Qwen key card and leaves Google in the AI key section', () => {
    expect(meta.filter((entry) => entry.id === 'qwen')).toHaveLength(1);
    expect(meta.some((entry) => entry.id === 'google')).toBe(false);
  });

  it('includes Fish among BYOK TTS providers and excludes keyless locals', () => {
    expect(meta.map((m) => m.id)).toContain('fish');
    expect(meta.map((m) => m.id)).not.toContain('kokoro');
    expect(meta.map((m) => m.id)).not.toContain('local');
  });

  it('all providers have non-empty authFields and getApiKeyUrl', () => {
    for (const provider of meta) {
      expect(provider.authFields.length).toBeGreaterThan(0);
      expect(provider.getApiKeyUrl).toBeTruthy();
    }
  });

  it('exactly one provider is recommended and it is elevenlabs', () => {
    const recommended = meta.filter((m) => m.recommended);
    expect(recommended).toHaveLength(1);
    expect(recommended[0].id).toBe('elevenlabs');
  });

  it('all models include supportedLanguages as arrays', () => {
    for (const provider of meta) {
      for (const model of provider.models) {
        expect(Array.isArray(model.supportedLanguages)).toBe(true);
        expect(model.supportedLanguages.length).toBeGreaterThan(0);
        expect(model.supportedLanguages).toContain('en');
      }
    }
  });

  it('all providers have languageDetection and voicesAreCrossLingual', () => {
    for (const provider of meta) {
      expect(['auto', 'optional_hint', 'recommended']).toContain(provider.languageDetection);
      expect(typeof provider.voicesAreCrossLingual).toBe('boolean');
    }
  });

  it('exposes Cartesia usage allowance presets as serializable metadata', () => {
    const cartesia = meta.find((provider) => provider.id === 'cartesia');

    expect(cartesia?.usageAllowance).toMatchObject({
      kind: 'monthly_limit',
      unitLabel: 'credits',
      planField: 'usagePlan',
      allowanceField: 'monthlyCreditLimit',
      resetDayField: 'billingResetDay',
      presets: [
        { id: 'free', label: 'Free', monthlyLimit: 20_000 },
        { id: 'pro', label: 'Pro', monthlyLimit: 100_000 },
        { id: 'startup', label: 'Startup', monthlyLimit: 1_250_000 },
        { id: 'scale', label: 'Scale', monthlyLimit: 8_000_000 },
      ],
    });
  });

  it('DTOs are JSON-serializable', () => {
    const roundtripped = JSON.parse(JSON.stringify(meta));
    expect(roundtripped).toEqual(meta);
  });
});
