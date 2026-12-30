/**
 * Maps the welcome wizard's display provider IDs to the real backend registry /
 * infra IDs, and routes each captured key to the correct store. The wizard's
 * labels are NOT the registry IDs (e.g. "whisper" -> local STT, "assembly" ->
 * assemblyai, "claude"/"codex" -> anthropic/openai or the keyless claude-code
 * CLI), so this is the single source of truth for the translation.
 *
 * Pure functions, no I/O — unit-tested. The wizard calls these to decide which
 * keys to POST (to /api/v1/settings/ai-keys, /api/v1/settings/byok, or
 * /api/v1/settings/visual-cues), which per-user preferences to save, and — for
 * the owner — which server-infra fields to set.
 *
 * No availability-based fallback: each result reflects exactly what the learner
 * selected. No secrets are embedded here.
 */

import { providerCredentials } from 'thesidedoor-core/providers/catalog';
import { ttsUsesAiCredentials } from '@/lib/providers/shared/credential-fields';

export type AiMethod = 'cli' | 'key' | 'url' | null;

export function welcomeVoiceCredentialFields(provider: string) {
  return providerCredentials(resolveWelcomeTtsProviderId(provider) ?? provider, 'speech');
}

export function welcomeVoiceCredentialExtras(provider: string, keys: Record<string, string>) {
  const metadata = welcomeVoiceCredentialFields(provider);
  return Object.fromEntries(
    [...metadata.fields, ...metadata.configurationFields]
      .filter((field) => field.id !== 'apiKey')
      .flatMap((field) => {
        const value = keys[`${provider}:${field.id}`]?.trim();
        return value ? [[field.id, value]] : [];
      })
  );
}

/** A provider key to POST. `endpoint` selects the validated settings route. */
export interface KeyPost {
  endpoint: 'ai-keys' | 'byok' | 'visual-cues';
  provider: string;
  apiKey: string;
  /** Reviewed server URL carried separately from the credential's saved fields. */
  baseUrl?: string;
  extra?: Record<string, string>;
}

export interface AiResolution {
  keyPost: KeyPost | null;
  preferredAiProvider: string | null;
  preferredAiModel: string | null;
  /** Owner server-infra (persisted only for the owner). */
  infra: { aiProvider?: string; aiBaseUrl?: string; aiModel?: string };
}

export interface TtsResolution {
  keyPost: KeyPost | null;
  preferredTtsProvider: string | null;
  preferredTtsModel: string | null;
  infra: { ttsProvider?: string; ttsBaseUrl?: string };
}

export interface SttResolution {
  keyPost: KeyPost | null;
  preferredSttProvider: string | null;
  preferredSttModel: string | null;
  infra: { sttProvider?: string; sttBaseUrl?: string };
}

export interface VisualCueResolution {
  keyPost: KeyPost | null;
  provider: 'pexels' | 'off';
}

export const DEFAULT_LOCAL_TTS_BASE_URL = 'http://localhost:8000';
export const DEFAULT_LOCAL_STT_BASE_URL = 'http://localhost:8001/v1';

function clean(v: string | undefined | null): string {
  return (v ?? '').trim();
}

export function resolveWelcomeTtsProviderId(ttsId: string): string | null {
  if (
    ttsId === 'google' ||
    ttsId === 'qwen' ||
    ttsId === 'elevenlabs' ||
    ttsId === 'hume' ||
    ttsId === 'openai' ||
    ttsId === 'cartesia' ||
    ttsId === 'fish'
  ) {
    return ttsId;
  }
  if (ttsId === 'kokoro' || ttsId === 'local') return ttsId;
  return null;
}

export function resolveWelcomeSttProviderId(sttId: string): string | null {
  if (sttId === 'whisper') return 'local';
  if (sttId === 'assembly') return 'assemblyai';
  if (
    sttId === 'google' ||
    sttId === 'local' ||
    sttId === 'deepgram' ||
    sttId === 'elevenlabs' ||
    sttId === 'openai' ||
    sttId === 'together' ||
    sttId === 'cartesia' ||
    sttId === 'groq' ||
    sttId === 'gladia' ||
    sttId === 'speechmatics'
  ) {
    return sttId;
  }
  return null;
}

/**
 * The AI registry provider whose models back a key-method selection for a wizard
 * provider id (claude → anthropic, codex → openai). null for CLI/local/custom,
 * which don't pick from the registry model list. Mirrors the mapping in resolveAi.
 */
export function aiModelProviderId(wizardId: string): string | null {
  if (wizardId === 'claude') return 'anthropic';
  if (wizardId === 'codex') return 'openai';
  // Cloud LLM cards use their registry id directly (google + the OpenAI-compatible
  // providers). local/custom return null (free-text model, not a registry picker).
  if (['google', 'meta', 'xai', 'deepseek', 'mistral', 'groq', 'nvidia'].includes(wizardId)) {
    return wizardId;
  }
  return null;
}

/** The STT registry provider id for a wizard STT id (whisper → local, assembly → assemblyai). */
export function sttModelProviderId(wizardId: string): string {
  return wizardId === 'whisper' ? 'local' : wizardId === 'assembly' ? 'assemblyai' : wizardId;
}

/**
 * AI agent → backend.
 *   claude+key → BYOK anthropic;  codex+key → BYOK openai;  google+key → BYOK google
 *   claude+cli → keyless infra aiProvider=claude-code
 *   codex+cli  → keyless infra aiProvider=codex
 *   local/custom+url → infra aiProvider=local (+ base URL, + model)
 */
