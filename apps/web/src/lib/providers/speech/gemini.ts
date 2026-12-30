import { z } from 'zod';
import type { ProviderTransport } from 'thesidedoor-core/providers/transport';
import { parseSpeechJson, postInlineSpeech, type SpeechRequest } from './inline';

export const GEMINI_INTERACTIONS = 'https://generativelanguage.googleapis.com/v1beta/interactions';

const interaction = z.object({
  status: z.literal('completed'),
  steps: z.array(
    z.object({
      type: z.string(),
      content: z.array(z.unknown()).optional(),
    })
  ),
});

/** Never persist a learner's interaction or resolve hosted file references. */
export async function geminiSpeechContent(
  transport: ProviderTransport,
  request: SpeechRequest,
  apiKey: string,
  payload: object,
  maxBytes: number
): Promise<unknown[]> {
  const body = await postInlineSpeech(
    transport,
    request,
    GEMINI_INTERACTIONS,
    { 'x-goog-api-key': apiKey },
    { ...payload, store: false },
    maxBytes
  );
  const response = interaction.safeParse(parseSpeechJson(body));
  if (!response.success) throw new Error('Gemini speech interaction did not complete');
  request.onSettled?.();
  const content = response.data.steps.flatMap((step) =>
    step.type === 'model_output' ? (step.content ?? []) : []
  );
  if (!content.length) throw new Error('Gemini returned no speech output');
  return content;
}
