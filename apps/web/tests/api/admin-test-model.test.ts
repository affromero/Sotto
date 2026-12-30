// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { getAiProviderMeta } from '@/lib/providers/ai-registry';
import { getProviderMeta } from '@/lib/providers/tts-registry';
import { getSttProviderMeta } from '@/lib/providers/stt-registry';
import { geminiOutput, qwenSentence, qwenStop, wave } from '../lib/providers/speech/responses';
import {
  createSharedTestInstance,
  type SharedTestInstance,
  type SharedTestIdentity,
} from '../helpers/setup/shared-instance';

const boundary = vi.hoisted(() => ({ database: null as PrismaClient | null, token: '' }));
vi.mock('openai', async () => {
  const { createRequire } = await import('node:module');
  return { default: createRequire(import.meta.url)('openai') };
});
vi.mock('@/lib/prisma', async () => {
  const { prismaTestBoundary } = await import('../helpers/setup/shared-instance');
  const database = prismaTestBoundary(boundary);
  return { prisma: database, prismaUnfiltered: database };
});
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (boundary.token ? { value: boundary.token } : undefined) }),
}));

const suite = process.env.SIDEDOOR_TEST_DATABASE_URL ? describe : describe.skip;
suite('owner model testing with canonical credentials and actual provider transports', () => {
  let instance: SharedTestInstance;
  let identity: SharedTestIdentity;
  let route: typeof import('@/app/api/v1/admin/test-model/route');
  let completion: string;
  let transcript: string;
  let requests: Request[];
  beforeAll(async () => {
    instance = await createSharedTestInstance('admin_model');
    boundary.database = instance.database;
    route = await import('@/app/api/v1/admin/test-model/route');
  });
  beforeEach(async () => {
    vi.stubEnv('BYOK_ENCRYPTION_KEY', '1'.repeat(64));
    identity = await instance.reset();
    await instance.configureInfrastructure({
      aiProvider: 'openai',
      aiModel: getAiProviderMeta('openai').defaultModel,
      ttsProvider: 'openai',
      ttsBaseUrl: 'http://local-tts.example',
      sttProvider: 'openai',
      sttModel: getSttProviderMeta('openai').defaultModel,
    });
    await instance.seedAiCredential(identity.ownerId, 'openai', 'owner-key');
    await instance.seedProfileCredential(identity.ownerId, 'tts', 'openai', {
      apiKey: 'owner-key',
    });
    boundary.token = identity.ownerToken;
    completion = 'Hello';
    transcript = 'Hello world';
    requests = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request.clone());
      const url = new URL(request.url);
      if (url.href === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
        const { model } = await request.json();
        if (model === 'gemini-3.8-flash-tts')
          return geminiOutput({ type: 'audio', data: wave.toString('base64') });
        if (model === 'gemini-transcribe-1')
          return geminiOutput({ type: 'text', text: transcript });
      }
      if (
        url.href ===
        'https://dashscope-intl.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer'
      )
        return new Response(qwenSentence + qwenStop);
      if (url.pathname === '/v1/chat/completions')
        return Response.json({
          id: 'chat-test',
          object: 'chat.completion',
          model: getAiProviderMeta('openai').defaultModel,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: completion },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        });
      if (url.pathname === '/v1/audio/speech' || url.pathname === '/tts')
        return new Response(new Uint8Array([0x49, 0x44, 0x33, 1, 2]), {
          headers: { 'content-type': 'audio/mpeg' },
        });
      if (url.pathname === '/v1/audio/transcriptions')
        return Response.json({ text: transcript, language: 'en', duration: 1, words: [] });
      throw new Error(`Unexpected provider request: ${url.origin}${url.pathname}`);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await instance?.close();
    boundary.database = null;
  });

  function payload(type: 'ai' | 'tts' | 'stt') {
    return {
      type,
      provider: 'openai',
      model:
        type === 'ai'
          ? getAiProviderMeta('openai').defaultModel
          : type === 'tts'
            ? getProviderMeta('openai').models[0]!.id
            : getSttProviderMeta('openai').defaultModel,
    };
  }
  function request(body: unknown) {
    return new NextRequest('http://localhost/api/v1/admin/test-model', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `sotto_session=${boundary.token}` },
      body: JSON.stringify(body),
    });
  }

  it('rejects anonymous and household access before contacting a provider', async () => {
    boundary.token = '';
    expect((await route.POST(request(payload('ai')))).status).toBe(403);
    boundary.token = (await identity.household('Learner')).token;
    expect((await route.POST(request(payload('ai')))).status).toBe(403);
    expect(requests).toEqual([]);
  });
  it.each([
    { type: 'invalid', provider: 'openai', model: 'invalid' },
    { type: 'ai', model: 'model' },
    { type: 'ai', provider: 'openai' },
  ])('rejects malformed model input %j', async (body) => {
    expect((await route.POST(request(body))).status).toBe(400);
    expect(requests).toEqual([]);
  });
  it('uses the selected owner AI credential and model, and records usage', async () => {
    const response = await route.POST(request(payload('ai')));
    const result = await response.json();
    expect(result, JSON.stringify(result)).toMatchObject({ success: true, response: 'Hello' });
    const sent = requests.find((item) => new URL(item.url).pathname === '/v1/chat/completions')!;
    expect(sent.headers.get('authorization')).toBe('Bearer owner-key');
    expect(await sent.json()).toMatchObject({ model: getAiProviderMeta('openai').defaultModel });
    expect(
      await instance.database.apiUsageLog.findFirst({
        where: { userId: identity.ownerId, category: 'admin_test' },
      })
    ).toMatchObject({ service: 'openai' });
  });
  it('limits the displayed AI completion to 60 characters', async () => {
    completion = 'A'.repeat(100);
    expect(await (await route.POST(request(payload('ai')))).json()).toMatchObject({
      success: true,
      response: 'A'.repeat(60),
    });
  });
  it('reports a missing selected credential without borrowing another provider account', async () => {
    const missing = {
      type: 'ai',
      provider: 'anthropic',
      model: getAiProviderMeta('anthropic').defaultModel,
    };
    expect(await (await route.POST(request(missing))).json()).toMatchObject({
      success: false,
      error: expect.stringContaining('required'),
    });
    expect(requests).toEqual([]);
  });
  it.each([
    { status: 401, message: 'Invalid API key', expected: /Authentication failed/ },
    { status: 429, message: 'Rate limit exceeded', expected: /Rate limited/ },
    { status: 408, message: 'Request timeout', expected: /Timed out/ },
    {
      status: 400,
      message: 'Unsupported request parameter',
      expected: /Unsupported request parameter/,
    },
  ])(
    'reports provider failure $status',
    async ({ status, message, expected }) => {
      vi.stubGlobal('fetch', async () =>
        Response.json({ error: { message } }, { status, headers: { 'retry-after': '0' } })
      );
      expect(await (await route.POST(request(payload('ai')))).json()).toMatchObject({
        success: false,
        error: expect.stringMatching(expected),
      });
    },
    20_000
  );
  it('returns the generated speech as an audio data URL', async () => {
    expect(await (await route.POST(request(payload('tts')))).json()).toMatchObject({
      success: true,
      audioData: 'data:audio/mpeg;base64,SUQzAQI=',
    });
  });
  it('tests both speech directions with the saved Google text key', async () => {
    await instance.seedAiCredential(identity.ownerId, 'google', 'studio');
    await instance.configureInfrastructure({ ttsProvider: 'google' });
    const tts = await route.POST(
      request({ type: 'tts', provider: 'google', model: 'gemini-3.8-flash-tts' })
    );
    expect(await tts.json()).toMatchObject({
      success: true,
      audioData: `data:audio/wav;base64,${wave.toString('base64')}`,
    });
    const stt = await route.POST(
      request({ type: 'stt', provider: 'google', model: 'gemini-transcribe-1' })
    );
    expect(await stt.json()).toMatchObject({ success: true, transcript });
    for (const item of requests) expect(item.headers.get('x-goog-api-key')).toBe('studio');
    expect(await requests.at(-1)?.json()).toMatchObject({
      model: 'gemini-transcribe-1',
      input: [{ mime_type: 'audio/wav', data: wave.toString('base64') }],
    });
  });

  it('uses the requested Qwen preview pace with the saved Singapore key', async () => {
    await instance.seedProfileCredential(identity.ownerId, 'tts', 'qwen', { apiKey: 'singapore' });
    const result = await route.POST(
      request({ type: 'tts', provider: 'qwen', model: 'qwen-audio-3.1-tts-flash@0.85' })
    );
    expect(await result.json()).toMatchObject({ success: true });
    expect(requests[0].headers.get('authorization')).toBe('Bearer singapore');
    expect(await requests[0].json()).toMatchObject({
      input: { rate: 0.85, voice: 'longanhuan_v3.1' },
    });
  });

  it('never charges a different account when sample generation fails', async () => {
    await instance.seedAiCredential(identity.ownerId, 'google', 'studio');
    await instance.configureInfrastructure({ ttsProvider: 'google' });
    const destinations: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      destinations.push(new Request(input, init).url);
      return new Response('private', { status: 503 });
    });
    const result = await route.POST(request(payload('stt')));
    expect(await result.json()).toMatchObject({ success: false });
    expect(destinations).toEqual(['https://generativelanguage.googleapis.com/v1beta/interactions']);
  });
  it('reports Fish API credit exhaustion with recovery status while its free model still works', async () => {
    await instance.seedProfileCredential(identity.ownerId, 'tts', 'fish', {
      apiKey: 'fish-owner-key',
    });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const sent = new Request(input, init);
      requests.push(sent);
      if (sent.headers.get('model') === 's2.1-pro-free')
        return new Response(new Uint8Array([0x49, 0x44, 0x33, 1, 2]));
      return Response.json(
        {
          status: 402,
          message:
            'Insufficient API credit. API credit is managed independently from platform credit. Please visit https://fish.audio/app/developers to view your API credit balance or add funds.',
        },
        { status: 402 }
      );
    });
    const paid = await route.POST(request({ type: 'tts', provider: 'fish', model: 'drama-3' }));
    expect(await paid.json()).toMatchObject({
      success: false,
      code: 'PROVIDER_CREDITS_EXHAUSTED',
      error: expect.stringContaining('Insufficient API credit'),
    });
    const currentTime = new Date();
    const free = await (async () => {
      vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));
      try {
        return await route.POST(request({ type: 'tts', provider: 'fish', model: 's2.1-pro-free' }));
      } finally {
        vi.setSystemTime(currentTime);
        vi.useRealTimers();
      }
    })();
    expect(await free.json()).toMatchObject({
      success: true,
      audioData: expect.stringContaining('data:audio/mpeg;base64,'),
    });
  });
  it('uses an explicitly selected local TTS service without a hosted key', async () => {
    expect(
      await (
        await route.POST(request({ type: 'tts', provider: 'local', model: 'local-model' }))
      ).json()
    ).toMatchObject({ success: true, audioData: expect.stringContaining('base64,') });
    expect(requests.map((item) => item.url)).toEqual(['http://local-tts.example/tts']);
  });
  it('transcribes the generated sample using the selected owner STT account', async () => {
    expect(await (await route.POST(request(payload('stt')))).json()).toMatchObject({
      success: true,
      transcript: 'Hello world',
    });
    const sent = requests.find(
      (item) => new URL(item.url).pathname === '/v1/audio/transcriptions'
    )!;
    expect(sent.headers.get('authorization')).toBe('Bearer owner-key');
    const form = await sent.formData();
    expect(form.get('model')).toBe(getSttProviderMeta('openai').defaultModel);
    expect(form.get('file')).toBeInstanceOf(File);
  });
  it('reports an empty transcript explicitly', async () => {
    transcript = '';
    expect(await (await route.POST(request(payload('stt')))).json()).toMatchObject({
      success: true,
      transcript: '(empty transcript)',
    });
  });
});
