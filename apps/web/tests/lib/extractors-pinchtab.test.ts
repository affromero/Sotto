import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock logger to avoid noise
vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

describe('pinchtab client', () => {
  const spyOnFetch = () => vi.spyOn(globalThis, 'fetch');
  let fetchSpy: ReturnType<typeof spyOnFetch>;
  const originalEnv = process.env;

  beforeEach(() => {
    fetchSpy = spyOnFetch();
    // Reset modules so env changes take effect
    vi.resetModules();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = originalEnv;
  });

  describe('isPinchtabAvailable', () => {
    it('returns true when PINCHTAB_URL is set', async () => {
      process.env.PINCHTAB_URL = 'http://localhost:9867';
      const { isPinchtabAvailable } = await import('@/lib/extractors/pinchtab');
      expect(isPinchtabAvailable()).toBe(true);
    });

    it('returns false when PINCHTAB_URL is not set', async () => {
      delete process.env.PINCHTAB_URL;
      const { isPinchtabAvailable } = await import('@/lib/extractors/pinchtab');
      expect(isPinchtabAvailable()).toBe(false);
    });
  });

  describe('extractViaPinchtab', () => {
    beforeEach(() => {
      fetchSpy.mockResolvedValue(Response.json({ closed: true }));
    });

    it('refuses to read the shared active tab without a navigation ID', async () => {
      process.env.PINCHTAB_URL = 'http://localhost:9867';
      const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');
      fetchSpy.mockResolvedValueOnce(Response.json({}));
      await expect(extractViaPinchtab('https://example.com')).rejects.toThrow('no tab ID');
      expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual(['http://localhost:9867/navigate']);
    });

    it('keeps overlapping article reads and cleanup scoped to their own tabs', async () => {
      process.env.PINCHTAB_URL = 'http://localhost:9867';
      const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');
      const open = new Set<string>();
      fetchSpy.mockImplementation(async (input, init) => {
        const endpoint = new URL(String(input));
        if (endpoint.pathname === '/navigate') {
          const { url, newTab } = JSON.parse(String(init?.body));
          const tabId = newTab ? new URL(url).pathname : 'shared';
          open.add(tabId);
          return Response.json({ tabId });
        }
        if (endpoint.pathname === '/tab') {
          const { action, tabId } = JSON.parse(String(init?.body));
          return Response.json({ closed: action === 'close' && open.delete(tabId) });
        }
        const id = endpoint.searchParams.get('tabId');
        const text = id && open.has(id) ? id : 'wrong article';
        return Response.json({ url: `https://example.com${id}`, text });
      });
      const articles = await Promise.all([
        extractViaPinchtab('https://example.com/first'),
        extractViaPinchtab('https://example.com/second'),
      ]);
      expect(articles).toEqual(['/first', '/second']);
      expect(open.size).toBe(0);
    });

    it('waits for the new tab to leave about:blank before reading the article', async () => {
      process.env.PINCHTAB_URL = 'http://localhost:9867';
      const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');
      const url = 'https://example.com/article';
      fetchSpy
        .mockResolvedValueOnce(Response.json({ tabId: 'slow' }))
        .mockResolvedValueOnce(Response.json({ url: 'about:blank', text: '' }))
        .mockResolvedValueOnce(Response.json({ url, text: 'Loaded article' }))
        .mockResolvedValueOnce(Response.json({ closed: true }));
      await expect(extractViaPinchtab(url)).resolves.toBe('Loaded article');
      expect(fetchSpy.mock.calls.slice(1, 3).map(([target]) => target)).toEqual([
        'http://localhost:9867/text?tabId=slow',
        'http://localhost:9867/text?tabId=slow',
      ]);
    });

    it.each([
      'http://localhost:3000/',
      'http://127.0.0.1/',
      'https://192.168.1.20/status',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]/',
      'chrome-error://chromewebdata/',
      undefined,
    ])('gives no text when the browser ended on %s', async (url) => {
      process.env.PINCHTAB_URL = 'http://localhost:9867';
      const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');
      fetchSpy
        .mockResolvedValueOnce(Response.json({ tabId: 'moved' }))
        .mockResolvedValueOnce(Response.json({ url, text: 'Text of another page' }));

      await expect(extractViaPinchtab('https://example.com/article')).rejects.toMatchObject({
        name: 'UrlValidationError',
      });
      expect(JSON.parse(fetchSpy.mock.calls[2][1]?.body as string)).toEqual({
        action: 'close',
        tabId: 'moved',
      });
    });

    it('reads a page that redirected to another public address', async () => {
      process.env.PINCHTAB_URL = 'http://localhost:9867';
      const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');
      fetchSpy
        .mockResolvedValueOnce(Response.json({ tabId: 'moved' }))
        .mockResolvedValueOnce(
          Response.json({ url: 'http://www.example.org/article', text: 'Moved article' })
        );

      await expect(extractViaPinchtab('https://example.com/article')).resolves.toBe(
        'Moved article'
      );
    });

    it('navigates then extracts text content', async () => {
      process.env.PINCHTAB_URL = 'http://localhost:9867';
      const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');

      fetchSpy
        .mockResolvedValueOnce(Response.json({ tabId: 'article/1' }))
        .mockResolvedValueOnce(
          Response.json({ url: 'https://example.com/spa', text: 'Extracted article content here' })
        ); // /text

      const result = await extractViaPinchtab('https://example.com/spa');

      expect(result).toBe('Extracted article content here');

      // Verify /navigate call
      const navCall = fetchSpy.mock.calls[0];
      expect(navCall[0]).toBe('http://localhost:9867/navigate');
      expect(navCall[1]?.method).toBe('POST');
      expect(JSON.parse(navCall[1]?.body as string)).toEqual({
        url: 'https://example.com/spa',
        newTab: true,
      });

      // Verify /text call
      const textCall = fetchSpy.mock.calls[1];
      expect(textCall[0]).toBe('http://localhost:9867/text?tabId=article%2F1');
      expect(fetchSpy.mock.calls[2][0]).toBe('http://localhost:9867/tab');
      expect(JSON.parse(fetchSpy.mock.calls[2][1]?.body as string)).toEqual({
        action: 'close',
        tabId: 'article/1',
      });
    });

    it('sends Bearer auth header when PINCHTAB_TOKEN is set', async () => {
      process.env.PINCHTAB_URL = 'http://localhost:9867';
      process.env.PINCHTAB_TOKEN = 'my-secret-token';
      const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');

      fetchSpy
        .mockResolvedValueOnce(Response.json({ tabId: 'auth' }))
        .mockResolvedValueOnce(Response.json({ url: 'https://example.com', text: 'content' }));

      await extractViaPinchtab('https://example.com');

      const navHeaders = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(navHeaders['Authorization']).toBe('Bearer my-secret-token');

      const textHeaders = fetchSpy.mock.calls[1][1]?.headers as Record<string, string>;
      expect(textHeaders['Authorization']).toBe('Bearer my-secret-token');
      expect(fetchSpy.mock.calls[2][1]?.headers).toEqual(navHeaders);
    });

    it.each([null, 'Navigation failed'])(
      'keeps /navigate HTTP errors separate from a %s body',
      async (body) => {
        process.env.PINCHTAB_URL = 'http://localhost:9867';
        const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');

        fetchSpy.mockResolvedValueOnce(
          new Response(body, { status: 500, statusText: 'Internal Server Error' })
        );

        await expect(extractViaPinchtab('https://example.com')).rejects.toThrow(
          /^Pinchtab \/navigate failed: HTTP 500$/
        );
      }
    );

    it('throws when /text returns HTTP error', async () => {
      process.env.PINCHTAB_URL = 'http://localhost:9867';
      const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');

      fetchSpy
        .mockResolvedValueOnce(Response.json({ tabId: 'failed' }))
        .mockResolvedValueOnce(
          new Response('Text extraction failed', { status: 502, statusText: 'Bad Gateway' })
        );

      await expect(extractViaPinchtab('https://example.com')).rejects.toThrow(
        /^Pinchtab \/text failed: HTTP 502$/
      );
      expect(JSON.parse(fetchSpy.mock.calls[2][1]?.body as string)).toEqual({
        action: 'close',
        tabId: 'failed',
      });
    });

    it('preserves the article when cleanup returns an HTTP error', async () => {
      process.env.PINCHTAB_URL = 'http://localhost:9867';
      const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');
      const { logger } = await import('@/lib/logger');
      const cleanup = new Response('cleanup details', { status: 502 });
      fetchSpy
        .mockResolvedValueOnce(Response.json({ tabId: 'cleanup' }))
        .mockResolvedValueOnce(Response.json({ url: 'https://example.com', text: 'article' }))
        .mockResolvedValueOnce(cleanup);

      await expect(extractViaPinchtab('https://example.com')).resolves.toBe('article');
      expect(cleanup.bodyUsed).toBe(true);
      expect(logger.warn).toHaveBeenCalledWith('Pinchtab tab cleanup failed');
    });

    it('throws when /text returns empty content', async () => {
      process.env.PINCHTAB_URL = 'http://localhost:9867';
      const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');

      fetchSpy
        .mockResolvedValueOnce(Response.json({ tabId: 'empty' }))
        .mockResolvedValueOnce(Response.json({ url: 'https://example.com', text: '' }));

      await expect(extractViaPinchtab('https://example.com')).rejects.toThrow(
        'Pinchtab /text returned empty content'
      );
    });

    it('throws when PINCHTAB_URL is not configured', async () => {
      delete process.env.PINCHTAB_URL;
      const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');

      await expect(extractViaPinchtab('https://example.com')).rejects.toThrow(
        'PINCHTAB_URL not configured'
      );
    });

    it('throws on network error', async () => {
      process.env.PINCHTAB_URL = 'http://localhost:9867';
      const { extractViaPinchtab } = await import('@/lib/extractors/pinchtab');

      fetchSpy.mockRejectedValueOnce(new Error('Connection refused'));

      await expect(extractViaPinchtab('https://example.com')).rejects.toThrow('Connection refused');
    });
  });
});
