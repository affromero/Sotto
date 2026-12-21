import { ProcessRunner, ProcessExecutionError } from 'thesidedoor-core/runtime/process';
import { interruptibleStream } from 'thesidedoor-core/runtime/stream';
import {
  ClaudeOutputDecoder,
  CliProtocolError,
  type CliOutputEvent,
} from 'thesidedoor-core/runtime/cli';
import { GenerationUsageError } from 'thesidedoor-core/ai/usage';
import {
  AgentSubscriptionLimitError,
  reportsAgentSubscriptionLimit,
} from './providers/agents/subscription-limit';
import type { TokenUsage } from 'thesidedoor-core/ai';
import { copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { getClaudeSshHost } from './agent-availability';
import { buildAgentInvocation, minimalAgentEnvironment } from './agent-invocation';
import { parseAgentModelId, type AgentEffortLevel } from './agent-models/id';
import { logger } from './logger';
import { getAiProviderMeta } from './providers/ai-registry';
import {
  installCurrentProviderCredentialSnapshot,
  supersedesCredentials,
} from './agent-credentials';
import { getClaudeSharedCredentialsPath } from './agent-credentials/claude-shared';
export { resetClaudeRuntimeForTests } from './agent-credentials/claude-shared';
import type { AIOptions, ImageContentPart } from './providers/ai';
import { appendJsonSchemaInstructions } from './agent-messages';
import {
  streamIsolatedClaude,
  IsolatedCleanupError,
  CredentialBrokerCleanupError,
  type IsolatedClaudeExecution,
} from './agents/isolated/isolated-agent';
import {
  CliBridgeError,
  getCliBridgeClient,
  isCliBridgeCleanupError,
  normalizeBridgeUsage,
  toBridgeAttachments,
  toBridgeEffort,
} from './agents/cli-bridge';

const CLAUDE_CODE_DEFAULT_MODEL = getAiProviderMeta('claude-code').defaultModel;

export { buildAgentInvocation, shellQuote } from './agent-invocation';
export { serializeMessages } from './agent-messages';

interface InvocationConfig {
  env: NodeJS.ProcessEnv;
  /** Persist refreshed credentials and remove the per-invocation config dir. */
  release: () => void;
}

/**
 * Every claude invocation gets its OWN CLAUDE_CONFIG_DIR: the CLI rewrites its
 * config (.claude.json) on startup, and concurrent processes sharing one config
 * dir corrupt each other's writes ("configuration file not found ... a backup
 * exists", empty-stderr exit 1). The dir is seeded from the shared credentials
 * file; on release, a token the CLI refreshed is copied back (atomic rename,
 * last-writer-wins) so OAuth refresh survives across invocations, then the dir
 * is deleted.
 */
function createInvocationConfig(): InvocationConfig {
  installCurrentProviderCredentialSnapshot('claude-code');
  const env = minimalAgentEnvironment(CLAUDE_ENV_KEYS);
  delete env.CLAUDECODE;

  const shared = getClaudeSharedCredentialsPath();
  if (!shared) return { env, release: () => {} };

  let dir: string;
  let seeded: string | null = null;
  try {
    dir = mkdtempSync(join(/* turbopackIgnore: true */ tmpdir(), 'claude-cfg-'));
    try {
      copyFileSync(/* turbopackIgnore: true */ shared, join(dir, '.credentials.json'));
      seeded = readFileSync(/* turbopackIgnore: true */ join(dir, '.credentials.json'), 'utf8');
    } catch {
      // No shared credentials file yet (e.g. an empty CLAUDE_HOME volume).
    }
  } catch (err) {
    logger.warn('claude-code: failed to create per-invocation config dir', {
      error: err instanceof Error ? err.message : String(err),
    });
    return { env, release: () => {} };
  }

  if (!seeded) {
    // An isolated config dir with no credentials in it authenticates as nobody
    // ("Not logged in · Please run /login"). Leave the ambient config alone and
    // let the CLI use whatever login the host already has.
    rmSync(/* turbopackIgnore: true */ dir, { recursive: true, force: true });
    return { env, release: () => {} };
  }

  env.CLAUDE_CONFIG_DIR = dir;
  // OAuth subscription credentials exist — do not let a platform Anthropic API
  // key leak into the CLI, or billing silently routes to API credits and an
  // expired OAuth session surfaces as "Credit balance is too low".
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;

  const release = () => {
    const failures: unknown[] = [];
    let temporaryCredentials: string | undefined;
    let temporaryDirectory: string | undefined;
    try {
      const current = readFileSync(
        /* turbopackIgnore: true */ join(dir, '.credentials.json'),
        'utf8'
      );
      if (current !== seeded && supersedesCredentials('claude-code', shared, current)) {
        temporaryDirectory = mkdtempSync(
          join(/* turbopackIgnore: true */ dirname(shared), '.claude-refresh-')
        );
        temporaryCredentials = join(temporaryDirectory, '.credentials.json');
        writeFileSync(/* turbopackIgnore: true */ temporaryCredentials, current, { mode: 0o660 });
        renameSync(/* turbopackIgnore: true */ temporaryCredentials, shared);
        temporaryCredentials = undefined;
        logger.info('claude-code: persisted refreshed OAuth credentials');
      }
    } catch (error) {
      failures.push(error);
    }
    if (temporaryCredentials) {
      try {
        rmSync(/* turbopackIgnore: true */ temporaryCredentials, { force: true });
      } catch (error) {
        failures.push(error);
      }
    }
    if (temporaryDirectory) {
      try {
        rmSync(/* turbopackIgnore: true */ temporaryDirectory, { recursive: true, force: true });
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      rmSync(/* turbopackIgnore: true */ dir, { recursive: true, force: true });
    } catch (error) {
      failures.push(error);
    }
    if (failures.length)
      throw new AggregateError(failures, 'Claude credentials could not be persisted or cleaned up');
  };

  return { env, release };
}

interface ClaudeCodeResponse extends TokenUsage {
  content: string;
}

interface ClaudeCodeOptions {
  jsonSchema?: AIOptions['jsonSchema'];
  isolated?: IsolatedClaudeExecution;
  signal?: AbortSignal;
  onUsage?: (usage: TokenUsage) => void;
  model?: string;
  timeoutMs?: number;
  useWebSearch?: boolean;
  effort?: AgentEffortLevel;
  images?: ImageContentPart[];
}

const CLAUDE_ENV_KEYS = [
  'CLAUDE_HOME',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
];

function buildArgs(
  model: string,
  systemPrompt: string,
  streaming: boolean,
  opts?: ClaudeCodeOptions
): string[] {
  const tools = opts?.useWebSearch ? 'WebSearch,WebFetch' : '';
  const images = Boolean(opts?.images?.length);
  const streamOutput = streaming || images;
  const args = [
    '-p',
    '--safe-mode',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--tools',
    tools,
    '--permission-mode',
    'dontAsk',
    '--model',
    model,
    '--output-format',
    streamOutput ? 'stream-json' : 'json',
  ];
  if (opts?.effort) args.push('--effort', opts.effort);
  if (systemPrompt) args.push('--system-prompt', systemPrompt);
  if (opts?.jsonSchema) args.push('--json-schema', JSON.stringify(opts.jsonSchema.schema));
  if (opts?.useWebSearch) {
    args.push('--allowedTools', 'WebSearch,WebFetch');
  }
  if (streamOutput) args.push('--verbose');
  if (streaming) args.push('--include-partial-messages');
  if (images) args.push('--input-format', 'stream-json');
  return args;
}

function claudeStdin(prompt: string, images: ImageContentPart[] = []): string {
  if (images.length === 0) return prompt;
  const content = images.map((image) => {
    const match = image.url.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      throw new Error('Claude Code images must be base64 data URLs (PNG, JPEG, GIF, or WebP).');
    }
    return {
      type: 'image',
      source: { type: 'base64', media_type: match[1], data: match[2] },
    };
  });
  const message = {
    type: 'user',
    message: { role: 'user', content: [...content, { type: 'text', text: prompt }] },
  };
  return `${JSON.stringify(message)}\n`;
}

function resolveSelection(opts?: ClaudeCodeOptions): { model: string; effort?: AgentEffortLevel } {
  const selected = opts?.model || process.env.CLAUDE_CODE_MODEL || CLAUDE_CODE_DEFAULT_MODEL;
  const parsed = parseAgentModelId(selected, 'claude-code');
  const model = parsed?.model || CLAUDE_CODE_DEFAULT_MODEL;
  const effort =
    opts?.effort ??
    parsed?.effort ??
    parseAgentModelId(`claude-code:${model}#effort=${process.env.CLAUDE_CODE_EFFORT ?? ''}`)
      ?.effort ??
    undefined;
  return effort ? { model, effort } : { model };
}

/**
 * Spawn `claude -p` and return the full response.
 * Prompt is piped via stdin to avoid OS argument length limits.
 */
export async function executeClaudeCode(
  systemPrompt: string,
  prompt: string,
  opts?: ClaudeCodeOptions
): Promise<ClaudeCodeResponse> {
  let content = '';
  let usage: TokenUsage = { inputTokens: null, outputTokens: null };
  // Text requests can read a single result record. The CLI can reindex blocks
  // across assistant records, and image input requires stream JSON.
  for await (const text of runClaudeCode(systemPrompt, prompt, false, {
    ...opts,
    onUsage(value) {
      usage = { ...value };
      opts?.onUsage?.({ ...value });
    },
  }))
    content += text;
  return { content: opts?.images?.length ? content : content.trim(), ...usage };
}

/** The shared iterator aborts a pending read before waiting for owned cleanup. */
export function streamClaudeCode(
  systemPrompt: string,
  prompt: string,
  opts?: ClaudeCodeOptions
): AsyncGenerator<string> {
  return runClaudeCode(systemPrompt, prompt, true, opts);
}

function runClaudeCode(
  systemPrompt: string,
  prompt: string,
  streaming: boolean,
  opts: ClaudeCodeOptions = {}
) {
  return interruptibleStream(
    (signal) => streamClaudeRaw(systemPrompt, prompt, streaming, { ...opts, signal }),
    {
      signal: opts?.signal,
      isCleanupError: isClaudeCleanupError,
    }
  );
}

class ClaudeCleanupError extends Error {}

export function isClaudeCleanupError(error: unknown): boolean {
  return (
    error instanceof ClaudeCleanupError ||
    error instanceof IsolatedCleanupError ||
    error instanceof CredentialBrokerCleanupError ||
    isCliBridgeCleanupError(error) ||
    (error instanceof ProcessExecutionError && error.code === 'cleanup_failed')
  );
}

function releaseInvocation(
  invocation: InvocationConfig,
  primary?: { error: unknown },
  usage?: TokenUsage
) {
  try {
    invocation.release();
  } catch (error) {
    const cleanup = new ClaudeCleanupError('claude-code: credential cleanup failed', {
      cause: error,
    });
    const failure = primary
      ? new AggregateError([primary.error, cleanup], 'Claude execution and cleanup failed', {
          cause: error,
        })
      : cleanup;
    if (usage) throw new GenerationUsageError(failure.message, usage, { cause: failure });
    throw failure;
  }
}

async function* streamClaudeRaw(
  systemPrompt: string,
  prompt: string,
  streaming: boolean,
  opts: ClaudeCodeOptions
): AsyncGenerator<string> {
  opts.signal?.throwIfAborted();
  const sshHost = getClaudeSshHost();
  const bridge = sshHost ? null : getCliBridgeClient();
  if (opts.isolated && (opts.useWebSearch || opts.images?.length || sshHost)) {
    throw new Error(
      'Isolated Claude supports local API-key text generation without search or images'
    );
  }
  if (opts.isolated && bridge) {
    throw new Error('Isolated Claude cannot be combined with the host CLI bridge.');
  }
  const selection = resolveSelection(opts);
  if (bridge) {
    const attachments = toBridgeAttachments(opts.images);
    const effort = toBridgeEffort(selection.effort);
    let usage: TokenUsage | undefined;
    let produced = false;
    try {
      for await (const event of bridge.streamExec(
        {
          provider: 'claude-code',
          // The host bridge does not pass Claude's native schema flag.
          systemPrompt: appendJsonSchemaInstructions(systemPrompt, opts.jsonSchema),
          prompt,
          model: selection.model,
          ...(effort ? { effort } : {}),
          streaming: streaming || attachments.length > 0,
          useWebSearch: Boolean(opts.useWebSearch),
          ...(attachments.length ? { attachments } : {}),
          timeoutMs: opts.timeoutMs || 600000,
        },
        opts.signal
      )) {
        if (event.type === 'text') {
          produced = true;
          yield event.text;
        } else if (event.type === 'usage') {
          usage = normalizeBridgeUsage(event.usage);
          opts.onUsage?.({ ...usage });
        } else if (event.type === 'done') {
          if (event.usage) {
            usage = normalizeBridgeUsage(event.usage);
            opts.onUsage?.({ ...usage });
          }
          if (!event.ok) {
            const detail = event.error ?? '(no output)';
            if (event.code === 'cleanup_failed') {
              throw new ClaudeCleanupError(detail);
            }
            if (event.code === 'start_failed') {
              throw new Error("claude-code: failed to spawn. Is the 'claude' CLI installed?");
            }
            if (reportsAgentSubscriptionLimit(detail)) {
              throw new AgentSubscriptionLimitError(
                'Claude Code has reached its subscription limit.',
                { cause: new Error(detail) }
              );
            }
            throw new Error(`claude-code: ${detail}`);
          }
          if (!produced && event.finalText) {
            produced = true;
            yield event.finalText;
          }
        }
      }
      if (!produced) throw new Error('claude-code: no output produced (empty response).');
      return;
    } catch (error) {
      let reported: unknown = error;
      if (error instanceof CliBridgeError) {
        if (error.code === 'start_failed') {
          reported = new Error("claude-code: failed to spawn. Is the 'claude' CLI installed?", {
            cause: error,
          });
        } else if (reportsAgentSubscriptionLimit(error.message)) {
          reported = new AgentSubscriptionLimitError(
            'Claude Code has reached its subscription limit.',
            { cause: error }
          );
        }
      }
      if (usage && !(reported instanceof GenerationUsageError)) {
        throw new GenerationUsageError(
          reported instanceof Error ? reported.message : 'Claude execution failed',
          usage,
          { cause: reported }
        );
      }
      throw reported;
    }
  }
  const args = buildArgs(selection.model, systemPrompt, streaming, {
    ...opts,
    effort: selection.effort,
  });
  const stdin = claudeStdin(prompt, opts.images);
  const { command, args: spawnArgs } = buildAgentInvocation('claude', args, sshHost, {
    remoteEnvKeys: CLAUDE_ENV_KEYS,
  });
  const invocation = opts.isolated ? null : createInvocationConfig();
  const decoder = new ClaudeOutputDecoder({ maximumLineChars: Number.MAX_SAFE_INTEGER });
  let usage: TokenUsage | undefined;
  let stderr = '';
  let stdout = '';
  let failure = '';
  let terminalFailure = false;
  let produced = false;
  let finished = false;
  let primary: { error: unknown } | undefined;
  function* observe(events: Iterable<CliOutputEvent>): Generator<string> {
    for (const event of events) {
      if (event.type === 'usage') {
        usage = { ...event.usage };
        opts.onUsage?.({ ...usage });
      }
      if (event.type === 'failure') {
        terminalFailure = true;
        failure = event.message;
      }
      if (event.type === 'text') {
        produced = true;
        yield event.text;
      }
    }
  }
  const diagnostic = () =>
    failure ||
    stderr.trim() ||
    stdout
      .split('\n')
      .filter((line) =>
        /^(?:error:\s*)?(?:not logged in|oauth|failed to authenticate|401|unauthorized|usage limit)/i.test(
          line.trim()
        )
      )
      .join('\n') ||
    '(no output)';
  try {
    const stream = opts.isolated
      ? streamIsolatedClaude({
          execution: opts.isolated,
          model: selection.model,
          args,
          prompt: stdin,
          signal: opts.signal,
          timeoutMs: opts.timeoutMs || 600000,
        })
      : new ProcessRunner().stream({
          command,
          args: spawnArgs,
          environment: invocation!.env,
          input: stdin,
          signal: opts.signal,
          timeoutMs: opts.timeoutMs || 600000,
          maxOutputBytes: Number.MAX_SAFE_INTEGER,
        });
    for await (const chunk of stream) {
      if (chunk.channel === 'stderr') {
        stderr = (stderr + chunk.text).slice(-4000);
        continue;
      }
      stdout = (stdout + chunk.text).slice(0, 4000);
      yield* observe(decoder.push(chunk.text));
    }
    finished = true;
    // Supported older CLI versions may finish after assistant messages.
    yield* observe(decoder.finish(false));
    if (terminalFailure) {
      const detail = diagnostic();
      if (reportsAgentSubscriptionLimit(failure || detail))
        throw new AgentSubscriptionLimitError('Claude Code has reached its subscription limit.', {
          cause: new Error(detail),
        });
      throw new Error(`claude-code: ${detail}`);
    }
    if (!produced)
      throw new Error(`claude-code: no output produced (empty response). ${diagnostic()}`);
  } catch (error) {
    if (!finished) {
      try {
        for (const event of decoder.finish(false)) {
          if (event.type === 'failure') {
            terminalFailure = true;
            failure = event.message;
          }
          if (event.type === 'usage') {
            usage = { ...event.usage };
            opts.onUsage?.({ ...usage });
          }
        }
      } catch {
        /* Preserve the execution failure. */
      }
    }
    let reported = error;
    if (error instanceof CliProtocolError && diagnostic() !== '(no output)')
      reported = new Error(`claude-code: ${diagnostic()}`, { cause: error });
    if (error instanceof ProcessExecutionError && error.code === 'exit_failed')
      reported = new Error(`claude-code: exited with code ${error.exitCode}: ${diagnostic()}`, {
        cause: error,
      });
    if (error instanceof ProcessExecutionError && error.code === 'start_failed')
      reported = new Error("claude-code: failed to spawn. Is the 'claude' CLI installed?", {
        cause: error,
      });
    if (
      (error instanceof CliProtocolError ||
        (error instanceof ProcessExecutionError && error.code === 'exit_failed')) &&
      reportsAgentSubscriptionLimit(failure || diagnostic())
    ) {
      reported = new AgentSubscriptionLimitError(
        'Claude Code has reached its subscription limit.',
        {
          cause: error,
        }
      );
    }
    if (usage)
      reported = new GenerationUsageError(
        reported instanceof Error ? reported.message : 'Claude execution failed',
        usage,
        { cause: reported }
      );
    primary = { error: reported };
    throw reported;
  } finally {
    if (invocation) releaseInvocation(invocation, primary, usage);
  }
}
