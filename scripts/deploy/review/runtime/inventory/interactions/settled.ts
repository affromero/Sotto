import assert from 'node:assert/strict';
import type { Queue } from 'bullmq';
import { z } from 'zod';
import type { PrismaClient } from '../../../../../../apps/web/src/generated/prisma/client';
import { prerequisiteWorkSchema } from '../../../../../../apps/web/src/lib/classes/help/lifecycle/prerequisite-fence';
import { assessmentWorkSchema } from '../../../../../../apps/web/src/lib/learning/classes/lifecycle/assessment-fence';
import {
  readFailedSottoDelivery,
  sottoJobOutbox,
} from '../../../../../../apps/web/src/lib/sidedoor/jobs/core/job-delivery';
import { sottoJobExecutions } from '../../../../../../apps/web/src/lib/sidedoor/jobs/core/job-execution-lifetime';

export const settledInteractionFailureSchema = z.strictObject({
  id: z.uuid(),
  version: z.union([z.literal(5), z.literal(6)]),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});

/** Bind an explicitly admitted failure to a drained delivery without changing it. */
export async function requireSettledInteractionFailure(
  database: PrismaClient,
  queue: Queue,
  { id, version, fingerprint }: z.infer<typeof settledInteractionFailureSchema>
) {
  assert.equal(queue.name, 'interactions');
  const delivery = await readFailedSottoDelivery({ database, queue, operationId: id, version });
  assert(delivery.complete && delivery.delivered && delivery.fingerprint === fingerprint);
  const failed = await queue.getJob(id);
  assert.equal(failed?.attemptsMade, delivery.job.delivery.attempts);
  await database.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    const record = await sottoJobOutbox(tx).read(id);
    assert(record?.complete && record.delivered && record.fingerprint === fingerprint);
    await sottoJobExecutions(tx).requireParentDrained(id, fingerprint);
    if (version === 5) {
      assert.equal(prerequisiteWorkSchema.parse(record.job.payload).fence.id, id);
    } else {
      const { fence } = assessmentWorkSchema.parse(record.job.payload);
      const assessment = await tx.classAssessment.findUnique({
        where: { generationOperationId: id },
        select: { id: true, status: true, sealedAt: true },
      });
      assert.equal(fence.id, id);
      assert.deepEqual(assessment, {
        id: fence.assessmentId,
        status: 'UNRESOLVED',
        sealedAt: null,
      });
    }
  });
}
