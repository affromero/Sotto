import { lookup } from 'dns/promises';
import type { LookupAddress } from 'node:dns';

export class UrlValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UrlValidationError';
  }
}

/** Name resolution can recover on the next attempt. */
export class UrlResolutionError extends UrlValidationError {
  constructor(message: string) {
    super(message);
    this.name = 'UrlResolutionError';
  }
}

const BLOCKED_HOSTNAMES = new Set(['localhost', 'metadata.google.internal', 'metadata.internal']);

function shouldSkipDnsValidation(): boolean {
  return process.env.NODE_ENV === 'test' || !!process.env.VITEST;
}

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4) return false;

  // 127.0.0.0/8
  if (parts[0] === 127) return true;
  // 10.0.0.0/8
  if (parts[0] === 10) return true;
  // 172.16.0.0/12
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  // 192.168.0.0/16
  if (parts[0] === 192 && parts[1] === 168) return true;
  // 169.254.0.0/16 (link-local)
  if (parts[0] === 169 && parts[1] === 254) return true;
  // 0.0.0.0/8 ("this" network)
  if (parts[0] === 0) return true;
  // 100.64.0.0/10 (Carrier-Grade NAT, RFC 6598)
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;

  return false;
}

function extractMappedIPv4(ip: string): string | null {
  const dotted = ip.match(/^(?:::ffff:|0:0:0:0:0:ffff:)(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (dotted) return dotted[1];

  const hex = ip.match(/^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (!hex) return null;
  const hi = parseInt(hex[1], 16);
  const lo = parseInt(hex[2], 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isPrivateIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase().split('%')[0];
  // ::1 (loopback)
  if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') return true;
  // :: (unspecified)
  if (normalized === '::' || normalized === '0:0:0:0:0:0:0:0') return true;
  // fc00::/7 (unique local)
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  // fe80::/10 (link-local: fe80..febf)
  if (/^fe[89ab][0-9a-f]/i.test(normalized)) return true;
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  const mapped = extractMappedIPv4(normalized);
  if (mapped) return isPrivateIPv4(mapped);

  return false;
}

/**
 * Check a URL and return the addresses that may be used for this connection.
 * Rejects private/reserved IPs, schemes outside `protocols`, and known metadata endpoints.
 * Throws UrlValidationError on a refused URL, and its subclass UrlResolutionError when the name
 * cannot be resolved right now.
 */
export async function validateUrl(
  url: string,
  protocols = ['http:', 'https:']
): Promise<LookupAddress[] | undefined> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UrlValidationError('Invalid URL format');
  }

  if (!protocols.includes(parsed.protocol)) {
    throw new UrlValidationError(`Unsupported protocol: ${parsed.protocol}`);
  }

  // The rules below ignore a final dot. DNS gets the name exactly as the request does.
  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');

  if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.localhost')) {
    throw new UrlValidationError(`Blocked hostname: ${hostname}`);
  }

  // Check if hostname is a raw IP address
  const ipv4Match = hostname.match(/^(\d{1,3}\.){3}\d{1,3}$/);
  if (ipv4Match) {
    if (isPrivateIPv4(hostname)) {
      throw new UrlValidationError('URL resolves to a private IP address');
    }
    return [{ address: hostname, family: 4 }];
  }

  // IPv6 in brackets
  const ipv6Match = hostname.match(/^\[(.+)\]$/);
  if (ipv6Match) {
    if (isPrivateIPv6(ipv6Match[1])) {
      throw new UrlValidationError('URL resolves to a private IP address');
    }
    return [{ address: ipv6Match[1], family: 6 }];
  }

  // DNS resolve and check
  if (shouldSkipDnsValidation()) {
    return;
  }

  let addresses: LookupAddress[];
  try {
    addresses = await lookup(parsed.hostname, { all: true });
  } catch {
    throw new UrlResolutionError(`DNS resolution failed for ${hostname}`);
  }
  if (!addresses.length) throw new UrlResolutionError(`No DNS answer for ${hostname}`);
  for (const entry of addresses) {
    if (
      (entry.family === 4 && isPrivateIPv4(entry.address)) ||
      (entry.family === 6 && isPrivateIPv6(entry.address))
    ) {
      throw new UrlValidationError('URL resolves to a private IP address');
    }
  }
  return addresses;
}

const MAX_REDIRECTS = 5;

/**
 * Fetch a URL with SSRF-safe redirect handling.
 * Validates the initial URL and every redirect hop against private IP ranges.
 * Uses redirect: 'manual' to intercept and re-validate each Location header.
 */
export async function safeFetch(url: string, init?: RequestInit): Promise<Response> {
  return (await safeFetchWithUrl(url, init)).response;
}

/** Keep the checked destination, including any fragment needed by a browser. */
export async function safeFetchWithUrl(
  url: string,
  init?: RequestInit
): Promise<{ response: Response; url: string }> {
  await validateUrl(url);

  let currentUrl = url;
  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    const response = await fetch(currentUrl, {
      ...init,
      redirect: 'manual',
    });

    if (response.status < 300 || response.status >= 400) {
      return { response, url: currentUrl };
    }

    const location = response.headers.get('location');
    if (!location) {
      return { response, url: currentUrl };
    }

    // Resolve relative redirects against the current URL
    const resolved = new URL(location, currentUrl);
    // Browsers retain the fragment unless the redirect supplies its own.
    const fragment = currentUrl.indexOf('#');
    if (fragment >= 0 && !location.includes('#')) resolved.hash = currentUrl.slice(fragment);
    await validateUrl(resolved.href);
    currentUrl = resolved.href;
  }

  throw new UrlValidationError(`Too many redirects (max ${MAX_REDIRECTS})`);
}
