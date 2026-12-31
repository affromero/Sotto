// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { access as fsAccess, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  AccessService,
  HouseholdProfileManagement,
  HouseholdProfileService,
} from 'thesidedoor-core/access';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import sitemap from '@/app/sitemap';
import { PrismaClient, type Prisma } from '@/generated/prisma/client';
import { SottoAccessStore } from '@/lib/sidedoor/access/core/access-store';
import { selectSottoProfile } from '@/lib/sidedoor/access/core/profiles';
import { sidedoorStateStore } from '@/lib/sidedoor/access/state/store';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { proxy } from '@/proxy';

const connection = vi.hoisted(() => ({ database: null as PrismaClient | null, failed: false }));
vi.mock('@/lib/prisma', () => ({
  prismaUnfiltered: {
    $transaction: (
      callback: (tx: Prisma.TransactionClient) => Promise<unknown>,
      options: { isolationLevel: 'Serializable'; maxWait?: number; timeout?: number }
    ) => {
      if (connection.failed || !connection.database) throw new Error('Database unavailable');
      return connection.database.$transaction(callback, options);
    },
  },
}));

function request(path: string, token?: string, authorization?: string) {
  const headers = new Headers();
  if (token) headers.set('cookie', `sotto_session=${token}`);
  if (authorization !== undefined) headers.set('authorization', authorization);
  return new NextRequest(new URL(path, 'http://localhost:3000'), { headers });
}
function destination(response: Response) {
  const location = response.headers.get('location');
  return location ? new URL(location).pathname : null;
}
afterEach(() => {
  vi.unstubAllEnvs();
  connection.failed = false;
});

