import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePushSubscription } from '@/lib/hooks/usePushSubscription';

const subscription = {
  toJSON: () => ({
    endpoint: 'https://push.example.com/device',
    keys: { p256dh: 'key', auth: 'auth' },
  }),
};
const notification = { permission: 'default' };
const registration = {
  pushManager: {
    getSubscription: async (): Promise<typeof subscription | null> => subscription,
    subscribe: async () => {
      notification.permission = 'granted';
      return subscription;
    },
  },
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_VAPID_PUBLIC_KEY', 'dGVzdA');
  vi.stubGlobal('PushManager', class {});
  notification.permission = 'default';
  vi.stubGlobal('Notification', notification);
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register: async () => registration,
      getRegistration: async () => registration,
      ready: Promise.resolve(registration),
    },
  });
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker');
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('usePushSubscription', () => {
  it.each([
    [200, true, 'granted'],
    [400, false, 'prompt'],
  ])('reports a registration answered with %s as %s', async (status, subscribed, state) => {
    vi.stubGlobal('fetch', async () => Response.json({ subscribed }, { status }));
    const { result, rerender } = renderHook(() => usePushSubscription());

    await act(async () => {
      expect(await result.current.subscribe()).toBe(subscribed);
    });
    rerender();

    expect(result.current.pushState).toBe(state);
  });

  it.each([true, false])(
    'checks whether the server still has this device on reload (%s)',
    async (subscribed) => {
      notification.permission = 'granted';
      const requests: unknown[] = [];
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        requests.push({ url, body: JSON.parse(String(init.body)) });
        return Response.json({ subscribed });
      });
      const { result } = renderHook(() => usePushSubscription());
      await waitFor(() => expect(result.current.pushState).toBe(subscribed ? 'granted' : 'prompt'));
      expect(requests).toContainEqual({
        url: '/api/v1/notifications/subscribe',
        body: { check: subscription.toJSON() },
      });
    }
  );

  it('does not show browser permission as registration after a failed request or reload', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline');
    });
    const first = renderHook(() => usePushSubscription());
    await act(async () => {
      expect(await first.result.current.subscribe()).toBe(false);
    });
    expect(first.result.current.pushState).toBe('prompt');
    first.unmount();
    const again = renderHook(() => usePushSubscription());
    await waitFor(() => expect(again.result.current.pushState).toBe('unavailable'));
  });

  it('distinguishes a failed device check from an unregistered browser', async () => {
    notification.permission = 'granted';
    vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }));
    const { result } = renderHook(() => usePushSubscription());
    await waitFor(() => expect(result.current.pushState).toBe('unavailable'));
    vi.stubGlobal('fetch', async () => Response.json({ subscribed: true }));
    await act(async () => {
      expect(await result.current.subscribe()).toBe(true);
    });
    expect(result.current.pushState).toBe('granted');
  });

  it('offers registration after permission was granted but no subscription remains', async () => {
    notification.permission = 'granted';
    const existing = vi.spyOn(registration.pushManager, 'getSubscription').mockResolvedValue(null);
    try {
      const { result } = renderHook(() => usePushSubscription());
      await waitFor(() => expect(result.current.pushState).toBe('prompt'));
    } finally {
      existing.mockRestore();
    }
  });

  it('keeps an unsuccessful registration retryable if the server returns an HTML login page', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>Log in</html>'));
    const { result } = renderHook(() => usePushSubscription());
    await act(async () => {
      expect(await result.current.subscribe()).toBe(false);
    });
    expect(result.current.pushState).toBe('prompt');
  });
});
