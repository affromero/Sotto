// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { startVocabularyStudy } from '@/lib/vocabulary/study-admission';
import { actOnVocabularyStudy } from '@/lib/vocabulary/study-actions';
import { getDueItems } from '@/lib/knowledge-graph';
import { resumePractice } from '@/lib/practice/resume';
import { saveLearningProgress as saveAuthorizedProgress } from '@/lib/learning/progress';
import { submitPractice } from '@/lib/practice/submission';
import { readDictionary } from '@/lib/vocabulary/dictionary';
import { authorizedLearnerExecution } from '../../helpers/runtime/provider-execution';
import {
  createSharedTestInstance,
  type SharedTestInstance,
} from '../../helpers/setup/shared-instance';

const boundary = vi.hoisted(() => ({ database: null as PrismaClient | null }));
vi.mock('@/lib/prisma', async () => {
  const { prismaTestBoundary } = await import('../../helpers/setup/shared-instance');
  const database = prismaTestBoundary(boundary);
  return { prisma: database, prismaUnfiltered: database };
});

const suite = process.env.SIDEDOOR_TEST_DATABASE_URL ? describe : describe.skip;
const saveLearningProgress = (
  kind: 'CLASS' | 'PRACTICE',
  id: string,
  userId: string,
  progress: Parameters<typeof saveAuthorizedProgress>[3]
) => saveAuthorizedProgress(kind, id, userId, progress, authorizedLearnerExecution(userId));
suite('owned dictionary study against PostgreSQL', () => {
  let instance: SharedTestInstance;
  let userId: string;
  let courseId: string;
  let wordId: string;
  beforeAll(async () => {
    instance = await createSharedTestInstance('dictionary_study');
    boundary.database = instance.database;
  });
  afterAll(async () => {
    boundary.database = null;
    await instance?.close();
  });
  beforeEach(async () => {
    ({ ownerId: userId } = await instance.reset());
    const curriculum = await instance.database.curriculum.upsert({
      where: { nativeLang_targetLang: { nativeLang: 'en', targetLang: 'de' } },
      create: { nativeLang: 'en', targetLang: 'de', title: 'Study fixture' },
      update: {},
    });
    courseId = (
      await instance.database.course.create({
        data: {
          userId,
          curriculumId: curriculum.id,
          nativeLang: 'en',
          targetLang: 'de',
          vocabularySupport: 'MEANING_RECALL',
        },
      })
    ).id;
    wordId = (
      await instance.database.learnerVocab.create({
        data: {
          courseId,
          lemma: 'Bahnhof',
          translation: 'station',
          acceptedMeanings: ['train station'],
        },
      })
    ).id;
    await instance.database.learnerVocab.create({
      data: { courseId, lemma: 'Fahrkarte', translation: 'ticket' },
    });
  });

  const execution = () => authorizedLearnerExecution(userId);
  const start = (mode: 'FLASHCARDS' | 'MEANING_RECALL' | 'WORD_RECALL' = 'MEANING_RECALL') =>
    startVocabularyStudy(courseId, execution(), {
      requestId: randomUUID(),
      mode,
      wordIds: [wordId],
    });
  const answer = (sessionId: string, itemId: string, value: string, revision = 0) =>
    actOnVocabularyStudy(sessionId, execution(), {
      action: 'ANSWER',
      itemId,
      answer: value,
      expectedRevision: revision,
    });

  it('starts without AI configuration or changing exposure, mastery, or due history', async () => {
    const before = await instance.database.learnerVocab.findUniqueOrThrow({
      where: { id: wordId },
    });
    expect((await getDueItems(courseId)).vocab).toEqual([]);
    const session = await startVocabularyStudy(courseId, execution(), { requestId: randomUUID() });
    expect(session.mode).toBe('MEANING_RECALL');
    expect(session.cards).toHaveLength(2);
    expect(JSON.stringify(session)).not.toContain('train station');
    expect(
      await instance.database.learnerVocab.findUniqueOrThrow({ where: { id: wordId } })
    ).toMatchObject({
      mastery: 0,
      reps: 0,
      lastReviewed: null,
      introducedAt: null,
      dueAt: before.dueAt,
    });
    expect(await instance.database.learnerReviewEvent.count({ where: { courseId } })).toBe(0);
  });

  it('freezes accepted meanings and journals the first recalled answer once', async () => {
    const session = await start();
    await instance.database.learnerVocab.update({
      where: { id: wordId },
      data: { acceptedMeanings: ['railway station'] },
    });
    const first = await answer(session.sessionId, session.cards[0]!.id, 'train station');
    expect(first.cards[0]!.feedback).toMatchObject({ correct: true, answer: 'train station' });
    expect(await answer(session.sessionId, session.cards[0]!.id, 'train station')).toEqual(first);
    await expect(
      answer(session.sessionId, session.cards[0]!.id, 'railway station', 1)
    ).rejects.toThrow('already has feedback');
    const events = await instance.database.learnerReviewEvent.findMany({ where: { courseId } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      assessment: 'MEANING_RECALL',
      practiceSessionId: session.sessionId,
      vocabId: wordId,
      quality: 1,
      questionIds: [session.cards[0]!.id],
    });
    const word = await instance.database.learnerVocab.findUniqueOrThrow({ where: { id: wordId } });
    expect(word.reps).toBe(1);
    expect(word.mastery).toBeGreaterThan(0);
    expect(word.introducedAt).not.toBeNull();
    const completed = await actOnVocabularyStudy(session.sessionId, execution(), {
      action: 'COMPLETE',
      expectedRevision: first.progressRevision,
    });
    expect(completed.receipt).toMatchObject({
      score: 1,
      correct: 1,
      total: 1,
      reviewed: 1,
      studied: 0,
    });
    expect(
      await actOnVocabularyStudy(session.sessionId, execution(), {
        action: 'COMPLETE',
        expectedRevision: 0,
      })
    ).toEqual(completed);
    expect(await instance.database.learnerReviewEvent.count({ where: { courseId } })).toBe(1);
  });

  it('serializes simultaneous answers without duplicate review evidence', async () => {
    const session = await start();
    const responses = await Promise.all([
      answer(session.sessionId, session.cards[0]!.id, 'station'),
      answer(session.sessionId, session.cards[0]!.id, 'station'),
    ]);
    expect(responses[0]).toEqual(responses[1]);
    expect(await instance.database.learnerReviewEvent.count({ where: { courseId } })).toBe(1);
  });

  it('saves the first draft and resumes without exposing private answer keys', async () => {
    const session = await start();
    const itemId = session.cards[0]!.id;
    expect(
      await saveLearningProgress('PRACTICE', session.sessionId, userId, {
        expectedRevision: 0,
        writingDrafts: { [itemId]: 'my remembered meaning' },
      })
    ).toBe(1);
    const saved = await resumePractice(session.sessionId, userId);
    expect(saved).toMatchObject({
      status: 'ready_vocabulary',
      progressRevision: 1,
      writingDrafts: { [itemId]: 'my remembered meaning' },
    });
    expect(JSON.stringify(saved)).not.toContain('train station');
    await expect(submitPractice(session.sessionId, userId, [])).rejects.toThrow('saved study');
    await answer(session.sessionId, itemId, 'station', 1);
    await expect(
      saveLearningProgress('PRACTICE', session.sessionId, userId, {
        expectedRevision: 2,
        writingDrafts: { [itemId]: 'new meaning' },
      })
    ).rejects.toThrow('different study material');
  });

  it('distinguishes imported, studied, and assessed vocabulary in the dictionary', async () => {
    const imported = await readDictionary(courseId, userId, {});
    expect(imported.counts).toEqual({
      hasStudyWords: true,
      unseen: 2,
      due: 0,
      strong: 0,
      total: 2,
      nextDueAt: null,
      delayedRecall: { correct: 0, total: 0 },
    });
    expect(imported.words.every((word) => word.state === 'unseen' && word.dueAt === null)).toBe(
      true
    );
    const study = await start('FLASHCARDS');
    await actOnVocabularyStudy(study.sessionId, execution(), {
      action: 'REVEAL',
      itemId: study.cards[0]!.id,
      expectedRevision: 0,
    });
    const seen = await readDictionary(courseId, userId, { search: 'Bahnhof' });
    expect(seen.words[0]).toMatchObject({ state: 'introduced', reviews: 0, dueAt: null });
    const recall = await start();
    await answer(recall.sessionId, recall.cards[0]!.id, 'station');
    const assessed = await readDictionary(courseId, userId, { search: 'Bahnhof' });
    expect(assessed.words[0]).toMatchObject({ state: 'learning', reviews: 1 });
    expect(assessed.words[0]!.dueAt).not.toBeNull();
    const missed = await start();
    await answer(missed.sessionId, missed.cards[0]!.id, 'forgotten');
    const afterMiss = await readDictionary(courseId, userId, { search: 'Bahnhof' });
    expect(afterMiss.words[0]).toMatchObject({ reviews: 2, lastReviewed: expect.any(String) });
    expect(
      await instance.database.learnerVocab.findUniqueOrThrow({ where: { id: wordId } })
    ).toMatchObject({ reps: 0 });
    await expect(readDictionary(courseId, 'another-learner', {})).rejects.toThrow(
      'Course not found'
    );
  });

  it('separates due checks and delayed recall from early practice, fresh words and self-ratings', async () => {
    const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const db = instance.database;
    await db.learnerVocab.update({
      where: { id: wordId },
      data: { lastReviewed: yesterday, dueAt: yesterday, mastery: 0.9 },
    });
    await db.learnerVocab.create({
      data: {
        courseId,
        lemma: 'Zug',
        translation: 'train',
        lastReviewed: yesterday,
        dueAt: tomorrow,
      },
    });
    const overview = await readDictionary(courseId, userId, { search: 'unrelated' });
    expect(overview.total).toBe(0);
    expect(overview.counts).toMatchObject({
      total: 3,
      due: 1,
      unseen: 1,
      nextDueAt: tomorrow.toISOString(),
    });
    const request = { requestId: randomUUID(), focus: 'DUE' };
    const due = await startVocabularyStudy(courseId, execution(), request);
    expect((await readDictionary(courseId, userId, {})).resumeSessionId).toBe(due.sessionId);
    expect(due.cards.map((card) => card.prompt)).toEqual(['Bahnhof']);
    expect(due.focus).toBe('DUE');
    const other = await startVocabularyStudy(courseId, execution(), {
      ...request,
      requestId: randomUUID(),
    });
    await answer(due.sessionId, due.cards[0]!.id, 'station');
    const scheduled = await db.learnerVocab.findUniqueOrThrow({ where: { id: wordId } });
    const late = await answer(other.sessionId, other.cards[0]!.id, 'forgotten');
    expect(late.cards[0]!.feedback).toMatchObject({ correct: false, scheduleUnchanged: true });
    expect(await db.learnerVocab.findUniqueOrThrow({ where: { id: wordId } })).toEqual(scheduled);
    expect(await db.learnerReviewEvent.count({ where: { courseId } })).toBe(1);
    await expect(
      startVocabularyStudy(courseId, execution(), { ...request, requestId: randomUUID() })
    ).rejects.toThrow('No words with meanings are due');
    await expect(
      startVocabularyStudy(courseId, execution(), { requestId: request.requestId })
    ).rejects.toThrow('different study');
    const early = await start();
    await answer(early.sessionId, early.cards[0]!.id, 'station');
    await db.learnerVocab.update({ where: { id: wordId }, data: { lastReviewed: yesterday } });
    const swipe = await start('FLASHCARDS');
    await actOnVocabularyStudy(swipe.sessionId, execution(), {
      action: 'RATE',
      rating: 'KNOWN',
      itemId: swipe.cards[0]!.id,
      expectedRevision: 0,
    });
    const reveal = await start('WORD_RECALL');
    await actOnVocabularyStudy(reveal.sessionId, execution(), {
      action: 'REVEAL',
      itemId: reveal.cards[0]!.id,
      expectedRevision: 0,
    });
    const dictionary = await readDictionary(courseId, userId, { state: 'strong' });
    expect(dictionary.counts.delayedRecall).toEqual({ correct: 1, total: 2 });
  });

  it('records only one lapse for two open due checks but allows a newly admitted retry', async () => {
    const db = instance.database;
    const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await db.learnerVocab.update({
      where: { id: wordId },
      data: { lastReviewed: yesterday, dueAt: yesterday },
    });
    const open = () =>
      startVocabularyStudy(courseId, execution(), { requestId: randomUUID(), focus: 'DUE' });
    const reveal = (study: Awaited<ReturnType<typeof open>>) =>
      actOnVocabularyStudy(study.sessionId, execution(), {
        action: 'REVEAL',
        itemId: study.cards[0]!.id,
        expectedRevision: 0,
      });
    const first = await open();
    const other = await open();
    await reveal(first);
    const lapsed = await db.learnerVocab.findUniqueOrThrow({ where: { id: wordId } });
    expect(lapsed.lapses).toBe(1);
    expect(lapsed.dueAt).toEqual(lapsed.lastReviewed);

    const late = await reveal(other);
    expect(late.cards[0]!.feedback).toMatchObject({
      correct: false,
      outcome: 'REVEALED',
      scheduleUnchanged: true,
    });
    expect(await reveal(other)).toEqual(late);
    expect(await db.learnerVocab.findUniqueOrThrow({ where: { id: wordId } })).toEqual(lapsed);
    expect(await db.learnerReviewEvent.count({ where: { vocabId: wordId } })).toBe(1);

    const retry = await open();
    const corrected = await answer(retry.sessionId, retry.cards[0]!.id, 'station');
    expect(corrected.cards[0]!.feedback?.correct).toBe(true);
    expect(corrected.cards[0]!.feedback?.scheduleUnchanged).toBeUndefined();
    expect(await db.learnerReviewEvent.count({ where: { vocabId: wordId } })).toBe(2);
    expect(await db.learnerVocab.findUniqueOrThrow({ where: { id: wordId } })).toMatchObject({
      lapses: 1,
      reps: 1,
      intervalDays: 1,
    });
  });

  it('keeps course notes resumable even when another practice starts later', async () => {
    await instance.database.courseNote.create({ data: { courseId, body: 'Am Bahnhof.' } });
    const study = await startVocabularyStudy(courseId, execution(), {
      requestId: randomUUID(),
      mode: 'MEANING_RECALL',
      courseNotesOnly: true,
    });
    const other = await start();
    expect((await readDictionary(courseId, userId, {})).resumeSessionId).toBe(other.sessionId);
    const scoped = () => readDictionary(courseId, userId, { scope: 'notes' });
    expect((await scoped()).resumeSessionId).toBe(study.sessionId);
    const result = await answer(study.sessionId, study.cards[0]!.id, 'station');
    await actOnVocabularyStudy(study.sessionId, execution(), {
      action: 'COMPLETE',
      expectedRevision: result.progressRevision,
    });
    expect((await scoped()).resumeSessionId).toBeUndefined();
  });

  it('cycles across all reviewed words without moving their dates or repeating a card within a batch', async () => {
    const db = instance.database;
    await db.learnerVocab.createMany({
      data: Array.from({ length: 9 }, (_, index) => ({
        courseId,
        lemma: `Wort ${index}`,
        translation: `word ${index}`,
      })),
    });
    await db.learnerVocab.updateMany({
      where: { courseId },
      data: { lastReviewed: new Date('2026-01-01'), mastery: 0.2 },
    });
    const read = () => db.learnerVocab.findMany({ where: { courseId }, orderBy: { id: 'asc' } });
    const before = await read();
    const shown: string[] = [];
    for (let batch = 0; batch < 3; batch++) {
      const request = { requestId: randomUUID(), focus: 'SWIPE', mode: 'FLASHCARDS' };
      let study = await startVocabularyStudy(courseId, execution(), request);
      expect(study.practiceOnly).toBe(true);
      expect(study.cards).toHaveLength(8);
      for (const card of study.cards) {
        shown.push(card.prompt);
        study = await actOnVocabularyStudy(study.sessionId, execution(), {
          action: 'RATE',
          itemId: card.id,
          rating: 'KNOWN',
          expectedRevision: study.progressRevision,
        });
      }
      expect(study.receipt?.reviewed).toBe(0);
      expect(await startVocabularyStudy(courseId, execution(), request)).toEqual(study);
    }
    expect(shown).toEqual(Array.from({ length: 24 }, (_, index) => before[index % 11]!.lemma));
    expect(await read()).toEqual(before);
    expect(await db.learnerReviewEvent.count({ where: { courseId } })).toBe(0);
  });

  it.each([
    { scope: 'selection', rating: 'KNOWN', recall: 'platform' },
    { scope: 'notes', rating: 'UNKNOWN', recall: 'station' },
  ] as const)(
    'schedules only the new word in a mixed $scope flashcard set',
    async ({ scope, rating, recall }) => {
      const db = instance.database;
      const first = await start();
      await answer(first.sessionId, first.cards[0]!.id, recall);
      const reviewed = () => db.learnerVocab.findUniqueOrThrow({ where: { id: wordId } });
      const before = await reviewed();
      const fresh = await db.learnerVocab.findFirstOrThrow({
        where: { courseId, lemma: 'Fahrkarte' },
      });
      if (scope === 'notes')
        await db.courseNote.create({
          data: { courseId, body: 'Am Bahnhof eine Fahrkarte kaufen.' },
        });
      const request = {
        requestId: randomUUID(),
        mode: 'FLASHCARDS',
        ...(scope === 'notes' ? { courseNotesOnly: true } : { wordIds: [wordId, fresh.id] }),
      };
      let study = await startVocabularyStudy(courseId, execution(), request);
      expect(study.cards).toHaveLength(2);
      const freshRating = rating === 'KNOWN' ? 'UNKNOWN' : 'KNOWN';
      for (const card of study.cards) {
        study = await actOnVocabularyStudy(study.sessionId, execution(), {
          action: 'RATE',
          itemId: card.id,
          rating: card.prompt === 'Bahnhof' ? rating : freshRating,
          expectedRevision: study.progressRevision,
        });
      }
      const saved = await startVocabularyStudy(courseId, execution(), request);
      expect(saved.ratingSummary).toEqual({ known: 1, unknown: 1, studied: 0 });
      expect(await reviewed()).toEqual(before);
      expect(saved.cards.find((card) => card.prompt === 'Bahnhof')?.feedback).toMatchObject({
        selfRating: rating,
        scheduleUnchanged: true,
      });
      expect(
        await db.learnerReviewEvent.findMany({
          where: { practiceSessionId: study.sessionId },
          select: { vocabId: true, assessment: true },
        })
      ).toEqual([{ vocabId: fresh.id, assessment: 'FLASHCARD_SELF_ASSESSMENT' }]);
    }
  );

  it('keeps words awaiting a meaning editable without offering impossible practice', async () => {
    const db = instance.database;
    await db.learnerVocab.updateMany({ where: { courseId }, data: { translation: '' } });
    await db.learnerVocab.update({
      where: { id: wordId },
      data: { translation: ' \u00a0\u3000', lastReviewed: new Date(0), dueAt: new Date(1) },
    });
    const incomplete = await readDictionary(courseId, userId, {});
    expect(incomplete.words.map((word) => word.lemma)).toEqual(['Bahnhof', 'Fahrkarte']);
    expect(incomplete.counts).toMatchObject({ total: 2, hasStudyWords: false, unseen: 0, due: 0 });
    expect((await readDictionary(courseId, userId, { state: 'due' })).total).toBe(0);
    expect((await readDictionary(courseId, userId, { state: 'unseen' })).total).toBe(0);
    await expect(start()).rejects.toThrow('Add a dictionary meaning');
    await db.learnerVocab.update({ where: { id: wordId }, data: { translation: 'station' } });
    const filtered = await readDictionary(courseId, userId, { search: 'unmatched' });
    expect(filtered.total).toBe(0);
    expect(filtered.counts).toMatchObject({ total: 2, hasStudyWords: true, due: 1, unseen: 0 });
    const due = await startVocabularyStudy(courseId, execution(), {
      requestId: randomUUID(),
      focus: 'DUE',
      mode: 'MEANING_RECALL',
    });
    expect(due.cards.map((card) => card.prompt)).toEqual(['Bahnhof']);
  });

  it('builds a mixed exercise past incomplete saved targets before ranking the words', async () => {
    await instance.database.learnerVocab.createMany({
      data: Array.from({ length: 16 }, (_, index) => ({
        courseId,
        lemma: `A ${index}`,
        translation: index % 2 ? '' : '   ',
        createdAt: new Date(0),
      })),
    });
    const dictionary = await readDictionary(courseId, userId, {});
    expect(dictionary.counts).toMatchObject({ total: 18, hasStudyWords: true, unseen: 2 });
    const study = await startVocabularyStudy(courseId, execution(), { requestId: randomUUID() });
    expect(study.cards.map((card) => card.prompt).sort()).toEqual(['Bahnhof', 'Fahrkarte']);
  });

  it('swipes fresh words past a weak frontier and saves the last rating and receipt atomically', async () => {
    const db = instance.database;
    await db.learnerVocab.update({
      where: { id: wordId },
      data: { lastReviewed: new Date(), mastery: 0 },
    });
    await db.learnerVocab.create({
      data: { courseId, lemma: 'Leer', translation: '   ', createdAt: new Date(0) },
    });
    const request = { requestId: randomUUID(), focus: 'SWIPE', mode: 'FLASHCARDS' };
    const study = await startVocabularyStudy(courseId, execution(), request);
    const other = await startVocabularyStudy(courseId, execution(), {
      ...request,
      requestId: randomUUID(),
    });
    expect(study.cards.map((card) => card.prompt)).toEqual(['Fahrkarte']);
    const rate = {
      action: 'RATE',
      itemId: study.cards[0]!.id,
      rating: 'UNKNOWN',
      expectedRevision: 0,
    };
    const rated = await actOnVocabularyStudy(study.sessionId, execution(), rate);
    expect((await readDictionary(courseId, userId, {})).resumeSessionId).toBe(other.sessionId);
    expect(rated.receipt).toMatchObject({ score: null, total: 1, reviewed: 0 });
    expect(rated.ratingSummary?.unknown).toBe(1);
    expect(await actOnVocabularyStudy(study.sessionId, execution(), rate)).toEqual(rated);
    expect(await startVocabularyStudy(courseId, execution(), request)).toEqual(rated);
    await actOnVocabularyStudy(other.sessionId, execution(), {
      ...rate,
      itemId: other.cards[0]!.id,
    });
    expect((await readDictionary(courseId, userId, {})).resumeSessionId).toBeUndefined();
    expect(await db.learnerReviewEvent.count({ where: { courseId } })).toBe(1);
    const practice = await startVocabularyStudy(courseId, execution(), {
      ...request,
      requestId: randomUUID(),
    });
    expect(practice).toMatchObject({ focus: 'SWIPE', practiceOnly: true });
    expect(practice.cards).toHaveLength(2);
    const before = await db.learnerVocab.findUniqueOrThrow({ where: { id: wordId } });
    const result = await actOnVocabularyStudy(practice.sessionId, execution(), {
      ...rate,
      itemId: practice.cards.find((card) => card.prompt === 'Bahnhof')!.id,
    });
    expect(result.receipt).toBeNull();
    expect(result.ratingSummary?.unknown).toBe(1);
    expect(await db.learnerVocab.findUniqueOrThrow({ where: { id: wordId } })).toEqual(before);
    expect(await db.learnerReviewEvent.count({ where: { courseId } })).toBe(1);
  });

  it('records flashcard exposure without mastery and requires a separate assessed attempt', async () => {
    const session = await start('FLASHCARDS');
    const revealed = await actOnVocabularyStudy(session.sessionId, execution(), {
      action: 'REVEAL',
      itemId: session.cards[0]!.id,
      expectedRevision: 0,
    });
    expect(revealed.cards[0]!.feedback).toMatchObject({ outcome: 'STUDIED', correct: null });
    const word = await instance.database.learnerVocab.findUniqueOrThrow({ where: { id: wordId } });
    expect(word).toMatchObject({ mastery: 0, reps: 0, lastReviewed: null });
    expect(word.introducedAt).not.toBeNull();
    expect(await instance.database.learnerReviewEvent.count({ where: { courseId } })).toBe(0);
    await expect(answer(session.sessionId, session.cards[0]!.id, 'station', 1)).rejects.toThrow(
      'already has feedback'
    );
    const receipt = await actOnVocabularyStudy(session.sessionId, execution(), {
      action: 'COMPLETE',
      expectedRevision: revealed.progressRevision,
    });
    expect(receipt.receipt).toMatchObject({ score: null, reviewed: 0, studied: 1 });
    const recall = await start();
    expect(
      (await answer(recall.sessionId, recall.cards[0]!.id, 'station')).cards[0]!.feedback?.correct
    ).toBe(true);
  });

  it.each(['KNOWN', 'UNKNOWN'] as const)(
    'records a %s self-rating once, preserves it on resume, and updates the review schedule',
    async (rating) => {
      const study = await start('FLASHCARDS');
      const action = { action: 'RATE', itemId: study.cards[0]!.id, rating, expectedRevision: 0 };
      const rated = await actOnVocabularyStudy(study.sessionId, execution(), action);
      expect(rated.cards[0]!.feedback).toMatchObject({ outcome: 'STUDIED', selfRating: rating });
      const retried = await actOnVocabularyStudy(study.sessionId, execution(), action);
      expect(retried.cards[0]!.feedback?.selfRating).toBe(rating);
      await expect(
        actOnVocabularyStudy(study.sessionId, execution(), {
          ...action,
          rating: rating === 'KNOWN' ? 'UNKNOWN' : 'KNOWN',
        })
      ).rejects.toThrow('already has feedback');
      const resumed = await resumePractice(study.sessionId, userId);
      expect(resumed).toMatchObject({
        ratingSummary: {
          known: Number(rating === 'KNOWN'),
          unknown: Number(rating === 'UNKNOWN'),
          studied: 0,
        },
        cards: [{ feedback: { selfRating: rating } }],
      });
      const events = await instance.database.learnerReviewEvent.findMany({ where: { courseId } });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        assessment: 'FLASHCARD_SELF_ASSESSMENT',
        quality: rating === 'KNOWN' ? 1 : 0,
      });
      expect(
        (await instance.database.learnerVocab.findUniqueOrThrow({ where: { id: wordId } }))
          .lastReviewed
      ).not.toBeNull();
    }
  );

  it('enforces the migrated flashcard and refill constraints in PostgreSQL', async () => {
    const study = await start('FLASHCARDS');
    await actOnVocabularyStudy(study.sessionId, execution(), {
      action: 'RATE',
      itemId: study.cards[0]!.id,
      rating: 'KNOWN',
      expectedRevision: 0,
    });
    await expect(
      instance.database.flashcardRating.update({
        where: {
          practiceSessionId_cardId: {
            practiceSessionId: study.sessionId,
            cardId: study.cards[0]!.id,
          },
        },
        data: { rating: 'INVALID' },
      })
    ).rejects.toThrow(/FlashcardRating_rating_check/);
    const event = await instance.database.learnerReviewEvent.findFirstOrThrow({
      where: { courseId },
    });
    await expect(
      instance.database.learnerReviewEvent.update({
        where: { sequence: event.sequence },
        data: { assessment: 'INVALID' },
      })
    ).rejects.toThrow(/LearnerReviewEvent_assessment_check/);
    await expect(
      instance.database.flashcardExample.create({
        data: {
          practiceSessionId: study.sessionId,
          courseId,
          cardId: study.cards[0]!.id,
          sourceHash: 'hash',
          operationId: randomUUID(),
          status: 'INVALID',
        },
      })
    ).rejects.toThrow(/FlashcardExample_status_check/);
    await expect(
      instance.database.vocabularyRefill.create({
        data: {
          courseId,
          generation: 1,
          operationId: randomUUID(),
          sourceHash: 'hash',
          status: 'INVALID',
        },
      })
    ).rejects.toThrow(/VocabularyRefill_status_check/);
    expect(
      (await instance.database.flashcardRating.findFirstOrThrow({ where: { courseId } })).rating
    ).toBe('KNOWN');
  });

  it('retains the self-rating when its dictionary word is deleted', async () => {
    const study = await start('FLASHCARDS');
    await actOnVocabularyStudy(study.sessionId, execution(), {
      action: 'RATE',
      itemId: study.cards[0]!.id,
      rating: 'UNKNOWN',
      expectedRevision: 0,
    });
    await instance.database.learnerVocab.delete({ where: { id: wordId } });
    expect(await resumePractice(study.sessionId, userId)).toMatchObject({
      ratingSummary: { known: 0, unknown: 1, studied: 0 },
      cards: [{ feedback: { selfRating: 'UNKNOWN' } }],
    });
  });

  it('does not retroactively rate a legacy flashcard reveal', async () => {
    const study = await start('FLASHCARDS');
    await actOnVocabularyStudy(study.sessionId, execution(), {
      action: 'REVEAL',
      itemId: study.cards[0]!.id,
      expectedRevision: 0,
    });
    await expect(
      actOnVocabularyStudy(study.sessionId, execution(), {
        action: 'RATE',
        itemId: study.cards[0]!.id,
        rating: 'UNKNOWN',
        expectedRevision: 0,
      })
    ).rejects.toThrow('already has feedback');
    expect(await instance.database.learnerReviewEvent.count({ where: { courseId } })).toBe(0);
    expect(
      await instance.database.flashcardRating.count({
        where: { practiceSessionId: study.sessionId },
      })
    ).toBe(0);
  });

  it('accepts only one of two conflicting concurrent self-ratings', async () => {
    const study = await start('FLASHCARDS');
    const result = await Promise.allSettled(
      ['KNOWN', 'UNKNOWN'].map((rating) =>
        actOnVocabularyStudy(study.sessionId, execution(), {
          action: 'RATE',
          itemId: study.cards[0]!.id,
          rating,
          expectedRevision: 0,
        })
      )
    );
    expect(result.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    expect(result.filter((item) => item.status === 'rejected')).toHaveLength(1);
    expect(
      await instance.database.flashcardRating.count({
        where: { practiceSessionId: study.sessionId },
      })
    ).toBe(1);
    expect(await instance.database.learnerReviewEvent.count({ where: { courseId } })).toBe(1);
  });

  it('treats answer reveal as a miss and prevents correcting it for additional credit', async () => {
    const session = await start();
    const revealed = await actOnVocabularyStudy(session.sessionId, execution(), {
      action: 'REVEAL',
      itemId: session.cards[0]!.id,
      expectedRevision: 0,
    });
    expect(revealed.cards[0]!.feedback).toMatchObject({ outcome: 'REVEALED', correct: false });
    await expect(answer(session.sessionId, session.cards[0]!.id, 'station', 1)).rejects.toThrow(
      'already has feedback'
    );
    const events = await instance.database.learnerReviewEvent.findMany({ where: { courseId } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ assessment: 'MEANING_RECALL', quality: 0 });
  });

  it('replays admission with its original preference and rejects reused or discarded identities', async () => {
    const requestId = randomUUID();
    const original = await startVocabularyStudy(courseId, execution(), { requestId });
    await instance.database.course.update({
      where: { id: courseId },
      data: { vocabularySupport: 'WORD_RECALL' },
    });
    expect(await startVocabularyStudy(courseId, execution(), { requestId })).toEqual(original);
    await expect(
      startVocabularyStudy(courseId, execution(), { requestId, mode: 'WORD_RECALL' })
    ).rejects.toThrow('different study');
    await instance.database.practiceSession.delete({ where: { id: requestId } });
    await expect(startVocabularyStudy(courseId, execution(), { requestId })).rejects.toThrow(
      'discarded'
    );
  });

  it('rejects another learner and words outside the owned dictionary', async () => {
    await expect(
      startVocabularyStudy(courseId, authorizedLearnerExecution('another-learner'), {
        requestId: randomUUID(),
      })
    ).rejects.toThrow('Course not found');
    await expect(
      startVocabularyStudy(courseId, execution(), {
        requestId: randomUUID(),
        wordIds: ['not-an-owned-word'],
      })
    ).rejects.toThrow('not available');
    const session = await start();
    await expect(
      actOnVocabularyStudy(session.sessionId, authorizedLearnerExecution('another-learner'), {
        action: 'REVEAL',
        itemId: session.cards[0]!.id,
        expectedRevision: 0,
      })
    ).rejects.toThrow('not found');
  });
});
