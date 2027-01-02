// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type {
  LocalCliExecutor,
  CliExecStreamEvent,
  CliStatusResponse,
  CliUsageResponse,
} from 'thesidedoor-core/runtime/cli-bridge';
import { subscription } from '../../../scripts/learning-evaluation/benchmark-subscription';

const signal = new AbortController().signal;
const selection = 'codex:tutor#effort=medium';
const finished: Extract<CliExecStreamEvent, { type: 'done' }> = {
  type: 'done',
  model: 'tutor',
  exitCode: 0,
  ok: true,
  finalText: '{"accept":true}',
  usage: { inputTokens: 75, outputTokens: 20, cachedInputTokens: 60, reasoningTokens: 7 },
};

function fakeClient(model = 'tutor') {
  const status: CliStatusResponse = {
    provider: 'codex',
    readiness: 'ready',
    authMode: 'subscription',
    version: '1.2.3',
    detail: null,
  };
  const limits: CliUsageResponse = {
    provider: 'codex',
    accountBinding: 'test-account',
    status: 'ready',
    authMode: 'subscription',
    planLabel: 'test',
    windows: [
      {
        id: 'rolling',
        label: 'Five hours',
        usedPercent: 69,
        resetAt: null,
        limitWindowSeconds: 18000,
        subscriptionScope: 'account',
        subscriptionModel: null,
      },
    ],
    limitReached: false,
    subscriptionIncomplete: false,
    refreshedAt: new Date().toISOString(),
    error: null,
  };
  const events: CliExecStreamEvent[] = [finished];
  const client: Pick<LocalCliExecutor, 'status' | 'models' | 'usage' | 'exec'> = {
    status: async () => status,
    models: async () => ({
      provider: status.provider,
      version: '1.2.3',
      source: 'live',
      defaultModel: model,
      defaultEffort: 'medium',
      models: [
        {
          id: model,
          name: model,
          isDefault: true,
          defaultEffort: 'medium',
          effortOptions: ['medium'],
        },
      ],
      error: null,
    }),
    usage: async () => limits,
    async *exec(request) {
      if (
        request.useWebSearch !== false ||
        request.streaming !== false ||
        request.model !== model ||
        request.prompt !== 'Example' ||
        request.provider !== status.provider ||
        request.timeoutMs !== 90000 ||
        request.maxOutputBytes !== 65536 ||
        (request.provider === 'codex' && request.effort !== 'medium')
      )
        throw new Error('Unexpected request');
      yield* events;
    },
  };
  return { client, status, limits, events };
}

