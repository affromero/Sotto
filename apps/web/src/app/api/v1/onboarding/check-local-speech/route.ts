import { NextRequest, NextResponse } from 'next/server';
import { readAccessJson } from 'thesidedoor-core/access/http';
import { z } from 'zod';
import { authenticateRequest } from '@/lib/api-keys';
import { isUserAdmin } from '@/lib/auth-guards';
import { errorResponse } from '@/lib/api-response';
import { logger } from '@/lib/logger';
import { getServerInfra } from '@/lib/server-config';
import { accessOperation } from '@/lib/sidedoor/access/core/http';
import { DEFAULT_LOCAL_STT_BASE_URL, DEFAULT_LOCAL_TTS_BASE_URL } from '@/app/welcome/providerMap';
import { resumeEndpoint } from '@/app/welcome/session/resume-security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CHECK_TIMEOUT_MS = 8000;
const NOT_SAVED =
  'The owner has not saved a server for this. Ask them to add one, or choose another provider.';
const NOT_AN_ENDPOINT =
  'The address must use http or https without credentials, query parameters or fragments.';
const LOCAL_TTS_PROVIDERS = new Set(['kokoro', 'local']);
const LOCAL_STT_PROVIDERS = new Set(['whisper', 'local']);

const checkLocalSpeechSchema = z.object({
  tts: z.object({
    provider: z.string().trim().max(64),
    baseUrl: z.string().trim().max(512).optional(),
  }),
  stt: z.object({
    provider: z.string().trim().max(64),
    baseUrl: z.string().trim().max(512).optional(),
  }),
});

interface CheckResult {
  id: 'tts' | 'stt';
  label: string;
  url?: string;
  ok: boolean;
  detail: string;
}

function endpoint(base: string, path: string): string {
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
}

function noAnswer(error: unknown): string {
  // fetch() itself only says "fetch failed". Its cause names the refused connection or the redirect.
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  logger.warn('A local speech server gave no usable answer', {
    error: String(cause),
    code: (cause as { code?: unknown } | null)?.code,
  });
  return `No usable answer within ${CHECK_TIMEOUT_MS / 1000} seconds. Check that the server is running and does not redirect.`;
}

function silentWav(): ArrayBuffer {
  const sampleRate = 16_000;
  const seconds = 0.6;
  const sampleCount = Math.floor(sampleRate * seconds);
  const dataSize = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  function writeString(offset: number, value: string) {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  }

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  return buffer;
}

async function checkTts(address: string | null): Promise<CheckResult> {
  const label = 'Text to speech';
  if (!address) return { id: 'tts', label, ok: false, detail: NOT_SAVED };
  if (!resumeEndpoint(address)) return { id: 'tts', label, ok: false, detail: NOT_AN_ENDPOINT };
  const baseUrl = address.replace(/\/+$/, '');

  try {
    const health = await fetchWithTimeout(endpoint(baseUrl, '/health'));
    if (!health.ok) {
      return {
        id: 'tts',
        label,
        url: baseUrl,
        ok: false,
        detail: `/health returned ${health.status}.`,
      };
    }

    const voices = await fetchWithTimeout(endpoint(baseUrl, '/voices'));
    if (!voices.ok) {
      return {
        id: 'tts',
        label,
        url: baseUrl,
        ok: false,
        detail: `/voices returned ${voices.status}.`,
      };
    }

    const data = (await voices.json().catch(() => null)) as {
      voices?: Array<{ id?: unknown }>;
    } | null;
    const voiceId = data?.voices?.find((voice) => typeof voice.id === 'string')?.id;
    if (!voiceId) {
      return {
        id: 'tts',
        label,
        url: baseUrl,
        ok: false,
        detail: '/voices did not return any usable voice ids.',
      };
    }

    const speech = await fetchWithTimeout(endpoint(baseUrl, '/tts'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Sotto local speech check.', voice: voiceId, language: 'en' }),
    });
    if (!speech.ok) {
      return {
        id: 'tts',
        label,
        url: baseUrl,
        ok: false,
        detail: `/tts returned ${speech.status}.`,
      };
    }

    const bytes = await speech.arrayBuffer();
    return {
      id: 'tts',
      label,
      url: baseUrl,
      ok: bytes.byteLength > 0,
      detail:
        bytes.byteLength > 0
          ? 'Ready: /health, /voices, and /tts passed.'
          : '/tts returned empty audio.',
    };
  } catch (error: unknown) {
    return {
      id: 'tts',
      label,
      url: baseUrl,
      ok: false,
      detail: noAnswer(error),
    };
  }
}

async function checkStt(address: string | null): Promise<CheckResult> {
  const label = 'Speech to text';
  if (!address) return { id: 'stt', label, ok: false, detail: NOT_SAVED };
  if (!resumeEndpoint(address)) return { id: 'stt', label, ok: false, detail: NOT_AN_ENDPOINT };
  const baseUrl = address.replace(/\/+$/, '');

  const path = new URL(baseUrl).pathname.replace(/\/+$/, '');
  if (!path.endsWith('/v1')) {
    return {
      id: 'stt',
      label,
      url: baseUrl,
      ok: false,
      detail: 'Use an OpenAI-compatible base URL that includes /v1.',
    };
  }

  try {
    const body = new FormData();
    body.append('model', 'whisper-1');
    body.append('response_format', 'json');
    body.append('file', new Blob([silentWav()], { type: 'audio/wav' }), 'sotto-check.wav');

    const response = await fetchWithTimeout(endpoint(baseUrl, '/audio/transcriptions'), {
      method: 'POST',
      body,
    });

    if (!response.ok) {
      return {
        id: 'stt',
        label,
        url: baseUrl,
        ok: false,
        detail: `/audio/transcriptions returned ${response.status}.`,
      };
    }

    return {
      id: 'stt',
      label,
      url: baseUrl,
      ok: true,
      detail: 'Ready: /audio/transcriptions accepted a test WAV.',
    };
  } catch (error: unknown) {
    return {
      id: 'stt',
      label,
      url: baseUrl,
      ok: false,
      detail: noAnswer(error),
    };
  }
}

export async function POST(request: NextRequest) {
  return accessOperation(request, !request.headers.has('authorization'), async () => {
    const authed = await authenticateRequest(request);
    if (!authed) return errorResponse('Unauthorized', 401);

    const parsed = checkLocalSpeechSchema.safeParse(await readAccessJson(request));
    if (!parsed.success) return errorResponse(parsed.error.issues[0].message, 400);

    const checks: CheckResult[] = [];
    const { tts, stt } = parsed.data;
    // Only the owner can save a speech server, so only the owner names one to try.
    // Everyone else checks the saved servers, whose addresses stay with the owner.
    const saved = isUserAdmin(authed) ? null : await getServerInfra();

    if (LOCAL_TTS_PROVIDERS.has(tts.provider)) {
      checks.push(
        await checkTts(saved ? saved.ttsBaseUrl : tts.baseUrl || DEFAULT_LOCAL_TTS_BASE_URL)
      );
    }

    if (LOCAL_STT_PROVIDERS.has(stt.provider)) {
      checks.push(
        await checkStt(saved ? saved.sttBaseUrl : stt.baseUrl || DEFAULT_LOCAL_STT_BASE_URL)
      );
    }

    return NextResponse.json({
      ok: checks.every((check) => check.ok),
      checks: saved ? checks.map((check) => ({ ...check, url: undefined })) : checks,
    });
  });
}
