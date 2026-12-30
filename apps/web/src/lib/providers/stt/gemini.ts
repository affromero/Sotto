import type { ProviderTransport } from 'thesidedoor-core/providers/transport';
import { z } from 'zod';
import { detectAudioFormat, isRecognizedAudio } from '../../audio-format';
import {
  fromSttProviderLanguageCode,
  toSttProviderLanguageCode,
} from '../../speech-language-support';
import { geminiSpeechContent } from '../speech/gemini';
import type { SttProvider, SttTranscriptionOptions, TranscriptionResult } from '../stt';
import { getSttProviderMeta, supportsSttLanguage } from '../stt-registry';

const offset = z
  .string()
  .regex(/^\d{1,8}(?:\.\d{1,9})?s$/)
  .transform((value) => Number(value.slice(0, -1)));
const wordInfo = z.object({
  text: z.string().min(1).optional(),
  start_index: z.int().nonnegative().optional(),
  end_index: z.int().nonnegative().optional(),
  start_offset: offset,
  end_offset: offset,
  language_code: z.string().optional(),
});
const transcript = z.array(
  z.object({
    type: z.literal('text'),
    text: z.string(),
    annotations: z.array(z.looseObject({ type: z.string() })).optional(),
  })
);

function wordText(info: z.infer<typeof wordInfo>, bytes: Buffer) {
  const { start_index: start, end_index: end, text } = info;
  if (start === undefined && end === undefined && text) return text;
  if (start === undefined || end === undefined || start >= end || end > bytes.length)
    throw new Error('Invalid Gemini word offsets');
  // The API indexes UTF-8 bytes within this content part, including preceding punctuation.
  const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start, end));
  if (!value || (text !== undefined && text !== value)) throw new Error('Invalid Gemini word text');
  return value;
}

function decodeTranscript(content: unknown[]): TranscriptionResult {
  const parsed = transcript.safeParse(content);
  if (!parsed.success) throw new Error('Invalid Gemini transcript');
  const words: NonNullable<TranscriptionResult['words']> = [];
  const segments: TranscriptionResult['segments'] = [];
  const languages = new Map<string, number>();
  let missingTiming = false;
  for (const part of parsed.data) {
    const first = words.length;
    const bytes = Buffer.from(part.text);
    for (const annotation of part.annotations ?? []) {
      if (annotation.type !== 'word_info') continue;
      const info = wordInfo.safeParse(annotation);
      if (!info.success) throw new Error('Invalid Gemini word annotation');
      const { start_offset: start, end_offset: end, language_code: code } = info.data;
      if (end < start || start < (words.at(-1)?.start ?? 0) || end < (words.at(-1)?.end ?? 0))
        throw new Error('Invalid Gemini word timing');
      const language = fromSttProviderLanguageCode('google', code);
      if (language) languages.set(language, (languages.get(language) ?? 0) + 1);
      words.push({ word: wordText(info.data, bytes), start, end });
    }
    if (words.length > first) {
      segments.push({
        start: words[first].start,
        end: words[words.length - 1].end,
        text: part.text,
      });
    } else if (/[\p{L}\p{N}]/u.test(part.text)) {
      missingTiming = true;
    }
  }
  const text = parsed.data
    .map((part) => part.text)
    .join(' ')
    .trim();
  if (!text) throw new Error('Gemini returned an empty transcript');
  if (missingTiming && words.length) throw new Error('Gemini returned partial word timing');
  const language = [...languages].sort((a, b) => b[1] - a[1])[0]?.[0];
  return { text, segments, words, language };
}

export class GeminiTranscribeProvider implements SttProvider {
  constructor(
    private readonly apiKey: string,
    private readonly transport: ProviderTransport,
    private readonly model = getSttProviderMeta('google').defaultModel
  ) {
    if (!apiKey.trim()) throw new Error('Google transcription requires an API key');
    if (model !== getSttProviderMeta('google').defaultModel)
      throw new Error('Unknown Google transcription model');
  }

  async transcribe(
    audio: Buffer,
    options: SttTranscriptionOptions = {}
  ): Promise<TranscriptionResult> {
    options.signal?.throwIfAborted();
    // Leave room for base64 and JSON in a 20 MiB inline request.
    if (audio.length > 14 * 1024 * 1024) throw new Error('Gemini inline audio exceeds 14 MiB');
    if (!isRecognizedAudio(audio)) throw new Error('Unrecognized audio for Gemini transcription');
    if (!supportsSttLanguage('google', this.model, options.language))
      throw new Error('Unsupported Gemini transcription language');
    const language = toSttProviderLanguageCode('google', options.language);
    const format = detectAudioFormat(audio);
    const content = await geminiSpeechContent(
      this.transport,
      options,
      this.apiKey,
      {
        model: this.model,
        input: [
          {
            type: 'audio',
            mime_type: format.ext === 'm4a' ? 'audio/m4a' : format.mime,
            data: audio.toString('base64'),
          },
        ],
        generation_config: {
          transcription_config: {
            ...(language && { language_codes: [language] }),
            mode: { type: 'verbatim', timestamp_granularities: ['word'] },
          },
        },
      },
      4 * 1024 * 1024
    );
    return decodeTranscript(content);
  }
}
