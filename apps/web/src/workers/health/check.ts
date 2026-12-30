import { probeWorker } from './socket';

void probeWorker().then((ready) => {
  process.exitCode = ready ? 0 : 1;
});
