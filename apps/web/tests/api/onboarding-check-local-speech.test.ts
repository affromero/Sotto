/**
 * POST /api/v1/onboarding/check-local-speech — server-side connectivity check
 * for the welcome wizard's local TTS/STT selections. Tests the same local
 * contracts generation will use, so the UI can block on a real green light.
 */
// @vitest-environment node
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@/generated/prisma/client';
import {
  createSharedTestInstance,
  type SharedTestInstance,
  type SharedTestIdentity,
} from '../helpers/setup/shared-instance';
const binding = vi.hoisted(() => ({ database: null as PrismaClient | null }));
vi.mock('@/lib/prisma', async () => {
  const { prismaTestBoundary } = await import('../helpers/setup/shared-instance');
  const database = prismaTestBoundary(binding);
  return { prisma: database, prismaUnfiltered: database };
});

import { POST } from '@/app/api/v1/onboarding/check-local-speech/route';

function req(body: unknown, token?: string, origin = 'http://localhost:3000'): NextRequest {
  return new NextRequest('http://localhost:3000/api/v1/onboarding/check-local-speech', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      origin,
      ...(token ? { cookie: `sotto_session=${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

/** Every address is a working speech server. Returns the addresses that were asked. */
function workingSpeechServers(): string[] {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    if (url.endsWith('/voices')) return Response.json({ voices: [{ id: 'af_heart' }] });
    return new Response('ok');
  });
  return asked;
}

const suite = process.env.SIDEDOOR_TEST_DATABASE_URL ? describe : describe.skip;
suite('POST /api/v1/onboarding/check-local-speech', () => {
  let instance: SharedTestInstance;
  let identity: SharedTestIdentity;
  beforeAll(async () => {
    instance = await createSharedTestInstance('speech_checks');
    binding.database = instance.database;
  });
  beforeEach(async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
    identity = await instance.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    binding.database = null;
    if (instance) await instance.close();
  });

  it('rejects unauthenticated checks', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(req({ tts: { provider: 'local' }, stt: { provider: 'local' } }));

    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('checks selected local TTS and STT endpoints with the default split ports', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'http://localhost:8000/health') {
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
      }
      if (url === 'http://localhost:8000/voices') {
        return new Response(JSON.stringify({ voices: [{ id: 'af_heart' }] }), { status: 200 });
      }
      if (url === 'http://localhost:8000/tts') {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Type': 'audio/wav' },
        });
      }
      if (url === 'http://localhost:8001/v1/audio/transcriptions') {
        return new Response(JSON.stringify({ text: '' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(
      req(
        { tts: { provider: 'local', baseUrl: '  ' }, stt: { provider: 'local' } },
        identity.ownerToken
      )
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      checks: [
        { id: 'tts', url: 'http://localhost:8000', ok: true },
        { id: 'stt', url: 'http://localhost:8001/v1', ok: true },
      ],
    });
  });

  it('fails STT endpoints that omit the OpenAI-compatible /v1 base path', async () => {
    const res = await POST(
      req(
        {
          tts: { provider: 'openai' },
          stt: { provider: 'local', baseUrl: 'http://localhost:8001' },
        },
        identity.ownerToken
      )
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: false,
      checks: [
        {
          id: 'stt',
          ok: false,
          detail: 'Use an OpenAI-compatible base URL that includes /v1.',
        },
      ],
    });
  });

  it('runs a check only for the pages of this Sotto', async () => {
    const asked = workingSpeechServers();

    const res = await POST(
      req(
        { tts: { provider: 'local' }, stt: { provider: 'local' } },
        identity.ownerToken,
        'http://other.localhost:3000'
      )
    );

    expect(res.status).toBe(403);
    expect(asked).toEqual([]);
  });

  it('checks a server on the local network before the owner saves it', async () => {
    const asked = workingSpeechServers();

    const res = await POST(
      req(
        {
          tts: { provider: 'local', baseUrl: 'http://192.168.1.20:8000/' },
          stt: { provider: 'whisper', baseUrl: 'http://192.168.1.20:8001/v1' },
        },
        identity.ownerToken
      )
    );

    expect(await res.json()).toMatchObject({
      ok: true,
      checks: [
        { id: 'tts', url: 'http://192.168.1.20:8000', ok: true },
        { id: 'stt', url: 'http://192.168.1.20:8001/v1', ok: true },
      ],
    });
    expect(asked).toEqual([
      'http://192.168.1.20:8000/health',
      'http://192.168.1.20:8000/voices',
      'http://192.168.1.20:8000/tts',
      'http://192.168.1.20:8001/v1/audio/transcriptions',
    ]);
  });

  it.each([
    'http://name:word@speech.test:8000/v1',
    'http://speech.test:8000/v1?key=value',
    'http://speech.test:8000/v1#part',
    'ftp://speech.test/v1',
    'speech.test:8000/v1',
  ])('explains to the owner why %s is not a server address', async (baseUrl) => {
    const asked = workingSpeechServers();

    const res = await POST(
      req(
        { tts: { provider: 'local', baseUrl }, stt: { provider: 'local', baseUrl } },
        identity.ownerToken
      )
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: false,
      checks: [
        { id: 'tts', ok: false, detail: expect.stringMatching(/http or https/) },
        { id: 'stt', ok: false, detail: expect.stringMatching(/http or https/) },
      ],
    });
    expect(asked).toEqual([]);
  });

  it('checks the saved servers for a learner who is not the owner', async () => {
    await instance.configureInfrastructure({
      ttsBaseUrl: 'http://saved.test:8000',
      sttBaseUrl: 'http://saved.test:8001/v1',
    });
    const learner = await identity.household('Learner');
    const asked = workingSpeechServers();

    const res = await POST(
      req(
        {
          tts: { provider: 'local', baseUrl: 'http://named.test:8000' },
          stt: { provider: 'local', baseUrl: 'http://named.test:8001/v1' },
        },
        learner.token
      )
    );

    expect(res.status).toBe(200);
    const answer = await res.text();
    expect(JSON.parse(answer)).toMatchObject({
      ok: true,
      checks: [
        { id: 'tts', ok: true },
        { id: 'stt', ok: true },
      ],
    });
    expect(asked).toEqual([
      'http://saved.test:8000/health',
      'http://saved.test:8000/voices',
      'http://saved.test:8000/tts',
      'http://saved.test:8001/v1/audio/transcriptions',
    ]);
    expect(answer).not.toContain('saved.test');
  });

  it('keeps the address of a saved server that does not answer from a learner', async () => {
    await instance.configureInfrastructure({
      ttsBaseUrl: 'http://saved.test:8000',
      sttBaseUrl: 'http://saved.test:8001/v1',
    });
    const learner = await identity.household('Learner');
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed', { cause: new Error('no route to saved.test') });
    });

    const res = await POST(
      req({ tts: { provider: 'local' }, stt: { provider: 'local' } }, learner.token)
    );

    const answer = await res.text();
    expect(JSON.parse(answer)).toMatchObject({
      ok: false,
      checks: [
        { id: 'tts', ok: false, detail: expect.stringMatching(/No usable answer/) },
        { id: 'stt', ok: false, detail: expect.stringMatching(/No usable answer/) },
      ],
    });
    expect(answer).not.toContain('saved.test');
  });

  it('sends a learner to the owner when no speech server is saved', async () => {
    const learner = await identity.household('Learner');
    const asked = workingSpeechServers();

    const res = await POST(
      req(
        {
          tts: { provider: 'kokoro', baseUrl: 'http://named.test:8000' },
          stt: { provider: 'whisper', baseUrl: 'http://named.test:8001/v1' },
        },
        learner.token
      )
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: false,
      checks: [
        { id: 'tts', ok: false, detail: expect.stringMatching(/owner/) },
        { id: 'stt', ok: false, detail: expect.stringMatching(/owner/) },
      ],
    });
    expect(asked).toEqual([]);
  });

  it('fails a server that answers with a redirect, as speech generation does', async () => {
    const asked: string[] = [];
    const server = createServer((incoming, response) => {
      asked.push(incoming.url ?? '');
      incoming.resume();
      if (incoming.url === '/elsewhere') response.end('ok');
      else response.writeHead(307, { Location: '/elsewhere' }).end();
    });
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const res = await POST(
        req(
          {
            tts: { provider: 'local', baseUrl: base },
            stt: { provider: 'local', baseUrl: `${base}/v1` },
          },
          identity.ownerToken
        )
      );

      expect(await res.json()).toMatchObject({
        ok: false,
        checks: [
          { id: 'tts', ok: false, detail: expect.stringMatching(/redirect/) },
          { id: 'stt', ok: false, detail: expect.stringMatching(/redirect/) },
        ],
      });
      expect(asked).toEqual(['/health', '/v1/audio/transcriptions']);
    } finally {
      server.closeAllConnections();
      await new Promise((closed) => server.close(closed));
    }
  });

  it.each(['/health', '/voices', '/tts', '/audio/transcriptions'])(
    'reports the status of a failing %s without repeating its text',
    async (failing) => {
      vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith(failing)) return new Response('text of the server', { status: 503 });
        if (url.endsWith('/voices')) return Response.json({ voices: [{ id: 'af_heart' }] });
        return new Response('ok');
      });

      const res = await POST(
        req({ tts: { provider: 'local' }, stt: { provider: 'local' } }, identity.ownerToken)
      );

      const answer = await res.text();
      expect(JSON.parse(answer)).toMatchObject({ ok: false });
      expect(answer).toContain(`${failing} returned 503`);
      expect(answer).not.toContain('text of the server');
    }
  );
});
