import {
  accessHandler,
  isRequestAbortError,
  logAccessFailure,
} from '@/lib/sidedoor/access/core/http';
import { requestAccessServices } from '@/lib/sidedoor/access/core/service';
import { errorResponse } from '@/lib/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function handle(request: Request, context: { params: Promise<{ action: string }> }) {
  let response: Response;
  let capturedError: unknown;
  let hasCapturedError = false;
  try {
    request.signal.throwIfAborted();
    const { action } = await context.params;
    const services = requestAccessServices({
      signal: request.signal,
      onError: (error) => {
        capturedError = error;
        hasCapturedError = true;
      },
    });
    response = await accessHandler(services)(request, action);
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
