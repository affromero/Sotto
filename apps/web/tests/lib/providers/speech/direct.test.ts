// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createProviderTransport } from 'thesidedoor-core/providers/transport';
import { createSttProvider, sttProviderRules } from '@/lib/providers/stt';
import { GeminiTtsProvider } from '@/lib/providers/tts/direct/gemini.provider';
import { QwenTtsProvider } from '@/lib/providers/tts/direct/qwen.provider';
import { estimateTtsCost } from '@/lib/providers/tts-registry';
import { geminiOutput, mp3, qwenSentence, qwenStop, wave } from './responses';

const geminiUrl = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const qwenUrl = 'https://dashscope-intl.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
const qwen = { text: 'Guten Tag.', voiceId: 'longanhuan_v3.1', language: 'de-DE' };
const gemini = { text: 'Guten Tag.', voiceId: 'Kore', language: 'de' };

function recorded(response: Response, url = geminiUrl) {
  const requests: Request[] = [];
  const events: string[] = [];
  const transport = createProviderTransport({
    rules: [{ method: 'POST', url }],
    admit: async () => {
      events.push('admitted');
    },
    implementation: async (input) => {
      requests.push(new Request(input));
      return response;
    },
  });
  const callbacks = {
    onDispatch: () => events.push('dispatched'),
    onSettled: () => events.push('settled'),
  };
  return { transport, requests, events, callbacks };
}

it.each([
  { name: 'Gemini', Provider: GeminiTtsProvider },
  { name: 'Qwen', Provider: QwenTtsProvider },
])(
  'keeps $name speakers distinct within a lesson and varies the cast across lessons',
  ({ Provider }) => {
    const provider = new Provider('studio', recorded(new Response()).transport);
    const cast = new Set<string>();
    for (const episode of ['airport', 'hotel', 'restaurant', 'station']) {
      const host = provider.getVoiceId('HOST', episode);
      const expert = provider.getVoiceId('EXPERT', episode);
      expect(provider.getVoiceId('HOST', episode)).toBe(host);
      expect(provider.getVoiceId('EXPERT', episode)).toBe(expert);
      expect(host).not.toBe(expert);
      cast.add(host).add(expert);
    }
    expect(cast.size).toBeGreaterThan(2);
  }
);

