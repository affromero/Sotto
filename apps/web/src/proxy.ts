import { NextRequest, NextResponse } from 'next/server';
import { isSelfHosted } from './lib/self-hosted';
import { prismaUnfiltered } from './lib/prisma';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { resolveSottoRequest } from '@/lib/sidedoor/access/core/request-identity';
import { isRequestAbortError, logAccessFailure } from '@/lib/sidedoor/access/core/http';
import { isPublicPlayRequest } from '@/lib/play/perimeter';

const HOSTED_MOCK_ROUTES = [
  '/classes',
  '/create',
  '/dashboard',
  '/admin',
  '/episode',
  '/learn',
  '/memory',
  '/profile',
  '/profiles',
  '/ref',
  '/settings',
  '/voices',
];
const PUBLIC_API_ROUTES = new Set(['/api/version', '/api/v1/health', '/api/v1/auth/pair/redeem']);
const SHOWCASE_DOWNLOAD_ROUTES = new Set([
  '/install.sh',
  '/download',
  '/download/mac',
  '/download/windows',
  '/download/linux',
]);
const PUBLIC_FILES = new Set([
  '/favicon.ico',
  '/icon.svg',
  '/icon.png',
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
]);

function within(pathname: string, root: string): boolean {
  return pathname === root || pathname.startsWith(`${root}/`);
}
function privateResponse(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  return response;
}

/** Shared admission protects the perimeter. Handlers still enforce content ownership and owner authority. */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (
    [
      '/.well-known/apple-app-site-association',
      '/support',
      '/about',
      '/illustrations/class-conversation.svg',
      '/illustrations/course-book.webp',
      '/illustrations/flight.webp',
      '/illustrations/vocabulary.webp',
    ].includes(pathname) &&
    (request.method === 'GET' || request.method === 'HEAD')
  )
    return NextResponse.next();
  if (
    pathname === '/privacy' ||
    pathname === '/terms' ||
    PUBLIC_FILES.has(pathname) ||
    ['/_next', '/fonts', '/avatars'].some((root) => within(pathname, root))
  )
    return NextResponse.next();

  if (!isSelfHosted()) {
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      SHOWCASE_DOWNLOAD_ROUTES.has(pathname)
    )
      return NextResponse.next();
    if (HOSTED_MOCK_ROUTES.some((root) => within(pathname, root)))
      return privateResponse(NextResponse.redirect(new URL('/welcome', request.url)));
    if (pathname === '/' || pathname === '/welcome') return NextResponse.next();
    if (
      (pathname === '/api/v1/onboarding/config' && request.method === 'GET') ||
      (pathname === '/api/v1/onboarding/save' && request.method === 'POST')
    )
      return privateResponse(NextResponse.next());
  }
  if (
    pathname === '/access' ||
    isPublicPlayRequest(pathname, request.method) ||
    PUBLIC_API_ROUTES.has(pathname) ||
    within(pathname, '/api/v1/access')
  )
    return privateResponse(NextResponse.next());

  try {
    request.signal.throwIfAborted();
    const identity = await sottoTransaction(
      prismaUnfiltered,
      (database) => resolveSottoRequest(database, request),
      { signal: request.signal }
    );
    if (!identity) {
      return privateResponse(
        pathname.startsWith('/api/')
          ? NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
          : NextResponse.redirect(new URL('/access', request.url))
      );
    }
    if (
      !pathname.startsWith('/api/') &&
      identity.kind === 'household' &&
      pathname !== '/access/security' &&
      !within(pathname, '/profiles')
    )
      return privateResponse(NextResponse.redirect(new URL('/profiles', request.url)));
    return privateResponse(NextResponse.next());
  } catch (error) {
    if (isRequestAbortError(request, error)) {
      return privateResponse(new NextResponse(null, { status: 499 }));
    }
    logAccessFailure('proxy', error);
    return privateResponse(
      NextResponse.json(
        { error: 'Access is unavailable. Check the instance configuration and access migration.' },
        { status: 503 }
      )
    );
  }
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|fonts|manifest.json|sw.js).*)'],
};
