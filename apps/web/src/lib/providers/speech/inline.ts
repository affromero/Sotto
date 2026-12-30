import type { ProviderTransport } from 'thesidedoor-core/providers/transport';
import { readResponseText, ResponseBodyTooLargeError } from 'thesidedoor-core/runtime/stream';

export interface SpeechRequest {
  signal?: AbortSignal;
  onDispatch?: () => void;
  onSettled?: () => void;
}

/** One admitted POST. Success is settled by the decoder after a terminal provider event. */
export async function postInlineSpeech(
  transport: ProviderTransport,
  request: SpeechRequest,
  url: string,
  headers: Record<string, string>,
  payload: object,
  maxBytes: number
): Promise<string> {
  const deadline = AbortSignal.timeout(120_000);
  const signal = request.signal ? AbortSignal.any([request.signal, deadline]) : deadline;
  signal.throwIfAborted();
  const response = await transport.authenticatedFetch(
    url,
    {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    },
    {
      onDispatch: request.onDispatch ?? (() => {}),
      onConsumed: ({ status }) => {
        if (status >= 400 && status < 500) request.onSettled?.();
      },
    }
  );
  if (!response.ok) {
    // Read bounded errors so transport and availability observers can confirm rejections.
    const message = `Speech request failed (HTTP ${response.status})`;
    try {
      await readResponseText(response, { signal, maxBytes: 64 * 1024 });
    } catch (cause) {
      if (cause instanceof ResponseBodyTooLargeError) throw new Error(message, { cause });
      throw cause;
    }
    throw new Error(message);
  }
  const body = await readResponseText(response, { signal, maxBytes });
  signal.throwIfAborted();
  return body;
}

export function parseSpeechJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    // Native JSON errors can include a fragment of a private recording or transcript.
    throw new Error('Malformed speech response');
  }
}

export function decodeSpeechAudio(encoded: string): Buffer {
  const decoded = Buffer.from(encoded, 'base64');
  if (!decoded.length || decoded.toString('base64') !== encoded)
    throw new Error('Invalid base64 speech audio');
  return decoded;
}