describe('Gemini speech', () => {
  it('sends the selected voice, strips expression tags and reads one complete WAV', async () => {
    const boundary = recorded(geminiOutput({ type: 'audio', data: wave.toString('base64') }));
    const provider = new GeminiTtsProvider('studio', boundary.transport);
    expect(
      await provider.generateSpeech({
        ...gemini,
        ...boundary.callbacks,
        text: '[happy] Guten Tag.',
      })
    ).toEqual(wave);
    const [request] = boundary.requests;
    expect(request.headers.get('x-goog-api-key')).toBe('studio');
    expect(request.redirect).toBe('error');
    expect(await request.json()).toEqual({
      model: 'gemini-3.8-flash-tts',
      store: false,
      input: [{ type: 'user_input', content: [{ type: 'text', text: 'Guten Tag.' }] }],
      response_format: { type: 'audio' },
      generation_config: { speech_config: [{ voice: 'Kore' }] },
    });
    expect(boundary.events).toEqual(['admitted', 'dispatched', 'settled']);
    expect(estimateTtsCost('google', provider.getModelId(), gemini.text)).toBeNull();
  });

  it.each([
    ['incomplete', () => Response.json({ status: 'in_progress', steps: [] })],
    [
      'clipped',
      () => geminiOutput({ type: 'audio', data: wave.subarray(0, 45).toString('base64') }),
    ],
    ['external', () => geminiOutput({ type: 'audio', uri: 'https://example.invalid/file' })],
    ['malformed', () => geminiOutput({ type: 'audio', data: wave.toString('base64') + '!' })],
    [
      'multiple',
      () => geminiOutput(...[1, 2].map(() => ({ type: 'audio', data: wave.toString('base64') }))),
    ],
  ] as const)('rejects %s results', async (name, reply) => {
    const { transport } = recorded(reply());
    await expect(
      new GeminiTtsProvider('studio', transport).generateSpeech(gemini),
      name
    ).rejects.toThrow(/Gemini|base64/);
  });

  it('keeps Mandarin word times and interprets indexes as UTF-8 bytes', async () => {
    const boundary = recorded(
      geminiOutput({
        type: 'text',
        text: '早，您好！',
        annotations: [
          {
            type: 'word_info',
            text: '早',
            language_code: 'cmn-Hans-CN',
            start_offset: '0s',
            end_offset: '0.13s',
          },
          {
            type: 'word_info',
            start_index: 6,
            end_index: 12,
            start_offset: '0.2s',
            end_offset: '0.805s',
          },
        ],
      })
    );
    expect(sttProviderRules('google')).toEqual([{ method: 'POST', url: geminiUrl }]);
    const provider = createSttProvider(
      'google',
      'studio',
      'gemini-transcribe-1',
      boundary.transport
    );
    expect(await provider.transcribe(wave, { language: 'zh', ...boundary.callbacks })).toEqual({
      text: '早，您好！',
      language: 'zh',
      segments: [{ text: '早，您好！', start: 0, end: 0.805 }],
      words: [
        { word: '早', start: 0, end: 0.13 },
        { word: '您好', start: 0.2, end: 0.805 },
      ],
    });
    expect(await boundary.requests[0].json()).toEqual({
      model: 'gemini-transcribe-1',
      store: false,
      input: [{ type: 'audio', mime_type: 'audio/wav', data: wave.toString('base64') }],
      generation_config: {
        transcription_config: {
          language_codes: ['cmn-Hans-CN'],
          mode: { type: 'verbatim', timestamp_granularities: ['word'] },
        },
      },
    });
    expect(boundary.events).toEqual(['admitted', 'dispatched', 'settled']);
  });

  it('keeps untimed transcripts untimed and marks an M4A recording correctly', async () => {
    const boundary = recorded(geminiOutput({ type: 'text', text: 'Bonjour.' }));
    const m4a = Buffer.from('00000014667479704d344120000000004d344120', 'hex');
    const provider = createSttProvider('google', 'studio', undefined, boundary.transport);
    expect(await provider.transcribe(m4a)).toMatchObject({
      text: 'Bonjour.',
      words: [],
      segments: [],
    });
    expect((await boundary.requests[0].json()).input[0].mime_type).toBe('audio/m4a');
  });

  it('uses the predominant word language across a multilingual recording', async () => {
    const part = (text: string, code: string, time: number) => ({
      type: 'text',
      text,
      annotations: [
        {
          type: 'word_info',
          text,
          language_code: code,
          start_offset: time + 's',
          end_offset: time + 1 + 's',
        },
      ],
    });
    const { transport } = recorded(
      geminiOutput(part('Hi', 'en-US', 0), part('Ça', 'fr-FR', 1), part('va', 'fr-FR', 2))
    );
    const result = await createSttProvider('google', 'studio', undefined, transport).transcribe(
      wave
    );
    expect(result).toMatchObject({ language: 'fr', text: 'Hi Ça va' });
    expect(result.segments.map((entry) => entry.text)).toEqual(['Hi', 'Ça', 'va']);
  });

  it('rejects partial word timing instead of grading only part of a recording', async () => {
    const { transport } = recorded(
      geminiOutput(
        {
          type: 'text',
          text: 'Hallo',
          annotations: [{ type: 'word_info', text: 'Hallo', start_offset: '0s', end_offset: '1s' }],
        },
        { type: 'text', text: 'Welt' }
      )
    );
    await expect(
      createSttProvider('google', 'studio', undefined, transport).transcribe(wave)
    ).rejects.toThrow(/partial/i);
  });

  it('rejects impossible word timing', async () => {
    const bad = { type: 'word_info', text: 'A', start_offset: '2s', end_offset: '1.2s' };
    const { transport } = recorded(geminiOutput({ type: 'text', text: 'A', annotations: [bad] }));
    await expect(
      createSttProvider('google', 'studio', undefined, transport).transcribe(wave)
    ).rejects.toThrow(/timing/);
  });

  it('rejects oversized, unknown and cancelled recordings before admission', async () => {
    const { events, transport } = recorded(new Response());
    const provider = createSttProvider('google', 'studio', undefined, transport);
    await expect(provider.transcribe(Buffer.alloc(14 * 1024 * 1024 + 1))).rejects.toThrow(/14 MiB/);
    await expect(provider.transcribe(Buffer.from('notes'))).rejects.toThrow(/Unrecognized audio/);
    await expect(provider.transcribe(wave, { signal: AbortSignal.abort() })).rejects.toThrow(
      /abort/i
    );
    expect(events).toEqual([]);
  });
});

