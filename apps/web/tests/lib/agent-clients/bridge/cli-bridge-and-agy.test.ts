import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startCliBridgeServer, type CliBridgeServer } from 'thesidedoor-core/runtime/cli-bridge';
import { getAgentStatus, resetAgentStatusCache } from '@/lib/agent-availability';
import { getAgentModelOffering } from '@/lib/agent-models';
import { executeCodex } from '@/lib/codex-client';
import { executeClaudeCode } from '@/lib/claude-code-client';
import { executeAgy } from '@/lib/agents/agy-client';
import { createAIProvider } from '@/lib/providers/ai';

function writeScript(dir: string, name: string, source: string): string {
  const file = join(dir, name);
  writeFileSync(file, `#!${process.execPath}\n${source}\n`, { mode: 0o700 });
  chmodSync(file, 0o700);
  return file;
}

describe('host CLI bridge and Antigravity (agy) integration', () => {
  let root: string;
  let server: CliBridgeServer | null = null;

  beforeEach(async () => {
    resetAgentStatusCache();
    root = mkdtempSync(join(tmpdir(), 'sotto-bridge-test-'));
    const binDir = join(root, 'bin');
    const socketPath = join(root, 'bridge.sock');
    const token = 'sotto-test-bridge-token-value-aaaa';
    const secret = Buffer.from('sotto-test-bridge-secret-value-bbbb', 'utf8');

    const fakeClaude = writeScript(
      root,
      'fake-claude',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('2.1.283 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'learner@example.test', orgId: 'org-test', subscriptionType: 'max' }));
  process.exit(0);
}
const system = args[args.indexOf('--system-prompt') + 1];
const result = system?.startsWith('Grade') ? system : 'claude-via-bridge';
console.log(JSON.stringify({ type: 'result', subtype: 'success', result, usage: { input_tokens: 12, output_tokens: 4, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }));
`
    );

    const fakeCodex = writeScript(
      root,
      'fake-codex',
      `
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex-cli 0.177.4'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in using ChatGPT'); process.exit(0); }
if (args[0] === 'app-server') {
  let buf = '';
  process.stdin.on('data', (chunk) => {
    buf += chunk.toString();
    let idx;
    while ((idx = buf.indexOf('\\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        console.log(JSON.stringify({ id: msg.id, result: { userAgent: 'codex-test' } }));
      } else if (msg.method === 'model/list') {
        console.log(JSON.stringify({ id: msg.id, result: { data: [{ model: 'gpt-6-astra', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }] }], nextCursor: null } }));
      }
    }
  });
  return;
}
const outIdx = args.indexOf('-o');
if (outIdx >= 0 && args[outIdx + 1]) {
  fs.writeFileSync(args[outIdx + 1], 'codex-via-bridge');
}
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'a', type: 'agent_message', text: 'codex-via-bridge' } }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 18, cached_input_tokens: 3, output_tokens: 6 } }));
`
    );

    const fakeAgy = writeScript(
      root,
      'fake-agy',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('agy 1.5.30'); process.exit(0); }
if (args[0] === 'login' && args[1] === '--status') { console.log('Logged in as learner@example.test'); process.exit(0); }
if (args[0] === 'models') { console.log('gemini-4-neon-high\\tGemini 4 Neon (High)\\ngemini-4-neon-medium\\tGemini 4 Neon (Medium)'); process.exit(0); }
if (args[0] === 'conversations' && args[1] === 'clean') { process.exit(0); }
let stdin = '';
process.stdin.on('data', (chunk) => { stdin += chunk.toString(); });
process.stdin.on('end', () => {
  const input = JSON.parse(stdin.trim());
  const reply = args.includes('--json-schema')
    ? require('node:fs').readFileSync(args[args.indexOf('--json-schema') + 1], 'utf8')
    : 'agy-via-bridge:' + (args.includes('--model') ? args[args.indexOf('--model') + 1] : 'default');
  console.log(JSON.stringify({ event: 'init', init: { conversation_id: 'conv-sotto-1', permission_mode: 'request-review' } }));
  console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 0, step_type: 'agent_response', text_delta: reply, state: 'DONE' } }));
  console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: reply, usage: { input_tokens: 9, output_tokens: 5 } }, echoed_event: input.event }));
});
`
    );

    server = await startCliBridgeServer({
      listen: { socketPath },
      token,
      bindingSecret: secret,
      commands: {
        'claude-code': fakeClaude,
        codex: fakeCodex,
        agy: fakeAgy,
      },
      env: { PATH: `${binDir}:${process.env.PATH ?? ''}`, HOME: root },
    });

    vi.stubEnv('SIDEDOOR_CLI_BRIDGE_SOCKET', socketPath);
    vi.stubEnv('SIDEDOOR_CLI_BRIDGE_TOKEN', token);
    vi.stubEnv('SIDEDOOR_CLI_BRIDGE_URL', '');
    vi.stubEnv('CLAUDE_CODE_SSH_HOST', '');
    vi.stubEnv('CODEX_SSH_HOST', '');
    vi.stubEnv('AGY_SSH_HOST', '');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    resetAgentStatusCache();
    if (server) {
      await server.close();
      server = null;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it('reports readiness and live model catalogs for claude-code, codex, and agy over the host bridge', async () => {
    const [claude, codex, agy] = await Promise.all([
      getAgentStatus('claude-code'),
      getAgentStatus('codex'),
      getAgentStatus('agy'),
    ]);
    expect(claude).toMatchObject({ readiness: 'ready', version: '2.1.283 (Claude Code)' });
    expect(codex).toMatchObject({ readiness: 'ready', version: 'codex-cli 0.177.4' });
    expect(agy).toMatchObject({ readiness: 'ready', version: 'agy 1.5.30' });

    const codexModels = await getAgentModelOffering('codex');
    expect(codexModels.source).toBe('live');
    expect(codexModels.models.some((model) => model.id === 'codex:gpt-6-astra#effort=medium')).toBe(
      true
    );

    const agyModels = await getAgentModelOffering('agy');
    expect(agyModels.source).toBe('live');
    expect(agyModels.models.some((model) => model.id === 'agy:gemini-4-neon-high')).toBe(true);
  });

  it('executes claude-code, codex, and agy end-to-end through the Unix socket host bridge', async () => {
    const claude = await executeClaudeCode('You are a tutor.', 'Hola', {
      model: 'claude-code:opus',
    });
    expect(claude.content).toBe('claude-via-bridge');
    expect(claude.inputTokens).toBe(12);
    expect(claude.outputTokens).toBe(4);

    const codex = await executeCodex('You are a tutor.', 'Hola', {
      model: 'codex:gpt-6-astra#effort=medium',
    });
    expect(codex.content).toBe('codex-via-bridge');
    expect(codex.model).toBe('codex:gpt-6-astra#effort=medium');
    expect(codex.inputTokens).toBe(18);

    const agy = await createAIProvider('agy').generateResponse(
      'You are a tutor.',
      [{ role: 'user', content: 'Hola' }],
      { model: 'agy:gemini-4-neon-high' }
    );
    expect(agy.content).toBe('agy-via-bridge:gemini-4-neon-high');
    expect(agy.model).toBe('agy:gemini-4-neon-high');
    expect(agy.inputTokens).toBe(9);
    expect(agy.outputTokens).toBe(5);
  });

  it('keeps Claude bridge prompts intact and includes the schema only on request', async () => {
    const schema = { type: 'object', required: ['finding'] };
    const reply = await executeClaudeCode('Grade', 'Answer', {
      model: 'claude-code:opus',
      jsonSchema: { name: 'grade', schema },
    });
    expect(reply.content).toContain('Grade');
    expect(reply.content).toContain(JSON.stringify(schema));
    const plain = await executeClaudeCode('Grade', 'Answer', { model: 'claude-code:opus' });
    expect(plain.content).toBe('Grade');
  });

  it('delivers the requested JSON schema to the Agy executable through the bridge', async () => {
    const schema = { type: 'object', required: ['finding'] };
    const reply = await executeAgy('Grade', 'Answer', { jsonSchema: { name: 'grade', schema } });
    expect(JSON.parse(reply.content)).toEqual(schema);
  });

  it('fails closed when the bridge is configured with an invalid token or when agy receives images', async () => {
    vi.stubEnv('SIDEDOOR_CLI_BRIDGE_TOKEN', 'wrong-bridge-token-value-zzzz');
    resetAgentStatusCache();
    const status = await getAgentStatus('codex');
    expect(status.readiness).toBe('unreachable');

    vi.stubEnv('SIDEDOOR_CLI_BRIDGE_TOKEN', 'sotto-test-bridge-token-value-aaaa');
    await expect(
      executeAgy('Read', 'Image', {
        images: [{ type: 'image_url', url: 'data:image/png;base64,aW5r' }],
      })
    ).rejects.toThrow('Antigravity CLI does not support image attachments');
  });

  it('accepts Codex CLI versions newer than 0.160.0 for original PDF page input with dynamic version header', async () => {
    vi.stubEnv('SIDEDOOR_CLI_BRIDGE_SOCKET', '');
    vi.stubEnv('SIDEDOOR_CLI_BRIDGE_TOKEN', '');
    vi.stubEnv('SIDEDOOR_CLI_BRIDGE_URL', '');
    resetAgentStatusCache();
    const binDir = join(root, 'direct-codex');
    const codexDir = mkdtempSync(join(tmpdir(), 'sotto-codex-0177-'));
    try {
      writeScript(
        codexDir,
        'codex',
        `
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex-cli 0.177.4'); process.exit(0); }
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'a', type: 'agent_message', text: JSON.stringify({ args }) } }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 4 } }));
`
      );
      vi.stubEnv('PATH', `${codexDir}:${binDir}:${process.env.PATH ?? ''}`);
      const response = await executeCodex('Read', 'PDF', {
        images: [{ type: 'image_url', url: 'data:image/jpeg;base64,aW5r', documentPage: 1 }],
      });
      const delivered = JSON.parse(response.content) as { args: string[] };
      const providerArg = delivered.args.find((arg) => arg.startsWith('model_provider="'));
      const provider = /^model_provider="([^"]+)"$/.exec(providerArg ?? '')?.[1];
      const table = delivered.args.find((arg) => arg.startsWith(`model_providers.${provider}=`));
      expect(table).toContain('http_headers={version="0.177.4"}');
      expect(table).toContain('supports_websockets=false');
    } finally {
      rmSync(codexDir, { recursive: true, force: true });
    }
  });
});
