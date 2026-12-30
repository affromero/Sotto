// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { expect, it } from 'vitest';
import { workerReady } from '@/workers/health/readiness';
import { probeWorker, serveWorkerHealth } from '@/workers/health/socket';

function address() {
  // Linux containers use the abstract namespace. Other hosts use a temporary socket.
  const id = 'ready-' + randomUUID().slice(0, 8);
  return process.platform === 'linux' ? '\0' + id : join(tmpdir(), id);
}

it('checks only this listener, reports failed dependencies and stops before draining', async () => {
  const path = address();
  const redis = { status: 'ready', ping: async () => 'PONG' };
  const health = serveWorkerHealth(() => workerReady([], true, redis), path);
  try {
    await once(health, 'listening');
    expect(await probeWorker(address())).toBe(false);
    expect(await probeWorker(path)).toBe(true);
    redis.status = 'reconnecting';
    expect(await probeWorker(path)).toBe(false);
    redis.status = 'ready';
    redis.ping = async () => {
      throw new Error('unavailable');
    };
    expect(await probeWorker(path)).toBe(false);
    redis.ping = async () => 'PONG';
    expect(await probeWorker(path)).toBe(true);
    expect(await workerReady([], false, redis)).toBe(false);
  } finally {
    health.close();
  }
  expect(await probeWorker(path)).toBe(false);
});

it('bounds a stalled check and never reports a late success to another probe', async () => {
  const path = address();
  const pending = Promise.withResolvers<boolean>();
  const started = Promise.withResolvers<void>();
  const health = serveWorkerHealth(() => {
    started.resolve();
    return pending.promise;
  }, path);
  try {
    await once(health, 'listening');
    const first = probeWorker(path, 150);
    await started.promise;
    expect(await first).toBe(false);
    expect(await probeWorker(path, 150)).toBe(false);
  } finally {
    health.close();
    pending.resolve(true);
  }
});

const redisUrl = process.env.SIDEDOOR_TEST_REDIS_URL;
it.skipIf(!redisUrl)(
  'reports a selected consumer when idle and busy, even on a shared queue',
  async () => {
    const url = new URL(redisUrl!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/15')
      throw new Error('Use disposable local Redis database 15');
    const redis = new Redis(redisUrl!, { maxRetriesPerRequest: null });
    const queue = new Queue('readiness-' + randomUUID(), { connection: redis });
    const active = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const worker = new Worker(
      queue.name,
      async () => {
        active.resolve();
        await finish.promise;
      },
      { connection: redis }
    );
    const other = new Worker(queue.name, async () => {}, { connection: redis, autorun: false });
    try {
      await Promise.all([worker.waitUntilReady(), other.waitUntilReady()]);
      expect(await workerReady([worker], false, redis)).toBe(true);
      expect(await workerReady([worker, other], false, redis)).toBe(false);
      await queue.add('example', {});
      await active.promise;
      expect(await workerReady([worker], false, redis)).toBe(true);
      await worker.pause(true);
      expect(await workerReady([worker], false, redis)).toBe(false);
    } finally {
      finish.resolve();
      await Promise.all([worker.close(), other.close()]);
      await queue.obliterate({ force: true });
      await queue.close();
      redis.disconnect();
    }
  }
);
