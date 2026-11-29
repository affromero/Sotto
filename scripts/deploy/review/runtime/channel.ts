import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { z } from 'zod';
import {
  captureReviewFirstWorkerEvidence,
  completeRetainedRejectedAssessment,
  inspectReviewFirstWorker,
  inspectReviewContinuation,
  inspectReviewPausedFirstWorker,
  inspectReviewPausedConsumers,
  inspectReviewRedisEmpty,
  prepareReviewQueues,
  rejectedAssessmentEvidenceSchema,
  reviewFirstWorkerEvidenceSchema,
  type ReviewQueueRuntime,
} from '../first-worker';
import { runReviewReadiness } from '../readiness';
import { REVIEW_WORKLOAD_TIMEOUT_MS, runReviewWorkloads } from './workload';
import {
  inspectReviewQueuePolicy,
  prepareReviewQueuePolicy,
  reviewRuntimePolicySchema,
} from './policy/queues';
import { inspectRetainedReviewRedis } from './inventory/retained-redis';
import {
  requireSettledInteractionFailure,
  settledInteractionFailureSchema,
} from './inventory/interactions/settled';
import { createExclusiveRedisObserver } from './inventory/redis-clients';
import { ALL_QUEUE_NAMES } from '../../../../apps/web/src/lib/queue';
import { prismaUnfiltered } from '../../../../apps/web/src/lib/prisma';
import {
  recoverStoppedAssessmentExecution,
  stoppedAssessmentProofSchema,
} from '../../../../apps/web/src/lib/learning/classes/lifecycle/assessment-unresolved';
import { SIDEDOOR_STATE_ID } from '../../../../apps/web/src/lib/sidedoor/access/state/store';
import {
  readFailedSottoDelivery,
  snapshotFailedSottoDelivery,
  sottoJobOutbox,
} from '../../../../apps/web/src/lib/sidedoor/jobs/core/job-delivery';
import { sottoJobExecutions } from '../../../../apps/web/src/lib/sidedoor/jobs/core/job-execution-lifetime';
import {
  isSottoSynchronousJob,
  requireSottoJobVersion,
} from '../../../../apps/web/src/lib/sidedoor/jobs/core/job-contracts';

const initialSchema = z
  .object({
    mode: z.enum([
      'capture',
      'inspect',
      'prepare',
      'providers',
      'queues',
      'continuation',
      'consumers',
      'workloads',
      'paused-admission',
      'queue-policy',
      'prepare-successor-queue-policy',
      'retained-inventory',
      'retained-single-client',
      'assessment-cleanup',
      'settled-rejected-delivery',
    ]),
    input: z.unknown(),
    checkpoint: z.unknown().optional(),
    policy: z.unknown().optional(),
  })
  .strict();
const ackSchema = z.object({ type: z.literal('ack'), id: z.number().int().positive() }).strict();
const prefix = 'SOTTO_REVIEW_IPC=';
// Each retained-runtime acknowledgement runs the full host fence and storage
// verification. The live observer can need nine such checks in one exchange.
const retainedRuntimeTimeoutMs = 240_000;
const load = createRequire(import.meta.url);
const lifecycle = load('../../queue-lifecycle.cjs') as {
  connectionIdentity(environment: NodeJS.ProcessEnv, namespace: string): string;
  run(input: unknown, runtime: unknown): Promise<unknown>;
  addedQueuesEmpty(
    runtime: unknown,
    queues: readonly Queue[],
    added: readonly string[]
  ): Promise<void>;
};

