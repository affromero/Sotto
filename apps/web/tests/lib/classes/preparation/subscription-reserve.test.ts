import { describe, expect, it } from 'vitest';
import type { AgentUsageProvider, AgentUsageWindow } from '@/lib/agent-usage/types';
import { mapBridgeUsageToAgentProvider } from '@/lib/agents/cli-bridge';
import { subscriptionReserveStop } from '@/lib/classes/preparation/subscription-reserve';

const now = Date.parse('2026-12-05T12:00:00Z');
const resetAt = '2026-12-07T12:00:00.000Z';
const account: AgentUsageWindow = {
  label: 'Wk',
  usedPercent: 69,
  remainingPercent: 31,
  resetAt,
  resetIn: '2d',
  limitWindowSeconds: 604_800,
  subscriptionScope: 'account',
};

function reading(id: string, windows: AgentUsageWindow[]): AgentUsageProvider {
  return {
    id,
    category: 'agent',
    label: id,
    shortLabel: id,
    status: 'ready',
    detail: '',
    planLabel: null,
    windows,
    limitReached: false,
    credits: null,
    refreshedAt: new Date(now).toISOString(),
  };
}

describe('subscription reserve admission', () => {
  it.each([
    ['agy:gemini-4-neon-medium', 'Gemini Models'],
    ['agy:claude-sonnet-5-5-medium', 'Claude and GPT models'],
    ['agy:gpt-oss-medium', 'Claude and GPT models'],
  ])('reserves both Antigravity windows for %s', (model, group) => {
    const weekly: AgentUsageWindow = {
      ...account,
      subscriptionScope: 'model',
      subscriptionModel: group,
    };
    const rolling = { ...weekly, limitWindowSeconds: 18_000 };
    const other = {
      ...weekly,
      subscriptionModel: group === 'Gemini Models' ? 'Claude and GPT models' : 'Gemini Models',
      usedPercent: 100,
    };
    const ready = reading('agy', [other, weekly, rolling]);
    expect(subscriptionReserveStop({ ...ready, limitReached: true }, model, 30, now)).toBeNull();
    expect(
      subscriptionReserveStop({ ...ready, subscriptionIncomplete: true }, model, 30, now)
    ).toMatchObject({ reason: 'unavailable' });
    expect(
      subscriptionReserveStop(reading('agy', [weekly, rolling]), 'agy:other-model', 30, now)
    ).toMatchObject({ reason: 'unavailable' });
    for (const limited of [weekly, rolling]) {
      const windows = [weekly, rolling].map((w) => (w === limited ? { ...w, usedPercent: 70 } : w));
      expect(subscriptionReserveStop(reading('agy', windows), model, 30, now)).toEqual({
        reason: 'reserve',
        resetAt,
      });
    }
    for (const windows of [
      [other],
      [weekly],
      [rolling],
      [rolling, rolling],
      [weekly, rolling, rolling],
      [weekly, rolling, account],
      [weekly, rolling, { ...other, subscriptionModel: 'Unknown' }],
      [weekly, { ...rolling, unbounded: true }],
      [weekly, { ...rolling, resetAt: new Date(now).toISOString() }],
      [weekly, { ...rolling, usedPercent: NaN }],
      [weekly, { ...rolling, usedPercent: -1 }],
      [weekly, { ...rolling, usedPercent: 101 }],
    ]) {
      expect(subscriptionReserveStop(reading('agy', windows), model, 30, now)).toMatchObject({
        reason: 'unavailable',
      });
    }
  });

  it('does not turn an unexplained limit into an available subscription', () => {
    const windows = [18_000, 604_800].map((limitWindowSeconds) => ({
      ...account,
      limitWindowSeconds,
      subscriptionScope: 'model' as const,
      subscriptionModel: 'Gemini Models',
    }));
    const blocked = { ...reading('agy', windows), limitReached: true };
    expect(subscriptionReserveStop(blocked, 'agy:gemini-4-neon-medium', 30, now)).toMatchObject({
      reason: 'reserve',
    });
  });

  it('preserves the time and scope of a bridge reading when checking freshness', () => {
    const snapshot = {
      provider: 'agy',
      accountBinding: 'demo',
      authMode: 'subscription',
      planLabel: null,
      status: 'ready',
      error: null,
      refreshedAt: new Date(now).toISOString(),
      limitReached: false,
      subscriptionIncomplete: false,
      windows: [18_000, 604_800].map((limitWindowSeconds) => ({
        id: String(limitWindowSeconds),
        label: 'quota',
        usedPercent: 69,
        limitWindowSeconds,
        subscriptionScope: 'model' as const,
        subscriptionModel: 'Gemini Models',
        resetAt,
      })),
    } as const;
    const meta = { label: 'Antigravity', shortLabel: 'AG' };
    const usage = mapBridgeUsageToAgentProvider(snapshot, meta);
    expect(usage.refreshedAt).toBe(snapshot.refreshedAt);
    expect(subscriptionReserveStop(usage, 'agy:gemini-4-neon-medium', 30, now)).toBeNull();
    expect(
      subscriptionReserveStop(usage, 'agy:gemini-4-neon-medium', 30, now + 31_000)
    ).toMatchObject({ reason: 'unavailable' });
    const invalid = mapBridgeUsageToAgentProvider(
      { ...snapshot, windows: snapshot.windows.map((w) => ({ ...w, unbounded: true })) },
      meta
    );
    expect(subscriptionReserveStop(invalid, 'agy:gemini-4-neon-medium', 30, now)).toMatchObject({
      reason: 'unavailable',
    });
  });

  it.each(['codex', 'claude-code'])(
    'checks a weekly-only plan at the exact threshold on %s',
    (id) => {
      expect(subscriptionReserveStop(reading(id, [account]), 'model-1', 30, now)).toBeNull();
      expect(
        subscriptionReserveStop(reading(id, [{ ...account, usedPercent: 70 }]), 'model-1', 30, now)
      ).toEqual({ reason: 'reserve', resetAt });
    }
  );

  it.each([
    ['claude-code', 'claude-fable-5', 'Fable', 'claude-sonnet-5'],
    ['codex', 'gpt-5.3-codex-spark', 'spark', 'gpt-5.4-mini'],
  ])('checks the %s model window only when that model applies', (id, model, scope, other) => {
    const modelWindow: AgentUsageWindow = {
      ...account,
      label: scope,
      usedPercent: 75,
      subscriptionScope: 'model',
      subscriptionModel: scope,
    };
    const usage = reading(id, [account, modelWindow]);
    expect(subscriptionReserveStop(usage, model, 30, now)).toEqual({ reason: 'reserve', resetAt });
    expect(subscriptionReserveStop(usage, other, 30, now)).toBeNull();
    expect(subscriptionReserveStop(reading(id, [account]), model, 30, now)).toMatchObject({
      reason: 'unavailable',
    });
  });

  it('pauses on stale, expired, or unreadable data', () => {
    const usage = reading('codex', [account]);
    expect(subscriptionReserveStop(usage, 'gpt-5.4-mini', 30, now + 31_000)).toMatchObject({
      reason: 'unavailable',
    });
    expect(
      subscriptionReserveStop(
        reading('codex', [{ ...account, resetAt: new Date(now - 10).toISOString() }]),
        'gpt-5.4-mini',
        30,
        now
      )
    ).toMatchObject({ reason: 'unavailable' });
    expect(subscriptionReserveStop(reading('codex', []), 'gpt-5.4-mini', 30, now)).toMatchObject({
      reason: 'unavailable',
    });
  });
});
