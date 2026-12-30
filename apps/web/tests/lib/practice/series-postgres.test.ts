// @vitest-environment node
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { readPracticeSeries } from '@/lib/practice/series';
import { createSharedTestInstance } from '../../helpers/setup/shared-instance';

it.skipIf(!process.env.SIDEDOOR_TEST_DATABASE_URL)(
  'lists the latest usable single-source practice by number, course and owner',
  async () => {
    const instance = await createSharedTestInstance('practice_series');
    try {
      const db = instance.database;
      const { ownerId } = await instance.reset();
      const other = await db.user.create({ data: { email: 'another@example.test' } });
      async function course(userId: string, targetLang: string) {
        const pair = { nativeLang: 'en', targetLang };
        const curriculum = await db.curriculum.upsert({
          where: { nativeLang_targetLang: pair },
          create: { ...pair, title: 'Language course' },
          update: {},
        });
        return db.course.create({ data: { userId, ...pair, curriculumId: curriculum.id } });
      }
      const german = await course(ownerId, 'de');
      const french = await course(ownerId, 'fr');
      const foreign = await course(other.id, 'de');
      async function source(
        parent: typeof german,
        name: string,
        names = [name],
        userId = parent.userId
      ) {
        const analysis = await db.materialAnalysis.create({
          data: {
            userId,
            userGeneration: 1n,
            nativeLang: parent.nativeLang,
            targetLang: parent.targetLang,
            attachedCourseId: parent.id,
            purpose: 'COURSE_IMPORT',
            requestId: randomUUID(),
            admissionDigest: randomBytes(32).toString('hex'),
            sourceSetDigest: randomBytes(32).toString('hex'),
            policy: {},
            status: 'COMPLETE',
            sources: {
              create: names.map((file, order) => ({
                name: file,
                order,
                kind: 'PASTE',
                snapshotBytes: Buffer.from(file),
                snapshotSha256: createHash('sha256').update(file).digest('hex'),
              })),
            },
          },
        });
        return analysis.id;
      }
      let tick = 0;
      async function practice(
        courseId: string,
        analysisId: string,
        id: string,
        status: 'ACTIVE' | 'COMPLETED' | 'FAILED' = 'ACTIVE',
        saved = false
      ) {
        await db.practiceSession.create({
          data: {
            id,
            courseId,
            kind: 'FULL',
            status,
            seed: 'demo',
            items: [],
            startedAt: new Date(Date.UTC(2026, 11, 1, 0, ++tick)),
            learningSelection: { sourceFocus: { analysisId } },
            ...(saved ? { submissionResult: { score: 1 } } : {}),
          },
        });
      }
      const second = await source(german, 'City trips #02 · At the station.txt');
      await practice(german.id, second, 'old');
      await practice(german.id, await source(german, 'City trips #10 · Café.stop.pdf'), 'later');
      await practice(german.id, second, 'review', 'COMPLETED', true);
      await practice(german.id, second, 'retry', 'FAILED');
      await practice(german.id, second, 'no-result', 'COMPLETED');
      await practice(german.id, await source(german, 'City trips #0 · Zero.txt'), 'zero');
      await practice(german.id, await source(german, 'Free reading.txt'), 'ordinary');
      await practice(
        german.id,
        await source(german, 'A', ['City trips #1 · Mixed.txt', 'B.txt']),
        'mixed'
      );
      await practice(
        german.id,
        await source(german, 'Other #4 · Private.txt', undefined, other.id),
        'wrong-owner'
      );
      await practice(french.id, second, 'wrong-course');
      await practice(french.id, await source(french, 'City trips #2 · Café.txt'), 'bonjour');
      await practice(foreign.id, await source(foreign, 'Other #1 · Private.txt'), 'other');
      const series = await readPracticeSeries(db, ownerId);
      expect(series.size).toBe(2);
      expect(series.get(german.id)).toEqual([
        {
          name: 'City trips',
          lessons: [
            { number: 2, title: 'At the station', sessionId: 'review', completed: true },
            { number: 10, title: 'Café.stop', sessionId: 'later', completed: false },
          ],
        },
      ]);
      expect(series.get(french.id)).toEqual([
        {
          name: 'City trips',
          lessons: [{ number: 2, title: 'Café', sessionId: 'bonjour', completed: false }],
        },
      ]);
      await db.materialAnalysis.delete({ where: { id: second } });
      const remaining = await readPracticeSeries(db, ownerId);
      expect(remaining.get(german.id)?.[0]?.lessons.map((item) => item.number)).toEqual([10]);
    } finally {
      await instance.close();
    }
  },
  30_000
);
