// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
const serverConfiguration = vi.hoisted(() => ({
  values: {} as Record<string, string | null>,
  unavailable: false,
}));
vi.mock('@/lib/site-config', () => ({
  getSiteConfig: async () => {
    if (serverConfiguration.unavailable) throw new Error('Configuration unavailable');
    return serverConfiguration.values;
  },
}));
import {
  currentListeningStep,
  withClassPreparationStage,
  withClassPreparationUsage,
} from '@/lib/classes/preparation/usage';
import { loadAndRender } from '@/lib/prompt-loader';
import { structuredOutputInstructions } from '@/lib/providers/ai-registry';
import {
  buildTeachingAdjudicatorJsonSchema,
  buildTeachingCriticJsonSchema,
} from '@/lib/classes/quality/teaching-source/protocol';
import { parseTeachingCriticResponse } from '@/lib/classes/quality/teaching-review-protocol';
import {
  listeningExtractionFixture,
  listeningNarrativeExtractionFixture,
  listeningTurnsFixture,
} from '../../classes/listening/witness-fixture';
import { freshIntroProtocol } from '@/lib/classes/intro/protocol';
import { providerOutputFormat, providerOutputSchema } from '@/lib/providers/shared/output-schema';
import { invalidateServerInfra } from '@/lib/server-config';
import {
  generateSharedApi,
  streamSharedApi,
  streamSharedApiWithRetry,
  type SharedApiSelection,
} from '@/lib/providers/shared/shared-api';
import { usageFromGenerationError } from 'thesidedoor-core/ai/usage';

