import { setTimeout as delay } from 'node:timers/promises';
import { logger } from '../logger';
import { UrlValidationError, validateUrl } from '../url-validator';

const PINCHTAB_TIMEOUT_MS = 30000;

class PinchtabHttpError extends Error {}

async function checkResponse(response: Response, endpoint: '/navigate' | '/text' | '/tab') {
  if (response.ok) return;
  await response.body?.cancel().catch(() => undefined);
  throw new PinchtabHttpError(`Pinchtab ${endpoint} failed: HTTP ${response.status}`);
}

/** Browser replies and parsing errors can contain private request details. */
export function pinchtabFailureReason(error: unknown): string {
  if (error instanceof PinchtabHttpError) return error.message;
  if (error instanceof UrlValidationError) return 'URL validation failed';
  if (error instanceof SyntaxError) return 'Invalid browser response';
  return 'Browser request failed';
}

/**
 * Check if Pinchtab headless Chrome is configured.
 */
export function isPinchtabAvailable(): boolean {
  return !!process.env.PINCHTAB_URL;
}

/**
 * Extract page content via Pinchtab (headless Chrome + Readability).
 * POST /navigate to load the page, then GET /text for extracted content.
 * The caller has checked `url`. The address where the browser ended is checked here.
 * Throws on any error — caller should catch and fall back.
 */
export async function extractViaPinchtab(url: string): Promise<string> {
  const baseUrl = process.env.PINCHTAB_URL;
  if (!baseUrl) {
    throw new Error('PINCHTAB_URL not configured');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PINCHTAB_TIMEOUT_MS);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (process.env.PINCHTAB_TOKEN) {
    headers['Authorization'] = `Bearer ${process.env.PINCHTAB_TOKEN}`;
  }

  let tabId: string | undefined;
  try {
    const navResponse = await fetch(`${baseUrl}/navigate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ url, newTab: true }),
      signal: controller.signal,
    });

    await checkResponse(navResponse, '/navigate');

    // Another worker can change the active tab between navigation and extraction.
    const navigation = (await navResponse.json()) as { tabId?: string };
    if (typeof navigation?.tabId !== 'string' || !navigation.tabId.trim()) {
      throw new Error('Pinchtab /navigate returned no tab ID');
    }
    tabId = navigation.tabId;
    const endpoint = `${baseUrl}/text?tabId=${encodeURIComponent(tabId)}`;
    for (;;) {
      const textResponse = await fetch(endpoint, { headers, signal: controller.signal });
      await checkResponse(textResponse, '/text');
      const data = (await textResponse.json()) as { text?: string; url?: string };
      // A new tab can be visible before its first navigation commits.
      if (data.url === 'about:blank') {
        await delay(250, undefined, { signal: controller.signal });
        continue;
      }
      // The browser follows redirects itself, so its text counts only on a public address.
      await validateUrl(data.url ?? '');
      if (!data.text) throw new Error('Pinchtab /text returned empty content');
      logger.info('Pinchtab extraction succeeded', { length: data.text.length });
      return data.text;
    }
  } finally {
    clearTimeout(timeout);
    if (tabId) {
      try {
        const close = await fetch(`${baseUrl}/tab`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ action: 'close', tabId }),
          signal: AbortSignal.timeout(3000),
        });
        await checkResponse(close, '/tab');
        if ((await close.json())?.closed !== true) {
          logger.warn('Pinchtab did not confirm tab closure');
        }
      } catch {
        logger.warn('Pinchtab tab cleanup failed');
      }
    }
  }
}
