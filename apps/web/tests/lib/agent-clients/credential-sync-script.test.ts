import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let tmpDir: string;
let child: ChildProcess | null;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sotto-auth-sync-'));
  child = null;
});

afterEach(() => {
  child?.kill('SIGTERM');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Credential sync stub did not reach the expected state.');
}

describe('credential sync one-release no-op stub', () => {
  it('marks ready without copying host credentials and exits cleanly on SIGTERM', async () => {
    const sync = path.join(tmpDir, 'sync');
    const claude = path.join(tmpDir, 'claude');
    const codex = path.join(tmpDir, 'codex');
    fs.mkdirSync(claude);
    fs.mkdirSync(codex);
    fs.writeFileSync(path.join(claude, '.credentials.json'), '{"token":"secret"}', { mode: 0o600 });
    fs.writeFileSync(path.join(codex, 'auth.json'), '{"token":"secret"}', { mode: 0o600 });

    child = spawn('sh', [path.join(process.cwd(), '../../scripts/agent/sync-cli-credentials.sh')], {
      env: {
        ...process.env,
        SOTTO_SYNC_ROOT: sync,
        SOTTO_HOST_CLAUDE_DIR: claude,
        SOTTO_HOST_CODEX_DIR: codex,
      },
      stdio: 'ignore',
    });
    const exited = new Promise<number | null>((resolve) => {
      child?.once('exit', (code) => resolve(code));
    });

    await waitFor(() => fs.existsSync(path.join(sync, 'ready')));
    expect(fs.existsSync(path.join(sync, 'claude-credentials.json'))).toBe(false);
    expect(fs.existsSync(path.join(sync, 'codex-auth.json'))).toBe(false);
    expect(fs.existsSync(path.join(sync, 'supports-claude'))).toBe(false);
    expect(fs.existsSync(path.join(sync, 'supports-codex'))).toBe(false);

    child.kill('SIGTERM');
    expect(await exited).toBe(0);
    child = null;
  });

  it.each(['SIGTERM', 'SIGINT'] as const)('reaps the timer on %s', async (signal) => {
    const pidFile = path.join(tmpDir, 'timer.pid');
    // Before exec a timer can ignore TERM. Bound its lifetime if shutdown regresses.
    fs.writeFileSync(
      path.join(tmpDir, 'sleep'),
      '#!/bin/sh\ntrap "" TERM\necho $$ > "$SOTTO_SYNC_ROOT/timer.pid"\nexec /bin/sleep 6\n',
      { mode: 0o700 }
    );
    child = spawn('sh', [path.join(process.cwd(), '../../scripts/agent/sync-cli-credentials.sh')], {
      env: { ...process.env, PATH: `${tmpDir}:${process.env.PATH}`, SOTTO_SYNC_ROOT: tmpDir },
      stdio: 'ignore',
    });

    await waitFor(() => fs.existsSync(pidFile) && fs.statSync(pidFile).size > 0);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(pid).toBeGreaterThan(1);
    expect(process.kill(pid, 0)).toBe(true);
    expect(child.kill(signal)).toBe(true);
    await waitFor(() => child?.exitCode != null || child?.signalCode != null);
    expect(child.exitCode).toBe(0);
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  });

  it('exits immediately after marking ready when SOTTO_CREDENTIAL_SYNC_ONCE=1', async () => {
    const sync = path.join(tmpDir, 'once');
    const proc = spawn(
      'sh',
      [path.join(process.cwd(), '../../scripts/agent/sync-cli-credentials.sh')],
      {
        env: {
          ...process.env,
          SOTTO_SYNC_ROOT: sync,
          SOTTO_CREDENTIAL_SYNC_ONCE: '1',
        },
        stdio: 'ignore',
      }
    );
    const code = await new Promise<number | null>((resolve) => {
      proc.once('exit', (exitCode) => resolve(exitCode));
    });
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(sync, 'ready'))).toBe(true);
  });
});
