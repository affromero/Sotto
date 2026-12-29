// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AccessService,
  AccessError,
  HouseholdProfileService,
  accessStateSchema,
  initialAccessState,
} from 'thesidedoor-core/access';
import { FileStateStore } from 'thesidedoor-core/storage';
import {
  accessHandler,
  accessOperation,
  isRequestAbortError,
} from '@/lib/sidedoor/access/core/http';
import { GET as accessRouteGet, POST as accessRoutePost } from '@/app/api/v1/access/[action]/route';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { logger } from '@/lib/logger';
import { prismaUnfiltered } from '@/lib/prisma';
import type { PrismaClient } from '@/generated/prisma/client';
import { sottoDeviceService } from '@/lib/sidedoor/access/state/device-identity';
import { sharedAccess } from '@/lib/sidedoor/access/core/service';
import { ProviderActivationPendingError } from '@/lib/providers/shared/runtime-activation';

describe('Sotto shared access HTTP configuration', () => {
  let directory: string;
  let access: AccessService;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'sotto-access-http-'));
    access = new AccessService({
      store: new FileStateStore({
        path: join(directory, 'access.json'),
        initial: initialAccessState,
        parse: (value) => accessStateSchema.parse(value),
      }),
    });
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://sotto.example');
    vi.stubEnv('SIDEDOOR_PASSWORD_ORIGINS', '[]');
    vi.stubEnv('SIDEDOOR_TRUSTED_PROXY', 'false');
    await access.claimOwner(
      await access.issueOperatorToken(),
      'Owner',
      'owner password phrase',
      'household'
    );
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  });
  function handler() {
    return accessHandler({
      access,
      profiles: new HouseholdProfileService(access),
      devices: sottoDeviceService(access),
    });
  }
  function householdRequest(url: string, headers: Record<string, string> = {}) {
    return new Request(`${url}/api/v1/access/household`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://sotto.example', ...headers },
      body: JSON.stringify({ password: 'owner password phrase' }),
    });
  }

  // The route shares a minute counter across requests. Start each case in a fresh window.
  let windowStart = Date.now();
  function loginWindow() {
    windowStart += 120_000;
    return vi.spyOn(sharedAccess, 'now').mockReturnValue(windowStart);
  }

  function useHouseholdStore() {
    loginWindow();
    vi.stubEnv('SIDEDOOR_TRUSTED_PROXY', 'true');
    vi.spyOn(sharedAccess.store, 'read').mockImplementation(access.store.read.bind(access.store));
    vi.spyOn(sharedAccess.store, 'transact').mockImplementation(
      access.store.transact.bind(access.store)
    );
  }

  function passwordAttempt(
    address: string,
    password = 'incorrect phrase',
    headers: Record<string, string> = {}
  ) {
    return accessPost('household', address, { password }, headers);
  }

  function accessPost(
    action: string,
    address: string,
    body: Record<string, string> = {},
    headers: Record<string, string> = {}
  ) {
    return accessRoutePost(
      new Request(`https://sotto.example/api/v1/access/${action}`, {
        method: 'POST',
        headers: {
          origin: 'https://sotto.example',
          'content-type': 'application/json',
          'x-forwarded-for': address,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ action }) }
    );
  }

  it('shares a sign-in window across requests and counts each trusted client separately', async () => {
    loginWindow();
    vi.stubEnv('SIDEDOOR_TRUSTED_PROXY', 'true');
    for (let attempt = 0; attempt < 10; attempt++) {
      const address = attempt % 2 ? '2001:db8:0:0::1' : '2001:db8::1';
      expect((await accessPost('household', address)).status).toBe(400);
    }
    const blocked = await accessPost('login', '2001:db8::1');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await accessPost('login', '192.0.2.4')).status).toBe(400);
  });

  it('ignores untrusted or ambiguous client headers and keeps the instance limit', async () => {
    const clock = loginWindow();
    for (let attempt = 0; attempt < 60; attempt++) {
      if (attempt === 30) vi.stubEnv('SIDEDOOR_TRUSTED_PROXY', 'true');
      const address = attempt < 30 ? '192.0.2.4' : '192.0.2.5, 192.0.2.4';
      expect((await accessPost('login', address)).status).toBe(400);
    }
    expect((await accessPost('household', '192.0.2.6')).status).toBe(429);
    clock.mockReturnValue(windowStart + 60_001);
    expect((await accessPost('login', '192.0.2.6')).status).toBe(400);
  });

  it.each([
    ['2001:db8:1234:5::1', '2001:0db8:1234:0005:ffff::9', '2001:db8:1234:6::1'],
    ['192.0.2.12', '::ffff:192.0.2.12', '192.0.2.13'],
  ])(
    'reserves the other household attempts after five failures from %s',
    async (first, same, other) => {
      useHouseholdStore();
      for (let i = 0; i < 5; i++) {
        expect((await passwordAttempt(i % 2 ? first : same)).status).toBe(401);
      }
      const blocked = await passwordAttempt(first, 'owner password phrase');
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get('Retry-After')).toBe('900');
      expect(blocked.headers.has('set-cookie')).toBe(false);
      const allowed = await passwordAttempt(other, 'owner password phrase');
      expect(allowed.status).toBe(200);
      expect(allowed.headers.has('set-cookie')).toBe(true);
    }
  );

  it('does not assign a network to nonstandard IPv4 notation', async () => {
    useHouseholdStore();
    for (const address of ['127.1', '0xc0000201', '0300.0000.0002.0001']) {
      expect((await passwordAttempt(address)).status).toBe(401);
    }
    const [window] = (await access.store.read()).failures;
    expect(window?.household?.attempts.map((attempt) => attempt.source)).toEqual(
      Array(3).fill(null)
    );
  });

  it('counts unverified attempts only against the household and keeps passkey sign-in available', async () => {
    useHouseholdStore();
    const address = '192.0.2.77';
    const password = 'owner password phrase';
    await access.store.transact((state) => {
      state.passkeys.push({
        scope: 'household',
        principalId: null,
        householdEpoch: state.householdEpoch,
        id: 'dGVzdA',
        name: 'Test passkey',
        publicKey: 'dGVzdA',
        transports: ['internal'],
        counter: 0,
        backedUp: false,
        createdAt: windowStart,
      });
    });
    for (let i = 0; i < 5; i++) {
      expect(
        (await passwordAttempt(address, 'incorrect phrase', { 'cf-worker': 'demo.example' })).status
      ).toBe(401);
    }
    expect((await passwordAttempt(address, password)).status).toBe(200);
    vi.stubEnv('SIDEDOOR_TRUSTED_PROXY', 'false');
    expect((await passwordAttempt(address)).status).toBe(401);
    vi.stubEnv('SIDEDOOR_TRUSTED_PROXY', 'true');
    for (const value of ['fe80::1%en0', address + ', 192.0.2.1', '[::1]', 'unknown']) {
      expect((await passwordAttempt(value)).status).toBe(401);
    }
    const [window] = (await access.store.read()).failures;
    expect(window?.household?.attempts.map((attempt) => attempt.source)).toEqual(
      Array(10).fill(null)
    );
    const blocked = await passwordAttempt('198.51.100.1', password);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBe('900');
    const options = await accessPost('household-authentication-options', address);
    expect(options.status).toBe(200);
    expect(await options.json()).toMatchObject({
      options: { allowCredentials: [{ id: 'dGVzdA' }], userVerification: 'required' },
    });
  });

  it('keeps overlapping cancellations and storage failures on the correct request', async () => {
    const failures = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    vi.spyOn(prismaUnfiltered, '$transaction')
      .mockImplementationOnce(async () => {
        started.resolve();
        await finish.promise;
        controller.abort(new Error('navigation cancelled'));
        throw controller.signal.reason;
      })
      .mockImplementationOnce(async () => {
        finish.resolve();
        throw Object.assign(new Error('database unavailable'), { code: 'P2028' });
      });
    const read = (signal?: AbortSignal) =>
      accessRouteGet(
        new Request('https://sotto.example/api/v1/access/session', {
          headers: { cookie: 'sotto_session=opaque-session' },
          signal,
        }),
        { params: Promise.resolve({ action: 'session' }) }
      );
    const first = read(controller.signal);
    await started.promise;
    const second = read();
    expect((await first).status).toBe(499);
    expect((await second).status).toBe(503);
    expect(failures.mock.calls.map(([, details]) => details)).toEqual([
      expect.objectContaining({ errorCode: 'P2028' }),
    ]);
  });
  it('uses direct Host after framework URL normalization and revokes the resulting session', async () => {
    const route = handler();
    const response = await route(
      householdRequest('https://localhost', { host: 'sotto.example' }),
      'household'
    );
    expect(response.status).toBe(200);
    const cookie = response.headers.get('set-cookie')!;
    expect(cookie).toMatch(/sotto_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const request = () =>
      new Request('https://sotto.example/api/v1/access/session', {
        headers: { cookie: cookie.split(';')[0]! },
      });
    expect((await route(request(), 'session')).status).toBe(200);
    await access.logout(cookie.split(';')[0]!.slice('sotto_session='.length));
    expect((await route(request(), 'session')).status).toBe(401);
  });
  it('accepts internal proxy URLs for the configured HTTPS origin', async () => {
    expect((await handler()(householdRequest('http://internal:3000'), 'household')).status).toBe(
      200
    );
  });
  it('allows password aliases while keeping passkey ceremonies on the canonical origin', async () => {
    vi.stubEnv('SIDEDOOR_PASSWORD_ORIGINS', '["https://lan.example"]');
    const route = handler();
    expect(
      (
        await route(
          householdRequest('https://lan.example', { origin: 'https://lan.example' }),
          'household'
        )
      ).status
    ).toBe(200);
    const request = new Request('https://lan.example/api/v1/access/authentication-options', {
      method: 'POST',
      headers: { origin: 'https://lan.example', 'content-type': 'application/json' },
      body: '{}',
    });
    expect((await route(request, 'authentication-options')).status).toBe(403);
  });
  it('rejects credential-bearing configuration before creating an access handler', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://secret@example.test');
    expect(handler).toThrow(/clean origin/);
  });
  it('checks browser origin before a custom operation can change access state', async () => {
    const response = await accessOperation(
      householdRequest('https://sotto.example', { origin: 'https://attacker.example' }),
      true,
      async () => {
        await access.store.transact((state) => {
          state.mode = 'individual';
        });
        return Response.json({ ok: true });
      }
    );
    expect(response.status).toBe(403);
    expect((await access.store.read()).mode).toBe('household');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });
  it('preserves native originless access and makes custom credential responses uncacheable', async () => {
    const response = await accessOperation(
      new Request('https://sotto.example/api/v1/auth/pair/redeem', { method: 'POST' }),
      false,
      async () => Response.json({ token: 'returned-once' })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ token: 'returned-once' });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });
  it.each([
    ['unauthorized', 401],
    ['forbidden', 403],
    ['invalid', 400],
    ['conflict', 409],
    ['rate_limited', 429],
  ] as const)('returns %s without exposing internal credential details', async (code, status) => {
    const response = await accessOperation(
      householdRequest('https://sotto.example'),
      true,
      async () => {
        throw new AccessError(code, 'internal credential detail');
      }
    );
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: code });
    expect(response.headers.get('cache-control')).toContain('no-store');
  });
  it('returns a clear conflict while a new provider is being enabled', async () => {
    const response = await accessOperation(
      householdRequest('https://sotto.example'),
      true,
      async () => {
        throw new ProviderActivationPendingError();
      }
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining('being enabled'),
    });
    expect(response.headers.get('cache-control')).toContain('no-store');
  });
  it('sanitizes unexpected storage failures in both responses and structured logs', async () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const storageError = Object.assign(new Error('postgres://secret'), { code: 'P2028' });
    const response = await accessOperation(
      householdRequest('https://sotto.example'),
      true,
      async () => {
        throw storageError;
      }
    );
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('postgres://secret');
    expect(errorSpy).toHaveBeenCalledWith('Access operation failed', {
      context: 'access-operation',
      errorName: 'Error',
      errorCode: 'P2028',
    });
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('postgres://secret');
  });
  it('returns 499 for direct and timer-based request aborts without masking unrelated failures', async () => {
    const preAborted = new AbortController();
    preAborted.abort(new Error('navigated away'));
    let invoked = false;
    const early = await accessOperation(
      new Request('https://sotto.example/api/v1/profiles/switch', {
        method: 'POST',
        headers: { origin: 'https://sotto.example' },
        signal: preAborted.signal,
      }),
      true,
      async () => {
        invoked = true;
        return Response.json({ ok: true });
      }
    );
    expect(early.status).toBe(499);
    expect(early.headers.get('cache-control')).toBe('private, no-store');
    expect(invoked).toBe(false);

    const timerAborted = new AbortController();
    const timerRequest = new Request('https://sotto.example/api/v1/profiles/switch', {
      method: 'POST',
      headers: { origin: 'https://sotto.example' },
      signal: timerAborted.signal,
    });
    const timerPending = accessOperation(timerRequest, true, async () => {
      await delay(5_000, undefined, { signal: timerRequest.signal });
      return Response.json({ ok: true });
    });
    timerAborted.abort(new Error('client closed'));
    const timerResponse = await timerPending;
    expect(timerResponse.status).toBe(499);
    expect(timerResponse.headers.get('cache-control')).toBe('private, no-store');

    const unrelatedAborted = new AbortController();
    const unrelatedRequest = new Request('https://sotto.example/api/v1/profiles/switch', {
      method: 'POST',
      headers: { origin: 'https://sotto.example' },
      signal: unrelatedAborted.signal,
    });
    const unrelatedResponse = await accessOperation(unrelatedRequest, true, async () => {
      unrelatedAborted.abort(new Error('client closed'));
      throw new Error('postgres://secret');
    });
    expect(isRequestAbortError(unrelatedRequest, new Error('postgres://secret'))).toBe(false);
    const foreignAbort = new DOMException('Unrelated internal abort', 'AbortError');
    expect(isRequestAbortError(unrelatedRequest, foreignAbort)).toBe(false);
    expect(unrelatedResponse.status).toBe(503);
    expect(await unrelatedResponse.text()).not.toContain('postgres://secret');
  });
  it('distinguishes aborts from genuine storage 503s in /api/v1/access/[action]', async () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});

    // 1. Pre-aborted request returns 499 immediately without touching storage.
    const preAborted = new AbortController();
    preAborted.abort(new Error('navigation abort'));
    const preResponse = await accessRoutePost(
      new Request('https://sotto.example/api/v1/access/household', {
        method: 'POST',
        headers: { origin: 'https://sotto.example', 'content-type': 'application/json' },
        body: '{}',
        signal: preAborted.signal,
      }),
      { params: Promise.resolve({ action: 'household' }) }
    );
    expect(preResponse.status).toBe(499);
    expect(preResponse.headers.get('cache-control')).toBe('private, no-store');
    expect(errorSpy).not.toHaveBeenCalled();

    // 2. Mid-flight storage abort on GET returns 499 without logging a false 503.
    const midController = new AbortController();
    vi.spyOn(prismaUnfiltered, '$transaction').mockImplementationOnce((async () => {
      midController.abort(new Error('client navigated away'));
      midController.signal.throwIfAborted();
    }) as unknown as typeof prismaUnfiltered.$transaction);
    const midResponse = await accessRouteGet(
      new Request('https://sotto.example/api/v1/access/session', {
        method: 'GET',
        headers: { cookie: 'sotto_session=opaque-session' },
        signal: midController.signal,
      }),
      { params: Promise.resolve({ action: 'session' }) }
    );
    expect(midResponse.status).toBe(499);
    expect(midResponse.headers.get('cache-control')).toBe('private, no-store');
    expect(errorSpy).not.toHaveBeenCalled();

    // 3. Genuine storage failure coinciding with an aborted signal stays 503 and logs real code.
    const failedController = new AbortController();
    vi.spyOn(prismaUnfiltered, '$transaction').mockImplementationOnce((async () => {
      failedController.abort(new Error('client timed out'));
      throw Object.assign(new Error('postgres://secret-credentials'), { code: 'P2028' });
    }) as unknown as typeof prismaUnfiltered.$transaction);
    const failedResponse = await accessRouteGet(
      new Request('https://sotto.example/api/v1/access/session', {
        method: 'GET',
        headers: { cookie: 'sotto_session=opaque-session' },
        signal: failedController.signal,
      }),
      { params: Promise.resolve({ action: 'session' }) }
    );
    expect(failedResponse.status).toBe(503);
    expect(failedResponse.headers.get('cache-control')).toBe('private, no-store');
    expect(await failedResponse.text()).not.toContain('postgres://secret-credentials');
    expect(errorSpy).toHaveBeenCalledWith('Access operation failed', {
      context: 'access-route:session',
      errorName: 'Error',
      errorCode: 'P2028',
    });
  });
  it('applies default and custom maxWaitMs in sottoTransaction and rejects invalid values', async () => {
    const observed: Array<Record<string, unknown>> = [];
    const fakeDatabase = {
      $transaction: vi.fn(
        async (op: (tx: unknown) => Promise<string>, opts: Record<string, unknown>) => {
          observed.push(opts);
          return op({});
        }
      ),
    } as unknown as PrismaClient;

    expect(await sottoTransaction(fakeDatabase, async () => 'default')).toBe('default');
    expect(observed[0]).toEqual({ isolationLevel: 'Serializable', maxWait: 10_000 });

    expect(
      await sottoTransaction(fakeDatabase, async () => 'custom', {
        maxWaitMs: 15_000,
        timeoutMs: 25_000,
      })
    ).toBe('custom');
    expect(observed[1]).toEqual({
      isolationLevel: 'Serializable',
      maxWait: 15_000,
      timeout: 25_000,
    });

    for (const invalid of [0, -1, 1.5, Number.NaN]) {
      expect(() =>
        sottoTransaction(fakeDatabase, async () => 'bad', { maxWaitMs: invalid })
      ).toThrow(/maxWait/);
    }
  });
  it('allows bodyless browser deletion only from the configured origin', async () => {
    for (const origin of ['https://sotto.example', 'https://attacker.example']) {
      const response = await accessOperation(
        new Request('https://sotto.example/api/v1/keys/id', {
          method: 'DELETE',
          headers: { origin },
        }),
        true,
        async () => new Response(null, { status: 204 })
      );
      expect(response.status).toBe(origin === 'https://sotto.example' ? 204 : 403);
    }
  });
  it('checks multipart browser origins without consuming or changing the upload body', async () => {
    for (const origin of ['https://sotto.example', 'https://attacker.example']) {
      const form = new FormData();
      form.set('avatar', new File(['image bytes'], 'avatar.png', { type: 'image/png' }));
      const request = new Request('https://sotto.example/api/v1/users/me/avatar', {
        method: 'POST',
        headers: { origin },
        body: form,
      });
      const response = await accessOperation(request, true, async () => {
        const file = (await request.formData()).get('avatar');
        if (!(file instanceof File)) throw new Error('Missing file');
        return Response.json({ contents: await file.text() });
      });
      expect(response.status).toBe(origin === 'https://sotto.example' ? 200 : 403);
      if (response.ok) expect(await response.json()).toEqual({ contents: 'image bytes' });
      else expect(request.bodyUsed).toBe(false);
    }
  });
});