describe('local subscription policy', () => {
  it('keeps accounting from a completed response and omits account identifiers', async () => {
    const { client } = fakeClient();
    const runner = await subscription(selection, signal, () => client);
    await runner.admit(signal);
    expect(JSON.stringify(runner.system)).not.toContain('test-account');
    expect(await runner.answer('Example', signal)).toEqual({
      calls: 1,
      output: finished.finalText,
      usage: { input: 75, output: 20, cached: 60, reasoning: 7 },
    });
  });

  it.each([
    'codex',
    'codex:tutor',
    'codex:other#effort=medium',
    'codex:tutor#effort=high',
    'codex:tutor#effort=low#effort=medium',
    'agy:tutor#effort=medium',
    'unknown:tutor',
    'codex:--version#effort=medium',
  ])('refuses an ambiguous or unavailable selection %s', async (id) => {
    const { client } = fakeClient();
    await expect(subscription(id, signal, () => client)).rejects.toThrow();
  });

  it('rejects an API login before sending a prompt', async () => {
    const { client, status } = fakeClient();
    status.authMode = 'api_key';
    await expect(subscription(selection, signal, () => client)).rejects.toThrow(/subscription/);
  });

  it('checks the reserve again when a new prompt reaches the limit', async () => {
    const { client, limits } = fakeClient();
    const runner = await subscription(selection, signal, () => client);
    await runner.admit(signal);
    limits.windows[0].usedPercent = 70;
    await expect(runner.admit(signal)).rejects.toThrow(/reserve/);
  });

  it.each<Partial<CliUsageResponse>>([
    { status: 'unavailable' },
    { subscriptionIncomplete: true },
    { authMode: 'api_key' },
    { windows: [] },
    { refreshedAt: new Date(0).toISOString() },
    { limitReached: true },
    { accountBinding: null },
    { accountBinding: ' ' },
    { provider: 'agy' },
    { error: 'unexpected private details' },
  ])('requires a fresh reading from the selected subscription (%#)', async (changes) => {
    const { client, limits } = fakeClient();
    Object.assign(limits, changes);
    const runner = await subscription(selection, signal, () => client);
    await expect(runner.admit(signal)).rejects.toThrow(/subscription|usage/);
  });

  it.each([Number.NaN, -1, 101])('rejects an invalid percentage (%#)', async (percent) => {
    const { client, limits } = fakeClient();
    limits.windows[0].usedPercent = percent;
    const runner = await subscription(selection, signal, () => client);
    await expect(runner.admit(signal)).rejects.toThrow(/subscription/);
  });

  it('explains missing usage without exposing client diagnostics', async () => {
    const { client, limits } = fakeClient();
    limits.error = 'private diagnostic';
    const runner = await subscription(selection, signal, () => client);
    await expect(runner.admit(signal)).rejects.toThrow(
      /^Cannot read subscription usage\. Check the local CLI and run --check again\.$/
    );
  });

  it('stops if the account or client changes', async () => {
    const { client, status, limits } = fakeClient();
    const runner = await subscription(selection, signal, () => client);
    await runner.admit(signal);
    limits.accountBinding = 'new-account';
    await expect(runner.admit(signal)).rejects.toThrow(/same subscription/);
    status.version = '1.2.4';
    await expect(runner.admit(signal)).rejects.toThrow(/client changed/);
  });

  it.each([
    ['gemini-4-neon-medium', 'Gemini Models'],
    ['claude-sonnet-5-5-medium', 'Claude and GPT models'],
    ['gpt-oss-medium', 'Claude and GPT models'],
  ])('requires both current Antigravity windows for %s', async (model, group) => {
    const { client, status, limits } = fakeClient(model);
    status.provider = limits.provider = 'agy';
    const base = {
      ...limits.windows[0],
      subscriptionScope: 'model' as const,
      subscriptionModel: group,
    };
    const rolling = { ...base, id: 'rolling', limitWindowSeconds: 18000 };
    const weekly = { ...base, id: 'weekly', limitWindowSeconds: 604800 };
    const other = {
      ...base,
      id: 'other',
      subscriptionModel: group === 'Gemini Models' ? 'Claude and GPT models' : 'Gemini Models',
      usedPercent: 91,
    };
    const runner = await subscription('agy:' + model, signal, () => client);
    limits.windows = [rolling, weekly, other];
    await runner.admit(signal);
    other.usedPercent = 100;
    limits.limitReached = true;
    await runner.admit(signal);
    limits.limitReached = false;
    other.usedPercent = 91;
    for (const window of [rolling, weekly]) {
      window.usedPercent = 70;
      await expect(runner.admit(signal)).rejects.toThrow(/reserve/);
      window.usedPercent = 69;
    }
    for (const windows of [
      [other],
      [rolling],
      [weekly],
      [rolling, rolling],
      [rolling, weekly, { ...rolling }],
      [weekly, { ...rolling, unbounded: true }],
      [rolling, { ...weekly, subscriptionModel: group + ' Preview' }],
      [rolling, { ...weekly, resetAt: new Date(0).toISOString() }],
      [rolling, weekly, { ...other, subscriptionModel: 'New limits' }],
    ]) {
      limits.windows = windows;
      await expect(runner.admit(signal)).rejects.toThrow(/usage/);
    }
  });

  it('applies the account reserve to Claude aliases without calling them fixed versions', async () => {
    const { client, status, limits } = fakeClient('haiku');
    status.provider = limits.provider = 'claude-code';
    const runner = await subscription('claude-code:haiku#effort=medium', signal, () => client);
    await runner.admit(signal);
    expect(runner.system.model).toBe('claude-code:haiku');
    limits.windows[0].usedPercent = 72;
    await expect(runner.admit(signal)).rejects.toThrow(/reserve/);
  });

  it('keeps cost unknown if the cache counters cannot be compared', async () => {
    const { client, status, limits, events } = fakeClient('gemini-4-neon-medium');
    status.provider = limits.provider = 'agy';
    limits.windows = [18000, 604800].map((seconds) => ({
      ...limits.windows[0],
      id: String(seconds),
      limitWindowSeconds: seconds,
      subscriptionScope: 'model',
      subscriptionModel: 'Gemini Models',
    }));
    events[0] = { ...finished, model: 'gemini-4-neon-medium' };
    const runner = await subscription('agy:gemini-4-neon-medium', signal, () => client);
    await runner.admit(signal);
    expect(await runner.answer('Example', signal)).toEqual({
      calls: 1,
      output: finished.finalText,
    });
    events[0] = {
      ...events[0],
      usage: { inputTokens: 10, outputTokens: 20, cacheWriteTokens: 5, cachedInputTokens: 0 },
    };
    expect(await runner.answer('Example', signal)).toEqual({
      calls: 1,
      output: finished.finalText,
    });
  });

  it('does not record text from an incomplete, conflicting or failed response', async () => {
    const { client, events } = fakeClient();
    const runner = await subscription(selection, signal, () => client);
    for (const invalid of [
      [],
      [finished, finished],
      [{ ...finished, ok: false }],
      [{ ...finished, model: 'other' }],
    ]) {
      events.splice(0, events.length, ...invalid);
      expect(await runner.answer('Example', signal)).toEqual({ calls: 1, error: 'client' });
    }
  });

  it('converts a thrown transport error to a category without the original text', async () => {
    const { client } = fakeClient();
    const runner = await subscription(selection, signal, () => client);
    expect(await runner.answer('Unexpected input', signal)).toEqual({ calls: 1, error: 'client' });
  });
});
