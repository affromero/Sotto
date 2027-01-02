// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { createSelectedApiRegistry } from 'thesidedoor-core/ai/providers';
import {
  captureApiEndpoint,
  captureLocalAiEndpoint,
  selectedApi,
} from '@/lib/providers/shared/api-selection';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('binds the Google preset to the same endpoint as its normalized custom URL', () => {
  const custom = captureLocalAiEndpoint('https://generativelanguage.googleapis.com/v1beta/openai/');
  expect(captureApiEndpoint('google')).toBe(custom);
});

it.each([
  ['https://MODEL.example:443/tenant/v1///', 'https://model.example/tenant/v1'],
  ['http://[::1]:8081/speech/v1/', 'http://[::1]:8081/speech/v1'],
  ['http://localhost:11434/', 'http://localhost:11434'],
])('captures the configured endpoint %s without using environment defaults', (input, expected) => {
  vi.stubEnv('OPENAI_BASE_URL', 'https://other.example/v1');
  expect(captureLocalAiEndpoint(input)).toBe(expected);
});

it.each([
  'file:///tmp',
  'https://user@host.example/v1',
  'https://host.example/v1?x=1',
  'https://host.example/v1#test',
])('rejects an invalid compatible address %s before binding', (input) => {
  expect(() => captureLocalAiEndpoint(input)).toThrow(expect.objectContaining({ code: 'invalid' }));
});

it('captures a local binding before its required saved key exists', async () => {
  vi.stubGlobal('fetch', () => {
    throw new Error('Missing credentials must not reach the local endpoint');
  });
  const selection = selectedApi({
    provider: 'local',
    label: 'Local',
    transport: 'compatible',
    apiKey: '',
    endpoint: 'http://localhost:11434/v1/',
  });
  expect(await createSelectedApiRegistry(selection).validateCredentials('local')).toMatchObject({
    status: 'missing',
    readiness: { code: 'missing_credentials' },
  });
});

it('captures the exact Google text endpoint stored by Sidedoor', () => {
  expect(captureApiEndpoint('google')).toBe(
    'https://generativelanguage.googleapis.com/v1beta/openai'
  );
});

it.each(['anthropic', 'openai', 'google'])(
  'does not dispatch with empty saved %s credentials',
  async (provider) => {
    const requests: unknown[] = [];
    vi.stubGlobal('fetch', async (...args: unknown[]) => {
      requests.push(args);
      return Response.json({ data: [] });
    });
    const registry = createSelectedApiRegistry(
      selectedApi({
        provider,
        label: provider,
        transport: provider === 'anthropic' ? 'anthropic' : 'compatible',
        apiKey: '',
        endpoint: captureApiEndpoint(provider),
      })
    );
    expect((await registry.validateCredentials(provider)).status).toBe('missing');
    expect(requests).toEqual([]);
  }
);

it.each([
  ['google', 'compatible', 'https://generativelanguage.googleapis.com/v1beta/openai/models'],
  ['openai', 'compatible', 'https://api.openai.com/v1/models'],
  ['openai', 'responses', 'https://api.openai.com/v1/models'],
  ['anthropic', 'anthropic', 'https://api.anthropic.com/v1/models?limit=1'],
] as const)(
  'uses the canonical captured %s endpoint with %s validation',
  async (provider, transport, expectedEndpoint) => {
    const selected = selectedApi({
      provider,
      label: provider,
      transport,
      apiKey: 'personal-key',
      endpoint: captureApiEndpoint(provider),
    });
    const requests: Array<{ endpoint: string; key: string | null }> = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      requests.push({
        endpoint: String(input),
        key: headers.get(provider === 'anthropic' ? 'x-api-key' : 'authorization'),
      });
      return Response.json({ data: [], has_more: false, first_id: null, last_id: null });
    });
    expect(await createSelectedApiRegistry(selected).validateCredentials(provider)).toMatchObject({
      status: provider === 'anthropic' ? 'valid' : 'inconclusive',
      readiness: { code: 'ready' },
    });
    expect(requests).toEqual([
      {
        endpoint: expectedEndpoint,
        key: provider === 'anthropic' ? 'personal-key' : 'Bearer personal-key',
      },
    ]);
  }
);
