import { dictionaryQuerySchema, dictionaryWordSchema } from '@sotto/shared';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '../prisma';
import { dueVocabularyWhere, studyWordFilter } from '../learning/vocabulary/study-queue';
import { reviewSnapshotSchema } from '../learning/review/events';
import {
  introducedVocabularyWhere,
  unseenVocabularyWhere,
  isVocabularyIntroduced,
} from '../learning/vocabulary/memory';
import { VocabularyStudyNotFound } from './study-state';
import { sourceTextHash } from './index-state';
import { reconcileVocabularyIndex } from './index-reconciliation';
import { sottoTransaction } from '../sidedoor/access/state/transaction';
import { prismaUnfiltered } from '../prisma';
import { canonicalVocabularySourceSchema } from './source/snapshot';
import { decodeVocabularySourceQuote } from './source/publication';

/** Only score recall checks separated from the preceding recorded review by at least a day. */
async function readDelayedRecall(courseId: string) {
  const checks = await prisma.learnerReviewEvent.findMany({
    where: {
      courseId,
      vocabId: { not: null },
      assessment: { in: ['MEANING_RECALL', 'WORD_RECALL', 'LISTENING_RECALL'] },
    },
    orderBy: [{ reviewedAt: 'desc' }, { sequence: 'desc' }],
    take: 100,
    select: { before: true, reviewedAt: true, quality: true },
  });
  let correct = 0;
  let total = 0;
  for (const check of checks) {
    const snapshot = reviewSnapshotSchema.safeParse(check.before);
    if (!snapshot.success || !snapshot.data.lastReviewed) continue;
    const elapsed = check.reviewedAt.getTime() - Date.parse(snapshot.data.lastReviewed);
    if (elapsed < 24 * 60 * 60 * 1000) continue;
    total++;
    if (check.quality === 1) correct++;
  }
  return { correct, total };
}

