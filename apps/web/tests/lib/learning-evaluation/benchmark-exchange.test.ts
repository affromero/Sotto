// @vitest-environment node
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  collect,
  fixture,
  readPack,
  type Pack,
  type Runner,
} from '../../../scripts/learning-evaluation/benchmark-exchange';

const pack: Pack = {
  edition: '0.1.0',
  dataset: 'a'.repeat(64),
  order: 'b'.repeat(64),
  suite: 'full',
  repeats: 1,
  requests: ['one', 'two', 'three'].map((prompt, i) => ({ key: String(i).repeat(64), prompt })),
};
let dir: string;
let out: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'learning-eval-'));
  out = join(dir, 'run');
  file = join(out, 'responses.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Each save replaces the file. Check the permissions of the exact checkpoint we read.
function readCheckpoint() {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    expect(fstatSync(fd).mode & 0o777).toBe(0o600);
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}

function start(
  overrides: Partial<Runner> = {},
  resume = false,
  limit = 3,
  signal = new AbortController().signal
) {
  return collect(pack, { out, resume, limit, signal }, async () => ({
    ...fixture(),
    ...overrides,
  }));
}

describe('private benchmark exchange', () => {
  it('rejects a same-size edit to the release before asking any provider', () => {
    const path = join(dir, 'requests.json');
    writeFileSync(path, Buffer.alloc(89667, 32));
    expect(() => readPack(path)).toThrow(/digest/);
    writeFileSync(path, '{}');
    expect(() => readPack(path)).toThrow(/unmodified/);
  });

  it('saves privately after each answer and resumes from the next prompt', async () => {
    await expect(start({}, false, 1)).resolves.toEqual({ saved: 1, total: 3, failed: 0 });
    expect(statSync(out).mode & 0o777).toBe(0o700);
    expect(readCheckpoint().results).toHaveLength(1);
    const answer: Runner['answer'] = async (prompt) => {
      const { results } = readCheckpoint();
      expect(pack.requests[results.length].prompt).toBe(prompt);
      return { calls: 1, output: prompt };
    };
    await expect(start({ answer }, true)).resolves.toMatchObject({ saved: 3, failed: 0 });
    const report = readCheckpoint();
    expect(report.results.map((row: { key: string }) => row.key)).toEqual(
      pack.requests.map((r) => r.key)
    );
    expect(report.results[1].reply.output).toBe('two');
    expect(report.results[2].reply.output).toBe('three');
    await expect(start({}, true)).rejects.toThrow(/complete/);
    expect(readdirSync(out)).toEqual(['responses.json']);
  });

  it('keeps a rejected prompt in the denominator without retrying it', async () => {
    await expect(start({ answer: async () => ({ calls: 1, error: 'timeout' }) })).resolves.toEqual({
      saved: 1,
      total: 3,
      failed: 1,
    });
    await expect(
      start({ answer: async (prompt) => ({ calls: 1, output: prompt }) }, true, 1)
    ).resolves.toEqual({ saved: 2, total: 3, failed: 1 });
    expect(readCheckpoint().results[1].reply.output).toBe('two');
  });

  it('keeps a lock if a request may have run without a recorded answer', async () => {
    await expect(
      start({
        answer: async () => {
          throw new Error('transport');
        },
      })
    ).rejects.toThrow('transport');
    expect(existsSync(join(out, '.active'))).toBe(true);
    await expect(start({}, true)).rejects.toThrow(/EEXIST/);
    expect(readCheckpoint().results).toEqual([]);
  });

  it('makes a stopped run resumable when the reserve blocks dispatch', async () => {
    await expect(
      start({
        admit: async () => {
          throw new Error('reserve');
        },
      })
    ).rejects.toThrow('reserve');
    expect(readdirSync(out)).toEqual(['responses.json']);
    await expect(start({}, true)).resolves.toMatchObject({ saved: 3 });
  });

  it('checks cancellation again after reading the allowance', async () => {
    const stop = new AbortController();
    await expect(
      start(
        {
          admit: async () => {
            stop.abort();
          },
        },
        false,
        1,
        stop.signal
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(readCheckpoint().results).toEqual([]);
  });

  it('rejects an altered prompt order or a different model on resume', async () => {
    await start({}, false, 1);
    const system = { ...fixture().system, model: 'Different model' };
    await expect(start({ system }, true)).rejects.toThrow(/model/);
    const doc = readCheckpoint();
    doc.results[0].key = pack.requests[1].key;
    writeFileSync(file, JSON.stringify(doc));
    await expect(start({}, true)).rejects.toThrow(/another benchmark/);
  });

  it('leaves no new output directory when the client cannot connect', async () => {
    await expect(
      collect(
        pack,
        { out, limit: 1, resume: false, signal: new AbortController().signal },
        async () => {
          throw new Error('denied');
        }
      )
    ).rejects.toThrow('denied');
    expect(existsSync(out)).toBe(false);
  });

  it('refuses results in a checkout, an existing directory or a symlink', async () => {
    mkdirSync(join(dir, '.git'));
    await expect(start()).rejects.toThrow(/outside version control/);
    rmSync(join(dir, '.git'), { recursive: true });
    mkdirSync(out, { mode: 0o700 });
    await expect(start()).rejects.toThrow(/EEXIST/);
    symlinkSync(join(dir, 'elsewhere'), file);
    await expect(start({}, true)).rejects.toThrow();
    expect(existsSync(join(dir, 'elsewhere'))).toBe(false);
  });

  it('refuses a readable checkpoint before loading it', async () => {
    await start({}, false, 1);
    chmodSync(file, 0o644);
    await expect(start({}, true)).rejects.toThrow(/Unsafe checkpoint/);
  });

  it.each([0, -1, 1.5, 4])('refuses an invalid request limit of %s', async (limit) => {
    await expect(start({}, false, limit)).rejects.toThrow(/limit/);
    expect(existsSync(out)).toBe(false);
  });
});
