/**
 * Smoke tests — validate real external service connectivity.
 *
 * Run with: npm run test:smoke (via `infisical run` for secrets)
 * Each provider skips gracefully when env vars are missing.
 */
import { describe, it, expect } from 'vitest';
import {
  captureSottoCredentialProbe,
  validateSottoCredentialProbe,
} from '@/lib/providers/shared/credential-validation';

// ---------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------
describe('PostgreSQL', () => {
  it.skipIf(!process.env.DATABASE_URL)('connects and runs a query', async () => {
    const { prisma } = await import('@/lib/prisma');
    const result = await prisma.$queryRaw`SELECT 1 AS ok`;
    expect(result).toEqual([{ ok: 1 }]);
  });
});

// ---------------------------------------------------------------------------
// Redis
// ---------------------------------------------------------------------------
describe('Redis', () => {
  it.skipIf(!process.env.REDIS_URL)('connects and pings', async () => {
    const { getRedisClient } = await import('@/lib/redis');
    const client = getRedisClient();
    const pong = await client.ping();
    expect(pong).toBe('PONG');
  });
});

// ---------------------------------------------------------------------------
// R2 Storage (S3-compatible)
// ---------------------------------------------------------------------------
describe('R2 Storage', () => {
  const hasR2 = !!(
    process.env.R2_ACCOUNT_ID &&
    process.env.R2_ACCESS_KEY_ID &&
    process.env.R2_SECRET_ACCESS_KEY
  );

  it.skipIf(!hasR2)('can reach the bucket', async () => {
    const { S3Client, HeadBucketCommand } = await import('@aws-sdk/client-s3');
    const client = new S3Client({
      region: 'auto',
      endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID!,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
      },
    });
    const bucket = process.env.R2_BUCKET_NAME || 'sotto-storage';
    await expect(client.send(new HeadBucketCommand({ Bucket: bucket }))).resolves.toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// AI Providers (shared credential verification)
// ---------------------------------------------------------------------------
describe('AI Providers', () => {
  describe('Anthropic', () => {
    it.skipIf(!process.env.ANTHROPIC_API_KEY)('validates credentials', async () => {
      const result = await validateSottoCredentialProbe(
        captureSottoCredentialProbe('ai', 'anthropic', {
          apiKey: process.env.ANTHROPIC_API_KEY!,
        })
      );
      expect(result).toMatchObject({ status: 'valid', readiness: { authentication: 'verified' } });
    });
  });

  describe('OpenAI', () => {
    it.skipIf(!process.env.OPENAI_API_KEY)('validates credentials', async () => {
      const result = await validateSottoCredentialProbe(
        captureSottoCredentialProbe('ai', 'openai', {
          apiKey: process.env.OPENAI_API_KEY!,
        })
      );
      expect(result).toMatchObject({ status: 'valid', readiness: { authentication: 'verified' } });
    });
  });
});

// ---------------------------------------------------------------------------
// TTS Providers (shared credential verification)
// ---------------------------------------------------------------------------
describe('TTS Providers', () => {
  for (const [scope, provider, variable] of [
    ['tts', 'google', 'SOTTO_TEST_GOOGLE_AI_API_KEY'],
    ['stt', 'google', 'SOTTO_TEST_GOOGLE_AI_API_KEY'],
    ['tts', 'qwen', 'SOTTO_TEST_QWEN_SINGAPORE_API_KEY'],
  ] as const) {
    const apiKey = process.env[variable];
    it.skipIf(!apiKey)(
      `verifies ${scope} authentication for ${provider} without sending audio`,
      async () => {
        const result = await validateSottoCredentialProbe(
          captureSottoCredentialProbe(scope, provider, { apiKey: apiKey! })
        );
        expect(result).toMatchObject({
          status: 'valid',
          readiness: { authentication: 'verified' },
        });
      }
    );
  }

  describe('Fish Audio', () => {
    it.skipIf(!process.env.FISH_AUDIO_API_KEY)(
      'validates credentials without generating audio',
      async () => {
        const result = await validateSottoCredentialProbe(
          captureSottoCredentialProbe('tts', 'fish', { apiKey: process.env.FISH_AUDIO_API_KEY! })
        );
        expect(result).toMatchObject({
          status: 'valid',
          readiness: { authentication: 'verified' },
        });
      }
    );
  });
  describe('ElevenLabs', () => {
    it.skipIf(!process.env.ELEVENLABS_API_KEY)('validates credentials', async () => {
      const result = await validateSottoCredentialProbe(
        captureSottoCredentialProbe('tts', 'elevenlabs', {
          apiKey: process.env.ELEVENLABS_API_KEY!,
        })
      );
      expect(result).toMatchObject({ status: 'valid', readiness: { authentication: 'verified' } });
    });
  });

  describe('OpenAI TTS', () => {
    it.skipIf(!process.env.OPENAI_API_KEY)('validates credentials', async () => {
      const result = await validateSottoCredentialProbe(
        captureSottoCredentialProbe('tts', 'openai', {
          apiKey: process.env.OPENAI_API_KEY!,
        })
      );
      expect(result).toMatchObject({ status: 'valid', readiness: { authentication: 'verified' } });
    });
  });

  describe('Cartesia', () => {
    // BYOK-only — smoke test env vars
    it.skipIf(!process.env.CARTESIA_API_KEY)('validates credentials', async () => {
      const result = await validateSottoCredentialProbe(
        captureSottoCredentialProbe('tts', 'cartesia', {
          apiKey: process.env.CARTESIA_API_KEY!,
        })
      );
      expect(result).toMatchObject({ status: 'valid', readiness: { authentication: 'verified' } });
    });
  });

  describe('Hume', () => {
    // BYOK-only — smoke test env vars
    it.skipIf(!process.env.HUME_API_KEY)('validates credentials', async () => {
      const result = await validateSottoCredentialProbe(
        captureSottoCredentialProbe('tts', 'hume', {
          apiKey: process.env.HUME_API_KEY!,
        })
      );
      expect(result).toMatchObject({ status: 'valid', readiness: { authentication: 'verified' } });
    });
  });

  describe('Kokoro (local sidecar)', () => {
    // Keyless — there are no credentials to validate, so the smoke test checks
    // the local sidecar's /health endpoint when TTS_BASE_URL is configured.
    it.skipIf(!process.env.TTS_BASE_URL)('reaches the sidecar health endpoint', async () => {
      const baseURL = process.env.TTS_BASE_URL!.replace(/\/+$/, '');
      const res = await fetch(`${baseURL}/health`);
      expect(res.ok).toBe(true);
      const body = (await res.json()) as { status?: string };
      expect(body.status).toBe('ok');
    });
  });
});