export async function readDictionary(courseId: string, userId: string, input: unknown) {
  const query = dictionaryQuerySchema.parse(input);
  const course = await prisma.course.findFirst({
    where: { id: courseId, userId },
    select: { id: true, vocabularySupport: true, nativeLang: true, targetLang: true },
  });
  if (!course) throw new VocabularyStudyNotFound('Course not found.');
  const running = await prisma.materialVocabularyIndex.findMany({
    where: { courseId, status: 'ACTIVE' },
    select: { id: true },
  });
  for (const index of running)
    await sottoTransaction(prismaUnfiltered, (database) =>
      reconcileVocabularyIndex(database, index.id, userId)
    );
  const now = new Date();
  const eligible = await studyWordFilter(prisma, { courseId });
  const unseenWords = { ...eligible, ...unseenVocabularyWhere() };
  const dueWords = { ...eligible, ...dueVocabularyWhere(now) };
  const introduced = introducedVocabularyWhere();
  const filters: Prisma.LearnerVocabWhereInput[] = [{ courseId }];
  if (query.search)
    filters.push({
      OR: [
        { lemma: { contains: query.search, mode: 'insensitive' } },
        { translation: { contains: query.search, mode: 'insensitive' } },
      ],
    });
  if (query.state === 'unseen') filters.push(unseenWords);
  if (query.state === 'due') filters.push(dueWords);
  if (query.state === 'strong') filters.push({ mastery: { gte: 0.85 } });
  if (query.state === 'learning') filters.push(introduced, { mastery: { lt: 0.85 } });
  const where = { AND: filters };
  const [
    rows,
    total,
    unseen,
    due,
    strong,
    courseTotal,
    available,
    next,
    delayedRecall,
    resume,
    materials,
  ] = await Promise.all([
    prisma.learnerVocab.findMany({
      where,
      orderBy: [{ lemma: 'asc' }, { id: 'asc' }],
      take: 40,
      skip: (query.page - 1) * 40,
      include: {
        sources: {
          select: {
            materialId: true,
            startOffset: true,
            endOffset: true,
            quote: true,
            quoteBytes: true,
            meaning: true,
            material: { select: { name: true } },
            chunk: { select: { index: { select: { protocol: true } } } },
          },
          orderBy: { startOffset: 'asc' },
          take: 10,
        },
        _count: { select: { sources: true, reviewEvents: true } },
      },
    }),
    prisma.learnerVocab.count({ where }),
    prisma.learnerVocab.count({ where: { courseId, ...unseenWords } }),
    prisma.learnerVocab.count({ where: { courseId, ...dueWords } }),
    prisma.learnerVocab.count({ where: { courseId, mastery: { gte: 0.85 } } }),
    filters.length > 1 ? prisma.learnerVocab.count({ where: { courseId } }) : null,
    prisma.learnerVocab.findFirst({ where: { courseId, ...eligible }, select: { id: true } }),
    prisma.learnerVocab.findFirst({
      where: { courseId, ...eligible, lastReviewed: { not: null }, dueAt: { gt: now } },
      orderBy: { dueAt: 'asc' },
      select: { dueAt: true },
    }),
    readDelayedRecall(courseId),
    prisma.practiceSession.findFirst({
      where: {
        courseId,
        course: { userId },
        kind: 'VOCAB',
        status: 'ACTIVE',
        seed: 'dictionary-v1',
        ...(query.scope === 'notes' && {
          vocabularyStudy: { path: ['courseNotesOnly'], equals: true },
        }),
      },
      select: { id: true },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    }),
    prisma.courseMaterial.findMany({
      where: { courseId, userId, originalUrl: { not: null } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        extractedText: true,
        originalUrl: true,
        originalSha256: true,
        processingRevision: true,
        processingStatus: true,
        createdAt: true,
        vocabularyIndexes: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: {
            chunks: {
              where: { status: { not: 'SPLIT' } },
              select: { status: true, _count: { select: { sources: true } } },
            },
          },
        },
      },
    }),
  ]);
  return {
    ...(resume && { resumeSessionId: resume.id }),
    words: rows.map((word) =>
      dictionaryWordSchema.parse({
        ...word,
        reviews: word._count.reviewEvents,
        state: !isVocabularyIntroduced(word)
          ? 'unseen'
          : !word.lastReviewed
            ? 'introduced'
            : word.dueAt <= now
              ? 'due'
              : word.mastery >= 0.85
                ? 'strong'
                : 'learning',
        dueAt: word.lastReviewed ? word.dueAt.toISOString() : null,
        lastReviewed: word.lastReviewed?.toISOString() ?? null,
        sourceCount: word._count.sources,
        sources: word.sources.map((source) => ({
          materialId: source.materialId,
          startOffset: source.startOffset,
          endOffset: source.endOffset,
          meaning: source.meaning,
          quote: decodeVocabularySourceQuote(source),
          coordinateSystem: source.chunk.index.protocol === 2 ? 'MATERIAL_CODEPOINTS' : 'UTF16',
          name: source.material.name,
        })),
      })
    ),
    total,
    page: query.page,
    pages: Math.max(1, Math.ceil(total / 40)),
    counts: {
      total: courseTotal ?? total,
      hasStudyWords: Boolean(available),
      unseen,
      due,
      strong,
      nextDueAt: next?.dueAt.toISOString() ?? null,
      delayedRecall,
    },
    vocabularySupport: course.vocabularySupport,
    materials: materials.map((material) => {
      const index = material.vocabularyIndexes[0];
      const snapshot =
        index?.protocol === 2 ? canonicalVocabularySourceSchema.parse(index.sourceSnapshot) : null;
      const current =
        index &&
        index.nativeLang === course.nativeLang &&
        index.targetLang === course.targetLang &&
        (snapshot
          ? snapshot.materialGeneration === material.createdAt.getTime() &&
            snapshot.processingRevision === material.processingRevision &&
            snapshot.inventory.originalSha256 === material.originalSha256
          : index.textHash === sourceTextHash(material.extractedText));
      return {
        id: material.id,
        name: material.name,
        status: current
          ? index.status
          : ['QUEUED', 'EXTRACTING'].includes(material.processingStatus)
            ? 'PENDING'
            : 'NOT_INDEXED',
        error: index?.error ?? null,
        processedChunks: index?.chunks.filter((chunk) => chunk.status === 'COMPLETE').length ?? 0,
        totalChunks: index?.chunks.length ?? 0,
        entries: index?.chunks.reduce((sum, chunk) => sum + chunk._count.sources, 0) ?? 0,
      };
    }),
  };
}
