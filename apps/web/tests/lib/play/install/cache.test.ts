// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

describe('installed game privacy', () => {
  it('leaves invitations, authenticated games, proof recovery and notebook responses on the network', async () => {
    type FetchEvent = {
      request: { url: string; method: string; mode: string };
      respondWith: (response: unknown) => void;
    };
    const handlers = new Map<string, (event: FetchEvent) => void>();
    const intercepted: unknown[] = [];
    runInNewContext(await readFile('public/sw.js', 'utf8'), {
      URL,
      self: {
        location: { origin: 'https://sotto.example' },
        addEventListener: (name: string, handler: (event: FetchEvent) => void) =>
          handlers.set(name, handler),
      },
      caches: {
        match: () => {
          throw new Error('Private game traffic must not read a cache');
        },
      },
    });
    for (const [method, path, mode] of [
      ['GET', '/play/join?v=1&code=ABCDEFGH2345', 'navigate'],
      ['GET', '/play/rooms/private', 'navigate'],
      ['GET', '/api/v1/play/rooms/private', 'cors'],
      ['POST', '/api/v1/play/join-requests/private/claim', 'cors'],
      ['GET', '/api/v1/play/join-requests/private', 'cors'],
      ['GET', '/api/v1/play/phrases', 'cors'],
    ])
      handlers.get('fetch')!({
        request: { url: `https://sotto.example${path}`, method, mode },
        respondWith: (response) => intercepted.push(response),
      });
    expect(intercepted).toEqual([]);
  });

  it('caches public PWA icon assets without intercepting authenticated API or page traffic', async () => {
    type FetchEvent = {
      request: { url: string; method: string; mode: string };
      respondWith: (response: unknown) => void;
    };
    const handlers = new Map<string, (event: FetchEvent) => void>();
    const interceptedPaths: string[] = [];
    runInNewContext(await readFile('public/sw.js', 'utf8'), {
      URL,
      self: {
        location: { origin: 'https://sotto.example' },
        addEventListener: (name: string, handler: (event: FetchEvent) => void) =>
          handlers.set(name, handler),
      },
      caches: {
        match: async () => ({ status: 200 }),
      },
    });
    for (const path of [
      '/brand/sotto-mark.svg',
      '/icon-192.png',
      '/icon-512.png',
      '/icon-512-maskable.png',
      '/apple-touch-icon.png',
      '/manifest.json',
      '/api/v1/profiles',
      '/api/v1/courses',
      '/brand/private.svg',
    ]) {
      handlers.get('fetch')!({
        request: { url: `https://sotto.example${path}`, method: 'GET', mode: 'no-cors' },
        respondWith: () => interceptedPaths.push(path),
      });
    }
    for (const pagePath of ['/learn', '/dashboard']) {
      handlers.get('fetch')!({
        request: { url: `https://sotto.example${pagePath}`, method: 'GET', mode: 'navigate' },
        respondWith: () => interceptedPaths.push(pagePath),
      });
    }
    expect(interceptedPaths).toEqual([
      '/brand/sotto-mark.svg',
      '/icon-192.png',
      '/icon-512.png',
      '/icon-512-maskable.png',
      '/apple-touch-icon.png',
      '/manifest.json',
    ]);
  });

  it('restricts CACHE_URLS messages to same-origin static assets', async () => {
    type MessageEvent = {
      data?: { type?: string; urls?: unknown };
      waitUntil: (promise: Promise<unknown>) => void;
    };
    const handlers = new Map<string, (event: MessageEvent) => void>();
    const openedCaches: string[] = [];
    const cachedBatches: string[][] = [];
    runInNewContext(await readFile('public/sw.js', 'utf8'), {
      URL,
      self: {
        location: { origin: 'https://sotto.example' },
        addEventListener: (name: string, handler: (event: MessageEvent) => void) =>
          handlers.set(name, handler),
      },
      caches: {
        open: async (name: string) => {
          openedCaches.push(name);
          return {
            addAll: async (urls: string[]) => {
              cachedBatches.push(urls);
            },
          };
        },
      },
    });

    const send = async (urls: unknown) => {
      let pending: Promise<unknown> = Promise.resolve();
      handlers.get('message')!({
        data: { type: 'CACHE_URLS', urls },
        waitUntil: (promise) => {
          pending = promise;
        },
      });
      await pending;
    };

    await send([
      '/api/v1/profiles',
      '/api/v1/play/rooms/private',
      '/learn',
      '/play/rooms/private',
      'https://user:pass@sotto.example/manifest.json',
      'https://evil.example/manifest.json',
      'http://[invalid',
      '',
      42,
    ]);
    expect(openedCaches).toEqual([]);
    expect(cachedBatches).toEqual([]);

    await send([
      '/manifest.json',
      '/manifest.json#duplicate',
      'https://sotto.example/manifest.json',
      '/brand/sotto-mark.svg',
      'https://sotto.example/icon-192.png',
      '/_next/static/chunks/app.js',
      '/api/v1/courses',
      '/dashboard',
      'https://user:pass@sotto.example/icon-192.png',
      'https://evil.example/icon-192.png',
    ]);
    expect(openedCaches).toEqual(['sotto-runtime-v4']);
    expect(cachedBatches).toEqual([
      [
        'https://sotto.example/manifest.json',
        'https://sotto.example/brand/sotto-mark.svg',
        'https://sotto.example/icon-192.png',
        'https://sotto.example/_next/static/chunks/app.js',
      ],
    ]);
  });
});
