import type { Prisma } from '@/generated/prisma/client';
import { vocabularyStudyStateSchema } from '../../vocabulary/study-state';
import type { LearningDatabase } from '../database';
import { unseenVocabularyWhere } from './memory';

type VocabularyReader = Pick<LearningDatabase, 'learnerVocab'>;
const BATCH_SIZE = 8;

/** A weak word can still be scheduled for tomorrow. Only include reviews that have arrived. */
export function dueVocabularyWhere(now: Date) {
  return { lastReviewed: { not: null }, dueAt: { lte: now } };
}

async function studyWords(
  database: VocabularyReader,
  where: Prisma.LearnerVocabWhereInput,
  orderBy: Prisma.LearnerVocabOrderByWithRelationInput[],
  limit = BATCH_SIZE
) {
  const select = {
    id: true,
    lemma: true,
    translation: true,
    acceptedMeanings: true,
    lastReviewed: true,
    lapses: true,
  };
  const words: Prisma.LearnerVocabGetPayload<{ select: typeof select }>[] = [];
  const pageSize = Math.max(BATCH_SIZE, limit);
  let cursor: string | undefined;
  // Older imports can contain blank translations. Skip those rows without hiding later words.
  while (words.length < limit) {
    const page = await database.learnerVocab.findMany({
      where: { ...where, translation: { not: '' } },
      select,
      orderBy: [...orderBy, { id: 'asc' }],
      take: pageSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    words.push(...page.filter((word) => word.lemma.trim() && word.translation.trim()));
    if (page.length < pageSize) break;
    cursor = page.at(-1)!.id;
  }
  return words.slice(0, limit);
}

export async function unratedStudyWords(
  database: VocabularyReader,
  courseId: string,
  limit = BATCH_SIZE
) {
  const fresh = await studyWords(
    database,
    { courseId, ...unseenVocabularyWhere() },
    [{ createdAt: 'asc' }, { lemma: 'asc' }],
    limit
  );
  if (fresh.length) return fresh;
  return studyWords(database, { courseId, lastReviewed: null }, [{ createdAt: 'asc' }], limit);
}

// Only a finished practice batch advances the cursor. Keep it out of the learner's
// review history so that browsing familiar words cannot move a recall check.
async function reviewedStudyWords(database: LearningDatabase, courseId: string) {
  const last = await database.practiceSession.findFirst({
    where: {
      courseId,
      kind: 'VOCAB',
      seed: 'dictionary-v1',
      status: 'COMPLETED',
      vocabularyStudy: { path: ['practiceOnly'], equals: true },
    },
    select: { vocabularyStudy: true },
    orderBy: [{ completedAt: 'desc' }, { id: 'desc' }],
  });
  const cursor = last && vocabularyStudyStateSchema.parse(last.vocabularyStudy).reviewCursor;
  const base = { courseId, lastReviewed: { not: null } };
  const order = [{ lastReviewed: 'asc' as const }];
  if (!cursor) return studyWords(database, base, order);

  const lastReviewed = new Date(cursor.lastReviewed);
  const after = await studyWords(
    database,
    {
      courseId,
      OR: [{ lastReviewed: { gt: lastReviewed } }, { lastReviewed, id: { gt: cursor.wordId } }],
    },
    order
  );
  if (after.length === BATCH_SIZE) return after;
  const wrapped = await studyWords(
    database,
    {
      ...base,
      id: { notIn: after.map((word) => word.id) },
    },
    order,
    BATCH_SIZE - after.length
  );
  return [...after, ...wrapped];
}

export async function focusedStudyWords(
  database: LearningDatabase,
  courseId: string,
  focus: 'SWIPE' | 'DUE',
  now: Date
) {
  if (focus === 'DUE') {
    const words = await studyWords(database, { courseId, ...dueVocabularyWhere(now) }, [
      { dueAt: 'asc' },
      { mastery: 'asc' },
    ]);
    return { words };
  }
  const unrated = await unratedStudyWords(database, courseId);
  if (unrated.length) return { words: unrated };
  const words = await reviewedStudyWords(database, courseId);
  const last = words.at(-1);
  return {
    words,
    reviewCursor: last && { wordId: last.id, lastReviewed: last.lastReviewed!.toISOString() },
  };
}
