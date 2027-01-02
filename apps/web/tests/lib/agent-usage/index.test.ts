import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultAutoModelConfig, getAutoModelConfig } from '@/lib/auto-model-config';
import { getClaudeUsageProvider } from '@/lib/agent-usage/providers/claude-code';
import { getCodexUsageProvider } from '@/lib/agent-usage/providers/codex';
import { getAgyUsageProvider } from '@/lib/agent-usage/providers/agy';
import { readSubscriptionUsage } from '@/lib/classes/preparation/subscription-reserve';
import { getElevenLabsUsageProvider } from '@/lib/agent-usage/providers/elevenlabs';
import { getCartesiaUsageProvider } from '@/lib/agent-usage/providers/cartesia';
import { buildProvider } from '@/lib/agent-usage/utils';
import {
  formatUsageDuration,
  getAgentUsageStatus,
  parseCartesiaCreditUsagePayload,
  parseClaudeUsagePayload,
  parseCodexUsagePayload,
  parseElevenLabsSubscriptionPayload,
  resolveCartesiaBillingWindow,
} from '@/lib/agent-usage';

vi.mock('@/lib/auto-model-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auto-model-config')>()),
  getAutoModelConfig: vi.fn(),
}));

vi.mock('@/lib/sidedoor/credentials/runtime/provider-execution', () => ({
  captureSottoProviderAdmission: async ({ signal }: { signal?: AbortSignal }) => {
    signal?.throwIfAborted();
    return { validate: async (requestSignal: AbortSignal) => requestSignal.throwIfAborted() };
  },
}));

vi.mock('@/lib/agent-usage/providers/claude-code', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent-usage/providers/claude-code')>()),
  getClaudeUsageProvider: vi.fn(),
}));
vi.mock('@/lib/agent-usage/providers/codex', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent-usage/providers/codex')>()),
  getCodexUsageProvider: vi.fn(),
}));
vi.mock('@/lib/agent-usage/providers/agy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent-usage/providers/agy')>()),
  getAgyUsageProvider: vi.fn(),
}));
vi.mock('@/lib/agent-usage/providers/elevenlabs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent-usage/providers/elevenlabs')>()),
  getElevenLabsUsageProvider: vi.fn(),
}));
vi.mock('@/lib/agent-usage/providers/cartesia', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent-usage/providers/cartesia')>()),
  getCartesiaUsageProvider: vi.fn(),
}));

