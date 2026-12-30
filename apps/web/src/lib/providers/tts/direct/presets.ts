import { normalizeSottoLanguageCode } from '../../../speech-language-support';
import { convertInlineAudioTags } from '../../../tts-expression-mapper';
import { supportsLanguage } from '../../../tts-language-support';
import type { VoiceMatchMetadata } from '../../../voice-pool';
import type { SpeechParams } from '../../tts';
import { getProviderMeta } from '../../tts-registry';
import { GEMINI_VOICE_POOL, QWEN_VOICE_POOL, selectVoicePairFromPool } from '../../tts-voices';

const pools = { google: GEMINI_VOICE_POOL, qwen: QWEN_VOICE_POOL };

export function presetVoice(
  provider: keyof typeof pools,
  speaker: string,
  episodeId = 'default',
  metadata?: VoiceMatchMetadata
): string {
  const pair = selectVoicePairFromPool(pools[provider], episodeId, metadata);
  return (speaker === 'HOST' || speaker === 'GUEST' ? pair.host : pair.expert).id;
}

export function presetSpeech(provider: keyof typeof pools, model: string, params: SpeechParams) {
  params.signal?.throwIfAborted();
  const meta = getProviderMeta(provider);
  if (!pools[provider].some((voice) => voice.id === params.voiceId))
    throw new Error(`Unknown ${meta.displayName} voice`);
  const language = normalizeSottoLanguageCode(params.language);
  if (!supportsLanguage(provider, model, language))
    throw new Error(`${meta.displayName} does not support this language`);
  const text = convertInlineAudioTags(params.text, provider).trim();
  if (!text || text.length > meta.maxSegmentChars)
    throw new Error(`Invalid ${meta.displayName} speech length`);
  return { text, voice: params.voiceId, language };
}
