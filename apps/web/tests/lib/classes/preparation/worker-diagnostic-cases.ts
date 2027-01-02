import type { Job } from 'bullmq';
import { expect, it, vi } from 'vitest';
import { createSkillRequirements } from '@sotto/shared';
import {
  requestClassPreparation,
  classPreparationStore,
  readPreparationActivity,
} from '@/lib/classes/preparation';
import {
  preparationFetch,
  withClassPreparationStage,
  withClassPreparationUsage,
} from '@/lib/classes/preparation/usage';
import { preparationProviderRequest } from '@/lib/classes/preparation-provider';
import type { ClassPreparation } from '@/lib/classes/preparation-state';
import { readPristineRegenerationSnapshot } from '@/lib/classes/regeneration/pristine';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { sottoJobOutbox } from '@/lib/sidedoor/jobs/core/job-delivery';
import type { SottoProviderExecution } from '@/lib/sidedoor/credentials/runtime/provider-execution';
import { processClassPreparation } from '@/workers/classes/class-preparation.worker';
import type { SharedTestInstance } from '../../../helpers/setup/shared-instance';

export function registerPreparationDiagnosticTests(
  context: () => {
    instance: SharedTestInstance;
    courseId: string;
    execution: SottoProviderExecution;
    running: () => Promise<ClassPreparation>;
    lesson: () => Promise<{ id: string }>;
  }
) {
  it('records only the allowlisted listening step for a rejected HTTP attempt', async () => {
    const operation = await context().running();
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const provider = preparationProviderRequest(operation, new AbortController().signal, () => {
      throw new Error('Unexpected uncertainty');
    });
    const send: typeof fetch = (input, init) =>
      provider(new Request(input, init), async () =>
        Response.json({ error: 'private-response-sentinel' }, { status: 400 })
      );
    for (const [schemaName, expected] of [
      ['class_teaching_adjudicator', 'adjudicator'],
      ['private-schema-sentinel', 'other'],
    ]) {
      const response = await withClassPreparationUsage(operation.id, () =>
        withClassPreparationStage('listening', () => {
          const attempt = preparationFetch(send, schemaName);
          if (!attempt) throw new Error('Lost provider transport');
          return attempt('https://example.org/private-path-sentinel', {
            method: 'POST',
            body: JSON.stringify({ text: 'private-prompt-sentinel', schemaName }),
          });
        })
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'private-response-sentinel' });
      const entry = warnings.mock.calls
        .map(([message]) => String(message))
        .findLast((message) => message.includes('Class preparation HTTP attempt'));
      if (!entry) throw new Error('Missing HTTP diagnostic');
      expect(JSON.parse(entry.slice(entry.indexOf('{')))).toEqual({
        operationId: operation.id,
        stage: 'listening',
        status: 400,
        step: expected,
      });
    }
    expect(JSON.stringify(warnings.mock.calls)).not.toContain('sentinel');
  });

  it('retries both grant writes on 40001 without sending the provider request again', async () => {
    const { instance, courseId, execution, running } = context();
    const operation = await running();
    const provider = preparationProviderRequest(operation, new AbortController().signal, () => {
      throw new Error('Unexpected uncertainty');
    });
    const db = instance.database;
    const schema = `"${instance.schema}"`;
    // Sequence advances survive rollback. Fail the first admission and first settlement.
    await db.$executeRawUnsafe(`CREATE SEQUENCE ${schema}.grant_writes`);
    try {
      await db.$executeRawUnsafe(`
        CREATE FUNCTION ${schema}.conflict_once() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.state->'grant'->>'action' = 'class-parent-provider-request' THEN
            IF nextval('${schema}.grant_writes') IN (1, 3) THEN
              RAISE EXCEPTION 'Fixture conflict' USING ERRCODE = '40001';
            END IF;
          END IF;
          RETURN NEW;
        END $$`);
      await db.$executeRawUnsafe(`
        CREATE TRIGGER grant_conflict BEFORE UPDATE ON ${schema}."SidedoorState"
        FOR EACH ROW EXECUTE FUNCTION ${schema}.conflict_once()`);
      const request = new Request('https://api.example/lesson', { method: 'POST', body: '{}' });
      const dispatch = vi.fn(async () => Response.json({ output: 'fixture' }));
      expect(await (await provider(request, dispatch)).json()).toEqual({ output: 'fixture' });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(
        await db.$queryRawUnsafe(`SELECT last_value::int FROM ${schema}.grant_writes`)
      ).toEqual([{ last_value: 4 }]);
      const activity = await readPreparationActivity(courseId, execution);
      expect(activity?.events.map((event) => event.type)).toEqual([
        'created',
        'admitted',
        'succeeded',
      ]);
    } finally {
      await db.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS grant_conflict ON ${schema}."SidedoorState"`
      );
      await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${schema}.conflict_once()`);
      await db.$executeRawUnsafe(`DROP SEQUENCE ${schema}.grant_writes`);
    }
  });

  it.each([true, false])('uses the admitted beginner policy %s in the worker', async (initial) => {
    const { instance, courseId, execution, lesson } = context();
    const priorLesson = await lesson();
    if (!initial)
      await instance.database.courseClass.create({
        data: {
          courseId,
          lessonId: priorLesson.id,
          order: 1,
          status: 'PASSED',
          skillRequirements: createSkillRequirements({
            scope: 'CLASS',
            nativeLang: 'en',
            targetLang: 'de',
            level: 'A1',
            ttsProvider: 'disabled',
            sttProvider: 'disabled',
          }),
        },
      });
    const operation = await requestClassPreparation(courseId, execution, {
      maxProviderRequests: 2,
    });
    const parent = await sottoTransaction(instance.database, (database) =>
      sottoJobOutbox(database).read(operation.id)
    );
    if (!parent) throw new Error('Missing worker fixture');
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname.endsWith('/moderations'))
        return Response.json({
          results: [{ flagged: false, categories: {}, category_scores: {} }],
        });
      requests.push(await request.text());
      return Response.json({ error: { message: 'Fixture generation rejected' } }, { status: 422 });
    });
    await processClassPreparation({
      id: operation.id,
      name: 'class-preparation.v1',
      data: { operationId: operation.id, fingerprint: parent.fingerprint },
    } as Job<unknown>);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.join('\n').includes('do not assume prior de knowledge')).toBe(initial);
  });

  it.each([true, false])(
    'uses the saved policy for regeneration and records safe worker failure: %s',
    async (initial) => {
      const { instance, courseId, execution, lesson } = context();
      const target = await lesson();
      if (!initial)
        await instance.database.courseClass.create({
          data: {
            courseId,
            lessonId: target.id,
            order: 1,
            status: 'PASSED',
            createdAt: new Date('2020-01-01T00:00:00Z'),
            skillRequirements: createSkillRequirements({
              scope: 'CLASS',
              nativeLang: 'en',
              targetLang: 'de',
              level: 'A1',
              ttsProvider: 'disabled',
              sttProvider: 'disabled',
            }),
          },
        });
      const cls = await instance.database.courseClass.create({
        data: { courseId, lessonId: target.id, order: 1, status: 'AVAILABLE' },
      });
      const operation = await requestClassPreparation(courseId, execution, {
        maxProviderRequests: 2,
        intent: {
          kind: 'REGENERATE',
          classId: cls.id,
          expectedAttempt: 1,
          pristineSnapshot: await readPristineRegenerationSnapshot(cls.id, execution),
        },
      });
      const parent = await sottoTransaction(instance.database, (database) =>
        sottoJobOutbox(database).read(operation.id)
      );
      if (!parent) throw new Error('Missing worker diagnostic fixture');
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const providerRequests: string[] = [];
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        if (new URL(request.url).pathname.endsWith('/moderations'))
          return Response.json({
            results: [{ flagged: false, categories: {}, category_scores: {} }],
          });
        providerRequests.push(await request.text());
        return Response.json(
          {
            error: { message: 'private-provider-payload-sentinel', code: 'private-code-sentinel' },
          },
          { status: 422 }
        );
      });
      const job = {
        id: operation.id,
        name: 'class-preparation.v1',
        data: { operationId: operation.id, fingerprint: parent.fingerprint },
      } as Job<unknown>;
      await processClassPreparation(job);
      expect(providerRequests.length).toBeGreaterThan(0);
      expect(providerRequests.join('\n').includes('do not assume prior de knowledge')).toBe(
        initial
      );
      expect(await classPreparationStore(instance.database, courseId).read()).toMatchObject({
        id: operation.id,
        status: 'FAILED',
        failure: 'generation_failed',
      });
      const messages = errors.mock.calls.map(([message]) => String(message));
      const entry = messages.find((message) => message.includes('Class preparation failed'));
      expect(entry).toBeDefined();
      expect(JSON.parse(entry!.slice(entry!.indexOf('{')))).toMatchObject({
        operationId: operation.id,
        courseId,
        uncertain: false,
        category: 'generation_failed',
        type: 'unknown',
        code: 'unknown',
      });
      expect(messages.join('\n')).not.toContain('private-provider-payload-sentinel');
      expect(messages.join('\n')).not.toContain('private-code-sentinel');
      const attempts = warnings.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.includes('Class preparation HTTP attempt'));
      expect(attempts.length).toBeGreaterThan(0);
      for (const attempt of attempts)
        expect(JSON.parse(attempt.slice(attempt.indexOf('{')))).toEqual({
          operationId: operation.id,
          stage: 'intro',
          status: 422,
        });
      expect(JSON.stringify(warnings.mock.calls)).not.toContain('sentinel');
    }
  );
}
