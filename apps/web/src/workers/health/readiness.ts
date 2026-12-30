import type { Worker } from 'bullmq';

export async function workerReady(
  workers: readonly Worker[],
  maintenance: boolean,
  redis: { status: string; ping(): Promise<string> }
): Promise<boolean> {
  if (!workers.length && !maintenance) return false;
  if (redis.status !== 'ready' || (await redis.ping()) !== 'PONG') return false;
  const states = await Promise.all(
    workers.map(async (worker) => {
      if (!worker.isRunning() || worker.isPaused()) return false;
      const backend = worker.getBackend();
      const [client, blocking] = await Promise.all([backend.client, backend.blockingClient]);
      return client.status === 'ready' && blocking?.status === 'ready';
    })
  );
  return states.every(Boolean);
}
