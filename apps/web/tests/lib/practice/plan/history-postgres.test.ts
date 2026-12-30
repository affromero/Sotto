// @vitest-environment node
import { it, expect } from 'vitest';
import { readPracticeHistory } from '@/lib/practice/plan/history';
import { createSharedTestInstance } from '../../../helpers/setup/shared-instance';
import { privateSpeakingFixture } from '../../learning-map/private-speaking/fixtures';

it.skipIf(!process.env.SIDEDOOR_TEST_DATABASE_URL)(
  'counts seven active days in learner time and offers only a familiar reading from this course',
  async () => {
    const instance = await createSharedTestInstance('practice_plan');
    try {
      const db = instance.database;
      const { ownerId } = await instance.reset();
      const other = await db.user.create({ data: { email: 'another@example.test' } });
      async function createCourse(userId: string, targetLang: string) {
        const pair = { nativeLang: 'en', targetLang };
        const curriculum = await db.curriculum.upsert({
          where: { nativeLang_targetLang: pair },
          create: { ...pair, title: 'Language course' },
          update: {},
        });
        return db.course.create({ data: { userId, ...pair, curriculumId: curriculum.id } });
      }
      const course = await createCourse(ownerId, 'de');
      const french = await createCourse(ownerId, 'fr');
      const foreign = await createCourse(other.id, 'de');
      const reading = {
        courseId: course.id,
        kind: 'READING',
        status: 'COMPLETED',
        seed: 'practice',
        score: 1,
        practiceLevel: 'A1',
        items: [{ passageText: 'Der Zug kommt.', correctIndex: 0 }],
        completedAt: new Date('2026-03-08T05:55:00Z'),
      } as const;
      const later = new Date('2026-03-08T07:55:00Z');
      await db.practiceSession.createMany({
        data: [
          { ...reading, items: [...reading.items] },
          ...[foreign.id, french.id].map((courseId) => ({
            ...reading,
            courseId,
            completedAt: later,
            items: [{ passageText: 'Other course.' }],
          })),
          {
            ...reading,
            completedAt: later,
            practiceLevel: 'B2',
            items: [{ passageText: 'Too hard.' }],
          },
          { ...reading, completedAt: later, score: 0.4, items: [{ passageText: 'Too new.' }] },
          { ...reading, completedAt: later, status: 'ACTIVE', items: [] },
          { ...reading, completedAt: later, kind: 'FULL', items: [] },
          { ...reading, completedAt: new Date('2027-01-01'), items: [] },
          ...Array.from({ length: 70 }, () => ({
            ...reading,
            completedAt: new Date('2026-03-08T08:05:00Z'),
            kind: 'WRITING' as const,
            items: [],
          })),
          ...[1, 2, 3, 4, 5, 6].map((day) => ({
            ...reading,
            completedAt: new Date(Date.UTC(2026, 1, day, 20)),
            kind: 'VOCAB' as const,
            items: [],
          })),
        ],
      });
      const { assessment } = privateSpeakingFixture(ownerId, course.id);
      const pronunciation = { order: 0, targetPhrase: 'Hallo', translation: 'Hello' };
      const prompt = {
        order: 1,
        targetPhrase: 'Greet a friend',
        translation: '',
        learningObjectives: assessment,
      };
      for (const prompts of [[pronunciation], [prompt], [pronunciation, prompt]]) {
        await db.practiceSession.create({
          data: { ...reading, kind: 'SPEAKING', items: [], prompts: { create: prompts } },
        });
      }
      const now = new Date('2026-03-18T13:00:00Z');
      const scope = {
        userId: ownerId,
        courseId: course.id,
        level: 'A1',
        timeZone: 'America/Chicago',
      } as const;
      const result = await readPracticeHistory(db, scope, now);
      expect(result).toMatchObject({
        days: 7,
        counts: { READING: 3, VOCAB: 5, WRITING: 70, SPEAKING: 2 },
        communicative: 1,
        passage: 'Der Zug kommt.',
      });
      expect(JSON.stringify(result)).not.toMatch(/Other course|correctIndex|Too hard|Too new/);
      expect(await readPracticeHistory(db, { ...scope, courseId: foreign.id }, now)).toMatchObject({
        days: 0,
        passage: null,
      });
    } finally {
      await instance.close();
    }
  },
  30_000
);
