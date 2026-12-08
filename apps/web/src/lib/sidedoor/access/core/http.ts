import {
  accessErrorStatus,
  createAccessHandler,
  type AccessHttpOptions,
} from 'thesidedoor-core/access/http';
import { isAccessError } from 'thesidedoor-core/access';
import { errorResponse } from '@/lib/api-response';
import { logger } from '@/lib/logger';
import { ProviderActivationPendingError } from '@/lib/providers/shared/runtime-activation';
import { getAppBaseUrl } from '@/lib/urls';
import {
  sharedAccess,
  sharedDevices,
  sharedProfiles,
  SHARED_SESSION_COOKIE,
} from '@/lib/sidedoor/access/core/service';

/** True only when the error was produced by this request's own abort signal. */
export function isRequestAbortError(request: Request, error: unknown): boolean {
  if (!request.signal.aborted) return false;
  const reason = request.signal.reason;
  if (error === reason) return true;
  if (
    error instanceof Error &&
    (error.name === 'AbortError' || (error as { code?: unknown }).code === 'ABORT_ERR')
  ) {
    if (error.cause === reason) return true;
    if (
      error.cause === undefined &&
      reason instanceof DOMException &&
      reason.name === 'AbortError'
    ) {
      return true;
    }
  }
  return false;
}

/** Log sanitized diagnostic metadata for unexpected access failures without leaking credentials. */
export function logAccessFailure(context: string, error: unknown): void {
  const errorName = error instanceof Error ? error.name : typeof error;
  const errorCode =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
  logger.error('Access operation failed', {
    context,
    errorName,
    ...(errorCode ? { errorCode } : {}),
  });
}

/** Apply shared browser policy and sanitized access errors to app-specific operations. */
export async function accessOperation(
  request: Request,
  browser: boolean,
  operation: () => Promise<Response>
): Promise<Response> {
  let response: Response;
  try {
    request.signal.throwIfAborted();
    if (browser) {
      const headers = new Headers(request.headers);
      headers.delete('content-length');
      headers.set('content-type', 'application/json');
      const checked = await accessHandler()(
        new Request(request.url, { method: 'POST', headers, body: '{}' }),
        'check-origin'
      );
      if (!checked.ok) {
        response = checked;
      } else {
        response = await operation();
      }
    } else {
      response = await operation();
    }
  } catch (error) {
    if (isRequestAbortError(request, error)) {
      response = new Response(null, { status: 499 });
    } else if (error instanceof ProviderActivationPendingError) {
      response = errorResponse(error.message, 409);
    } else if (isAccessError(error)) {
      response = errorResponse(error.code, accessErrorStatus(error));
    } else if (error instanceof SyntaxError) {
      response = errorResponse('Invalid JSON request', 400);
    } else {
      logAccessFailure('access-operation', error);
      response = errorResponse(
        'Access is unavailable. Check the instance configuration and access setup.',
        503
      );
    }
  }
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export function accessHandler(
  services: Pick<AccessHttpOptions, 'access' | 'devices' | 'profiles'> = {
    access: sharedAccess,
    devices: sharedDevices,
    profiles: sharedProfiles,
  }
) {
  // Validate the complete application URL before deriving the WebAuthn origin.
  const appUrl = new URL(getAppBaseUrl());
  const aliases: unknown = process.env.SIDEDOOR_PASSWORD_ORIGINS
    ? JSON.parse(process.env.SIDEDOOR_PASSWORD_ORIGINS)
    : [];
  if (!Array.isArray(aliases) || !aliases.every((value) => typeof value === 'string'))
    throw new Error('SIDEDOOR_PASSWORD_ORIGINS must be a JSON array of explicit origins');
  return createAccessHandler({
    ...services,
    origin: appUrl.origin,
    passwordOrigins: aliases,
    trustedProxy: appUrl.protocol === 'https:',
    useHostHeader: true,
    name: 'Sotto',
    cookieName: SHARED_SESSION_COOKIE,
  });
}
