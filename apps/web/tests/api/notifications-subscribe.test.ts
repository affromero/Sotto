import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockAuthenticateRequest = vi.fn();
const mockPushSubscriptionUpsert = vi.fn();
const mockPushSubscriptionDeleteMany = vi.fn();
const mockPushSubscriptionFindFirst = vi.fn();
const mockLookup = vi.fn();

vi.mock('dns/promises', () => ({ lookup: (...args: unknown[]) => mockLookup(...args) }));

vi.mock('@/lib/api-keys', () => ({
  authenticateRequest: (...args: unknown[]) => mockAuthenticateRequest(...args),
}));

vi.mock('@/lib/prisma', () => {
  const _mockPrisma = {
    pushSubscription: {
      upsert: (...args: unknown[]) => mockPushSubscriptionUpsert(...args),
      deleteMany: (...args: unknown[]) => mockPushSubscriptionDeleteMany(...args),
      findFirst: (...args: unknown[]) => mockPushSubscriptionFindFirst(...args),
    },
  };
  return { prisma: _mockPrisma, prismaUnfiltered: _mockPrisma };
});

import { POST, DELETE } from '@/app/api/v1/notifications/subscribe/route';

function createRequest(method: string, body: unknown): NextRequest {
  return new NextRequest(new URL('http://localhost:3000/api/v1/notifications/subscribe'), {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const validSubscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
  keys: {
    p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbBzGGGFyA',
    auth: 'tBHItJI5svbpC7F8',
  },
};

describe('POST /api/v1/notifications/subscribe', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPushSubscriptionUpsert.mockResolvedValue({ id: 'sub-1' });
  });

  it('returns 401 when not authenticated', async () => {
    mockAuthenticateRequest.mockResolvedValue(null);

    const request = createRequest('POST', validSubscription);
    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body).toMatchObject({ error: 'Unauthorized' });
  });

  it('returns 400 when endpoint is missing', async () => {
    mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });

    const request = createRequest('POST', { keys: validSubscription.keys });
    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ error: 'Invalid subscription data' });
  });

  it.each([true, false])(
    'checks this profile and exact device without registering it, subscribed=%s',
    async (subscribed) => {
      mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });
      mockPushSubscriptionFindFirst.mockResolvedValue(subscribed ? { id: 'device' } : null);
      const response = await POST(createRequest('POST', { check: validSubscription }));
      expect(await response.json()).toEqual({ subscribed });
      expect(mockPushSubscriptionFindFirst.mock.calls[0]?.[0]).toEqual({
        where: {
          userId: 'user-1',
          endpoint: validSubscription.endpoint,
          ...validSubscription.keys,
        },
        select: { id: true },
      });
      expect(mockPushSubscriptionUpsert.mock.calls).toEqual([]);
    }
  );

  it('returns 400 when endpoint is not a valid URL', async () => {
    mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });

    const request = createRequest('POST', { endpoint: 'not-a-url', keys: validSubscription.keys });
    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ error: 'Invalid subscription data' });
  });

  it.each([
    'http://push.example.com/device',
    'ftp://push.example.com/device',
    'https://localhost/device',
    'https://127.0.0.1/device',
    'https://10.0.0.8:8443/device',
    'https://192.168.1.20/device',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/device',
    'https://[::ffff:10.0.0.8]/device',
    'https://[fd00::8]/device',
  ])('refuses to store %s, which no push service uses', async (endpoint) => {
    mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });

    const response = await POST(createRequest('POST', { ...validSubscription, endpoint }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'Invalid subscription data' });
    expect(mockPushSubscriptionUpsert.mock.calls).toEqual([]);
  });

  it.each([
    'https://fcm.googleapis.com/fcm/send/c1:APA91bExample',
    'https://fcm.googleapis.com/wp/c1:APA91bExample',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABexample',
    'https://web.push.apple.com/QExample',
    'https://wns2-am3p.notify.windows.com/w/?token=BQYAAAExample%2b',
  ])('stores the browser subscription %s', async (endpoint) => {
    mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });

    const response = await POST(createRequest('POST', { ...validSubscription, endpoint }));

    expect(response.status).toBe(200);
    expect(mockPushSubscriptionUpsert.mock.calls[0]?.[0]).toMatchObject({
      where: { endpoint },
      create: { userId: 'user-1', endpoint },
    });
  });

  describe('with a DNS lookup', () => {
    const endpoint = 'https://push.example.com/device';

    beforeEach(() => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('VITEST', '');
      mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('stores a device whose name has no answer right now', async () => {
      mockLookup.mockRejectedValue(new Error('EAI_AGAIN'));

      const response = await POST(createRequest('POST', { ...validSubscription, endpoint }));

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ subscribed: true });
      expect(mockPushSubscriptionUpsert.mock.calls[0]?.[0]).toMatchObject({
        where: { endpoint },
        create: { userId: 'user-1', endpoint },
      });
    });

    it('refuses to store a name whose answer is a private address', async () => {
      mockLookup.mockResolvedValue([{ address: '10.0.0.8', family: 4 }]);

      const response = await POST(createRequest('POST', { ...validSubscription, endpoint }));

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: 'Invalid subscription data' });
      expect(mockPushSubscriptionUpsert.mock.calls).toEqual([]);
    });
  });

  it('returns 400 when keys are missing', async () => {
    mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });

    const request = createRequest('POST', { endpoint: validSubscription.endpoint });
    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ error: 'Invalid subscription data' });
  });

  it('returns 400 when p256dh key is empty', async () => {
    mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });

    const request = createRequest('POST', {
      endpoint: validSubscription.endpoint,
      keys: { p256dh: '', auth: 'valid' },
    });
    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ error: 'Invalid subscription data' });
  });

  it('upserts push subscription and returns subscribed: true', async () => {
    mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });

    const request = createRequest('POST', validSubscription);
    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ subscribed: true });
    expect(mockPushSubscriptionUpsert).toHaveBeenCalledWith({
      where: { endpoint: validSubscription.endpoint },
      create: {
        userId: 'user-1',
        endpoint: validSubscription.endpoint,
        p256dh: validSubscription.keys.p256dh,
        auth: validSubscription.keys.auth,
      },
      update: {
        userId: 'user-1',
        p256dh: validSubscription.keys.p256dh,
        auth: validSubscription.keys.auth,
      },
    });
  });
});