describe('Qwen speech', () => {
  it.each([
    ['qwen-audio-3.1-tts-flash@0.85', 0.85, 'de-DE', ['de']],
    ['qwen-audio-3.1-tts-flash', 1, 'zh', ['zh']],
    ['qwen-audio-3.1-tts-flash@1.15', 1.15, 'en', ['en']],
    ['qwen-audio-3.1-tts-flash', 1, undefined, undefined],
  ] as const)(
    'keeps %s in the audio identity and sends the underlying model',
    async (model, rate, language, hints) => {
      const boundary = recorded(new Response(qwenSentence + qwenStop), qwenUrl);
      const provider = new QwenTtsProvider('singapore', boundary.transport, model);
      const audio = await provider.generateSpeech({ ...qwen, ...boundary.callbacks, language });
      expect(audio).toEqual(mp3);
      expect(provider.getModelId()).toBe(model);
      expect(estimateTtsCost('qwen', model, qwen.text)).toBeNull();
      const [request] = boundary.requests;
      expect(request.headers.get('Authorization')).toBe('Bearer singapore');
      expect(request.headers.get('X-DashScope-SSE')).toBe('enable');
      expect(await request.json()).toEqual({
        model: 'qwen-audio-3.1-tts-flash',
        input: {
          text: 'Guten Tag.',
          voice: 'longanhuan_v3.1',
          format: 'mp3',
          sample_rate: 24000,
          rate,
          ...(hints && { language_hints: hints }),
        },
      });
      expect(boundary.events).toEqual(['admitted', 'dispatched', 'settled']);
    }
  );

  it.each([
    ['interrupted', qwenSentence],
    ['failed', qwenSentence + 'event:error\ndata:{"code":"InvalidParameter"}\n\n' + qwenStop],
    ['external only', qwenStop],
    ['unfinished sentence', qwenSentence.split('sentence-end')[0] + qwenStop],
  ])('rejects %s streams without claiming success', async (name, response) => {
    const boundary = recorded(new Response(response), qwenUrl);
    const provider = new QwenTtsProvider('singapore', boundary.transport);
    await expect(
      provider.generateSpeech({ ...qwen, ...boundary.callbacks }),
      name
    ).rejects.toThrow();
    expect(boundary.events).toEqual(['admitted', 'dispatched']);
  });

  it.each([
    ['bad!', /base64/],
    [Buffer.from('bad!').toString('base64'), /MP3/],
  ] as const)('settles a completed stream before rejecting bad audio %s', async (data, error) => {
    const damaged = qwenSentence.replace(mp3.subarray(0, 4).toString('base64'), data);
    const boundary = recorded(new Response(damaged + qwenStop), qwenUrl);
    const provider = new QwenTtsProvider('singapore', boundary.transport);
    await expect(provider.generateSpeech({ ...qwen, ...boundary.callbacks })).rejects.toThrow(
      error
    );
    expect(boundary.events).toEqual(['admitted', 'dispatched', 'settled']);
  });

  it('refuses unsupported choices before sending any text', async () => {
    const { events, transport } = recorded(new Response(), qwenUrl);
    expect(() => new QwenTtsProvider('singapore', transport, 'custom@0.1')).toThrow(/pace/);
    const provider = new QwenTtsProvider('singapore', transport);
    await expect(provider.generateSpeech({ ...qwen, language: 'es' })).rejects.toThrow(/language/);
    await expect(
      provider.generateSpeech({ ...qwen, voiceId: 'https://example.invalid/voice' })
    ).rejects.toThrow(/voice/);
    expect(events).toEqual([]);
  });

  it('preserves HTTP status for oversized errors without confirming a partial response', async () => {
    let canceled = false;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(64 * 1024 + 1));
      },
      cancel() {
        canceled = true;
      },
    });
    const boundary = recorded(new Response(body, { status: 429 }), qwenUrl);
    const provider = new QwenTtsProvider('singapore', boundary.transport);
    await expect(provider.generateSpeech({ ...qwen, ...boundary.callbacks })).rejects.toThrow(
      /^Speech request failed \(HTTP 429\)$/
    );
    expect(canceled).toBe(true);
    expect(boundary.events).toEqual(['admitted', 'dispatched']);
  });

  it('settles a rejection without echoing the provider body', async () => {
    const boundary = recorded(new Response('private', { status: 429 }), qwenUrl);
    const provider = new QwenTtsProvider('singapore', boundary.transport);
    await expect(provider.generateSpeech({ ...qwen, ...boundary.callbacks })).rejects.toThrow(
      /^Speech request failed \(HTTP 429\)$/
    );
    expect(boundary.events).toEqual(['admitted', 'dispatched', 'settled']);
  });
});
