/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockLookup = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);

vi.mock('dns/promises', () => ({
  lookup: (...args: unknown[]) => mockLookup(...args),
}));

import {
  safeFetch,
  safeFetchWithUrl,
  UrlResolutionError,
  UrlValidationError,
  validateUrl,
} from '@/lib/url-validator';

describe('safeFetch', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    mockLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllEnvs();
  });

  it('rejects direct requests to private IPs', async () => {
    await expect(safeFetch('http://127.0.0.1/')).rejects.toThrow(UrlValidationError);
  });

  it('rejects IPv4-mapped IPv6 addresses pointing to private IPs', async () => {
    await expect(safeFetch('http://[::ffff:127.0.0.1]/')).rejects.toThrow(UrlValidationError);
    await expect(safeFetch('http://[::ffff:169.254.169.254]/latest/meta-data/')).rejects.toThrow(
      UrlValidationError
    );
    await expect(safeFetch('http://[::ffff:10.0.0.1]/')).rejects.toThrow(UrlValidationError);
  });

  it('rejects full fe80::/10 link-local IPv6 range and *.localhost subdomains', async () => {
    await expect(safeFetch('http://[fe90::1]/')).rejects.toThrow(UrlValidationError);
    await expect(safeFetch('http://[febf::1]/')).rejects.toThrow(UrlValidationError);
    await expect(safeFetch('http://sub.localhost/')).rejects.toThrow(UrlValidationError);
  });

  it('looks a name up exactly as the request does', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VITEST', '');
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('page'));
    // A name can have one answer with its final dot and another answer without it.
    mockLookup.mockImplementation(async (name: string) => [
      { address: name.endsWith('.') ? '10.0.0.8' : '93.184.216.34', family: 4 },
    ]);

    await expect(safeFetch('https://wiki.example/')).resolves.toMatchObject({ status: 200 });
    await expect(safeFetch('https://wiki.example./')).rejects.toThrow(UrlValidationError);
  });

  it('rejects redirect to internal IP', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 302,
      headers: new Headers({ location: 'http://169.254.169.254/latest/meta-data/' }),
    });

    await expect(safeFetch('https://example.com/redirect')).rejects.toThrow(UrlValidationError);
  });

  it('follows safe redirects to valid public URLs', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        status: 302,
        headers: new Headers({ location: 'https://example.com/final' }),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: new Headers(),
        ok: true,
      });
    globalThis.fetch = mockFetch;

    const response = await safeFetch('https://example.com/start');

    expect(response.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('rejects after exceeding max redirects', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 302,
      headers: new Headers({ location: 'https://example.com/loop' }),
    });

    await expect(safeFetch('https://example.com/start')).rejects.toThrow('Too many redirects');
  });

  it('resolves relative Location headers against current URL', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        status: 301,
        headers: new Headers({ location: '/page2' }),
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: new Headers(),
        ok: true,
      });
    globalThis.fetch = mockFetch;

    const response = await safeFetch('https://example.com/page1');

    expect(response.status).toBe(200);
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      'https://example.com/page2',
      expect.objectContaining({ redirect: 'manual' })
    );
  });

  it.each([
    ['/start#/home', '/final', '/final#/home'],
    ['/start#/home', '/final#/topic', '/final#/topic'],
    ['/start#/home', '/final#', '/final#'],
    ['/start#', '/final', '/final#'],
  ])('follows browser fragments from %s through %s', async (source, location, target) => {
    const page = new Response('ready');
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))
      .mockResolvedValueOnce(page);
    const result = await safeFetchWithUrl('https://example.com' + source);
    expect(result.response).toBe(page);
    expect(result.url).toBe('https://example.com' + target);
  });

  it('retains a replaced fragment across the remaining redirects', async () => {
    const page = new Response('ready');
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: '/middle#topic' } })
      )
      .mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: '/final' } }))
      .mockResolvedValueOnce(page);
    const result = await safeFetchWithUrl('https://example.com/start#home');
    expect(result.response).toBe(page);
    expect(result.url).toBe('https://example.com/final#topic');
  });

  it.each([200, 302])(
    'preserves a browser route when a %s response has no Location',
    async (status) => {
      const page = new Response(null, { status });
      globalThis.fetch = vi.fn().mockResolvedValue(page);
      const url = 'https://example.com/start#/home';
      const result = await safeFetchWithUrl(url);
      expect(result.response).toBe(page);
      expect(result.url).toBe(url);
    }
  );

  it('passes through non-redirect responses directly', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 200,
      headers: new Headers(),
      ok: true,
    });

    const response = await safeFetch('https://example.com/page');

    expect(response.status).toBe(200);
  });

  it('passes through 4xx/5xx responses without following redirects', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 404,
      headers: new Headers(),
      ok: false,
    });

    const response = await safeFetch('https://example.com/not-found');

    expect(response.status).toBe(404);
  });

  it('forwards init options to fetch', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      status: 200,
      headers: new Headers(),
      ok: true,
    });
    globalThis.fetch = mockFetch;

    await safeFetch('https://example.com/', {
      method: 'HEAD',
      headers: { 'User-Agent': 'TestBot/1.0' },
    });

    expect(mockFetch).toHaveBeenCalledWith(
      'https://example.com/',
      expect.objectContaining({
        method: 'HEAD',
        headers: { 'User-Agent': 'TestBot/1.0' },
        redirect: 'manual',
      })
    );
  });
});

describe('validateUrl', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VITEST', '');
    mockLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const refusal = (url: string) =>
    validateUrl(url, ['https:']).then(
      () => null,
      (error: unknown) => error
    );

  it('accepts a name with a public answer', async () => {
    expect(await refusal('https://push.example.com/device')).toBeNull();
  });

  it('tells a name without an answer right now apart from a refused address', async () => {
    mockLookup.mockRejectedValue(new Error('EAI_AGAIN'));

    const error = await refusal('https://push.example.com/device');
    expect(error).toBeInstanceOf(UrlResolutionError);
    expect(error).toBeInstanceOf(UrlValidationError);
  });

  it('treats an empty DNS response as a temporary failure', async () => {
    mockLookup.mockResolvedValue([]);
    expect(await refusal('https://push.example.com/device')).toBeInstanceOf(UrlResolutionError);
  });

  it('does not turn a validation failure into a DNS failure', async () => {
    const failure = new Error('address inspection failed');
    mockLookup.mockResolvedValue([
      {
        get family() {
          throw failure;
        },
      },
    ]);
    expect(await refusal('https://push.example.com/device')).toBe(failure);
  });

  it.each([
    ['a protocol outside the list', 'http://push.example.com/device'],
    ['a private address', 'https://10.0.0.8/device'],
    ['a blocked name', 'https://localhost/device'],
    ['text that is no URL', 'push.example.com'],
  ])('refuses %s for good, with or without a DNS answer', async (_case, url) => {
    mockLookup.mockRejectedValue(new Error('EAI_AGAIN'));

    const error = await refusal(url);

    expect(error).toBeInstanceOf(UrlValidationError);
    expect(error).not.toBeInstanceOf(UrlResolutionError);
  });

  it('refuses a name for good when its answer is a private address', async () => {
    mockLookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.8', family: 4 },
    ]);

    const error = await refusal('https://push.example.com/device');

    expect(error).toBeInstanceOf(UrlValidationError);
    expect(error).not.toBeInstanceOf(UrlResolutionError);
  });
});