describe('DELETE /api/v1/notifications/subscribe', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPushSubscriptionDeleteMany.mockResolvedValue({ count: 1 });
  });

  it('returns 401 when not authenticated', async () => {
    mockAuthenticateRequest.mockResolvedValue(null);

    const request = createRequest('DELETE', { endpoint: validSubscription.endpoint });
    const response = await DELETE(request);
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body).toMatchObject({ error: 'Unauthorized' });
  });

  it('returns 400 when endpoint is missing', async () => {
    mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });

    const request = createRequest('DELETE', {});
    const response = await DELETE(request);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ error: 'Invalid request' });
  });

  it('returns 400 when endpoint is not a valid URL', async () => {
    mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });

    const request = createRequest('DELETE', { endpoint: 'not-a-url' });
    const response = await DELETE(request);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ error: 'Invalid request' });
  });

  it('deletes subscription scoped to user and returns subscribed: false', async () => {
    mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });

    const request = createRequest('DELETE', { endpoint: validSubscription.endpoint });
    const response = await DELETE(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ subscribed: false });
    expect(mockPushSubscriptionDeleteMany).toHaveBeenCalledWith({
      where: {
        endpoint: validSubscription.endpoint,
        userId: 'user-1',
      },
    });
  });

  it('still removes an address that can no longer be stored', async () => {
    mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });
    const endpoint = 'http://192.168.1.20/device';

    const response = await DELETE(createRequest('DELETE', { endpoint }));

    expect(response.status).toBe(200);
    expect(mockPushSubscriptionDeleteMany.mock.calls).toEqual([
      [{ where: { endpoint, userId: 'user-1' } }],
    ]);
  });

  it('returns subscribed: false even when no subscription existed', async () => {
    mockAuthenticateRequest.mockResolvedValue({ userId: 'user-1' });
    mockPushSubscriptionDeleteMany.mockResolvedValue({ count: 0 });

    const request = createRequest('DELETE', { endpoint: validSubscription.endpoint });
    const response = await DELETE(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ subscribed: false });
  });
});
