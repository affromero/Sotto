import {
  accessHandler,
  isRequestAbortError,
  logAccessFailure,
} from '@/lib/sidedoor/access/core/http';
import { isIP } from 'node:net';
import { withAccessRequest } from '@/lib/sidedoor/access/core/service';
import { errorResponse } from '@/lib/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function clientAddress(request: Request): string | undefined {
  if (process.env.SIDEDOOR_TRUSTED_PROXY !== 'true' || request.headers.has('cf-worker')) return;
  const address = request.headers.get('x-forwarded-for')?.trim();
  if (!address || address.includes('%')) return;
  // The trusted proxy replaces the header with a single address. Ignore lists.
  switch (isIP(address)) {
    case 4:
      return address;
    case 6:
      // Keep a canonical IP for the short request limit and a bare literal for Sidedoor.
      return new URL(`http://[${address}]`).hostname.slice(1, -1);
  }
}

async function handle(request: Request, context: { params: Promise<{ action: string }> }) {
  let response: Response;
  let capturedError: unknown;
  let hasCapturedError = false;
  try {
    request.signal.throwIfAborted();
    const { action } = await context.params;
    response = await withAccessRequest(
      {
        signal: request.signal,
        onError: (error) => {
          capturedError = error;
          hasCapturedError = true;
        },
      },
      () => accessHandler()(request, action, clientAddress(request))
    );
    if (response.status === 503) {
      if (hasCapturedError) {
        if (isRequestAbortError(request, capturedError)) {
          response = new Response(null, { status: 499 });
        } else {
          logAccessFailure(`access-route:${action}`, capturedError);
        }
      } else if (request.method !== 'GET' && request.signal.aborted) {
        response = new Response(null, { status: 499 });
      } else {
        logAccessFailure(`access-route:${action}`, new Error('access_failed'));
      }
    }
  } catch (error) {
    if (isRequestAbortError(request, error)) {
      response = new Response(null, { status: 499 });
    } else {
      logAccessFailure('access-route', error);
      response = errorResponse(
        'Access is unavailable. Check the instance configuration and access migration.',
        503
      );
    }
  }
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export { handle as GET, handle as POST };