describe('configured provider usage', () => {
  const execution = {
    userId: 'usage-recipient',
    authorize: async () => ({ userId: 'usage-recipient' }),
  };

  beforeEach(() => {
    vi.mocked(getAutoModelConfig).mockResolvedValue(defaultAutoModelConfig());
    for (const [id, adapter] of [
      ['claude-code', getClaudeUsageProvider],
      ['codex', getCodexUsageProvider],
      ['agy', getAgyUsageProvider],
      ['elevenlabs', getElevenLabsUsageProvider],
      ['cartesia', getCartesiaUsageProvider],
    ] as const) {
      vi.mocked(adapter).mockResolvedValue(
        buildProvider({
          id,
          category: id === 'claude-code' || id === 'codex' || id === 'agy' ? 'agent' : 'audio',
          label: id,
          shortLabel: id,
          planLabel: null,
          status: 'action_required',
          detail: 'Authentication needs to be refreshed.',
          windows: [],
          credits: null,
          limitReached: false,
        })
      );
    }
  });

  afterEach(() => vi.resetAllMocks());

  it.each(['agy', 'codex', 'claude-code'] as const)(
    'measures the selected %s subscription for lesson reports',
    async (provider) => {
      const result = await readSubscriptionUsage(provider, execution);
      expect(result.id).toBe(provider);
    }
  );

  it.each([
    { disabled: ['claude-code'], expected: ['codex', 'agy', 'elevenlabs', 'cartesia'] },
    { disabled: ['codex'], expected: ['claude-code', 'agy', 'elevenlabs', 'cartesia'] },
    { disabled: ['agy'], expected: ['claude-code', 'codex', 'elevenlabs', 'cartesia'] },
    { disabled: ['claude-code', 'codex', 'agy'], expected: ['elevenlabs', 'cartesia'] },
  ])(
    'omits disabled system providers ($disabled) without probing them',
    async ({ disabled, expected }) => {
      vi.mocked(getAutoModelConfig).mockResolvedValue({
        ...defaultAutoModelConfig(),
        includedModels: disabled.map((id) => `__disabled-system-ai-provider:${id}`),
      });
      if (disabled.includes('claude-code')) {
        vi.mocked(getClaudeUsageProvider).mockRejectedValue(
          new Error('Disabled Claude was probed')
        );
      }
      if (disabled.includes('codex')) {
        vi.mocked(getCodexUsageProvider).mockRejectedValue(new Error('Disabled Codex was probed'));
      }
      if (disabled.includes('agy')) {
        vi.mocked(getAgyUsageProvider).mockRejectedValue(
          new Error('Disabled Antigravity was probed')
        );
      }

      const usage = await getAgentUsageStatus(execution);

      expect(usage.providers.map((provider) => provider.id)).toEqual(expected);
    }
  );

  it('keeps authentication warnings for enabled system providers', async () => {
    const usage = await getAgentUsageStatus(execution);

    expect(usage.providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'claude-code', status: 'action_required' }),
        expect.objectContaining({ id: 'codex', status: 'action_required' }),
      ])
    );
  });

  it('applies provider disabling on the next usage refresh', async () => {
    const enabled = await getAgentUsageStatus(execution);
    expect(enabled.providers).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'claude-code' })])
    );
    vi.mocked(getAutoModelConfig).mockResolvedValue({
      ...defaultAutoModelConfig(),
      includedModels: ['__disabled-system-ai-provider:claude-code'],
    });

    const disabled = await getAgentUsageStatus(execution);

    expect(disabled.providers.map((provider) => provider.id)).toEqual([
      'codex',
      'agy',
      'elevenlabs',
      'cartesia',
    ]);
  });
});

