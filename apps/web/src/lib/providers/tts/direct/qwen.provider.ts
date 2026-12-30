import type { ProviderTransport } from 'thesidedoor-core/providers/transport';
import { z } from 'zod';
import { detectAudioFormat, isRecognizedAudio } from '../../../audio-format';
import type { VoiceMatchMetadata } from '../../../voice-pool';
import { decodeSpeechAudio, parseSpeechJson, postInlineSpeech } from '../../speech/inline';
import type { SpeechParams, TtsProvider } from '../../tts';
import { getProviderMeta } from '../../tts-registry';
import { presetSpeech, presetVoice } from './presets';

const result = z.object({
  output: z.object({
    type: z.enum(['sentence-begin', 'sentence-synthesis', 'sentence-end']).optional(),
    audio: z.object({ data: z.string() }).optional(),
    finish_reason: z.enum(['null', 'stop']).nullable(),
  }),
});

/** DashScope sends one JSON data line per event. The final URL is never requested. */
function streamingAudio(body: string, onSettled?: () => void): Buffer {
  const chunks: string[] = [];
  let start = -1;
  let complete = false;
  for (const line of body.matchAll(/^data:([^\r\n]*)/gm)) {
    const event = result.safeParse(parseSpeechJson(line[1]));
    if (!event.success || complete) throw new Error('Invalid Qwen speech event');
    const output = event.data.output;
    if (output.finish_reason === 'stop') {
      if (start !== -1 || output.type) throw new Error('Incomplete Qwen sentence');
      complete = true;
    } else if (output.type === 'sentence-begin' && start === -1) {
      start = chunks.length;
    } else if (output.type === 'sentence-synthesis' && start >= 0 && output.audio?.data) {
      chunks.push(output.audio.data);
    } else if (output.type === 'sentence-end' && start >= 0 && chunks.length > start) {
      start = -1;
    } else {
      throw new Error('Invalid Qwen speech sequence');
    }
  }
  if (!complete || !chunks.length) throw new Error('Incomplete Qwen speech stream');
  // A complete event sequence settles the remote call even if local decoding fails.
  onSettled?.();
  const audio = Buffer.concat(chunks.map(decodeSpeechAudio));
  if (!isRecognizedAudio(audio) || detectAudioFormat(audio).ext !== 'mp3')
    throw new Error('Invalid Qwen MP3 audio');
  return audio;
}

export class QwenTtsProvider implements TtsProvider {
  static readonly speechEndpoint =
    'https://dashscope-intl.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
  readonly providerId = 'qwen';
  private readonly synthesis: { model: string; rate: number };

  constructor(
    private readonly apiKey: string,
    private readonly transport: ProviderTransport,
    private readonly model = getProviderMeta('qwen').defaultModel
  ) {
    if (!apiKey.trim()) throw new Error('Qwen requires an API key');
    const selected = getProviderMeta('qwen').models.find((entry) => entry.id === model);
    if (!selected?.synthesis) throw new Error('Unknown Qwen speech model or pace');
    this.synthesis = { ...selected.synthesis };
  }

  getModelId() {
    return this.model;
  }

  getVoiceId(speaker: string, episodeId?: string, metadata?: VoiceMatchMetadata) {
    return presetVoice(this.providerId, speaker, episodeId, metadata);
  }

  async generateSpeech(params: SpeechParams): Promise<Buffer> {
    const { text, voice, language } = presetSpeech(this.providerId, this.model, params);
    const body = await postInlineSpeech(
      this.transport,
      params,
      QwenTtsProvider.speechEndpoint,
      { Authorization: `Bearer ${this.apiKey}`, 'X-DashScope-SSE': 'enable' },
      {
        model: this.synthesis.model,
        input: {
          text,
          voice,
          rate: this.synthesis.rate,
          format: 'mp3',
          sample_rate: 24000,
          ...(language && { language_hints: [language] }),
        },
      },
      16 * 1024 * 1024
    );
    return streamingAudio(body, params.onSettled);
  }
}