export function resolveAi(
  provider: string,
  method: AiMethod,
  value: string,
  model: string,
  apiKey?: string
): AiResolution {
  const selectedModel = clean(model);
  const suppliedValue = clean(value);
  const empty: AiResolution = {
    infra: {},
    preferredAiModel: null,
    preferredAiProvider: null,
    keyPost: null,
  };
  switch (method) {
    case 'url': {
      if (!suppliedValue) return empty;
      const secret = clean(apiKey);
      const configuration: AiResolution['infra'] = {
        aiProvider: 'local',
        aiBaseUrl: suppliedValue,
      };
      if (selectedModel) configuration.aiModel = selectedModel;
      return {
        ...empty,
        infra: configuration,
        preferredAiProvider: 'local',
        preferredAiModel: selectedModel ? ['local', selectedModel].join(':') : null,
        keyPost: secret
          ? { apiKey: secret, baseUrl: suppliedValue, provider: 'local', endpoint: 'ai-keys' }
          : null,
      };
    }
    case 'cli': {
      const backend = provider === 'codex' ? 'codex' : provider === 'agy' ? 'agy' : 'claude-code';
      const configuration: AiResolution['infra'] = { aiProvider: backend };
      if (selectedModel) configuration.aiModel = selectedModel;
      return {
        ...empty,
        infra: configuration,
        preferredAiProvider: backend,
        preferredAiModel:
          selectedModel || (backend === 'codex' || backend === 'agy' ? backend : null),
      };
    }
    case 'key': {
      const account = aiModelProviderId(provider) ?? 'openai';
      return {
        ...empty,
        preferredAiProvider: account,
        preferredAiModel: selectedModel || null,
        keyPost: suppliedValue
          ? { provider: account, apiKey: suppliedValue, endpoint: 'ai-keys' }
          : null,
      };
    }
    default:
      return empty;
  }
}

/** Optional Google key used only to unlock Gemini Live translation. */
export function resolveLiveTranslateKey(apiKey: string): KeyPost | null {
  const key = clean(apiKey);
  return key ? { endpoint: 'ai-keys', provider: 'google', apiKey: key } : null;
}

/**
 * TTS → backend. The welcome TTS IDs already match TtsProviderId. Kokoro and
 * local are keyless local providers (infra + base URL); the rest take a BYOK key.
 */
export function resolveTts(
  ttsId: string,
  apiKey: string,
  baseUrl: string,
  model?: string,
  extra?: Record<string, string>
): TtsResolution {
  const resolvedId = resolveWelcomeTtsProviderId(ttsId) ?? ttsId;

  if (resolvedId === 'kokoro' || resolvedId === 'local') {
    const u = clean(baseUrl) || DEFAULT_LOCAL_TTS_BASE_URL;
    return {
      keyPost: null,
      preferredTtsProvider: resolvedId,
      preferredTtsModel: null,
      infra: { ttsProvider: resolvedId, ...(u && { ttsBaseUrl: u }) },
    };
  }

  const key = clean(apiKey);
  const cleanedExtra =
    extra &&
    Object.fromEntries(
      Object.entries(extra)
        .map(([field, value]) => [field, clean(value)])
        .filter(([, value]) => value)
    );
  const usableExtra =
    cleanedExtra && Object.keys(cleanedExtra).length > 0 ? { extra: cleanedExtra } : {};

  return {
    keyPost: key
      ? {
          endpoint: ttsUsesAiCredentials(resolvedId) ? 'ai-keys' : 'byok',
          provider: resolvedId,
          apiKey: key,
          ...usableExtra,
        }
      : null,
    preferredTtsProvider: resolvedId,
    preferredTtsModel: clean(model) || null,
    infra: { ttsProvider: resolvedId },
  };
}

/**
 * STT → backend. "whisper" and "local" are keyless local servers (infra + base URL);
 * "assembly" → assemblyai. ElevenLabs and Cartesia keys live in the TTS/BYOK store;
 * every other cloud STT key lives in the AI-key store (matching resolveSttProvider).
 */
export function resolveStt(
  sttId: string,
  apiKey: string,
  baseUrl: string,
  model?: string
): SttResolution {
  const resolvedId = resolveWelcomeSttProviderId(sttId) ?? sttModelProviderId(sttId);

  if (resolvedId === 'local') {
    const u = clean(baseUrl) || DEFAULT_LOCAL_STT_BASE_URL;
    return {
      keyPost: null,
      preferredSttProvider: 'local',
      preferredSttModel: null,
      infra: { sttProvider: 'local', ...(u && { sttBaseUrl: u }) },
    };
  }

  const key = clean(apiKey);
  const endpoint = resolvedId === 'elevenlabs' || resolvedId === 'cartesia' ? 'byok' : 'ai-keys';
  return {
    keyPost: key ? { endpoint, provider: resolvedId, apiKey: key } : null,
    preferredSttProvider: resolvedId,
    preferredSttModel: clean(model) || null,
    infra: { sttProvider: resolvedId },
  };
}

/** Visual cue provider → encrypted visual-cue key store. */
export function resolveVisualCue(provider: string, apiKey: string): VisualCueResolution {
  const selected = provider === 'off' ? 'off' : 'pexels';
  const key = clean(apiKey);
  return {
    provider: selected,
    keyPost:
      selected === 'pexels' && key
        ? { endpoint: 'visual-cues', provider: 'pexels', apiKey: key }
        : null,
  };
}