describe('public proxy routes without a database', () => {
  beforeEach(() => {
    connection.failed = true;
    vi.stubEnv('SELF_HOSTED', 'true');
  });
  it.each([
    '/privacy',
    '/terms',
    '/_next/static/main.js',
    '/_next/image?url=test',
    '/fonts/font.woff2',
    '/avatars/fox.png',
    '/favicon.ico',
    '/icon.svg',
    '/icon-192.png',
    '/icon-512.png',
    '/icon-512-maskable.png',
    '/apple-icon.png',
    '/apple-touch-icon.png',
    '/brand/sotto-mark.svg',
    '/opengraph-image',
    '/manifest.json',
    '/sw.js',
    '/sitemap.xml',
    '/robots.txt',
    '/access',
    '/api/version',
    '/api/v1/health',
    '/api/v1/auth/pair/redeem',
    '/api/v1/access/login',
    '/play/join?v=1&code=ABCDEFGH2345',
    '/api/v1/play/invitations?code=ABCDEFGH2345',
    '/api/v1/play/join-requests/a-request',
  ])('preserves the public boundary for %s', async (path) => {
    expect((await proxy(request(path))).headers.get('x-middleware-next')).toBe('1');
  });
  it.each([
    '/privacy/private',
    '/.well-known/apple-app-site-association/private',
    '/.well-known/other-file',
    '/terms/private',
    '/illustrations/class-conversation.svg/private',
    '/illustrations/course-book.webp/private',
    '/illustrations/flight.webp/private',
    '/illustrations/vocabulary.webp/private',
    '/illustrations/private.webp',
    '/illustrations/private.svg',
    '/illustrations-private/class-conversation.svg',
    '/access/security',
    '/api/v1/storage/recordings/private.wav',
    '/api/v1/onboarding/config',
    '/avatars-private',
    '/api/v1/accessibility/private',
    '/play/join/private',
    '/play/room',
    '/api/v1/play/rooms',
    '/api/v1/play/enrollments',
    '/api/v1/play/phrases',
    '/api/v1/play/invitations/private',
    '/api/v1/play/join-requests/a-request/approve',
    '/api/v1/play/join-requests/a-request/claim',
    '/api/v1/play/join-requests/a-request/ack',
  ])('does not exempt the protected path %s', async (path) => {
    const response = await proxy(request(path, 'opaque-candidate'));
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toContain('no-store');
  });
  it('serves every manifest and PWA icon asset publicly and keeps maskable/apple icons opaque', async () => {
    const manifest = JSON.parse(await readFile('public/manifest.json', 'utf8')) as {
      icons: Array<{ src: string; purpose?: string }>;
    };
    expect(manifest.icons.length).toBeGreaterThan(0);

    for (const icon of manifest.icons) {
      expect(icon.purpose).not.toBe('any maskable');
      await fsAccess(join('public', icon.src.replace(/^\//, '')));
      expect((await proxy(request(icon.src))).headers.get('x-middleware-next')).toBe('1');
    }

    for (const asset of [
      '/manifest.json',
      '/sw.js',
      '/brand/sotto-mark.svg',
      '/apple-touch-icon.png',
      '/icon-512-maskable.png',
    ]) {
      await fsAccess(join('public', asset.replace(/^\//, '')));
      expect((await proxy(request(asset))).headers.get('x-middleware-next')).toBe('1');
    }

    for (const opaquePng of ['public/apple-touch-icon.png', 'public/icon-512-maskable.png']) {
      const bytes = await readFile(opaquePng);
      // PNG IHDR color type byte at offset 25: 2 = truecolor RGB (no alpha channel).
      expect(bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(
        true
      );
      expect(bytes[25]).toBe(2);
    }

    // Keep non-allowlisted /brand/* paths protected.
    expect((await proxy(request('/brand/private.svg'))).status).toBe(503);
  });
  it('returns 499 instead of 503 when a protected request is aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('navigation aborted'));
    const aborted = new NextRequest('http://localhost:3000/dashboard', {
      signal: controller.signal,
    });
    const response = await proxy(aborted);
    expect(response.status).toBe(499);
    expect(response.headers.get('cache-control')).toContain('no-store');
  });
  it.each(['true', 'false'])(
    'serves Apple invitation association reads without shared state in self-hosted mode %s',
    async (mode) => {
      vi.stubEnv('SELF_HOSTED', mode);
      const url = 'http://localhost:3000/.well-known/apple-app-site-association';
      for (const method of ['GET', 'HEAD']) {
        const response = await proxy(new NextRequest(url, { method }));
        expect(response.headers.get('x-middleware-next')).toBe('1');
      }
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const response = await proxy(new NextRequest(url, { method }));
        expect(response.status).toBe(503);
        expect(response.headers.get('cache-control')).toContain('no-store');
      }
    }
  );
  it.each(['true', 'false'])(
    'serves only exact support and illustration reads without shared state in self-hosted mode %s',
    async (mode) => {
      vi.stubEnv('SELF_HOSTED', mode);
      for (const path of [
        '/support',
        '/about',
        '/illustrations/class-conversation.svg',
        '/illustrations/course-book.webp',
        '/illustrations/flight.webp',
        '/illustrations/vocabulary.webp',
      ]) {
        const url = new URL(path, 'http://localhost:3000');
        for (const method of ['GET', 'HEAD']) {
          const response = await proxy(new NextRequest(url, { method }));
          expect(response.headers.get('x-middleware-next')).toBe('1');
        }
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
          const response = await proxy(new NextRequest(url, { method }));
          expect(response.status).toBe(503);
          expect(response.headers.get('cache-control')).toContain('no-store');
        }
      }
      for (const path of ['/support/private', '/support-extra', '/about/private', '/aboutness']) {
        expect((await proxy(request(path))).status).toBe(503);
      }
    }
  );
  it.each(['true', 'false'])(
    'allows anonymous visitors through to every sitemap page in self-hosted mode %s',
    async (mode) => {
      vi.stubEnv('SELF_HOSTED', mode);
      vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://sotto.example.com');
      const pages = sitemap();
      expect(pages.length).toBeGreaterThan(0);
      for (const { url } of pages) {
        const response = await proxy(request(new URL(url).pathname));
        expect(response.headers.get('x-middleware-next'), url).toBe('1');
      }
    }
  );

  it('keeps the managed showcase available when shared state is unavailable', async () => {
    vi.stubEnv('SELF_HOSTED', 'false');
    expect((await proxy(request('/privacy'))).headers.get('x-middleware-next')).toBe('1');
    expect((await proxy(request('/terms'))).headers.get('x-middleware-next')).toBe('1');
    expect((await proxy(request('/privacy/private'))).status).toBe(503);
    expect(destination(await proxy(request('/dashboard')))).toBe('/welcome');
    expect((await proxy(request('/welcome'))).headers.get('x-middleware-next')).toBe('1');
    expect((await proxy(request('/'))).headers.get('x-middleware-next')).toBe('1');
    expect(
      (await proxy(request('/api/v1/onboarding/config'))).headers.get('x-middleware-next')
    ).toBe('1');
    const demoSave = new NextRequest('http://localhost:3000/api/v1/onboarding/save', {
      method: 'POST',
    });
    expect((await proxy(demoSave)).headers.get('x-middleware-next')).toBe('1');
    expect(
      (
        await proxy(
          new NextRequest('http://localhost:3000/api/v1/onboarding/config', { method: 'POST' })
        )
      ).status
    ).toBe(503);
    expect(
      (await proxy(request('/api/v1/onboarding/check-storage', 'opaque-candidate'))).status
    ).toBe(503);
  });
  it.each([
    '/api/v1/play/invitations',
    '/api/v1/play/join-requests/a-request/claim',
    '/api/v1/play/join-requests/a-request/ack',
  ])('admits only POST capability writes at %s', async (path) => {
    const response = await proxy(
      new NextRequest(new URL(path, 'http://localhost:3000'), { method: 'POST' })
    );
    expect(response.headers.get('x-middleware-next')).toBe('1');
    for (const method of ['PUT', 'PATCH', 'DELETE'])
      expect(
        (await proxy(new NextRequest(new URL(path, 'http://localhost:3000'), { method }))).status
      ).toBe(503);
  });
  it.each([
    '/install.sh',
    '/download',
    '/download/mac?version=v0.1.0',
    '/download/windows?version=v0.1.0',
    '/download/linux?version=v0.1.0',
  ])('serves the showcase distribution route %s without shared state', async (path) => {
    vi.stubEnv('SELF_HOSTED', 'false');
    for (const method of ['GET', 'HEAD']) {
      const response = await proxy(
        new NextRequest(new URL(path, 'http://localhost:3000'), { method })
      );
      expect(response.headers.get('x-middleware-next')).toBe('1');
    }
  });
  it.each(['/install.sh', '/download', '/download/mac', '/download/windows', '/download/linux'])(
    'keeps private-instance access and showcase writes protected for %s',
    async (path) => {
      expect((await proxy(request(path))).status).toBe(503);
      vi.stubEnv('SELF_HOSTED', 'false');
      for (const method of ['POST', 'DELETE']) {
        const response = await proxy(
          new NextRequest(new URL(path, 'http://localhost:3000'), { method })
        );
        expect(response.status).toBe(503);
        expect(response.headers.get('cache-control')).toContain('no-store');
      }
    }
  );
  it.each(['/download-private', '/download/mac/private', '/install.sh/private', '/downloads'])(
    'keeps showcase distribution lookalike paths protected: %s',
    async (path) => {
      vi.stubEnv('SELF_HOSTED', 'false');
      expect((await proxy(request(path))).status).toBe(503);
    }
  );
});

const databaseUrl = process.env.SIDEDOOR_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;
suite('proxy admission with real shared PostgreSQL sessions', () => {
  let database: PrismaClient;
  let access: AccessService;
  let ownerToken: string;
  const schema = `proxy_test_${randomUUID().replaceAll('-', '')}`;
  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/sidedoor_test')
      throw new Error('Use the isolated local sidedoor_test database');
    database = new PrismaClient({
      adapter: new PrismaPg(
        { connectionString: databaseUrl, options: `-c search_path=${schema}` },
        { schema }
      ),
    });
    connection.database = database;
    await database.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    const baseline = await readFile(
      'prisma/migrations/20260720021500_baseline/migration.sql',
      'utf8'
    );
    for (const match of baseline.matchAll(/CREATE TYPE [\s\S]*?;/g))
      await database.$executeRawUnsafe(match[0]);
    const users = baseline.match(/CREATE TABLE "User" \([\s\S]*?\n\);/);
    if (!users) throw new Error('Missing baseline User table');
    await database.$executeRawUnsafe(users[0]);
    await database.$executeRawUnsafe(
      await readFile('prisma/migrations/20260911222000_sidedoor_state/migration.sql', 'utf8')
    );
  });
  beforeEach(async () => {
    vi.stubEnv('SELF_HOSTED', 'true');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
    vi.stubEnv('SIDEDOOR_PASSWORD_ORIGINS', '[]');
    vi.stubEnv('SIDEDOOR_TRUSTED_PROXY', 'false');
    connection.failed = false;
    await database.$executeRawUnsafe('DELETE FROM "SidedoorState"');
    await database.$executeRawUnsafe('DELETE FROM "User"');
    await sottoTransaction(database, (tx) =>
      sidedoorStateStore(tx).transact((state) => {
        state.access.householdProfiles = [];
      })
    );
    access = new AccessService({
      store: new SottoAccessStore(database),
    });
    ownerToken = await access.claimOwner(
      await access.issueOperatorToken(),
      'Owner',
      'owner password for proxy tests',
      'household'
    );
    const ownerId = (await access.store.read()).principals.find(
      (principal) => principal.role === 'owner'
    )?.id;
    if (!ownerId) throw new Error('Owner fixture requires an Admin profile');
    await new HouseholdProfileService(access).select(ownerToken, ownerId);
  });
  afterAll(async () => {
    connection.database = null;
    if (!database) return;
    await database.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await database.$disconnect();
  });
  it('requires shared admission even when no environment password is configured', async () => {
    expect(destination(await proxy(request('/dashboard')))).toBe('/access');
    const response = await proxy(request('/api/v1/episodes'));
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect((await proxy(request('/dashboard', ownerToken))).headers.get('x-middleware-next')).toBe(
      '1'
    );
  });
  it('rejects revoked sessions', async () => {
    await access.logout(ownerToken);
    expect(destination(await proxy(request('/dashboard', ownerToken)))).toBe('/access');
  });
  it.each(['Bearer sk_sotto_forged', 'Basic invalid', ''])(
    'never substitutes a valid browser session for supplied authorization %j',
    async (authorization) => {
      expect((await proxy(request('/api/v1/episodes', ownerToken, authorization))).status).toBe(
        401
      );
    }
  );
  it('allows household admission to reach profile selection without granting selected content', async () => {
    const household = await access.enterHousehold('owner password for proxy tests');
    expect((await proxy(request('/profiles', household))).headers.get('x-middleware-next')).toBe(
      '1'
    );
    expect(
      (await proxy(request('/access/security', household))).headers.get('x-middleware-next')
    ).toBe('1');
    expect(
      (await proxy(request('/api/v1/profiles', household))).headers.get('x-middleware-next')
    ).toBe('1');
    expect(
      (await proxy(request('/api/v1/profiles/switch', household))).headers.get('x-middleware-next')
    ).toBe('1');
    expect(destination(await proxy(request('/dashboard', household)))).toBe('/profiles');
    const manager = new HouseholdProfileManagement(access, { allowHouseholdManagement: true });
    const prepared = manager.prepareCreate('Learner');
    const profileId = await access.store.transact((state) =>
      prepared.apply(state, { kind: 'session', token: ownerToken })
    );
    const { HouseholdProfileService } = await import('thesidedoor-core/access');
    await new HouseholdProfileService(access).select(household, profileId);
    expect((await proxy(request('/dashboard', household))).headers.get('x-middleware-next')).toBe(
      '1'
    );
  });
  it('keeps access management and stored media protected when shared configuration becomes unavailable', async () => {
    connection.failed = true;
    for (const path of ['/access/security', '/api/v1/storage/private.wav']) {
      const response = await proxy(request(path, ownerToken));
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toContain('no-store');
    }
  });
  it('handles concurrent profile switches, proxy checks, and aborted navigations without 503s', async () => {
    const manager = new HouseholdProfileManagement(access, { allowHouseholdManagement: true });
    const first = await access.store.transact((state) =>
      manager.prepareCreate('First Learner').apply(state, { kind: 'session', token: ownerToken })
    );
    const second = await access.store.transact((state) =>
      manager.prepareCreate('Second Learner').apply(state, { kind: 'session', token: ownerToken })
    );

    const switchTasks = Array.from({ length: 10 }, (_, index) => {
      const targetId = index % 2 === 0 ? first : second;
      const req = new Request('http://localhost:3000/api/v1/profiles/switch', {
        method: 'POST',
        headers: { cookie: `sotto_session=${ownerToken}`, origin: 'http://localhost:3000' },
      });
      return sottoTransaction(database, (tx) => selectSottoProfile(tx, req, targetId));
    });
    const proxyTasks = Array.from({ length: 10 }, () => proxy(request('/learn', ownerToken)));
    const abortedTasks = Array.from({ length: 4 }, () => {
      const controller = new AbortController();
      controller.abort(new Error('client navigated'));
      return proxy(
        new NextRequest('http://localhost:3000/learn', {
          headers: { cookie: `sotto_session=${ownerToken}` },
          signal: controller.signal,
        })
      );
    });

    const [switched, proxied, aborted] = await Promise.all([
      Promise.all(switchTasks),
      Promise.all(proxyTasks),
      Promise.all(abortedTasks),
    ]);

    expect(switched.every((profile) => profile !== null)).toBe(true);
    expect(proxied.map((response) => response.status)).not.toContain(503);
    expect(proxied.every((response) => response.headers.get('x-middleware-next') === '1')).toBe(
      true
    );
    expect(aborted.map((response) => response.status)).toEqual([499, 499, 499, 499]);
  });
});