const selection: SharedApiSelection = {
  descriptor: {
    id: 'local',
    label: 'Local',
    transport: 'local',
    fields: [],
    models: [],
    capabilities: ['text', 'vision', 'structured'],
  },
  transport: 'compatible',
  credentials: { apiKey: 'selected-key' },
  model: 'selected-model',
  baseUrl: 'https://models.example/team/inference',
};
afterEach(() => {
  serverConfiguration.values = {};
  serverConfiguration.unavailable = false;
  invalidateServerInfra();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('shared API execution', () => {
  it.each([
    ['claude-sonnet-4-20250514', 0.2],
    ['claude-haiku-4-5-20251001', 0.2],
    ['claude-sonnet-4-6', 0.2],
    ['claude-opus-4-7', undefined],
    ['example-4-10', undefined],
    ['example-5.0-20260101', undefined],
    ['claude-haiku-5-5', undefined],
    ['claude-mythos-preview', undefined],
  ] as const)('sends only supported Messages sampling options for %s', async (model, expected) => {
    const bodies: Record<string, unknown>[] = [];
    const response = await generateSharedApi(
      {
        descriptor: { ...selection.descriptor, id: 'anthropic', transport: 'api' },
        transport: 'anthropic',
        credentials: { apiKey: 'selected-key' },
        model,
      },
      'Extract learning targets.',
      [{ role: 'user', content: 'Example' }],
      {
        maxTokens: 1400,
        temperature: 0.2,
        fetch: async (input, init) => {
          expect(String(input)).toBe('https://api.anthropic.com/v1/messages');
          // A newer API version removes sampling controls for every model.
          expect(new Headers(init?.headers).get('anthropic-version')).toBe('2023-06-01');
          bodies.push(JSON.parse(String(init?.body)));
          return Response.json({
            id: 'answer',
            type: 'message',
            role: 'assistant',
            model,
            content: [{ type: 'text', text: 'Result' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 4, output_tokens: 1 },
          });
        },
      }
    );
    expect(response).toMatchObject({ model, content: 'Result' });
    expect(bodies).toEqual([expect.objectContaining({ model, max_tokens: 1400 })]);
    expect(bodies[0]).not.toHaveProperty('top_p');
    expect(bodies[0]).not.toHaveProperty('top_k');
    if (expected === undefined) expect(bodies[0]).not.toHaveProperty('temperature');
    else expect(bodies[0]).toHaveProperty('temperature', expected);
  });

  it.each([
    ['anthropic', 'https://api.anthropic.com', true],
    ['google', 'https://generativelanguage.googleapis.com/v1beta/openai', true],
    ['local', 'https://generativelanguage.googleapis.com/v1beta/openai/', true],
    ['local', 'https://generativelanguage.googleapis.com.example/v1beta/openai', false],
    ['google', 'https://custom.example/team/openai', false],
  ] as const)('adapts lesson constraints only for %s at %s', async (id, baseUrl, adjust) => {
    const protocol = freshIntroProtocol(false);
    const schema = protocol.generationResponseFormat.schema;
    const before = structuredClone(schema);
    const messages = id === 'anthropic';
    const bodies: Record<string, unknown>[] = [];
    await generateSharedApi(
      {
        ...selection,
        descriptor: { ...selection.descriptor, id },
        transport: messages ? 'anthropic' : 'compatible',
        baseUrl,
      },
      'Prepare a lesson.',
      [{ role: 'user', content: 'Greet a friend.' }],
      {
        maxTokens: 1800,
        jsonSchema: protocol.generationResponseFormat,
        fetch: async (input, init) => {
          expect(String(input)).toBe(
            baseUrl.replace(/\/$/, '') + (messages ? '/v1/messages' : '/chat/completions')
          );
          const body = JSON.parse(String(init?.body));
          bodies.push(
            messages ? body.output_config.format.schema : body.response_format.json_schema.schema
          );
          return messages
            ? Response.json({
                id: 'answer',
                type: 'message',
                role: 'assistant',
                model: selection.model,
                content: [{ type: 'text', text: '{}' }],
                stop_reason: 'end_turn',
                usage: { input_tokens: 4, output_tokens: 1 },
              })
            : Response.json({
                choices: [{ message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 4, completion_tokens: 1 },
              });
        },
      }
    );
    expect(schema).toEqual(before);
    expect(bodies).toHaveLength(1);
    if (!adjust) {
      expect(bodies[0]).toEqual(before);
      return;
    }
    const submitted = bodies[0]!;
    expect(JSON.stringify(submitted)).not.toMatch(
      /"(?:minimum|maximum|maxItems)":|"minItems":[2-9]/
    );
    expect(submitted.required).toEqual(schema.required);
    expect(submitted.additionalProperties).toBe(false);
    expect(submitted).toHaveProperty('properties.about.properties.exampleIndex.type', 'integer');
    expect(submitted).toHaveProperty(
      'properties.about.properties.exampleIndex.description',
      expect.stringContaining('minimum')
    );
    expect(submitted).toHaveProperty('properties.focus.minItems', 1);
    expect(submitted).toHaveProperty(
      'properties.focus.description',
      expect.stringContaining('maxItems')
    );
    expect(submitted).toHaveProperty('properties.visuals.anyOf.0.type', 'object');
    expect(submitted).toHaveProperty('properties.visuals.anyOf.1.type', 'null');
    expect(protocol.schema.shape.about.safeParse({ exampleIndex: -1 }).success).toBe(false);
    const step = { text: 'Use this greeting.', exampleIndex: 0 };
    expect(protocol.schema.shape.focus.safeParse(Array(7).fill(step)).success).toBe(false);
  });

  it.each([2, 27])(
    'keeps all %i listening turns in the prompt without a second Gemini grammar',
    async (count) => {
      const passageText = Array.from({ length: count }, (_, index) =>
        index % 2 ? 'EXPERT: Wir waren im Park. Es war kalt.' : 'HOST: Gestern habe ich gekocht.'
      ).join('\n');
      const turns = listeningTurnsFixture(passageText);
      const fields = [{ passageText }];
      const review = {
        items: [
          {
            index: 0,
            findings: [],
            passageWitness: listeningExtractionFixture(turns),
            narrativeWitness: listeningNarrativeExtractionFixture(turns),
          },
        ],
      };
      const parse = (value: unknown) =>
        parseTeachingCriticResponse(JSON.stringify(value), fields, false, turns, [0], 'de');
      const critic = parse(review);
      const reviewSchemas = [
        buildTeachingCriticJsonSchema(fields, false, false, turns, [0], 'de'),
        buildTeachingAdjudicatorJsonSchema(fields, critic, false, 0, false, turns, [0], 'de'),
      ];
      const baseUrl = 'https://generativelanguage.googleapis.com/v1beta/openai';
      for (const jsonSchema of reviewSchemas) {
        const prompt =
          jsonSchema.name === 'class_teaching_critic'
            ? 'class/review-listening-passage.md'
            : 'class/review-listening-teaching-content.md';
        const contract = JSON.stringify(jsonSchema.schema);
        expect(contract).toContain('"narrativeWitness"');
        const google = {
          ...selection,
          transport: 'compatible' as const,
          baseUrl,
          requiresKey: true,
        };
        expect(providerOutputFormat(google, 'Review the passage.', jsonSchema)).toMatchObject({
          schema: expect.any(Object),
          schemaName: jsonSchema.name,
        });
        const quiz = { ...jsonSchema, name: 'class_listening_quiz' };
        expect(providerOutputFormat(google, contract, quiz)).toMatchObject({
          schemaName: 'class_listening_quiz',
          schema: expect.any(Object),
        });
        if (prompt === 'class/review-listening-teaching-content.md')
          expect(contract).toContain('"properties":{}');
        for (const [id, url, inline] of [
          ['google', baseUrl, true],
          ['local', baseUrl + '/', true],
          ['local', baseUrl + '/proxy', false],
          ['google', 'https://models.example/v1beta/openai', false],
        ] as const) {
          const system = loadAndRender(prompt, {
            OUTPUT_SCHEMA_INSTRUCTIONS: structuredOutputInstructions(id, jsonSchema.schema),
          });
          expect(system).toContain(contract);
          const sent: { messages: unknown[]; response_format: { type: string } }[] = [];
          await generateSharedApi(
            { ...selection, descriptor: { ...selection.descriptor, id }, baseUrl: url },
            system,
            [{ role: 'user', content: 'Review this synthetic transcript.' }],
            {
              jsonSchema,
              maxTokens: 8192,
              fetch: async (_url, init) => {
                sent.push(JSON.parse(String(init?.body)));
                return Response.json({
                  choices: [
                    { message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' },
                  ],
                  usage: { prompt_tokens: 8, completion_tokens: 1 },
                });
              },
            }
          );
          expect(sent).toHaveLength(1);
          const sentBody = sent[0]!;
          expect(sentBody.messages[0]).toEqual({ role: 'system', content: system });
          if (inline) expect(sentBody.response_format).toEqual({ type: 'json_object' });
          else
            expect(sentBody.response_format).toMatchObject({
              type: 'json_schema',
              json_schema: { schema: jsonSchema.schema },
            });
        }
        expect(JSON.stringify(jsonSchema.schema)).toBe(contract);
      }
      const missing = structuredClone(review);
      Reflect.deleteProperty(missing.items[0]!.narrativeWitness.turns, '1');
      expect(() => parse(missing)).toThrow();
      expect(() => parse({})).toThrow();
    }
  );

  it('isolates listening step labels across concurrent requests and never echoes custom names', async () => {
    const calls = [
      [undefined, 'script'],
      ['learning_script_turn_repair', 'script_repair'],
      ['class_listening_quiz', 'quiz'],
      ['class_section_quality', 'quiz_review'],
      ['class_teaching_critic', 'critic'],
      ['class_teaching_adjudicator', 'adjudicator'],
      ['class_teaching_novel_finding_corroboration', 'corroboration'],
      ['private-sentinel', 'other'],
    ] as const;
    await withClassPreparationUsage('op', async () => {
      await Promise.all(
        calls.map(([name, expected]) =>
          withClassPreparationStage('listening', async () => {
            const steps: (string | undefined)[] = [];
            await generateSharedApi(
              selection,
              'Review this.',
              [{ role: 'user', content: 'Question' }],
              {
                ...(name ? { jsonSchema: { name, schema: { type: 'object' } } } : {}),
                maxTokens: 32,
                fetch: async () => {
                  await Promise.resolve();
                  steps.push(currentListeningStep());
                  return Response.json({
                    choices: [
                      { message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' },
                    ],
                    usage: { prompt_tokens: 8, completion_tokens: 1 },
                  });
                },
              }
            );
            expect(steps).toEqual([expected]);
            expect(currentListeningStep()).toBeUndefined();
          })
        )
      );
      expect(currentListeningStep()).toBeUndefined();
    });
  });

  it('keeps property names and literals intact when simplifying Gemini definitions', () => {
    const schema = {
      type: 'object',
      properties: { maximum: { $ref: '#/$defs/limit' }, example: { const: { minimum: 1 } } },
      required: ['maximum', 'example'],
      $defs: { limit: { type: 'integer', maximum: 8, description: 'Choose a limit.' } },
    };
    const result = providerOutputSchema(
      {
        ...selection,
        transport: 'compatible',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
        requiresKey: true,
      },
      schema
    );
    expect(result).toEqual({
      ...schema,
      $defs: { limit: { type: 'integer', description: 'Choose a limit.\nmaximum: 8' } },
    });
    expect(schema.$defs.limit.maximum).toBe(8);
  });

  it('sends Muse structured requests to Meta using only the selected credential', async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://api.meta.ai/v1/chat/completions');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer meta-selected-key');
      expect(JSON.parse(String(init?.body))).toMatchObject({
        model: 'muse-spark-1.3',
        max_completion_tokens: 4096,
        response_format: { type: 'json_schema', json_schema: { name: 'grade' } },
      });
      return Response.json({
        choices: [
          { message: { role: 'assistant', content: '{"correct":true}' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 20 },
      });
    });
    const { createAIProvider } = await import('@/lib/providers/ai');
    expect(
      await createAIProvider('meta').generateResponse('Grade this answer.', [], {
        apiKeyOverride: 'meta-selected-key',
        skipModeration: true,
        jsonSchema: {
          name: 'grade',
          schema: {
            type: 'object',
            properties: { correct: { type: 'boolean' } },
            required: ['correct'],
            additionalProperties: false,
          },
        },
      })
    ).toMatchObject({ content: '{"correct":true}', inputTokens: 10, outputTokens: 20 });
  });
  it('uses the selected compatible provider credential', async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://api.groq.com/openai/v1/chat/completions');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer groq-owner-key');
      return Response.json({
        choices: [
          { message: { role: 'assistant', content: 'Selected service' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 2 },
      });
    });
    const { createAIProvider } = await import('@/lib/providers/ai');
    expect(
      await createAIProvider('groq').generateResponse('', [], {
        model: 'chosen-model',
        apiKeyOverride: 'groq-owner-key',
        skipModeration: true,
      })
    ).toMatchObject({ content: 'Selected service', model: 'chosen-model' });
  });
  it.each([false, true])(
    'keeps the configured OpenAI endpoint, key and model across retries with web search %s',
    async (useWebSearch) => {
      const endpoint = 'https://proxy.example/team/';
      const destinations: string[] = [];
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        destinations.push(String(input));
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer captured-key');
        expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'captured-model' });
        if (destinations.length === 1) {
          return Response.json({ error: { message: 'Rate limited' } }, { status: 429 });
        }
        return useWebSearch
          ? Response.json({ id: 'done', status: 'completed', output: [] })
          : Response.json({
              id: 'done',
              choices: [
                { message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' },
              ],
            });
      });
      const { createAIProvider } = await import('@/lib/providers/ai');
      expect(
        await createAIProvider('openai').generateResponse('', [], {
          endpoint,
          apiKeyOverride: 'captured-key',
          model: 'captured-model',
          skipModeration: true,
          useWebSearch,
        })
      ).toMatchObject({ model: 'captured-model' });
      const expected = `https://proxy.example/team/${useWebSearch ? 'responses' : 'chat/completions'}`;
      expect(destinations).toEqual([expected, expected]);
    }
  );
  it.each([false, true])(
    'does not retry an empty OpenAI length result when its callback fails: %s',
    async (failCallback) => {
      const requests: string[] = [];
      vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        requests.push(String(input));
        return new Response(
          [
            { choices: [{ delta: {}, finish_reason: 'length' }] },
            { choices: [], usage: { prompt_tokens: 12, completion_tokens: 4 } },
          ]
            .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
            .join('') + 'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } }
        );
      });
      const failure = Object.assign(new Error('Usage storage failed'), { status: 503 });
      const { createAIProvider } = await import('@/lib/providers/ai');
      const stream = createAIProvider('openai').streamResponse('', [], {
        model: 'chosen',
        apiKeyOverride: 'request-key',
        skipModeration: true,
        ...(failCallback
          ? {
              onUsage() {
                throw failure;
              },
            }
          : {}),
      });
      const result = await stream.next().catch((error: unknown) => error);
      if (failCallback) expect(result).toBe(failure);
      else
        expect(usageFromGenerationError(result)).toMatchObject({
          inputTokens: 12,
          outputTokens: 4,
        });
      expect(requests).toEqual(['https://api.openai.com/v1/chat/completions']);
    }
  );
  it.each([false, true])(
    'preserves OpenAI reasoning budgets, images and schemas with web search %s',
    async (useWebSearch) => {
      const { getAiProviderMeta } = await import('@/lib/providers/ai-registry');
      const model = getAiProviderMeta('openai').models.find((entry) => entry.isReasoning)?.id;
      if (!model) throw new Error('Missing reasoning model fixture');
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        expect(String(input)).toBe(
          `https://api.openai.com/v1/${useWebSearch ? 'responses' : 'chat/completions'}`
        );
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer request-key');
        expect(body.model).toBe(model);
        expect(body.temperature).toBe(0);
        if (useWebSearch) {
          expect(body).toMatchObject({
            max_output_tokens: 1024,
            tools: [{ type: 'web_search_preview' }],
            text: { format: { name: 'worksheet' } },
            input: [
              { role: 'assistant', content: [{ type: 'input_image', image_url: 'proxy:history' }] },
            ],
          });
          return Response.json({
            id: 'done',
            status: 'completed',
            output: [
              {
                type: 'message',
                role: 'assistant',
                content: [{ type: 'output_text', text: '{}', annotations: [] }],
              },
            ],
            usage: { input_tokens: 9, output_tokens: 2 },
          });
        }
        expect(body).toMatchObject({
          max_completion_tokens: 16384,
          response_format: { json_schema: { name: 'worksheet' } },
          messages: [
            { role: 'system' },
            {
              role: 'assistant',
              content: [{ type: 'image_url', image_url: { url: 'proxy:history' } }],
            },
          ],
        });
        return Response.json({
          id: 'done',
          choices: [{ message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 9, completion_tokens: 2 },
        });
      });
      const { createAIProvider } = await import('@/lib/providers/ai');
      expect(
        await createAIProvider('openai').generateResponse(
          'system',
          [{ role: 'assistant', content: [{ type: 'image_url', url: 'proxy:history' }] }],
          {
            model,
            apiKeyOverride: 'request-key',
            maxTokens: 1024,
            temperature: 0,
            useWebSearch,
            skipModeration: true,
            jsonSchema: { name: 'worksheet', schema: { type: 'object' } },
          }
        )
      ).toMatchObject({ content: '{}', model, inputTokens: 9, outputTokens: 2 });
    }
  );

  it.each(['', 'partial'])(
    'preserves OpenAI length behavior and measured usage for %s output',
    async (content) => {
      vi.stubGlobal('fetch', async () =>
        Response.json({
          id: 'done',
          choices: [{ message: { role: 'assistant', content }, finish_reason: 'length' }],
          usage: { prompt_tokens: 11, completion_tokens: 4 },
        })
      );
      const { createAIProvider } = await import('@/lib/providers/ai');
      const result = await createAIProvider('openai')
        .generateResponse('', [], {
          model: 'chosen',
          apiKeyOverride: 'request-key',
          skipModeration: true,
        })
        .catch((error: unknown) => error);
      if (content) expect(result).toMatchObject({ content, inputTokens: 11, outputTokens: 4 });
      else {
        expect(result).toBeInstanceOf(Error);
        expect(usageFromGenerationError(result)).toMatchObject({
          inputTokens: 11,
          outputTokens: 4,
        });
      }
    }
  );
  it('does not repeat nonstream generation when its usage callback fails', async () => {
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return Response.json({
        id: 'done',
        choices: [{ message: { role: 'assistant', content: 'Complete' }, finish_reason: 'stop' }],
      });
    });
    const failure = Object.assign(new Error('Usage storage failed'), { status: 503 });
    const { createAIProvider } = await import('@/lib/providers/ai');
    await expect(
      createAIProvider('groq').generateResponse('', [], {
        model: 'chosen',
        apiKeyOverride: 'selected',
        skipModeration: true,
        onUsage() {
          throw failure;
        },
      })
    ).rejects.toBe(failure);
    expect(requests).toEqual(['https://api.groq.com/openai/v1/chat/completions']);
  });
  it('uses a captured local endpoint and model even if current configuration is unavailable', async () => {
    serverConfiguration.unavailable = true;
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('localhost:11434/v1/chat/completions');
      return Response.json({
        choices: [{ message: { role: 'assistant', content: 'Saved' }, finish_reason: 'stop' }],
      });
    });
    const { createAIProvider } = await import('@/lib/providers/ai');
    const result = await createAIProvider('local').generateResponse('', [], {
      endpoint: 'http://localhost:11434/v1',
      model: 'local:captured',
      skipModeration: true,
      fetch,
    });
    expect(result.content).toBe('Saved');
  });

  it('preserves local endpoint paths, model prefixes and the configured local credential', async () => {
    serverConfiguration.values = {
      aiBaseUrl: 'http://localhost:11434/custom/api/',
      aiModel: 'host-model',
    };
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('http://localhost:11434/custom/api/chat/completions');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer local-secret');
      expect(JSON.parse(String(init?.body))).toMatchObject({
        model: 'host-model',
        max_completion_tokens: 4096,
      });
      return Response.json({
        id: 'done',
        choices: [
          { message: { role: 'assistant', content: 'Local answer' }, finish_reason: 'stop' },
        ],
      });
    });
    const { createAIProvider } = await import('@/lib/providers/ai');
    expect(
      await createAIProvider('local').generateResponse('', [], {
        model: 'local: host-model ',
        apiKeyOverride: ' local-secret ',
        skipModeration: true,
      })
    ).toMatchObject({
      content: 'Local answer',
      model: 'host-model',
      inputTokens: null,
      outputTokens: null,
    });
  });
  it('uses the configured local backend without borrowing an ambient cloud key', async () => {
    serverConfiguration.values = {
      aiBaseUrl: 'http://localhost:11434/v1',
      aiModel: 'host-model',
    };
    vi.stubEnv('OPENAI_API_KEY', 'unrelated-cloud-key');
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('http://localhost:11434/v1/chat/completions');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer local');
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'host-model' });
      return Response.json({
        choices: [
          { message: { role: 'assistant', content: 'Keyless answer' }, finish_reason: 'stop' },
        ],
      });
    });
    const { createAIProvider } = await import('@/lib/providers/ai');
    expect(
      await createAIProvider('local').generateResponse('', [], { skipModeration: true })
    ).toMatchObject({
      content: 'Keyless answer',
      model: 'host-model',
    });
  });
  it.each([
    ['xai', 'https://api.x.ai/v1/chat/completions'],
    ['deepseek', 'https://api.deepseek.com/v1/chat/completions'],
    ['mistral', 'https://api.mistral.ai/v1/chat/completions'],
    ['groq', 'https://api.groq.com/openai/v1/chat/completions'],
    ['nvidia', 'https://integrate.api.nvidia.com/v1/chat/completions'],
  ])(
    'routes %s through the shared transport without changing its endpoint',
    async (id, endpoint) => {
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe(endpoint);
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer chosen-key');
        expect(JSON.parse(String(init?.body))).toMatchObject({
          model: 'chosen-model',
          max_completion_tokens: 4321,
          temperature: 0,
        });
        return Response.json({
          id: 'done',
          choices: [{ message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 8, completion_tokens: 2 },
        });
      });
      const { createAIProvider } = await import('@/lib/providers/ai');
      expect(
        await createAIProvider(id).generateResponse('system', [], {
          model: 'chosen-model',
          apiKeyOverride: 'chosen-key',
          maxTokens: 4321,
          temperature: 0,
          skipModeration: true,
          useWebSearch: true,
        })
      ).toMatchObject({ content: 'Hello', model: 'chosen-model', inputTokens: 8, outputTokens: 2 });
    }
  );
  it('retries a compatible stream that fails to open and reports usage once', async () => {
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (url: RequestInfo | URL) => {
      requests.push(String(url));
      if (requests.length === 1) {
        return Response.json({ error: { message: 'Unavailable' } }, { status: 503 });
      }
      return new Response(
        'data: {"choices":[{"delta":{"content":"Ready"},"finish_reason":"stop"}]}\n\n' +
          'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":2}}\n\n' +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } }
      );
    });
    const usage: unknown[] = [];
    const stream = streamSharedApiWithRetry('test', selection, '', [], {
      maxTokens: 10,
      onUsage: (value) => usage.push(value),
    });
    expect(await Array.fromAsync(stream)).toEqual(['Ready']);
    expect(usage).toEqual([expect.objectContaining({ inputTokens: 7, outputTokens: 2 })]);
    expect(requests).toEqual(
      Array(2).fill('https://models.example/team/inference/chat/completions')
    );
  });

  it('does not retry successful empty generation when an application callback fails', async () => {
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return new Response(
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } }
      );
    });
    const failure = Object.assign(new Error('Usage persistence failed'), { status: 503 });
    const stream = streamSharedApiWithRetry('test', selection, '', [], {
      maxTokens: 1,
      onUsage() {
        throw failure;
      },
    });
    await expect(stream.next()).rejects.toBe(failure);
    expect(requests).toEqual(['https://models.example/team/inference/chat/completions']);
  });
  it('uses the shared SDK through the Google factory with its custom endpoint and selected model', async () => {
    const endpoint = 'https://google-proxy.example/team/openai/';
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://google-proxy.example/team/openai/chat/completions');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer request-key');
      expect(JSON.parse(String(init?.body))).toMatchObject({
        model: 'chosen-google',
        temperature: 0,
        max_completion_tokens: 4096,
      });
      return Response.json({
        id: 'done',
        choices: [{ message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      });
    });
    const { createAIProvider } = await import('@/lib/providers/ai');
    expect(
      await createAIProvider('google').generateResponse(
        'system',
        [{ role: 'user', content: 'hello' }],
        {
          model: 'chosen-google',
          apiKeyOverride: 'request-key',
          endpoint,
          skipModeration: true,
          temperature: 0,
        }
      )
    ).toMatchObject({ content: 'Hello', model: 'chosen-google', inputTokens: 3, outputTokens: 1 });
  });
  it('preserves the captured endpoint, image history and generation options', async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://models.example/team/inference/chat/completions');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer selected-key');
      expect(JSON.parse(String(init?.body))).toMatchObject({
        model: 'selected-model',
        max_completion_tokens: 4321,
        temperature: 0,
        messages: [
          { role: 'system', content: 'system' },
          {
            role: 'assistant',
            content: [{ type: 'image_url', image_url: { url: 'proxy:retained-image' } }],
          },
        ],
        response_format: { json_schema: { name: 'worksheet', schema: { type: 'object' } } },
      });
      return Response.json({
        id: 'done',
        model: 'provider-alias',
        choices: [{ message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 9, completion_tokens: 2 },
      });
    });
    const result = await generateSharedApi(
      selection,
      'system',
      [{ role: 'assistant', content: [{ type: 'image_url', url: 'proxy:retained-image' }] }],
      {
        maxTokens: 4321,
        temperature: 0,
        jsonSchema: { name: 'worksheet', schema: { type: 'object' } },
        onUsage(usage) {
          usage.inputTokens = 999;
        },
      }
    );
    expect(result).toMatchObject({
      content: '{}',
      model: 'selected-model',
      inputTokens: 9,
      outputTokens: 2,
      finishReason: 'complete',
    });
  });

  it('keeps unmeasured usage unknown and exposes truncated completion to product policy', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({
        id: 'done',
        choices: [{ message: { role: 'assistant', content: 'partial' }, finish_reason: 'length' }],
      })
    );
    expect(await generateSharedApi(selection, '', [], { maxTokens: 1 })).toMatchObject({
      content: 'partial',
      finishReason: 'length',
      inputTokens: null,
      outputTokens: null,
    });
  });

  it('preserves provider status without silently retrying a failed attempt', async () => {
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return Response.json({ error: { message: 'Rate limited' } }, { status: 429 });
    });
    await expect(generateSharedApi(selection, '', [], { maxTokens: 1 })).rejects.toMatchObject({
      status: 429,
    });
    expect(requests).toEqual(['https://models.example/team/inference/chat/completions']);
  });

  it('streams measured final usage without letting callbacks mutate retained completion', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          [
            { choices: [{ delta: { content: 'Hello' }, finish_reason: 'stop' }] },
            { choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } },
          ]
            .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
            .join('') + 'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } }
        )
    );
    const chunks: string[] = [];
    let inputTokens: number | null | undefined;
    for await (const chunk of streamSharedApi(selection, '', [], {
      maxTokens: 20,
      onUsage(usage) {
        usage.inputTokens = 999;
      },
      onFinish(finish) {
        inputTokens = finish.usage?.inputTokens;
      },
    }))
      chunks.push(chunk);
    expect(chunks.join('')).toBe('Hello');
    expect(inputTokens).toBe(7);
  });

  it.each(['bridge', 'google', 'openai'])(
    'interrupts a pending body read through the public %s stream',
    async (entrypoint) => {
      let started!: () => void;
      const opened = new Promise<void>((resolve) => {
        started = resolve;
      });
      let stopped = false;
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe(
          entrypoint === 'openai'
            ? 'https://api.openai.com/v1/chat/completions'
            : 'https://models.example/team/inference/chat/completions'
        );
        return new Response(
          new ReadableStream({
            start(controller) {
              init?.signal?.addEventListener(
                'abort',
                () => {
                  stopped = true;
                  controller.error(init.signal?.reason);
                },
                { once: true }
              );
              started();
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } }
        );
      });
      const stream =
        entrypoint === 'bridge'
          ? streamSharedApi(selection, '', [], { maxTokens: 20 })
          : (await import('@/lib/providers/ai'))
              .createAIProvider(entrypoint)
              .streamResponse('', [], {
                maxTokens: 20,
                apiKeyOverride: 'selected-key',
                ...(entrypoint === 'google' ? { endpoint: selection.baseUrl } : {}),
                model: 'selected-model',
                skipModeration: true,
              });
      const pending = stream.next().catch((error: unknown) => error);
      await opened;
      await expect(stream.return(undefined)).resolves.toMatchObject({ done: true });
      expect(await pending).toBeInstanceOf(Error);
      expect(stopped).toBe(true);
    }
  );
});
