import { interruptibleStream } from 'thesidedoor-core/runtime/stream';
import type {
  AIProvider,
  AIOptions,
  AIResponse,
  ChatMessage,
  ImageContentPart,
  TextContentPart,
} from './ai';
import {
  appendJsonSchemaInstructions,
  serializeMessages,
  unwrapJsonResponse,
} from '../agent-messages';
import { formatAgentModelId, parseAgentModelId } from '../agent-models/id';
import { getAiProviderMeta } from './ai-registry';

/** Extract plain text from ChatMessage content (string or ContentPart[]). */
function textOf(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content;
  return content
    .filter((p) => p.type === 'text')
    .map((p) => (p as TextContentPart).text)
    .join('\n');
}

function imagesOf(messages: ChatMessage[]): ImageContentPart[] {
  return messages.flatMap((message) =>
    typeof message.content === 'string'
      ? []
      : message.content.filter((part): part is ImageContentPart => part.type === 'image_url')
  );
}

function resolveClaudeCodeModel(model?: string): {
  invocationModel: string;
  reportedModel: string;
} {
  const defaultModel = getAiProviderMeta('claude-code').defaultModel;
  const selected = model || process.env.CLAUDE_CODE_MODEL || defaultModel;
  const parsed = parseAgentModelId(selected, 'claude-code');
  const cliModel = parsed?.model || defaultModel;
  const invocationModel = formatAgentModelId('claude-code', cliModel, parsed?.effort);
  return {
    invocationModel,
    reportedModel: invocationModel,
  };
}

/**
 * Claude Code CLI provider — routes AI calls through `claude -p`.
 * Selected by prefixing the model name with "claude-code:", e.g. "claude-code:opus".
 */
export class ClaudeCodeProvider implements AIProvider {
  async generateResponse(
    system: string,
    messages: ChatMessage[],
    opts?: AIOptions
  ): Promise<AIResponse> {
    const { invocationModel, reportedModel } = resolveClaudeCodeModel(opts?.model);
    const textMessages = messages.map((m) => ({ role: m.role, content: textOf(m.content) }));
    const images = imagesOf(messages);
    const { executeClaudeCode } = await import('../claude-code-client');
    const effectiveSystem = appendJsonSchemaInstructions(system, opts?.jsonSchema);
    const result = await executeClaudeCode(effectiveSystem, serializeMessages(textMessages), {
      model: invocationModel,
      signal: opts?.signal,
      onUsage: opts?.onUsage,
      useWebSearch: opts?.useWebSearch,
      isolated: opts?.isolated,
      ...(images.length ? { images } : {}),
    });
    return {
      ...result,
      content: opts?.jsonSchema ? unwrapJsonResponse(result.content) : result.content,
      model: reportedModel,
    };
  }

  streamResponse(
    system: string,
    messages: ChatMessage[],
    opts?: AIOptions
  ): AsyncGenerator<string> {
    let cleanupError: (error: unknown) => boolean = () => false;
    return interruptibleStream(
      async function* (signal) {
        const { invocationModel } = resolveClaudeCodeModel(opts?.model);
        const textMessages = messages.map((m) => ({ role: m.role, content: textOf(m.content) }));
        const images = imagesOf(messages);
        const { streamClaudeCode, isClaudeCleanupError } = await import('../claude-code-client');
        cleanupError = isClaudeCleanupError;
        yield* streamClaudeCode(system, serializeMessages(textMessages), {
          model: invocationModel,
          signal,
          onUsage: opts?.onUsage,
          useWebSearch: opts?.useWebSearch,
          isolated: opts?.isolated,
          ...(images.length ? { images } : {}),
        });
      },
      { signal: opts?.signal, isCleanupError: (error) => cleanupError(error) }
    );
  }
}
