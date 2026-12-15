import { spawn } from 'child_process';
import { buildAgentInvocation, minimalAgentEnvironment } from './agent-invocation';
import { installCurrentProviderCredentialSnapshot } from './agent-credentials';
import { cliBridgeCacheKey, getCliBridgeClient } from './agents/cli-bridge';

export type AgentReadiness = 'ready' | 'not_installed' | 'not_authenticated' | 'unreachable';

export interface AgentStatus {
  readiness: AgentReadiness;
  version: string | null;
  detail: string | null;
}

type AgentProvider = 'claude-code' | 'codex' | 'agy';

const PROBE_TIMEOUT_MS = 10_000;
const CACHE_MS = 60_000;
const CLAUDE_ENV_KEYS = [
  'CLAUDE_HOME',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
];
const CODEX_ENV_KEYS = ['CODEX_HOME', 'CODEX_API_KEY'];
const AGY_ENV_KEYS = ['AGY_HOME', 'ANTIGRAVITY_HOME'];
let statusCache = new Map<string, { at: number; status: AgentStatus }>();
let statusInFlight = new Map<string, Promise<AgentStatus>>();

/** Trimmed CLAUDE_CODE_SSH_HOST, or undefined when the CLI runs locally. */
export function getClaudeSshHost(): string | undefined {
  const host = process.env.CLAUDE_CODE_SSH_HOST?.trim();
  return host || undefined;
}

/** Trimmed CODEX_SSH_HOST, or undefined when the CLI runs locally. */
export function getCodexSshHost(): string | undefined {
  const host = process.env.CODEX_SSH_HOST?.trim();
  return host || undefined;
}

/** Trimmed AGY_SSH_HOST, or undefined when the CLI runs locally. */
export function getAgySshHost(): string | undefined {
  const host = process.env.AGY_SSH_HOST?.trim();
  return host || undefined;
}

function providerConfig(provider: AgentProvider): {
  cli: string;
  sshHost?: string;
  authArgs: string[];
  envKeys: string[];
} {
  if (provider === 'claude-code') {
    return {
      cli: 'claude',
      sshHost: getClaudeSshHost(),
      authArgs: ['auth', 'status'],
      envKeys: CLAUDE_ENV_KEYS,
    };
  }
  if (provider === 'codex') {
    return {
      cli: 'codex',
      sshHost: getCodexSshHost(),
      authArgs: ['login', 'status'],
      envKeys: CODEX_ENV_KEYS,
    };
  }
  return {
    cli: 'agy',
    sshHost: getAgySshHost(),
    authArgs: ['login', '--status'],
    envKeys: AGY_ENV_KEYS,
  };
}

function probe(
  provider: AgentProvider,
  args: string[],
  capturedSshHost?: string | null
): Promise<{ ok: boolean; output: string; error: string }> {
  const config = providerConfig(provider);
  if (capturedSshHost !== undefined) config.sshHost = capturedSshHost ?? undefined;
  const invocation = buildAgentInvocation(config.cli, args, config.sshHost, {
    remoteEnvKeys: config.envKeys,
  });
  return new Promise((resolve) => {
    const child = spawn(invocation.command, invocation.args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: minimalAgentEnvironment(config.envKeys),
    });
    let output = '';
    let error = '';
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, output: output.trim(), error: error.trim() });
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(false);
    }, PROBE_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      output = `${output}${chunk.toString()}`.slice(-500);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      error = `${error}${chunk.toString()}`.slice(-500);
    });
    child.on('error', (spawnError) => {
      error = spawnError.message;
      finish(false);
    });
    child.on('close', (code) => finish(code === 0));
  });
}

/** Inspect the exact execution target without using the readiness cache. */
export async function getAgentVersion(
  provider: AgentProvider,
  capturedSshHost: string | null
): Promise<string> {
  if (!capturedSshHost) {
    const bridge = getCliBridgeClient();
    if (bridge) {
      const response = await bridge.status(provider);
      if (!response.version) throw new Error(`${provider} CLI version could not be verified.`);
      return response.version;
    }
  }
  const result = await probe(provider, ['--version'], capturedSshHost);
  if (!result.ok) throw new Error(`${provider} CLI version could not be verified.`);
  return result.output;
}

export function getAgentStatus(provider: AgentProvider): Promise<AgentStatus> {
  const cacheKey = `${provider}:${cliBridgeCacheKey()}`;
  const cached = statusCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.status);
  const existing = statusInFlight.get(cacheKey);
  if (existing) return existing;
  const promise = (async () => {
    const config = providerConfig(provider);
    let status: AgentStatus;
    if (!config.sshHost) {
      try {
        const bridge = getCliBridgeClient();
        if (bridge) {
          const response = await bridge.status(provider);
          status = {
            readiness: response.readiness,
            version: response.version,
            detail: response.detail,
          };
          statusCache.set(cacheKey, { at: Date.now(), status });
          return status;
        }
      } catch (error) {
        status = {
          readiness: 'unreachable',
          version: null,
          detail: error instanceof Error ? error.message : 'Host CLI bridge is unreachable.',
        };
        statusCache.set(cacheKey, { at: Date.now(), status });
        return status;
      }
    }
    if (provider !== 'agy') installCurrentProviderCredentialSnapshot(provider);
    const version = await probe(provider, ['--version']);
    if (!version.ok) {
      status = {
        readiness: config.sshHost ? 'unreachable' : 'not_installed',
        version: null,
        detail: version.error || 'CLI version probe failed.',
      };
    } else {
      const auth = await probe(provider, config.authArgs);
      status = auth.ok
        ? { readiness: 'ready', version: version.output || null, detail: null }
        : {
            readiness: 'not_authenticated',
            version: version.output || null,
            detail: auth.error || auth.output || 'CLI authentication probe failed.',
          };
    }
    statusCache.set(cacheKey, { at: Date.now(), status });
    return status;
  })().finally(() => statusInFlight.delete(cacheKey));
  statusInFlight.set(cacheKey, promise);
  return promise;
}

export function resetAgentStatusCache(): void {
  statusCache = new Map();
  statusInFlight = new Map();
}

export async function isClaudeAvailable(): Promise<boolean> {
  return (await getAgentStatus('claude-code')).readiness === 'ready';
}

export async function isCodexAvailable(): Promise<boolean> {
  return (await getAgentStatus('codex')).readiness === 'ready';
}

export async function isAgyAvailable(): Promise<boolean> {
  return (await getAgentStatus('agy')).readiness === 'ready';
}
