import { interruptibleStream } from 'thesidedoor-core/runtime/stream';
import type {
  AIOptions,
  AIProvider,
  AIResponse,
  ChatMessage,
  ImageContentPart,
  TextContentPart,
} from '../ai';
import {
  appendJsonSchemaInstructions,
  serializeMessages,
  unwrapJsonResponse,
} from '../../agent-messages';

function textOf(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content;
  return content
    .filter((part): part is TextContentPart => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
}

function imagesOf(messages: ChatMessage[]): ImageContentPart[] {
  return messages.flatMap((message) =>
    typeof message.content === 'string'
      ? []
      : message.content.filter((part): part is ImageContentPart => part.type === 'image_url')
  );
}

/**
 * Antigravity CLI provider (agy). Runs on the host directly or via Sidedoor's host CLI bridge.
 * Selected by prefixing the model with "agy:", e.g. "agy:gemini-4-neon-medium".
 */
export class AgyProvider implements AIProvider {
  async generateResponse(
    system: string,
    messages: ChatMessage[],
    opts?: AIOptions
  ): Promise<AIResponse> {
    const textMessages = messages.map((message) => ({
      role: message.role,
      content: textOf(message.content),
    }));
    const images = imagesOf(messages);
    const { executeAgy } = await import('../../agents/agy-client');
    const effectiveSystem = appendJsonSchemaInstructions(system, opts?.jsonSchema);
    const result = await executeAgy(effectiveSystem, serializeMessages(textMessages), {
      jsonSchema: opts?.jsonSchema,
      signal: opts?.signal,
      onUsage: opts?.onUsage,
      model: opts?.model,
      useWebSearch: opts?.useWebSearch,
      ...(opts?.maxOutputBytes === undefined ? {} : { maxOutputBytes: opts.maxOutputBytes }),
      ...(images.length ? { images } : {}),
      ...(opts?.isolated ? { isolated: opts.isolated } : {}),
    });
    return opts?.jsonSchema ? { ...result, content: unwrapJsonResponse(result.content) } : result;
  }

  streamResponse(
    system: string,
    messages: ChatMessage[],
    opts?: AIOptions
  ): AsyncGenerator<string> {
    let cleanupError: (error: unknown) => boolean = () => false;
    return interruptibleStream(
      async function* (signal) {
        const textMessages = messages.map((message) => ({
          role: message.role,
          content: textOf(message.content),
        }));
        const images = imagesOf(messages);
        const { streamAgy, isAgyCleanupError } = await import('../../agents/agy-client');
        cleanupError = isAgyCleanupError;
        yield* streamAgy(
          appendJsonSchemaInstructions(system, opts?.jsonSchema),
          serializeMessages(textMessages),
          {
            jsonSchema: opts?.jsonSchema,
            signal,
            onUsage: opts?.onUsage,
            model: opts?.model,
            useWebSearch: opts?.useWebSearch,
            ...(opts?.maxOutputBytes === undefined ? {} : { maxOutputBytes: opts.maxOutputBytes }),
            ...(images.length ? { images } : {}),
            ...(opts?.isolated ? { isolated: opts.isolated } : {}),
          }
        );
      },
      { signal: opts?.signal, isCleanupError: (error) => cleanupError(error) }
    );
  }
}