describe('agent-usage helpers', () => {
  it('rejects a canceled usage request before inspecting provider accounts', async () => {
    const controller = new AbortController();
    const failure = new Error('Usage request canceled');
    controller.abort(failure);
    await expect(
      getAgentUsageStatus({
        userId: 'canceled-recipient',
        signal: controller.signal,
        authorize: async () => {
          throw new Error('Canceled requests must not reach authorization');
        },
      })
    ).rejects.toBe(failure);
  });
  it('formats usage reset durations compactly', () => {
    expect(formatUsageDuration(55)).toBe('0m');
    expect(formatUsageDuration(7_500)).toBe('2h05m');
    expect(formatUsageDuration(190_800)).toBe('2d05h');
  });

  it('reads the reported Claude account and model-specific windows', () => {
    const now = new Date('2026-06-27T10:00:00.000Z');
    const weeklyReset = '2026-06-29T15:00:00.000Z';
    const { windows } = parseClaudeUsagePayload(
      {
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 42, resets_at: '2026-06-27T12:00:00.000Z' },
          seven_day: { utilization: 77, resets_at: weeklyReset },
          model_scoped: [{ display_name: 'Fable', utilization: 51, resets_at: weeklyReset }],
          extra_usage: { utilization: 100 },
        },
      },
      now
    );

    expect(windows).toMatchObject([
      { label: '5h', usedPercent: 42, remainingPercent: 58, resetIn: '2h00m' },
      { label: 'Wk', usedPercent: 77, remainingPercent: 23 },
      { label: 'Fable Wk', usedPercent: 51, remainingPercent: 49 },
    ]);
    expect(windows[1].resetIn).toBe('Jun 29');
  });

  it('keeps a Claude credential seed in a private directory without a configured home', async () => {
    const { getClaudeSharedCredentialsPath, resetClaudeRuntimeForTests } =
      await import('@/lib/agent-credentials/claude-shared');
    const seed = JSON.stringify({ claudeAiOauth: { accessToken: 'synthetic-access' } });
    let directory: string | undefined;
    try {
      resetClaudeRuntimeForTests();
      vi.stubEnv('CLAUDE_HOME', undefined);
      vi.stubEnv('CLAUDE_CODE_CREDENTIALS_JSON', seed);
      const path = getClaudeSharedCredentialsPath();
      if (!path) throw new Error('Expected a credentials file');
      directory = join(path, '..');
      expect((await stat(directory)).mode & 0o777).toBe(0o700);
      expect(await readFile(path, 'utf8')).toBe(seed);
      expect(getClaudeSharedCredentialsPath()).toBe(path);
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
      resetClaudeRuntimeForTests();
      vi.unstubAllEnvs();
    }
  });

  it('checks Claude allowance without a model turn or a refresh credential', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sotto-claude-usage-test-'));
    const marker = join(directory, 'workspace');
    const credentials = join(directory, '.credentials.json');
    const { resetClaudeRuntimeForTests } = await import('@/lib/agent-credentials/claude-shared');
    const { getClaudeUsageProvider: lookup, resetClaudeUsageCacheForTests } = await vi.importActual<
      typeof import('@/lib/agent-usage/providers/claude-code')
    >('@/lib/agent-usage/providers/claude-code');
    try {
      resetClaudeRuntimeForTests();
      vi.stubEnv('PATH', directory);
      vi.stubEnv('CLAUDE_HOME', directory);
      vi.stubEnv('ANTHROPIC_API_KEY', 'synthetic-platform-key');
      vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'synthetic-other-account');
      vi.stubEnv(
        'CLAUDE_CODE_CREDENTIALS_JSON',
        JSON.stringify({ claudeAiOauth: { accessToken: 'stale-seed', refreshTokenExpiresAt: 1 } })
      );
      await writeFile(
        credentials,
        JSON.stringify({
          claudeAiOauth: {
            accessToken: 'synthetic-access',
            refreshToken: 'synthetic-refresh',
            refreshTokenExpiresAt: 2,
          },
        })
      );
      await writeFile(
        join(directory, 'claude'),
        `#!${process.execPath}
const fs = require('node:fs');
const state = process.env.CLAUDE_CONFIG_DIR;
if (process.env.HOME !== state || process.env.ANTHROPIC_API_KEY ||
    process.env.CLAUDE_CODE_OAUTH_TOKEN) process.exit(1);
fs.writeFileSync(${JSON.stringify(marker)}, state);
const oauth = JSON.parse(fs.readFileSync(state + '/.credentials.json', 'utf8')).claudeAiOauth;
if (oauth.accessToken !== 'synthetic-access' || 'refreshToken' in oauth) process.exit(1);
let input = '';
process.stdin.on('data', (part) => input += part);
process.stdin.on('end', () => {
  const event = JSON.parse(input);
  if (event.type !== 'control_request' || event.request.subtype !== 'get_usage' ||
      event.request.skip_behaviors !== true) process.exit(1);
  console.log('fixture startup notice');
  console.log(JSON.stringify({ type: 'control_response', response: {
    subtype: 'success', request_id: event.request_id,
    response: { rate_limits_available: true, rate_limits: { seven_day: { utilization: 23 } } }
  }}));
});
`,
        { mode: 0o700 }
      );
      const provider = await lookup({
        userId: 'fixture-recipient',
        authorize: async () => ({ userId: 'fixture-recipient' }),
      });
      expect(provider).toMatchObject({
        status: 'ready',
        windows: [{ label: 'Wk', usedPercent: 23 }],
      });
      const workspace = await readFile(marker, 'utf8');
      await expect(readFile(join(workspace, '.credentials.json'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await writeFile(
        credentials,
        JSON.stringify({ claudeAiOauth: { accessToken: 'expired', expiresAt: 1 } })
      );
      expect(
        await lookup({
          userId: 'fixture-recipient',
          authorize: async () => ({ userId: 'fixture-recipient' }),
        })
      ).toMatchObject({ status: 'action_required', windows: [] });
    } finally {
      vi.unstubAllEnvs();
      resetClaudeRuntimeForTests();
      resetClaudeUsageCacheForTests();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('parses Codex usage windows and unlimited credits', () => {
    const now = new Date('2026-06-27T10:00:00.000Z');
    const parsed = parseCodexUsagePayload(
      {
        plan_type: 'plus',
        rate_limit: {
          limit_reached: false,
          primary_window: {
            used_percent: 84,
            reset_after_seconds: 3600,
            limit_window_seconds: 18000,
          },
          secondary_window: {
            used_percent: 17,
            reset_at: now.getTime() / 1000 + 604800,
            limit_window_seconds: 604800,
          },
        },
        credits: { unlimited: true, balance: '0' },
      },
      now
    );

    expect(parsed.errorCode).toBeNull();
    expect(parsed.planLabel).toBe('Plus');
    expect(parsed.credits).toEqual({ balance: '0', unlimited: true });
    expect(parsed.windows).toMatchObject([
      { label: '5h', usedPercent: 84, remainingPercent: 16, resetIn: '1h00m' },
      { label: 'Wk', usedPercent: 17, remainingPercent: 83 },
    ]);
  });

  it('keeps a reported zero and omits missing or expired subscription meters', () => {
    const now = new Date('2026-06-27T10:00:00.000Z');
    const payload = {
      rate_limits_available: true,
      rate_limits: {
        five_hour: null,
        seven_day: { utilization: 0, resets_at: '2026-06-26T10:00:00.000Z' },
      },
    };
    expect(parseClaudeUsagePayload(payload, now)).toEqual({ windows: [], incomplete: true });
    payload.rate_limits.seven_day.resets_at = '2026-06-28T10:00:00.000Z';
    expect(parseClaudeUsagePayload(payload, now)).toMatchObject({
      windows: [{ label: 'Wk', usedPercent: 0 }],
      incomplete: false,
    });
    expect(parseClaudeUsagePayload({ ...payload, rate_limits_available: false }, now)).toEqual({
      windows: [],
      incomplete: true,
    });

    const result = parseCodexUsagePayload(
      {
        rate_limit: {
          primary_window: { limit_window_seconds: 18_000 },
          secondary_window: { limit_window_seconds: 604_800, used_percent: 0 },
        },
        additional_rate_limits: [
          { limit_name: 'Spark', rate_limit: { primary_window: { limit_window_seconds: 18_000 } } },
        ],
      },
      now
    );
    expect(result.windows).toMatchObject([{ label: 'Wk', usedPercent: 0 }]);
  });

  it('parses Codex model-specific additional rate limits', () => {
    const now = new Date('2026-06-27T10:00:00.000Z');
    const parsed = parseCodexUsagePayload(
      {
        plan_type: 'pro',
        rate_limit: {
          limit_reached: false,
          primary_window: {
            used_percent: 22,
            reset_at: now.getTime() / 1000 + 7200,
            limit_window_seconds: 18000,
          },
          secondary_window: {
            used_percent: 43,
            reset_at: now.getTime() / 1000 + 604800,
            limit_window_seconds: 604800,
          },
        },
        additional_rate_limits: [
          {
            limit_name: 'GPT-5.3-Codex-Spark',
            metered_feature: 'gpt_5_3_codex_spark',
            rate_limit: {
              primary_window: {
                used_percent: 30,
                reset_at: now.getTime() / 1000 + 3600,
                limit_window_seconds: 18000,
              },
              secondary_window: {
                used_percent: 100,
                reset_at: now.getTime() / 1000 + 604800,
                limit_window_seconds: 604800,
              },
            },
          },
          {
            limit_name: 'GPT-5.3-Codex-Mini',
            metered_feature: 'gpt_5_3_codex_mini',
            rate_limit: {
              primary_window: {
                used_percent: 12,
                reset_at: now.getTime() / 1000 + 3600,
                limit_window_seconds: 18000,
              },
            },
          },
          {
            limit_name: 'GPT-5.3-Codex-Mini duplicate',
            metered_feature: 'gpt_5_3_codex_mini',
            rate_limit: {
              primary_window: {
                used_percent: 99,
                reset_at: now.getTime() / 1000 + 3600,
                limit_window_seconds: 18000,
              },
            },
          },
          'malformed',
        ],
      },
      now
    );

    expect(parsed.errorCode).toBeNull();
    expect(parsed.planLabel).toBe('Pro');
    expect(parsed.windows.map((window) => window.label)).toEqual([
      '5h',
      'Wk',
      'Spark 5h',
      'Spark Wk',
      'Mini 5h',
    ]);
    expect(parsed.windows).toMatchObject([
      { label: '5h', usedPercent: 22, resetIn: '2h00m' },
      { label: 'Wk', usedPercent: 43 },
      { label: 'Spark 5h', usedPercent: 30, resetIn: '1h00m' },
      { label: 'Spark Wk', usedPercent: 100 },
      { label: 'Mini 5h', usedPercent: 12 },
    ]);
  });

  it('reports Codex API errors without throwing', () => {
    const parsed = parseCodexUsagePayload({ error: { code: 'token_invalidated' } });

    expect(parsed.errorCode).toBe('token_invalidated');
    expect(parsed.windows).toEqual([]);
  });

  it('parses ElevenLabs subscription credits and reset time', () => {
    const now = new Date('2026-06-27T10:00:00.000Z');
    const parsed = parseElevenLabsSubscriptionPayload({
      tier: 'creator',
      status: 'active',
      character_count: 25_000,
      character_limit: 100_000,
      character_refresh_period: 'monthly_period',
      next_character_count_reset_unix: now.getTime() / 1000 + 86_400,
      can_extend_character_limit: false,
    });

    expect(parsed.errorCode).toBeNull();
    expect(parsed.planLabel).toBe('Creator');
    expect(parsed.credits?.label).toBe('75,000 credits left');
    expect(parsed.limitReached).toBe(false);
    expect(parsed.windows).toMatchObject([{ label: 'Mo', usedPercent: 25, remainingPercent: 75 }]);
  });

  it('parses Cartesia usage as used-only without a configured monthly limit', () => {
    const now = new Date('2026-06-27T10:00:00.000Z');
    const parsed = parseCartesiaCreditUsagePayload(
      {
        data: [
          {
            start_ts: '2026-06-01T00:00:00.000Z',
            end_ts: '2026-06-15T00:00:00.000Z',
            credits: 1200,
          },
          {
            start_ts: '2026-06-15T00:00:00.000Z',
            end_ts: '2026-06-27T10:00:00.000Z',
            credits: 345,
          },
        ],
      },
      {
        monthlyLimit: null,
        windowStart: new Date('2026-06-01T00:00:00.000Z'),
        windowEnd: new Date('2026-07-01T00:00:00.000Z'),
        now,
      }
    );

    expect(parsed.errorCode).toBeNull();
    expect(parsed.credits?.label).toBe('1,545 credits used');
    expect(parsed.windows).toMatchObject([
      { label: 'Mo', usedPercent: 0, valueLabel: '1,545 used', unbounded: true },
    ]);
  });

  it('parses Cartesia remaining credits with a configured monthly limit', () => {
    const now = new Date('2026-06-27T10:00:00.000Z');
    const parsed = parseCartesiaCreditUsagePayload(
      { data: [{ credits: 4000 }] },
      {
        monthlyLimit: 10_000,
        windowStart: new Date('2026-06-01T00:00:00.000Z'),
        windowEnd: new Date('2026-07-01T00:00:00.000Z'),
        now,
      }
    );

    expect(parsed.credits?.label).toBe('6,000 credits left');
    expect(parsed.limitReached).toBe(false);
    expect(parsed.windows).toMatchObject([
      { label: 'Mo', usedPercent: 40, remainingPercent: 60, valueLabel: '40%' },
    ]);
  });

  it('resolves Cartesia monthly billing windows from a configured reset day', () => {
    const window = resolveCartesiaBillingWindow(new Date('2026-06-27T10:00:00.000Z'), 15);

    expect(window.start.toISOString()).toBe('2026-06-15T00:00:00.000Z');
    expect(window.end.toISOString()).toBe('2026-07-15T00:00:00.000Z');
  });
});
