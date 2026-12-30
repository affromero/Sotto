import { errorResponse } from '@/lib/api-response';
import { ProviderCreditsExhaustedError, speechCreditsMessage } from '../shared/speech-availability';
import { SpeechRetryError } from './retry-window';

/** Only expose classified provider failures, never the upstream rejection body. */
export function speechAvailabilityResponse(error: unknown) {
  if (error instanceof ProviderCreditsExhaustedError)
    return errorResponse(speechCreditsMessage(error), 402, { code: error.code });
  if (error instanceof SpeechRetryError)
    return errorResponse(
      error.message,
      429,
      { code: error.code, retryAfter: error.retryAfter },
      { 'Retry-After': String(error.retryAfter) }
    );
  return null;
}
