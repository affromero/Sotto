/**
 * Kokoro TTS provider — keyless, self-hosted local TTS via the Kokoro FastAPI
 * sidecar (services/local-tts).
 *
 * The saved provider selection and base URL point at the sidecar. Missing
 * configuration raises a clear error.
 *
 * Sidecar contract (see services/local-tts/README.md):
 *   POST {baseUrl}/tts  body { text, voice, language? } -> audio/wav bytes
 *   GET  {baseUrl}/voices
 *   GET  {baseUrl}/health
 *
 * Keyless sidecars ignore auth. A saved credential is sent as a Bearer token
 * when the sidecar sits behind an authenticated reverse proxy.
 */
import { logger } from '../../logger';
import { settleSynchronousProviderResponse, type TtsProvider, type SpeechParams } from '../tts';
import type { TtsProviderId } from '../tts-registry';
import { selectVoicePairFromPool, type ProviderVoice } from '../tts-voices';
import type { VoiceMatchMetadata } from '../../voice-pool';
import type { ProviderTransport } from 'thesidedoor-core/providers/transport';
import type { LocalTtsConnection } from '@/lib/providers/shared/local-tts-connection';

// HOST/GUEST → host voice slot; EXPERT/SKEPTIC → expert slot.
const SPEAKER_VOICE_HOST_SET = new Set(['HOST', 'GUEST']);

export class KokoroProvider implements TtsProvider {
  readonly providerId: TtsProviderId = 'kokoro';
  private readonly endpoint: string;
  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly voices: ProviderVoice[];

  constructor(
    connection: LocalTtsConnection,
    private readonly transport: ProviderTransport
  ) {
    this.endpoint = connection.endpoint;
    this.apiKey = connection.apiKey;
    this.model = connection.model;
    this.voices = structuredClone([...connection.voices]);
  }

  async generateSpeech(params: SpeechParams): Promise<Buffer> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    const body: Record<string, unknown> = {
      text: params.text,
      voice: params.voiceId,
    };
    if (params.language) body.language = params.language;

    const response = await this.transport.authenticatedFetch(
      this.endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: params.signal,
      },
      {
        onDispatch: params.onDispatch ?? (() => {}),
        onConsumed: settleSynchronousProviderResponse(params.onSettled),
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Kokoro sidecar error (${response.status}): ${errorText}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    params.signal?.throwIfAborted();
    logger.info('Kokoro speech generated', {
      voiceId: params.voiceId,
      chars: params.text.length,
      language: params.language ?? 'auto',
    });
    return Buffer.from(arrayBuffer);
  }

  private static readonly LANG_TO_KOKORO_PREFIXES: Record<string, readonly string[]> = {
    en: ['a', 'b'],
    es: ['e'],
    fr: ['f'],
    it: ['i'],
    pt: ['p'],
    hi: ['h'],
    ja: ['j'],
    zh: ['z'],
  };

  getVoiceId(
    speaker: string,
    episodeId?: string,
    metadata?: VoiceMatchMetadata,
    language?: string
  ): string {
    const langBase = language?.replace('_', '-').split('-')[0]?.toLowerCase();
    const prefixes = langBase ? KokoroProvider.LANG_TO_KOKORO_PREFIXES[langBase] : undefined;
    const matching = prefixes
      ? this.voices.filter((voice) => prefixes.includes(voice.id.slice(0, 1).toLowerCase()))
      : [];
    const pool = matching.length > 0 ? matching : this.voices;
    const isHostVoice = SPEAKER_VOICE_HOST_SET.has(speaker.toUpperCase());
    if (!episodeId || pool.length < 2) {
      return isHostVoice ? pool[0].id : (pool[1] ?? pool[0]).id;
    }
    const pair = selectVoicePairFromPool(pool, episodeId, metadata);
    return isHostVoice ? pair.host.id : pair.expert.id;
  }

  getModelId(): string {
    return this.model;
  }
}
