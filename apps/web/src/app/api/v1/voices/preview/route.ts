import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/api-keys';
import { voicePreviewSchema } from '@/lib/validations';
import { checkRateLimit } from '@/lib/redis';
import { estimateTtsCost, type TtsProviderId } from '@/lib/providers/tts-registry';
import { detectAudioFormat } from '@/lib/audio-format';
import { speechAvailabilityResponse } from '@/lib/providers/speech/availability-response';
import { logUsage } from '@/lib/usage-logger';
import { ProviderActivationPendingError } from '@/lib/providers/shared/runtime-activation';
import {
  captureSottoExecutionCredential,
  admitSottoExecutionCredential,
  sottoExecutionCredentialFields,
} from '@/lib/sidedoor/credentials/runtime/credential-execution';
import { requireOriginalSottoAdmission } from '@/lib/sidedoor/access/core/request-identity';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { prismaUnfiltered } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import { isAccessError } from 'thesidedoor-core/access';
import { accessErrorStatus } from 'thesidedoor-core/access/http';
import { createTtsProviderAsync, selectedTtsModel } from '@/lib/providers/tts';
import { errorResponse } from '@/lib/api-response';

export async function POST(request: NextRequest) {
  const authed = await authenticateRequest(request);
  if (!authed) {
    return errorResponse('Unauthorized', 401);
  }
  const userId = authed.userId;

  const rateLimit = await checkRateLimit(`voice-preview:${userId}`, 10, 60);
  if (!rateLimit.allowed) {
    return errorResponse('Rate limit exceeded. Try again in a minute.', 429);
  }

  const body = await request.json();
  const parsed = voicePreviewSchema.safeParse(body);

  if (!parsed.success) {
    return errorResponse(parsed.error.flatten(), 400);
  }

  const { voiceId, text, provider } = parsed.data;

  let audioBuffer: Buffer;
  let model: string;
  const providerName: TtsProviderId = provider;

  try {
    const authorize = async (database: Prisma.TransactionClient) => {
      await requireOriginalSottoAdmission(database, request, authed);
      return { userId };
    };
    const { saved, preferred } = await sottoTransaction(prismaUnfiltered, async (database) => {
      const saved = await captureSottoExecutionCredential(
        database,
        authorize,
        'tts',
        providerName,
        true,
        request.signal
      );
      const user =
        providerName === 'qwen'
          ? await database.user.findUniqueOrThrow({
              where: { id: userId },
              select: { preferredTtsProvider: true, preferredTtsModel: true },
            })
          : null;
      return { saved, preferred: selectedTtsModel(user, providerName) };
    });
    const credentials = saved ? sottoExecutionCredentialFields(saved) : null;
    if (!credentials && providerName !== 'local' && providerName !== 'kokoro') {
      return errorResponse(`No ${providerName} API key available`, 400);
    }

    const ttsProvider = await createTtsProviderAsync(
      providerName,
      { userId, authorize, credential: saved, signal: request.signal },
      credentials?.apiKey,
      credentials?.extraData,
      preferred
    );
    model = ttsProvider.getModelId();
    if (
      ![
        'playht',
        'google',
        'qwen',
        'openai',
        'deepgram',
        'rime',
        'hume',
        'cartesia',
        'fish',
        'elevenlabs',
        'local',
        'kokoro',
      ].includes(providerName)
    ) {
      const usedAt = Date.now();
      await sottoTransaction(prismaUnfiltered, async (database) => {
        if (saved)
          await admitSottoExecutionCredential(database, authorize, saved, usedAt, request.signal);
        else await authorize(database);
        request.signal.throwIfAborted();
      });
    }
    audioBuffer = await ttsProvider.generateSpeech({ text, voiceId, signal: request.signal });
  } catch (err) {
    if (err instanceof ProviderActivationPendingError) return errorResponse(err.message, 409);
    if (isAccessError(err)) return errorResponse(err.code, accessErrorStatus(err));
    if (request.signal.aborted) return errorResponse('Preview cancelled.', 499);
    const unavailable = speechAvailabilityResponse(err);
    if (unavailable) return unavailable;
    const msg = err instanceof Error ? err.message : '';
    const isInvalidId =
      msg.includes('422') ||
      msg.toLowerCase().includes('pattern') ||
      msg.toLowerCase().includes('invalid_uid');
    return errorResponse(
      isInvalidId ? 'Invalid voice ID format.' : 'Failed to generate preview.',
      400
    );
  }

  await logUsage({
    service: providerName,
    category: 'voice_preview',
    inputTokens: text.length,
    totalCost: estimateTtsCost(providerName, model, text),
    userId,
  });

  const uint8 = new Uint8Array(audioBuffer);

  return new NextResponse(uint8, {
    headers: {
      'Content-Type': detectAudioFormat(audioBuffer).mime,
      'Content-Length': audioBuffer.length.toString(),
    },
  });
}
