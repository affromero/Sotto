import { describe, expect, it } from 'vitest';
import type { AgentUsageProvider, AgentUsageWindow } from '@/lib/agent-usage/types';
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
