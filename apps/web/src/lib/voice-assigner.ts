/**
 * Deterministic multi-voice assignment for episodes.
 */

import { prisma } from './prisma';
import { selectVoiceSet, resolveVoiceId, type VoiceMatchMetadata } from './voice-pool';
import {
  type ProviderVoice,
  selectVoiceSetFromPool,
  CARTESIA_VOICE_POOL,
  FISH_VOICE_POOL,
  HUME_VOICE_POOL,
  FAL_VOICE_POOL,
  MINIMAX_VOICE_POOL,
  MISTRAL_VOICE_POOL,
  GEMINI_VOICE_POOL,
  QWEN_VOICE_POOL,
  kokoroVoicesForLanguage,
  DEEPGRAM_AURA_VOICE_POOL,
  RIME_VOICE_POOL,
  PLAYHT_VOICE_POOL,
  getLocalTtsVoicePool,
} from './providers/tts-voices';
import type { TtsProviderId } from './providers/tts-registry';
import { logger } from './logger';
import { getOpenAIVoicePool } from './providers/tts/openai/voices';

interface SpeakerInput {
  name: string;
  description?: string;
}

/**
 * Assign distinct voices for each speaker in a episode.
 *
 * For a single speaker, or when all speakers already have EpisodeVoice
 * entries, this is a no-op. Remaining speakers are assigned using stable
 * provider voice pools so self-hosted deployments do not need AI credentials
 * for voice casting.
 */
export async function assignVoicesForEpisode(
  episodeId: string,
  speakers: SpeakerInput[],
  providerId: TtsProviderId,
  metadata?: VoiceMatchMetadata
): Promise<void> {
  if (speakers.length <= 1) return;

  // Check which speakers already have voice assignments
  const existing = await prisma.episodeVoice.findMany({
    where: { episodeId },
    select: { speaker: true },
  });
  const assignedSpeakers = new Set(existing.map((e) => e.speaker));

  const unassigned = speakers.filter((s) => !assignedSpeakers.has(s.name));
  if (unassigned.length === 0) return;

  await assignDeterministicVoices(episodeId, unassigned, providerId, metadata);
}

// ---------------------------------------------------------------------------
// Deterministic assignment
// ---------------------------------------------------------------------------

async function assignDeterministicVoices(
  episodeId: string,
  speakers: SpeakerInput[],
  providerId: TtsProviderId,
  metadata?: VoiceMatchMetadata
): Promise<void> {
  const voiceIds = await selectDeterministicVoiceIds(
    episodeId,
    speakers.length,
    providerId,
    metadata
  );
  if (voiceIds.length < speakers.length) {
    throw new Error(
      `Unable to assign ${speakers.length} voices for provider "${providerId}"; only ${voiceIds.length} voices are available.`
    );
  }

  const entries: Array<{ episodeId: string; speaker: string; voiceId: string; provider: string }> =
    [];
  for (let i = 0; i < speakers.length && i < voiceIds.length; i++) {
    entries.push({
      episodeId,
      speaker: speakers[i].name,
      voiceId: voiceIds[i],
      provider: providerId,
    });
  }

  if (entries.length > 0) {
    await prisma.episodeVoice.createMany({
      data: entries,
      skipDuplicates: true,
    });
  }

  logger.info('Deterministic voice assignment complete', {
    episodeId,
    provider: providerId,
    assigned: String(entries.length),
  });
}

function selectCast(
  pool: ProviderVoice[],
  episodeId: string,
  speakerCount: number,
  metadata?: VoiceMatchMetadata
) {
  // Tone is a preference. It must not leave a speaker without a compatible voice.
  const preferred = selectVoiceSetFromPool(pool, episodeId, speakerCount, metadata);
  return preferred.length < Math.min(pool.length, speakerCount)
    ? selectVoiceSetFromPool(pool, episodeId, speakerCount)
    : preferred;
}

async function selectDeterministicVoiceIds(
  episodeId: string,
  speakerCount: number,
  providerId: TtsProviderId,
  metadata?: VoiceMatchMetadata
): Promise<string[]> {
  switch (providerId) {
    case 'elevenlabs': {
      const entries = selectVoiceSet(episodeId, speakerCount, metadata);
      return entries.map((e) => resolveVoiceId(e, 'elevenlabs'));
    }

    case 'openai': {
      const episode = await prisma.episode.findUniqueOrThrow({
        where: { id: episodeId },
        select: { ttsModel: true },
      });
      const entries = selectVoiceSet(
        episodeId,
        speakerCount,
        metadata,
        getOpenAIVoicePool(episode.ttsModel)
      );
      return entries.map((e) => resolveVoiceId(e, 'openai'));
    }

    case 'fish': {
      const voices = selectVoiceSetFromPool(FISH_VOICE_POOL, episodeId, speakerCount, metadata);
      return voices.map((voice) => voice.id);
    }
    case 'cartesia': {
      const voices = selectVoiceSetFromPool(CARTESIA_VOICE_POOL, episodeId, speakerCount, metadata);
      return voices.map((v) => v.id);
    }

    case 'hume': {
      const voices = selectVoiceSetFromPool(HUME_VOICE_POOL, episodeId, speakerCount, metadata);
      return voices.map((v) => v.id);
    }

    case 'fal':
    case 'replicate': {
      const voices = selectVoiceSetFromPool(FAL_VOICE_POOL, episodeId, speakerCount, metadata);
      return voices.map((v) => v.id);
    }

    case 'minimax': {
      const voices = selectVoiceSetFromPool(MINIMAX_VOICE_POOL, episodeId, speakerCount, metadata);
      return voices.map((v) => v.id);
    }

    case 'google':
    case 'qwen': {
      const pool = providerId === 'google' ? GEMINI_VOICE_POOL : QWEN_VOICE_POOL;
      return selectCast(pool, episodeId, speakerCount, metadata).map((voice) => voice.id);
    }

    case 'mistral': {
      const voices = selectVoiceSetFromPool(MISTRAL_VOICE_POOL, episodeId, speakerCount, metadata);
      return voices.map((v) => v.id);
    }

    case 'kokoro': {
      const { language } = await prisma.episode.findUniqueOrThrow({
        where: { id: episodeId },
        select: { language: true },
      });
      const voices = selectCast(
        kokoroVoicesForLanguage(language),
        episodeId,
        speakerCount,
        metadata
      );
      // Reuse a compatible voice only after every available voice has been assigned.
      return Array.from({ length: speakerCount }, (_, i) => voices[i % voices.length].id);
    }

    case 'deepgram': {
      const voices = selectVoiceSetFromPool(
        DEEPGRAM_AURA_VOICE_POOL,
        episodeId,
        speakerCount,
        metadata
      );
      return voices.map((v) => v.id);
    }

    case 'rime': {
      const voices = selectVoiceSetFromPool(RIME_VOICE_POOL, episodeId, speakerCount, metadata);
      return voices.map((v) => v.id);
    }

    case 'playht': {
      const voices = selectVoiceSetFromPool(PLAYHT_VOICE_POOL, episodeId, speakerCount, metadata);
      return voices.map((v) => v.id);
    }

    case 'local': {
      const voices = selectVoiceSetFromPool(
        getLocalTtsVoicePool(),
        episodeId,
        speakerCount,
        metadata
      );
      return voices.map((v) => v.id);
    }

    default:
      return unsupportedProvider(providerId);
  }
}

function unsupportedProvider(providerId: never): never {
  throw new Error(`Unsupported TTS provider for voice assignment: ${String(providerId)}`);
}
