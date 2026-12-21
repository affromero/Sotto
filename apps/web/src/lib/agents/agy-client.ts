import { LocalCliExecutor, type CliExecRequest } from 'thesidedoor-core/runtime/cli-bridge';
import { ProcessExecutionError } from 'thesidedoor-core/runtime/process';
import { interruptibleStream } from 'thesidedoor-core/runtime/stream';
import { GenerationUsageError } from 'thesidedoor-core/ai/usage';
import type { TokenUsage } from 'thesidedoor-core/ai';
import { formatAgentModelId, parseAgentModelId } from '../agent-models/id';
import {
  AgentSubscriptionLimitError,
  reportsAgentSubscriptionLimit,
} from '../providers/agents/subscription-limit';
import type { ImageContentPart } from '../providers/ai';
import {
  CliBridgeError,
  getCliBridgeClient,
  isCliBridgeCleanupError,
  normalizeBridgeUsage,
} from './cli-bridge';

interface AgyResponse extends TokenUsage {
  content: string;
  model: string;
}

export interface AgyOptions {
  jsonSchema?: CliExecRequest['jsonSchema'];
  images?: ImageContentPart[];
  isolated?: import('./isolated/isolated-agent').IsolatedClaudeExecution;
  signal?: AbortSignal;
  onUsage?: (usage: TokenUsage & { model: string }) => void;
  model?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  useWebSearch?: boolean;
}

const localAgyExecutor = new LocalCliExecutor();

function resolveSelection(opts?: AgyOptions): { model: string } {
  const explicit =
    opts?.model && opts.model !== 'agy' ? parseAgentModelId(opts.model, 'agy') : null;
  const envParsed = parseAgentModelId(process.env.AGY_MODEL, 'agy');
  return { model: explicit?.model ?? envParsed?.model ?? '' };
}

function modelIdentity(model: string): string {
  return formatAgentModelId('agy', model || null);
}

function classifyAgyFailure(message: string, cause?: unknown): Error {
  if (/rate.?limit|usage.?limit|too many requests|quota|429/i.test(message)) {
    const wrapped =
      'The Antigravity AI provider has hit its usage limit. Switch to another AI model in Settings, or try again later.';
    return reportsAgentSubscriptionLimit(message)
      ? new AgentSubscriptionLimitError(wrapped, { cause })
      : new Error(wrapped, { cause });
  }
  if (/unauthorized|authentication|not logged in|401|login/i.test(message)) {
    return new Error(
      'The Antigravity AI provider is not authenticated. Sign in with `agy login` on the host or switch models in Settings.',
      { cause }
    );
  }
  return new Error(`agy: ${message}`, { cause });
}

export function isAgyCleanupError(error: unknown): boolean {
  return (
    isCliBridgeCleanupError(error) ||
    (error instanceof ProcessExecutionError && error.code === 'cleanup_failed')
  );
}

export async function executeAgy(
  systemPrompt: string,
  prompt: string,
  opts?: AgyOptions
): Promise<AgyResponse> {
  opts?.signal?.throwIfAborted();
  const selection = resolveSelection(opts);
  let content = '';
  let usage: TokenUsage = { inputTokens: null, outputTokens: null };
  try {
    for await (const text of runAgy(
      systemPrompt,
      prompt,
      {
        ...opts,
        onUsage(value) {
          usage = { ...value };
          opts?.onUsage?.({ ...value });
        },
      },
      selection.model
    )) {
      content += text;
    }
    opts?.signal?.throwIfAborted();
    if (!content.trim()) throw new Error('agy: no output produced (empty response)');
    return { ...usage, content: content.trim(), model: modelIdentity(selection.model) };
  } catch (error) {
    if (error instanceof GenerationUsageError) throw error;
    throw new GenerationUsageError(
      error instanceof Error ? error.message : 'Antigravity execution failed',
      usage,
      { cause: error }
    );
  }
}

export function streamAgy(
  systemPrompt: string,
  prompt: string,
  opts?: AgyOptions
): AsyncGenerator<string> {
  const selection = resolveSelection(opts);
  return interruptibleStream(
    (signal) => runAgy(systemPrompt, prompt, { ...opts, signal }, selection.model),
    {
      signal: opts?.signal,
      isCleanupError: isAgyCleanupError,
    }
  );
}

async function* runAgy(
  systemPrompt: string,
  prompt: string,
  opts: AgyOptions,
  model: string
): AsyncGenerator<string> {
  opts.signal?.throwIfAborted();
  if (opts.isolated) {
    throw new Error('Isolated execution is not supported for Antigravity CLI.');
  }
  if (opts.images?.length) {
    throw new Error('Antigravity CLI does not support image attachments in headless mode.');
  }

  const request: CliExecRequest = {
    provider: 'agy',
    ...(opts.jsonSchema ? { jsonSchema: opts.jsonSchema } : {}),
    systemPrompt,
    prompt,
    ...(model ? { model } : {}),
    streaming: true,
    useWebSearch: Boolean(opts.useWebSearch),
    timeoutMs: opts.timeoutMs ?? 600_000,
    ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {}),
  };

  const bridge = getCliBridgeClient();
  const stream = bridge
    ? bridge.streamExec(request, opts.signal)
    : localAgyExecutor.exec(request, opts.signal);

  let usage: TokenUsage | undefined;
  let produced = false;
  try {
    for await (const event of stream) {
      if (event.type === 'text') {
        produced = true;
        yield event.text;
      } else if (event.type === 'usage') {
        usage = normalizeBridgeUsage(event.usage);
        opts.onUsage?.({ ...usage, model: modelIdentity(model) });
      } else if (event.type === 'done') {
        if (event.usage) {
          usage = normalizeBridgeUsage(event.usage);
          opts.onUsage?.({ ...usage, model: modelIdentity(model) });
        }
        if (!event.ok) {
          if (event.code === 'cleanup_failed') {
            throw new CliBridgeError('cleanup_failed', event.error ?? 'Antigravity cleanup failed');
          }
          if (event.code === 'start_failed') {
            throw new Error("agy: failed to spawn. Is the 'agy' CLI installed?");
          }
          throw classifyAgyFailure(event.error ?? 'Antigravity execution failed');
        }
      }
    }
    if (!produced) throw new Error('agy: no output produced (empty response)');
  } catch (error) {
    let reported: unknown = error;
    if (error instanceof CliBridgeError) {
      if (error.code === 'start_failed') {
        reported = new Error("agy: failed to spawn. Is the 'agy' CLI installed?", {
          cause: error,
        });
      } else if (error.code === 'exit_failed' || error.code === 'protocol_error') {
        reported = classifyAgyFailure(error.message, error);
      }
    }
    if (usage && !(reported instanceof GenerationUsageError)) {
      throw new GenerationUsageError(
        reported instanceof Error ? reported.message : 'Antigravity execution failed',
        usage,
        { cause: reported }
      );
    }
    throw reported;
  }
}
