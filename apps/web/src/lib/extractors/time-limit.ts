import { Script } from 'node:vm';

const script = new Script('run()');

/**
 * Run code that reads a page and stop it when the time is up. Timers and abort
 * signals cannot do that, because they wait for the thread the code is using.
 */
export function runWithin<T>(limitMs: number, run: () => T): T {
  try {
    return script.runInNewContext({ run }, { timeout: limitMs }) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw err;
    throw new Error(`Reading the page took longer than ${limitMs / 1000} seconds`);
  }
}
