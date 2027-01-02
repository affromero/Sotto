import { parseArgs } from 'node:util';
import { BenchmarkError, collect, fixture, readPack, release } from './benchmark-exchange';

async function main() {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      requests: { type: 'string' },
      out: { type: 'string' },
      fixture: { type: 'boolean' },
      live: { type: 'boolean' },
      resume: { type: 'boolean' },
      model: { type: 'string' },
      limit: { type: 'string' },
      check: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== 'option' || seen.has(token.name))
      throw new BenchmarkError('Specify each option exactly once. See --help.');
    seen.add(token.name);
  }
  if (values.help) {
    process.stdout.write(
      [
        'Language learning benchmark v0.1.0',
        'Download the prompt file separately from ' + release,
        'Pass --requests requests.json and choose one mode.',
        '  --fixture --out DIR                          Run the exchange offline',
        '  --check --model ID                          Check a local subscription without generating',
        '  --live --model ID --limit N --out DIR       Run up to N new prompts',
        'Use --resume to continue a partial run with the same client and model.',
        'Choose a new directory outside version control. Responses are private.',
        '',
      ].join('\n')
    );
    return;
  }
  const model = values.model;
  const count = [values.check, values.fixture, values.live].filter(Boolean).length;
  if (
    !values.requests ||
    count !== 1 ||
    (values.check && (values.out !== undefined || values.resume || values.limit !== undefined)) ||
    (!values.check && !values.out?.trim()) ||
    (values.fixture ? model !== undefined : !model) ||
    (values.live && !values.limit) ||
    (values.limit !== undefined && !/^[1-9][0-9]{0,2}$/.test(values.limit))
  )
    throw new BenchmarkError(
      'Choose one mode, a request file and the required arguments. See --help.'
    );
  const pack = readPack(values.requests);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const signal = controller.signal;
  try {
    async function connect() {
      if (values.fixture) return fixture();
      if (!model) throw new BenchmarkError('Missing model.');
      const { subscription } = await import('./benchmark-subscription');
      return subscription(model, signal);
    }
    if (values.check) {
      const runner = await connect();
      await runner.admit(signal);
      process.stdout.write(
        'Verified the prompt file, model and subscription reserve. No prompts sent.\n'
      );
      return;
    }
    const { saved, total, failed } = await collect(
      pack,
      {
        out: values.out!,
        limit: Number(values.limit ?? pack.requests.length),
        resume: !!values.resume,
        signal,
      },
      connect
    );
    const label = values.fixture ? 'Scripted exchange' : 'Subscription';
    process.stdout.write(label + ' · ' + saved + '/' + total + ' saved · ' + failed + ' failed\n');
    if (saved !== total || failed) process.exitCode = 2;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof BenchmarkError
      ? error.message
      : 'The run stopped. Check the input, private directory, active writer and client access. Inspect interrupted requests before resuming.';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
});
