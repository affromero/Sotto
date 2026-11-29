// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { createSkillRequirements } from '@sotto/shared';
import type { Queue } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { requireSettledInteractionFailure } from '../../../../../../scripts/deploy/review/runtime/inventory/interactions/settled';

const boundary = vi.hoisted(() => ({
  readDelivery: vi.fn(),
  readOutbox: vi.fn(),
  requireParentDrained: vi.fn(),
}));
vi.mock('@/lib/sidedoor/jobs/core/job-delivery', () => ({
  readFailedSottoDelivery: boundary.readDelivery,
  sottoJobOutbox: () => ({ read: boundary.readOutbox }),
}));
vi.mock('@/lib/sidedoor/jobs/core/job-execution-lifetime', () => ({
  sottoJobExecutions: () => ({ requireParentDrained: boundary.requireParentDrained }),
}));

const id = randomUUID();
const fingerprint = 'f'.repeat(64);
const assessmentId = randomUUID();
const instanceId = randomUUID();
const base = {
  id,
  classId: 'class',
  courseId: 'course',
  userId: 'reviewer',
  ownership: {
    instanceId,
    userId: 'reviewer',
    scopes: [`instance:${instanceId}`, 'profile:reviewer', 'course:course', 'class:class'].map(
      (subjectId) => ({ subjectId, generation: 0 })
    ),
  },
  selection: {
    provider: 'openai',
    model: 'model',
    credentialFingerprint: null,
    moderationCredentialFingerprint: null,
  },
  grant: { id, revision: randomUUID(), fingerprint: 'c'.repeat(64) },
  status: 'QUEUED',
};
const prerequisite = {
  kind: 'CLASS_PREREQUISITE',
  fence: { ...base, sourceHash: 'a'.repeat(64), snapshotHash: 'b'.repeat(64) },
};
const assessment = {
  kind: 'CLASS_ASSESSMENT',
  fence: {
    ...base,
    assessmentId,
    classAttempt: 1,
    assessmentAttempt: 1,
    formativeRevision: 'a'.repeat(64),
    teachingReceipt: { kind: 'BASE', receiptId: randomUUID() },
    requirements: createSkillRequirements({
      scope: 'CLASS',
      nativeLang: 'en',
      targetLang: 'de',
      level: 'A1',
      sttProvider: null,
      ttsProvider: null,
    }),
    thresholds: { GRAMMAR: 0.7, READING: 0.7, WRITING: 0.7 },
    cliBinding: null,
  },
};

describe('retained settled interactions', () => {
  const getJob = vi.fn();
  const findAssessment = vi.fn();
  const tx = { $executeRaw: vi.fn(), classAssessment: { findUnique: findAssessment } };
  const database = {
    $transaction: (run: (client: typeof tx) => Promise<unknown>) => run(tx),
  } as unknown as PrismaClient;
  const queue = { name: 'interactions', getJob } as unknown as Queue;
  const settled = (payload: unknown = prerequisite) => ({
    complete: true,
    delivered: true,
    fingerprint,
    job: { delivery: { attempts: 1 }, payload },
  });

  beforeEach(() => {
    vi.resetAllMocks();
    getJob.mockResolvedValue({ attemptsMade: 1 });
    boundary.readDelivery.mockResolvedValue(settled());
    boundary.readOutbox.mockResolvedValue(settled());
    boundary.requireParentDrained.mockResolvedValue(undefined);
  });

  it('accepts exact completed prerequisite delivery and settled assessment evidence', async () => {
    await expect(
      requireSettledInteractionFailure(database, queue, { id, version: 5, fingerprint })
    ).resolves.toBeUndefined();
    boundary.readOutbox.mockResolvedValue(settled(assessment));
    findAssessment.mockResolvedValue({ id: assessmentId, status: 'UNRESOLVED', sealedAt: null });
    await expect(
      requireSettledInteractionFailure(database, queue, { id, version: 6, fingerprint })
    ).resolves.toBeUndefined();
  });

  it.each([{ complete: false }, { delivered: false }, { fingerprint: '0'.repeat(64) }])(
    'rejects changed delivery evidence %j',
    async (change) => {
      boundary.readDelivery.mockResolvedValue({ ...settled(), ...change });
      await expect(
        requireSettledInteractionFailure(database, queue, { id, version: 5, fingerprint })
      ).rejects.toThrow();
    }
  );

  it('rejects retryable work, undrained parents and incorrect provider payload kinds', async () => {
    const inspect = () =>
      requireSettledInteractionFailure(database, queue, { id, version: 5, fingerprint });
    getJob.mockResolvedValueOnce({ attemptsMade: 0 });
    await expect(inspect()).rejects.toThrow();
    boundary.requireParentDrained.mockRejectedValueOnce(new Error('Execution is still attached.'));
    await expect(inspect()).rejects.toThrow('Execution is still attached.');
    boundary.readOutbox.mockResolvedValueOnce(settled(assessment));
    await expect(inspect()).rejects.toThrow();
  });

  it('refuses sealed assessment material as unresolved delivery evidence', async () => {
    boundary.readOutbox.mockResolvedValue(settled(assessment));
    findAssessment.mockResolvedValue({
      id: assessmentId,
      status: 'UNRESOLVED',
      sealedAt: new Date(),
    });
    await expect(
      requireSettledInteractionFailure(database, queue, { id, version: 6, fingerprint })
    ).rejects.toThrow();
  });
});