/** Only the parent can acknowledge its independently checked fence and durable journal. */
export async function main(): Promise<void> {
  const controller = new AbortController();
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const reader = lines[Symbol.asyncIterator]();
  const initialTimer = setTimeout(() => {
    controller.abort(new Error('Review input deadline expired'));
    lines.close();
    process.stdin.destroy();
  }, 90_000);
  const first = await reader.next();
  clearTimeout(initialTimer);
  assert(
    !first.done && Buffer.byteLength(first.value) <= 262_144,
    'Bounded private input required'
  );
  const initial = initialSchema.parse(JSON.parse(first.value));
  if (initial.policy !== undefined) reviewRuntimePolicySchema.parse(initial.policy);
  // Workloads share 3300s: 3300s / 5s * 3 poll acknowledgements = 1980.
  // Fewer than 200 nonpoll acknowledgements keep the total below 2200;
  // 4096 leaves headroom while other modes retain their 100-event budget.
  const acknowledgementLimit = initial.mode === 'workloads' ? 4096 : 100;
  const pending = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  let sequence = 0;
  let completed = false;
  const emit = (value: unknown) => process.stdout.write(prefix + JSON.stringify(value) + '\n');
  const fail = () => {
    controller.abort(new Error('Review controller disconnected'));
    for (const request of pending.values())
      request.reject(new Error('Review acknowledgement missing'));
    pending.clear();
  };
  const acknowledgements = (async () => {
    try {
      for (;;) {
        const line = await reader.next();
        if (line.done) break;
        assert(Buffer.byteLength(line.value) <= 1024, 'Bounded acknowledgement required');
        const ack = ackSchema.parse(JSON.parse(line.value));
        const waiting = pending.get(ack.id);
        assert(waiting, 'Unexpected review acknowledgement');
        pending.delete(ack.id);
        waiting.resolve();
      }
    } finally {
      if (!completed) fail();
    }
  })();
  acknowledgements.catch(fail);
  const request = async (type: string, value?: unknown) => {
    controller.signal.throwIfAborted();
    assert(++sequence <= acknowledgementLimit, 'Review acknowledgement count exceeded');
    const id = sequence;
    await new Promise<void>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      emit({ type, id, ...(value === undefined ? {} : { value }) });
    });
    controller.signal.throwIfAborted();
  };
  const timer = setTimeout(
    () => {
      fail();
      lines.close();
      process.stdin.destroy();
    },
    initial.mode === 'workloads'
      ? REVIEW_WORKLOAD_TIMEOUT_MS + 10_000
      : initial.mode === 'providers'
        ? 310_000
        : initial.mode === 'retained-single-client' ||
            initial.mode === 'assessment-cleanup' ||
            initial.mode === 'prepare-successor-queue-policy'
          ? retainedRuntimeTimeoutMs
          : 90_000
  );
  let redis: Redis | null = null;
  try {
    let result: unknown;
    if (initial.mode === 'capture') {
      result = await captureReviewFirstWorkerEvidence(prismaUnfiltered, initial.input);
    } else if (initial.mode === 'providers') {
      result = await runReviewReadiness(initial.input, initial.checkpoint, {
        signal: controller.signal,
        assertFence: () => request('fence'),
        persistCheckpoint: (checkpoint) => request('checkpoint', checkpoint),
      });
    } else if (initial.mode === 'workloads') {
      result = await runReviewWorkloads(initial.input, initial.checkpoint, {
        signal: controller.signal,
        assertFence: () => request('fence'),
        persistCheckpoint: (checkpoint) => request('workloadCheckpoint', checkpoint),
      });
    } else {
      assert(
        process.env.DATABASE_URL && process.env.REDIS_URL,
        'Explicit review connections required'
      );
      redis = new Redis(process.env.REDIS_URL, {
        lazyConnect: true,
        commandTimeout: 5000,
        connectTimeout: 5000,
        retryStrategy: () => null,
        maxRetriesPerRequest: 0,
      });
      redis.on('error', () => undefined);
      const connection = redis;
      const queueRuntime: ReviewQueueRuntime = {
        database: prismaUnfiltered,
        namespace: SIDEDOOR_STATE_ID,
        names: ALL_QUEUE_NAMES,
        environment: {
          ...process.env,
          DATABASE_URL: process.env.DATABASE_URL,
          REDIS_URL: process.env.REDIS_URL,
        },
        createQueue: (name: string) => new Queue(name, { connection, skipMetasUpdate: true }),
        policy: reviewRuntimePolicySchema.parse(initial.policy),
        policyIntent: null,
        admitQueuePolicy: (intent) => request('queuePolicyIntent', intent),
      };
      const runtime = {
        ...queueRuntime,
        sottoJobOutbox,
        sottoJobExecutions,
        isSottoSynchronousJob,
        requireSottoJobVersion,
      };
      await request(initial.mode === 'queue-policy' ? 'policyCheck' : 'fence');
      if (initial.mode === 'queue-policy') {
        result = await inspectReviewQueuePolicy(queueRuntime, initial.input, false);
      } else if (initial.mode === 'prepare-successor-queue-policy') {
        const input = z
          .strictObject({
            previousQueues: z
              .array(z.string().regex(/^[a-z][a-z0-9-]{0,99}$/))
              .min(1)
              .max(100),
            connectionIdentity: z.string().regex(/^[a-f0-9]{64}$/),
            policyIntent: z.unknown(),
            unchanged: z.boolean().optional(),
          })
          .parse(initial.input);
        assert.equal(
          input.connectionIdentity,
          lifecycle.connectionIdentity(process.env, SIDEDOOR_STATE_ID),
          'Successor Redis connection differs from admission'
        );
        const queues = ALL_QUEUE_NAMES.map(queueRuntime.createQueue);
        try {
          result = await prepareReviewQueuePolicy(
            queues,
            input.connectionIdentity,
            input.policyIntent,
            (intent) => request('queuePolicyIntent', intent),
            input.previousQueues,
            () => request('fence'),
            (added) =>
              lifecycle.addedQueuesEmpty(
                runtime,
                added,
                added.map((queue) => queue.name)
              ),
            input.unchanged
          );
        } finally {
          await Promise.all(queues.map((queue) => queue.close()));
        }
      } else if (initial.mode === 'settled-rejected-delivery') {
        const completion = z
          .strictObject({
            reference: rejectedAssessmentEvidenceSchema,
            allowCompleted: z.boolean(),
          })
          .parse(initial.input);
        const queue = runtime.createQueue('interactions');
        try {
          result = await completeRetainedRejectedAssessment(
            prismaUnfiltered,
            queue,
            completion.reference,
            controller.signal,
            () => request('fence'),
            completion.allowCompleted
          );
        } finally {
          await queue.close();
        }
      } else if (initial.mode === 'inspect') {
        const inspection = z
          .union([
            z.strictObject({
              evidence: reviewFirstWorkerEvidenceSchema,
              rejectedAssessmentFailure: rejectedAssessmentEvidenceSchema,
            }),
            reviewFirstWorkerEvidenceSchema,
          ])
          .parse(initial.input);
        result =
          'rejectedAssessmentFailure' in inspection
            ? await inspectReviewFirstWorker(
                prismaUnfiltered,
                inspection.evidence,
                inspection.rejectedAssessmentFailure
              )
            : await inspectReviewFirstWorker(prismaUnfiltered, inspection);
      } else if (initial.mode === 'prepare') {
        const input = z
          .strictObject({ evidence: z.unknown(), policyIntent: z.unknown() })
          .parse(initial.input);
        runtime.policyIntent = input.policyIntent;
        if (input.policyIntent === null) {
          await inspectReviewRedisEmpty(redis);
          await request('queueManifest', {
            schemaVersion: 1,
            connectionIdentity: lifecycle.connectionIdentity(process.env, SIDEDOOR_STATE_ID),
            queues: [...ALL_QUEUE_NAMES].sort().map((name) => ({ name, paused: false })),
          });
        }
        result = await prepareReviewQueues(runtime, input.evidence, redis);
      } else if (initial.mode === 'continuation') {
        const queue = runtime.createQueue('worksheet-pdf');
        try {
          result = await inspectReviewContinuation(prismaUnfiltered, initial.input, queue);
        } finally {
          await queue.close();
        }
      } else if (initial.mode === 'assessment-cleanup') {
        const { proof, originalQueues } = z
          .strictObject({
            proof: stoppedAssessmentProofSchema,
            originalQueues: z.record(z.string(), z.unknown()),
          })
          .parse(initial.input);
        const drained = z
          .object({ drained: z.literal(true), recovery: stoppedAssessmentProofSchema })
          .parse(
            await lifecycle.run(
              {
                command: 'drained-all',
                manifest: originalQueues,
                recoveryJob: proof.binding.parentId,
              },
              { ...runtime, snapshotFailedSottoDelivery }
            )
          );
        assert.deepEqual(drained.recovery, proof);
        const queue = runtime.createQueue('interactions');
        try {
          result = await recoverStoppedAssessmentExecution({
            database: prismaUnfiltered,
            queue,
            proof,
            signal: controller.signal,
            verifyStopped: async () => request('fence'),
            removeEmptyWorkspace: (identity) => request('removeAssessmentWorkspace', identity),
          });
        } finally {
          await queue.close();
        }
      } else if (
        initial.mode === 'retained-inventory' ||
        initial.mode === 'retained-single-client'
      ) {
        // This is an observation only. A caller must bind the independently
        // admitted inputs and fence every writer before using its result.
        const input = z
          .strictObject({
            evidence: reviewFirstWorkerEvidenceSchema,
            assessmentFailure: z.uuid().optional(),
            rejectedAssessmentFailure: rejectedAssessmentEvidenceSchema.optional(),
            stitchingFailure: z.uuid().optional(),
            settledInteractionFailures: z
              .array(settledInteractionFailureSchema)
              .min(1)
              .max(16)
              .optional(),
            queues: z
              .array(z.string().regex(/^[a-z][a-z0-9-]{0,99}$/))
              .min(1)
              .max(100),
          })
          .parse(initial.input);
        assert.deepEqual(
          input.queues,
          [...new Set(input.queues)].sort(),
          'Ordered unique queues required'
        );
        const observer =
          initial.mode === 'retained-single-client'
            ? createExclusiveRedisObserver(redis)
            : undefined;
        const verify = async () => {
          if (!observer) return;
          await request('fence');
          await observer.verify();
        };
        const queue = runtime.createQueue('worksheet-pdf');
        let completedInspection = false;
        try {
          await verify();
          const rejected = input.rejectedAssessmentFailure;
          if (rejected) {
            assert.equal(initial.mode, 'retained-single-client');
            assert.notEqual(rejected.id, input.assessmentFailure);
            const { id } = rejected;
            const interactions = runtime.createQueue('interactions');
            try {
              const delivery = await readFailedSottoDelivery({
                database: prismaUnfiltered,
                queue: interactions,
                operationId: id,
                version: 6,
              });
              const failed = await interactions.getJob(id);
              assert.equal(failed?.failedReason, 'Assessment did not pass independent review.');
              assert.equal(failed?.attemptsMade, delivery.job.delivery.attempts);
              assert.equal(delivery.fingerprint, rejected.fingerprint);
            } finally {
              await interactions.close();
            }
          }
          await inspectReviewFirstWorker(prismaUnfiltered, input.evidence, rejected);
          await inspectReviewContinuation(prismaUnfiltered, input.evidence, queue);
          const settled = input.settledInteractionFailures ?? [];
          if (settled.length) {
            assert.equal(initial.mode, 'retained-single-client');
            const ids = [
              input.assessmentFailure,
              rejected?.id,
              input.stitchingFailure,
              ...settled.map(({ id }) => id),
              ...input.evidence.jobs.map(({ id }) => id),
            ].filter((id) => id !== undefined);
            assert.equal(new Set(ids).size, ids.length, 'Duplicate retained failures');
            const interactions = runtime.createQueue('interactions');
            try {
              for (const admission of settled)
                await requireSettledInteractionFailure(prismaUnfiltered, interactions, admission);
            } finally {
              await interactions.close();
            }
          }
          const assessmentFailure = input.assessmentFailure;
          if (assessmentFailure) {
            assert.equal(initial.mode, 'retained-single-client');
            await prismaUnfiltered.$transaction(async (database) => {
              await database.$executeRaw`SET TRANSACTION READ ONLY`;
              const outbox = sottoJobOutbox(database);
              const job = await outbox.read(assessmentFailure);
              const assessment = await database.classAssessment.findUnique({
                where: { generationOperationId: assessmentFailure },
                select: { status: true },
              });
              assert(job && job.job.id === assessmentFailure);
              assert.equal(job.job.handler, 'interactions');
              assert.equal(job.job.version, 6);
              assert.equal(assessment?.status, 'UNRESOLVED');
              await sottoJobExecutions(database).requireParentDrained(job.job.id, job.fingerprint);
            });
          }
          if (input.stitchingFailure) {
            assert.equal(initial.mode, 'retained-single-client');
            const operationId = input.stitchingFailure;
            const stitchingQueue = runtime.createQueue('audio-stitching');
            try {
              const delivery = await readFailedSottoDelivery({
                database: prismaUnfiltered,
                queue: stitchingQueue,
                operationId,
                version: 2,
              });
              const failed = await stitchingQueue.getJob(operationId);
              assert.equal(failed?.attemptsMade, delivery.job.delivery.attempts);
              await prismaUnfiltered.$transaction(async (database) => {
                await database.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
                const job = await sottoJobOutbox(database).read(operationId);
                assert(job?.complete && job.delivered && job.fingerprint === delivery.fingerprint);
                await sottoJobExecutions(database).requireParentDrained(
                  operationId,
                  job.fingerprint
                );
              });
            } finally {
              await stitchingQueue.close();
            }
          }
          await verify();
          result = await inspectRetainedReviewRedis(
            redis,
            {
              redisUrl: process.env.REDIS_URL,
              queues: input.queues,
              failedWorksheetIds: input.evidence.jobs.map((job) => job.id),
              assessmentFailure: input.assessmentFailure,
              rejectedAssessmentFailure: rejected?.id,
              stitchingFailure: input.stitchingFailure,
              settledInteractionFailures: settled.map(({ id }) => id),
            },
            verify
          );
          await inspectReviewContinuation(prismaUnfiltered, input.evidence, queue);
          await inspectReviewFirstWorker(prismaUnfiltered, input.evidence, rejected);
          await verify();
          completedInspection = true;
        } finally {
          try {
            await queue.close();
            if (completedInspection) await verify();
          } finally {
            observer?.close();
          }
        }
      } else if (initial.mode === 'consumers') {
        result = await inspectReviewPausedConsumers(runtime, initial.input);
      } else if (initial.mode === 'paused-admission') {
        const consumers = { address: '172.30.99.11', paused: true, count: 1 };
        await inspectReviewPausedConsumers(runtime, consumers);
        result = await inspectReviewPausedFirstWorker(prismaUnfiltered, initial.input);
        await inspectReviewPausedConsumers(runtime, consumers);
      } else {
        result = await lifecycle.run(initial.input, runtime);
      }
    }
    if (initial.mode !== 'capture')
      await request(initial.mode === 'queue-policy' ? 'policyCheck' : 'fence');
    emit({ type: 'result', value: result });
    completed = true;
  } finally {
    clearTimeout(timer);
    completed = true;
    lines.close();
    await reader.return?.();
    await acknowledgements.catch(() => undefined);
    redis?.disconnect();
    await prismaUnfiltered.$disconnect();
  }
}
