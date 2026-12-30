import type { ProviderTransport } from 'thesidedoor-core/providers/transport';
import { z } from 'zod';
import { detectAudioFormat } from '../../../audio-format';
import type { VoiceMatchMetadata } from '../../../voice-pool';
import { GEMINI_INTERACTIONS, geminiSpeechContent } from '../../speech/gemini';
import { decodeSpeechAudio } from '../../speech/inline';
import type { SpeechParams, TtsProvider } from '../../tts';
import { assertTtsModelAvailable, getProviderMeta } from '../../tts-registry';
import { presetSpeech, presetVoice } from './presets';

const audioContent = z.object({ type: z.literal('audio'), data: z.string() });

// Reject clipped RIFF files even if their first twelve bytes still identify a WAV.
function completeWave(audio: Buffer): boolean {
  if (detectAudioFormat(audio).ext !== 'wav' || audio.readUInt32LE(4) !== audio.length - 8)
    return false;
  let offset = 12;
  let format = false;
  let samples = false;
  while (offset + 8 <= audio.length) {
    const id = audio.toString('ascii', offset, offset + 4);
    const length = audio.readUInt32LE(offset + 4);
    if (id === 'fmt ' && length >= 16) format = true;
    if (id === 'data' && length > 0) samples = true;
    offset += 8 + length + (length % 2);
  }
  return offset === audio.length && format && samples;
}

export class GeminiTtsProvider implements TtsProvider {
  static readonly speechEndpoint = GEMINI_INTERACTIONS;
  readonly providerId = 'google';

  constructor(
    private readonly apiKey: string,
    private readonly transport: ProviderTransport,
    private readonly model = getProviderMeta('google').defaultModel
  ) {
    if (!apiKey.trim()) throw new Error('Google speech requires an API key');
    assertTtsModelAvailable('google', model);
  }

  getModelId() {
    return this.model;
  }

  getVoiceId(speaker: string, episodeId?: string, metadata?: VoiceMatchMetadata) {
    return presetVoice(this.providerId, speaker, episodeId, metadata);
  }

  async generateSpeech(params: SpeechParams): Promise<Buffer> {
    const { voice, text } = presetSpeech(this.providerId, this.model, params);
    const content = await geminiSpeechContent(
      this.transport,
      params,
      this.apiKey,
      {
        model: this.model,
        input: [{ type: 'user_input', content: [{ type: 'text', text }] }],
        response_format: { type: 'audio' },
        generation_config: { speech_config: [{ voice }] },
      },
      34 * 1024 * 1024
    );
    const part = audioContent.safeParse(content[0]);
    if (!part.success || content.length !== 1) throw new Error('Expected one Gemini audio output');
    const audio = decodeSpeechAudio(part.data.data);
    if (!completeWave(audio)) throw new Error('Invalid Gemini WAV audio');
    return audio;
  }
}
