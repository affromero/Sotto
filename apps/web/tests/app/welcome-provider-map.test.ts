/**
 * providerMap: the welcome wizard's display IDs -> real backend registry/infra
 * IDs, plus per-key store routing. Guards the translation the persistence layer
 * depends on (whisper->local, assembly->assemblyai, claude/codex->anthropic/
 * openai or keyless local CLIs, ElevenLabs STT key -> BYOK store).
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_LOCAL_STT_BASE_URL,
  DEFAULT_LOCAL_TTS_BASE_URL,
  aiModelProviderId,
  sttModelProviderId,
  resolveAi,
  resolveLiveTranslateKey,
  resolveWelcomeSttProviderId,
  resolveWelcomeTtsProviderId,
  resolveTts,
  resolveStt,
  resolveVisualCue,
  welcomeVoiceCredentialExtras,
} from '@/app/welcome/providerMap';

it('retains explicit Fish provider and free model during onboarding', () => {
  const result = resolveTts('fish', 'test-key', '', 's2.1-pro-free');
  expect(result.keyPost).toEqual({ endpoint: 'byok', provider: 'fish', apiKey: 'test-key' });
  expect(result.preferredTtsProvider).toBe('fish');
  expect(result.preferredTtsModel).toBe('s2.1-pro-free');
});

it('keeps the selected PlayHT account identifier with its own key', () => {
  const extra = welcomeVoiceCredentialExtras('playht', {
    'playht:userId': ' personal-account ',
    'cartesia:adminApiKey': 'different-account-secret',
  });
  expect(resolveTts('playht', 'personal-key', '', '', extra).keyPost).toEqual({
    endpoint: 'byok',
    provider: 'playht',
    apiKey: 'personal-key',
    extra: { userId: 'personal-account' },
  });
});

describe('resolveAi', () => {
  it('maps claude + key to a BYOK anthropic key (AI-key store)', () => {
    const r = resolveAi('claude', 'key', 'sk-ant-xxx', '');
    expect(r.keyPost).toEqual({ endpoint: 'ai-keys', provider: 'anthropic', apiKey: 'sk-ant-xxx' });
    expect(r.preferredAiProvider).toBe('anthropic');
    expect(r.infra).toEqual({});
  });

  it('maps codex + key to a BYOK openai key', () => {
    const r = resolveAi('codex', 'key', 'sk-xxx', '');
    expect(r.keyPost).toEqual({ endpoint: 'ai-keys', provider: 'openai', apiKey: 'sk-xxx' });
    expect(r.preferredAiProvider).toBe('openai');
  });

  it('carries the picked model as a bare preferredAiModel for the key method', () => {
    const r = resolveAi('claude', 'key', 'sk-ant-xxx', 'claude-sonnet-4-6');
    expect(r.preferredAiModel).toBe('claude-sonnet-4-6');
    // No "local:" prefix on the key path (that prefix is only for url/local).
    expect(r.preferredAiModel).not.toContain('local:');
  });

  it('leaves preferredAiModel null on the key method when no model is picked', () => {
    expect(resolveAi('codex', 'key', 'sk-xxx', '').preferredAiModel).toBeNull();
  });

  it('maps google + key to a BYOK google key (unlocks live translation)', () => {
    const r = resolveAi('google', 'key', 'AIza-xxx', '');
    expect(r.keyPost).toEqual({ endpoint: 'ai-keys', provider: 'google', apiKey: 'AIza-xxx' });
    expect(r.preferredAiProvider).toBe('google');
  });

  it('maps cloud LLM key cards (xai/deepseek/mistral/groq/nvidia) to their registry id', () => {
    for (const p of ['meta', 'xai', 'deepseek', 'mistral', 'groq', 'nvidia']) {
      const r = resolveAi(p, 'key', `${p}-key`, '');
      expect(r.preferredAiProvider).toBe(p);
      expect(r.keyPost).toEqual({ endpoint: 'ai-keys', provider: p, apiKey: `${p}-key` });
    }
    expect(resolveAi('xai', 'key', 'xai-key', 'grok-4').preferredAiModel).toBe('grok-4');
  });

  it('maps the CLI method to the keyless claude-code backend (no key, infra set)', () => {
    const r = resolveAi('claude', 'cli', '', '');
    expect(r.keyPost).toBeNull();
    expect(r.infra).toEqual({ aiProvider: 'claude-code' });
    expect(r.preferredAiProvider).toBe('claude-code');
    expect(r.preferredAiModel).toBeNull();
  });

  it('carries the picked claude-code model for the CLI method', () => {
    const r = resolveAi('claude', 'cli', '', 'claude-code:opus#effort=xhigh');
    expect(r.preferredAiProvider).toBe('claude-code');
    expect(r.preferredAiModel).toBe('claude-code:opus#effort=xhigh');
    expect(r.infra).toEqual({
      aiProvider: 'claude-code',
      aiModel: 'claude-code:opus#effort=xhigh',
    });
  });

  it('maps codex + cli to the keyless Codex backend', () => {
    const r = resolveAi('codex', 'cli', '', 'codex:gpt-5.5#effort=xhigh');
    expect(r.keyPost).toBeNull();
    expect(r.preferredAiProvider).toBe('codex');
    expect(r.preferredAiModel).toBe('codex:gpt-5.5#effort=xhigh');
    expect(r.infra).toEqual({ aiProvider: 'codex', aiModel: 'codex:gpt-5.5#effort=xhigh' });
  });

  it('uses the Codex configured-default sentinel when no CLI model is picked', () => {
    const r = resolveAi('codex', 'cli', '', '');
    expect(r.preferredAiProvider).toBe('codex');
    expect(r.preferredAiModel).toBe('codex');
    expect(r.infra).toEqual({ aiProvider: 'codex' });
  });

  it('maps a local/custom URL to the local provider with base URL + model', () => {
    const r = resolveAi('local', 'url', 'http://localhost:11434/v1', 'qwen3');
    expect(r.keyPost).toBeNull();
    expect(r.infra).toEqual({
      aiProvider: 'local',
      aiBaseUrl: 'http://localhost:11434/v1',
      aiModel: 'qwen3',
    });
    expect(r.preferredAiModel).toBe('local:qwen3');
  });

  it('omits the model from local infra when none was captured', () => {
    const r = resolveAi('custom', 'url', 'https://host/v1', '');
    expect(r.infra).toEqual({ aiProvider: 'local', aiBaseUrl: 'https://host/v1' });
    expect(r.infra.aiModel).toBeUndefined();
    expect(r.preferredAiModel).toBeNull();
  });

  it('resolves to nothing when no method/value is provided', () => {
    const r = resolveAi('claude', null, '', '');
    expect(r.keyPost).toBeNull();
    expect(r.infra).toEqual({});
    expect(r.preferredAiProvider).toBeNull();
  });

  it('keeps the selected AI provider and model when reusing a saved key', () => {
    expect(resolveAi('claude', 'key', '', 'selected-model')).toMatchObject({
      keyPost: null,
      preferredAiProvider: 'anthropic',
      preferredAiModel: 'selected-model',
    });
  });
});

describe('resolveLiveTranslateKey', () => {
  it('routes the optional live conversation key to the Google AI-key store', () => {
    expect(resolveLiveTranslateKey(' AIza-live ')).toEqual({
      endpoint: 'ai-keys',
      provider: 'google',
      apiKey: 'AIza-live',
    });
  });

  it('does not post an empty optional live conversation key', () => {
    expect(resolveLiveTranslateKey('  ')).toBeNull();
  });
});

describe('welcome provider ID normalization', () => {
  it('keeps welcome TTS IDs aligned with backend TTS provider IDs', () => {
    expect(resolveWelcomeTtsProviderId('cartesia')).toBe('cartesia');
    expect(resolveWelcomeTtsProviderId('qwen')).toBe('qwen');
    expect(resolveWelcomeTtsProviderId('google')).toBe('google');
    expect(resolveWelcomeSttProviderId('google')).toBe('google');
    expect(resolveWelcomeTtsProviderId('kokoro')).toBe('kokoro');
    expect(resolveWelcomeTtsProviderId('unknown')).toBeNull();
  });

  it('maps welcome STT display IDs to backend STT provider IDs', () => {
    expect(resolveWelcomeSttProviderId('whisper')).toBe('local');
    expect(resolveWelcomeSttProviderId('assembly')).toBe('assemblyai');
    for (const p of [
      'deepgram',
      'elevenlabs',
      'openai',
      'cartesia',
      'groq',
      'gladia',
      'speechmatics',
    ]) {
      expect(resolveWelcomeSttProviderId(p)).toBe(p);
    }
  });
});

describe('resolveTts', () => {
  it('shares the Google text credential across speech, transcription and live conversation', () => {
    const shared = resolveLiveTranslateKey('studio');
    expect(resolveTts('google', 'studio', '').keyPost).toEqual(shared);
    expect(resolveStt('google', 'studio', '').keyPost).toEqual(shared);
  });

  it('keeps the selected Qwen rate with the speech model', () => {
    const model = 'qwen-audio-3.1-tts-flash@0.85';
    expect(resolveTts('qwen', 'region', '', model)).toMatchObject({
      keyPost: { endpoint: 'byok', provider: 'qwen', apiKey: 'region' },
      preferredTtsProvider: 'qwen',
      preferredTtsModel: model,
    });
  });

  it('maps kokoro to the keyless local provider (infra + base URL, no key)', () => {
    const r = resolveTts('kokoro', '', 'http://localhost:8000');
    expect(r.keyPost).toBeNull();
    expect(r.infra).toEqual({ ttsProvider: 'kokoro', ttsBaseUrl: 'http://localhost:8000' });
    expect(r.preferredTtsProvider).toBe('kokoro');
  });

  it('maps local to the generic keyless sidecar provider', () => {
    const r = resolveTts('local', '', 'http://localhost:8000');
    expect(r.keyPost).toBeNull();
    expect(r.infra).toEqual({ ttsProvider: 'local', ttsBaseUrl: 'http://localhost:8000' });
    expect(r.preferredTtsProvider).toBe('local');
  });

  it('uses the local TTS default when the welcome field is blank', () => {
    const r = resolveTts('local', '', '');
    expect(r.infra).toEqual({ ttsProvider: 'local', ttsBaseUrl: DEFAULT_LOCAL_TTS_BASE_URL });
  });

  it('routes a cloud TTS key to the BYOK store and sets it as the provider', () => {
    const r = resolveTts('elevenlabs', 'xi-key', '');
    expect(r.keyPost).toEqual({ endpoint: 'byok', provider: 'elevenlabs', apiKey: 'xi-key' });
    expect(r.preferredTtsProvider).toBe('elevenlabs');
    expect(r.infra).toEqual({ ttsProvider: 'elevenlabs' });
  });

  it('omits the key post when no cloud TTS key was entered', () => {
    const r = resolveTts('cartesia', '', '');
    expect(r.keyPost).toBeNull();
    expect(r.preferredTtsProvider).toBe('cartesia');
  });

  it('carries the picked TTS model', () => {
    const r = resolveTts('cartesia', 'sk_car_x', '', 'sonic-3.5');
    expect(r.preferredTtsModel).toBe('sonic-3.5');
  });

  it('routes optional Cartesia usage metadata with the BYOK key', () => {
    const r = resolveTts('cartesia', 'sk_car_x', '', 'sonic-3.5', {
      adminApiKey: ' sk_car_admin_x ',
      usagePlan: 'pro',
      monthlyCreditLimit: '1000000',
      billingResetDay: '1',
    });

    expect(r.keyPost).toEqual({
      endpoint: 'byok',
      provider: 'cartesia',
      apiKey: 'sk_car_x',
      extra: {
        adminApiKey: 'sk_car_admin_x',
        usagePlan: 'pro',
        monthlyCreditLimit: '1000000',
        billingResetDay: '1',
      },
    });
  });

  it('leaves preferredTtsModel null for keyless local providers', () => {
    expect(resolveTts('kokoro', '', '').preferredTtsModel).toBeNull();
  });
});

describe('resolveStt', () => {
  it('maps whisper to the keyless local STT server (infra + base URL)', () => {
    const r = resolveStt('whisper', '', 'http://localhost:8000/v1');
    expect(r.keyPost).toBeNull();
    expect(r.infra).toEqual({ sttProvider: 'local', sttBaseUrl: 'http://localhost:8000/v1' });
  });

  it('maps the local STT sidecar option to the keyless local STT server', () => {
    const r = resolveStt('local', '', 'http://localhost:8001/v1');
    expect(r.keyPost).toBeNull();
    expect(r.infra).toEqual({ sttProvider: 'local', sttBaseUrl: 'http://localhost:8001/v1' });
  });

  it('uses the local STT default when the welcome field is blank', () => {
    const r = resolveStt('local', '', '');
    expect(r.infra).toEqual({ sttProvider: 'local', sttBaseUrl: DEFAULT_LOCAL_STT_BASE_URL });
  });

  it('remaps the assembly label to the assemblyai provider (AI-key store)', () => {
    const r = resolveStt('assembly', 'aai_key', '');
    expect(r.keyPost).toEqual({ endpoint: 'ai-keys', provider: 'assemblyai', apiKey: 'aai_key' });
    expect(r.infra).toEqual({ sttProvider: 'assemblyai' });
  });

  it('routes an ElevenLabs STT key to the BYOK store (not the AI-key store)', () => {
    const r = resolveStt('elevenlabs', 'xi-key', '');
    expect(r.keyPost).toEqual({ endpoint: 'byok', provider: 'elevenlabs', apiKey: 'xi-key' });
    expect(r.infra).toEqual({ sttProvider: 'elevenlabs' });
  });

  it('routes deepgram/openai STT keys to the AI-key store', () => {
    expect(resolveStt('deepgram', 'dg_k', '').keyPost).toEqual({
      endpoint: 'ai-keys',
      provider: 'deepgram',
      apiKey: 'dg_k',
    });
    expect(resolveStt('openai', 'sk-k', '').keyPost).toEqual({
      endpoint: 'ai-keys',
      provider: 'openai',
      apiKey: 'sk-k',
    });
  });

  it('routes a Cartesia Ink STT key to the BYOK store (shared with Cartesia TTS)', () => {
    const r = resolveStt('cartesia', 'sk_car_k', '');
    expect(r.keyPost).toEqual({ endpoint: 'byok', provider: 'cartesia', apiKey: 'sk_car_k' });
    expect(r.preferredSttProvider).toBe('cartesia');
  });

  it('routes groq/gladia/speechmatics STT keys to the AI-key store', () => {
    for (const p of ['groq', 'gladia', 'speechmatics']) {
      expect(resolveStt(p, `${p}_k`, '').keyPost).toEqual({
        endpoint: 'ai-keys',
        provider: p,
        apiKey: `${p}_k`,
      });
    }
  });

  it('carries the picked STT model and the resolved provider', () => {
    const r = resolveStt('assembly', 'aai_key', '', 'universal-3-pro');
    expect(r.preferredSttProvider).toBe('assemblyai');
    expect(r.preferredSttModel).toBe('universal-3-pro');
  });

  it('leaves preferredSttModel null for the keyless local STT server', () => {
    const r = resolveStt('whisper', '', '');
    expect(r.preferredSttProvider).toBe('local');
    expect(r.preferredSttModel).toBeNull();
  });
});

describe('model provider id helpers', () => {
  it('maps wizard AI ids to their registry provider for the key method', () => {
    expect(aiModelProviderId('claude')).toBe('anthropic');
    expect(aiModelProviderId('codex')).toBe('openai');
    expect(aiModelProviderId('local')).toBeNull();
    expect(aiModelProviderId('custom')).toBeNull();
  });

  it('maps cloud LLM wizard ids to their registry provider', () => {
    for (const p of ['google', 'meta', 'xai', 'deepseek', 'mistral', 'groq', 'nvidia']) {
      expect(aiModelProviderId(p)).toBe(p);
    }
  });

  it('maps wizard STT ids to their registry provider', () => {
    expect(sttModelProviderId('whisper')).toBe('local');
    expect(sttModelProviderId('assembly')).toBe('assemblyai');
    for (const p of ['deepgram', 'elevenlabs', 'cartesia', 'groq', 'gladia', 'speechmatics']) {
      expect(sttModelProviderId(p)).toBe(p);
    }
  });
});

describe('resolveVisualCue', () => {
  it('routes Pexels to the visual cue key store', () => {
    expect(resolveVisualCue('pexels', ' pexels-key ')).toEqual({
      provider: 'pexels',
      keyPost: { endpoint: 'visual-cues', provider: 'pexels', apiKey: 'pexels-key' },
    });
  });

  it('keeps visual cues optional when disabled or blank', () => {
    expect(resolveVisualCue('off', 'pexels-key')).toEqual({ provider: 'off', keyPost: null });
    expect(resolveVisualCue('pexels', '  ')).toEqual({ provider: 'pexels', keyPost: null });
  });
});
