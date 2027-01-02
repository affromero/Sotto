import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

// Exported data only. This script never downloads or executes benchmark code.
export const release =
  'https://github.com/SottoFM/language-learning-benchmark/releases/download/v0.1.0/requests.json';
const digest = '02f87645b7d6f667168732f17e68d25175c12335e1d560dc3649fce94b47dd29';
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const manifest = z.strictObject({
  edition: z.literal('0.1.0'),
  dataset: hash,
  order: hash,
  suite: z.literal('full'),
  repeats: z.literal(1),
  requests: z.array(z.strictObject({ key: hash, prompt: z.string().min(1) })).length(168),
});
export type Pack = z.infer<typeof manifest>;
export class BenchmarkError extends Error {}

function privateFile(path: string, input = false) {
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      (input
        ? stat.size !== 89667
        : stat.size > 80_000_000 || stat.nlink !== 1 || (stat.mode & 0o077) !== 0)
    )
      throw new BenchmarkError(
        input ? 'Expected the unmodified v0.1.0 request file.' : 'Unsafe checkpoint.'
      );
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function readPack(path: string): Pack {
  const bytes = privateFile(path, true);
  if (createHash('sha256').update(bytes).digest('hex') !== digest)
    throw new BenchmarkError('Wrong benchmark digest. Download the v0.1.0 request file again.');
  const pack = manifest.parse(JSON.parse(bytes.toString('utf8')));
  const keys = pack.requests.map((item) => item.key);
  if (
    new Set(keys).size !== keys.length ||
    createHash('sha256').update(JSON.stringify(keys)).digest('hex') !== pack.order
  )
    throw new BenchmarkError('Unexpected request order.');
  return pack;
}

const counter = z.number().int().nonnegative();
const usage = z
  .strictObject({
    input: counter,
    output: counter,
    cached: counter.optional(),
    reasoning: counter.optional(),
  })
  .refine((u) => (u.cached ?? 0) <= u.input && (u.reasoning ?? 0) <= u.output);
const calls = z.literal(1);
const reply = z.union([
  z.strictObject({ calls, output: z.string().max(65536), usage: usage.optional() }),
  z.strictObject({
    calls,
    error: z.enum(['cancelled', 'quota', 'access', 'timeout', 'client', 'truncated']),
  }),
]);
const record = z.strictObject({ key: hash, started: z.iso.datetime(), elapsedMs: counter, reply });
type Result = z.infer<typeof record>;
export type Reply = z.infer<typeof reply>;
export interface Runner {
  system: {
    mode: 'fixture' | 'subscription';
    model: string;
    effort: string;
    client: string;
    settings: string;
  };
  admit(signal: AbortSignal): Promise<void>;
  answer(prompt: string, signal: AbortSignal): Promise<Reply>;
}

export function fixture(): Runner {
  return {
    system: {
      mode: 'fixture',
      model: 'Exchange test',
      effort: 'none',
      client: 'Sotto',
      settings: 'Scripted responses',
    },
    admit: async () => {},
    async answer(prompt) {
      const sample = prompt.includes('"accept"')
        ? { accept: true }
        : prompt.includes('"quote"')
          ? { line: 1, quote: 'Scripted reading test.' }
          : { text: 'Scripted teaching test.' };
      return { calls: 1, output: JSON.stringify(sample) };
    },
  };
}

function checkDestination(path: string, resume: boolean) {
  let folder = realpathSync(dirname(path));
  for (;;) {
    if (existsSync(join(folder, '.git')))
      throw new BenchmarkError('Keep private results outside version control.');
    if (dirname(folder) === folder) break;
    folder = dirname(folder);
  }
  if (!resume) mkdirSync(path, { mode: 0o700 });
  const stat = lstatSync(path);
  if (
    !stat.isDirectory() ||
    (stat.mode & 0o077) !== 0 ||
    (process.getuid && process.getuid() !== stat.uid)
  )
    throw new BenchmarkError('Use a private output directory.');
}

export async function collect(
  pack: Pack,
  options: { out: string; limit: number; resume: boolean; signal: AbortSignal },
  connect: () => Promise<Runner>
) {
  const { requests, ...header } = pack;
  const { limit, resume, signal } = options;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > requests.length)
    throw new BenchmarkError('Choose a limit between 1 and the number of requests.');
  const path = resolve(options.out);
  checkDestination(path, resume);
  const lock = join(path, '.active');
  const file = join(path, 'responses.json');
  const tmp = join(path, '.checkpoint');
  const save = (where: string, data: unknown) =>
    writeFileSync(where, JSON.stringify(data) + '\n', {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
  save(lock, { pid: process.pid });
  let unsettled = false;
  try {
    const files = readdirSync(path).filter((f) => f !== '.active');
    if (resume ? files.length !== 1 || files[0] !== 'responses.json' : files.length !== 0)
      throw new BenchmarkError(
        'Unexpected output files. Inspect the previous run before continuing.'
      );
    const results: Result[] = [];
    let original;
    if (resume) {
      const {
        results: previous,
        system,
        ...stored
      } = JSON.parse(privateFile(file).toString('utf8'));
      const rows = z.array(record).max(requests.length).parse(previous);
      if (!isDeepStrictEqual(stored, header) || rows.some((row, i) => row.key !== requests[i].key))
        throw new BenchmarkError('The saved responses belong to another benchmark.');
      if (rows.length === requests.length) throw new BenchmarkError('This run is complete.');
      results.push(...rows);
      original = system;
    }
    signal.throwIfAborted();
    const runner = await connect();
    const document = { ...header, system: runner.system, results };
    if (resume && !isDeepStrictEqual(original, runner.system))
      throw new BenchmarkError('The model, client or settings changed.');
    if (!resume) save(file, document);
    for (const { key, prompt } of requests.slice(results.length, results.length + limit)) {
      signal.throwIfAborted();
      await runner.admit(signal);
      signal.throwIfAborted();
      const started = new Date().toISOString();
      const then = performance.now();
      unsettled = true;
      const response = reply.parse(await runner.answer(prompt, signal));
      const elapsedMs = Math.round(performance.now() - then);
      results.push({ key, started, elapsedMs, reply: response });
      save(tmp, document);
      renameSync(tmp, file);
      unsettled = false;
      if ('error' in response) break;
    }
    return {
      saved: results.length,
      total: requests.length,
      failed: results.filter((row) => 'error' in row.reply).length,
    };
  } finally {
    // A killed process or lost write must not turn into a duplicate request.
    if (!unsettled) {
      unlinkSync(lock);
      if (!resume && readdirSync(path).length === 0) rmdirSync(path);
    }
  }
}
