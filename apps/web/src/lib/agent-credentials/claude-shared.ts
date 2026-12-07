import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { logger } from '../logger';
import { supersedesCredentials } from './index';

/**
 * The shared credentials file that seeds every per-invocation config dir and
 * receives refreshed tokens back. It lives under CLAUDE_HOME when that points
 * at a persistent volume, otherwise in writable /tmp. Cached for the container
 * lifetime.
 */
let _sharedCredentialsPath: string | null | undefined = undefined;

/**
 * The CLI rotates its refresh token on every OAuth refresh and retires the
 * previous one, so CLAUDE_CODE_CREDENTIALS_JSON is a bootstrap seed, never the
 * running state: overwriting a rotated file with the frozen secret leaves the
 * app holding a token the server has already invalidated. Seed only when the
 * secret is newer than what is on disk, which covers both an empty volume and
 * an operator pasting fresh credentials after the stored ones died.
 */
function seedSharedCredentials(credsPath: string, credsJson: string): void {
  if (!supersedesCredentials('claude-code', credsPath, credsJson)) {
    logger.info('claude-code: keeping the rotated credentials over the configured seed');
    return;
  }
  mkdirSync(/* turbopackIgnore: true */ dirname(credsPath), { recursive: true });
  // 0660, not 0600: this volume is shared with the other apps on the host that
  // drive the same login, and they run as a different uid. The directory is
  // setgid to the group they have in common, so the group bit is what makes one
  // lineage possible at all. Still unreadable to anyone outside that group.
  writeFileSync(/* turbopackIgnore: true */ credsPath, credsJson, { mode: 0o660 });
  logger.info('claude-code: seeded credentials from CLAUDE_CODE_CREDENTIALS_JSON');
}

export function resetClaudeRuntimeForTests(): void {
  _sharedCredentialsPath = undefined;
}

export function getClaudeSharedCredentialsPath(): string | null {
  if (_sharedCredentialsPath !== undefined) return _sharedCredentialsPath;

  // CLAUDE_HOME is the durable location (a mounted volume); /tmp only holds the
  // seed for the container's lifetime and loses every refresh on restart.
  const claudeHome = process.env.CLAUDE_HOME;
  const credsJson = process.env.CLAUDE_CODE_CREDENTIALS_JSON;
  if (!claudeHome && !credsJson) {
    _sharedCredentialsPath = null;
    return null;
  }

  const credentialsDirectory =
    claudeHome || mkdtempSync(/* turbopackIgnore: true */ join(tmpdir(), 'sotto-claude-runtime-'));
  const credsPath = join(/* turbopackIgnore: true */ credentialsDirectory, '.credentials.json');
  if (credsJson) {
    try {
      seedSharedCredentials(credsPath, credsJson);
    } catch (err) {
      logger.warn('claude-code: failed to seed the shared credentials file', {
        path: credsPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  _sharedCredentialsPath = credsPath;
  return credsPath;
}
