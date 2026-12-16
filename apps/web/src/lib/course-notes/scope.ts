import { createHash } from 'node:crypto';
import type { PedagogyStyle } from '@sotto/shared';
import type { LearningDatabase } from '../learning/database';
import { getEditableCourseNote, MAX_NOTE_LENGTH, sanitizeLearnerContext } from '../course-notes';
import { normalizeLearningTargetText } from '../learning-targets';
import { buildReadingVocabularyWordTable } from '../learning/reading/vocabulary-protocol';
import { buildLearnerContext } from '../pedagogy';

export const COURSE_NOTES_CLASS_TITLE = 'Course notes refresher';
export const COURSE_NOTES_PRACTICE_OBJECTIVE =
  'Refresh and practice only the vocabulary, grammar, and expressions from the saved course notes and uploaded course materials.';

export function resolveClassLessonDisplay(cls: {
  courseNotesOnly?: boolean | null;
  sourceTitle?: string | null;
  skillRequirements?: unknown;
  lesson: { title: string; level: string; objective: string };
}): { title: string; level: string; objective: string } {
  if (!cls.courseNotesOnly) return cls.lesson;
  const title = cls.sourceTitle?.trim() || COURSE_NOTES_CLASS_TITLE;
  const reqLevel =
    cls.skillRequirements &&
    typeof cls.skillRequirements === 'object' &&
    !Array.isArray(cls.skillRequirements) &&
    'level' in cls.skillRequirements &&
    typeof cls.skillRequirements.level === 'string'
      ? cls.skillRequirements.level
      : cls.lesson.level;
  return { title, level: reqLevel, objective: title };
}

const READY_MATERIAL_STATUSES = new Set(['LEGACY', 'READY', 'PARTIAL']);
const PROCESSING_MATERIAL_STATUSES = new Set([
  'AWAITING_UPLOAD',
  'RETAINED',
  'QUEUED',
  'EXTRACTING',
  'PENDING',
  'ACTIVE',
]);
const COURSE_NOTES_DIRECTIVE =
  'Course notes only mode: teach and test strictly using the vocabulary, grammar, patterns, and topics present in the supplied course notes and uploaded materials. Do not introduce unrelated curriculum topics or outside grammar.';

export class CourseNotesUnavailableError extends Error {
  readonly status = 422 as const;

  constructor(message: string) {
    super(message);
    this.name = 'CourseNotesUnavailableError';
  }
}

export interface CourseNotesVocabRecord {
  id: string;
  lemma: string;
  translation: string;
  acceptedMeanings: string[];
  partOfSpeech: string | null;
}

/** Fail closed when a course has no saved notes or ready materials, or while uploads are still processing. */
export async function assertCourseNotesAvailable(
  database: LearningDatabase,
  courseId: string,
  userId: string
): Promise<{ editableNote: string; materialCount: number }> {
  const [editableNote, materials] = await Promise.all([
    getEditableCourseNote(courseId, database),
    database.courseMaterial.findMany({
      where: { courseId, userId, originalUrl: { not: null } },
      select: { id: true, processingStatus: true },
    }),
  ]);
  const processing = materials.some((material) =>
    PROCESSING_MATERIAL_STATUSES.has(material.processingStatus)
  );
  if (processing)
    throw new CourseNotesUnavailableError(
      'Wait for your uploaded course materials to finish processing before starting course-notes-only study.'
    );
  const readyCount = materials.filter((material) =>
    READY_MATERIAL_STATUSES.has(material.processingStatus)
  ).length;
  if (!editableNote.trim() && readyCount === 0) {
    if (materials.length > 0)
      throw new CourseNotesUnavailableError(
        'Your uploaded course materials have no readable text ready yet. Reprocess them or add course notes first.'
      );
    throw new CourseNotesUnavailableError(
      'Add course notes or upload materials before starting course-notes-only study.'
    );
  }
  return { editableNote, materialCount: readyCount };
}

function normalizedWordTables(fragments: readonly string[], targetLang: string): string[][] {
  return fragments
    .filter((fragment) => /[\p{L}\p{N}]/u.test(fragment))
    .map((fragment) =>
      buildReadingVocabularyWordTable(fragment, targetLang).map((word) =>
        normalizeLearningTargetText(word.surface)
      )
    )
    .filter((table) => table.length > 0);
}

function appearsInTables(lemma: string, tables: readonly string[][], targetLang: string): boolean {
  const expected = buildReadingVocabularyWordTable(lemma, targetLang).map((word) =>
    normalizeLearningTargetText(word.surface)
  );
  if (!expected.length) return false;
  for (const table of tables) {
    for (let index = 0; index + expected.length <= table.length; index += 1) {
      if (expected.every((word, offset) => table[index + offset] === word)) return true;
    }
  }
  return false;
}

function seedScore(seed: string, lemma: string): number {
  return createHash('sha256').update(`${seed}:${lemma}`).digest().readUInt32BE(0);
}

/** Select course-notes-scoped vocabulary and rotate across due, weak, unseen, and reviewed words. */
export async function readCourseNotesVocab(
  database: LearningDatabase,
  options: {
    courseId: string;
    userId: string;
    targetLang: string;
    limit: number;
    seed: string;
    editableNote: string;
    materialFragments: readonly string[];
    requireTranslation?: boolean;
    now?: Date;
  }
): Promise<CourseNotesVocabRecord[]> {
  const now = options.now ?? new Date();
  const [materialLinked, courseWords] = await Promise.all([
    database.learnerVocab.findMany({
      where: {
        courseId: options.courseId,
        sources: {
          some: {
            material: {
              courseId: options.courseId,
              userId: options.userId,
              originalUrl: { not: null },
            },
          },
        },
      },
      select: {
        id: true,
        lemma: true,
        translation: true,
        acceptedMeanings: true,
        partOfSpeech: true,
        mastery: true,
        reps: true,
        dueAt: true,
        lastReviewed: true,
      },
    }),
    options.editableNote.trim() || options.materialFragments.length
      ? database.learnerVocab.findMany({
          where: { courseId: options.courseId },
          select: {
            id: true,
            lemma: true,
            translation: true,
            acceptedMeanings: true,
            partOfSpeech: true,
            mastery: true,
            reps: true,
            dueAt: true,
            lastReviewed: true,
          },
        })
      : Promise.resolve([]),
  ]);

  const byId = new Map(materialLinked.map((word) => [word.id, word]));
  const fragments = [options.editableNote, ...options.materialFragments].filter((text) =>
    text.trim()
  );
  if (fragments.length && courseWords.length) {
    const tables = normalizedWordTables(fragments, options.targetLang);
    for (const word of courseWords) {
      if (byId.has(word.id)) continue;
      if (appearsInTables(word.lemma, tables, options.targetLang)) byId.set(word.id, word);
    }
  }

  const eligible = [...byId.values()].filter(
    (word) => !options.requireTranslation || word.translation.trim().length > 0
  );

  const bucket = (word: (typeof eligible)[number]): number => {
    if (word.lastReviewed && word.dueAt <= now) return 0;
    if (word.lastReviewed && word.mastery < 0.85) return 1;
    if (word.reps === 0 && word.lastReviewed === null) return 2;
    return 3;
  };

  eligible.sort((left, right) => {
    const leftBucket = bucket(left);
    const rightBucket = bucket(right);
    if (leftBucket !== rightBucket) return leftBucket - rightBucket;
    if (leftBucket === 0)
      return left.mastery - right.mastery || left.dueAt.getTime() - right.dueAt.getTime();
    if (leftBucket === 1)
      return (
        left.mastery - right.mastery ||
        (left.lastReviewed?.getTime() ?? 0) - (right.lastReviewed?.getTime() ?? 0)
      );
    if (leftBucket === 3) {
      const reviewedDiff =
        (left.lastReviewed?.getTime() ?? 0) - (right.lastReviewed?.getTime() ?? 0);
      if (reviewedDiff !== 0) return reviewedDiff;
    }
    return seedScore(options.seed, left.lemma) - seedScore(options.seed, right.lemma);
  });

  return eligible
    .slice(0, options.limit)
    .map(({ id, lemma, translation, acceptedMeanings, partOfSpeech }) => ({
      id,
      lemma,
      translation,
      acceptedMeanings,
      partOfSpeech,
    }));
}

function truncateCodePoints(text: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  if (text.length <= maxLength) return text;
  const points = [...text];
  let result = '';
  for (const point of points) {
    if (result.length + point.length > maxLength) break;
    result += point;
  }
  return result.trimEnd();
}

/** Combine pedagogy, support, directive, course notes, and extras within MAX_NOTE_LENGTH after sanitization. */
export function buildCourseNotesPromptContext(options: {
  pedagogy: PedagogyStyle;
  support?: string;
  courseNotesText: string;
  extras?: readonly string[];
}): string {
  const assemble = (notesSegment: string) => {
    const learnerBlock = buildLearnerContext(
      [options.support, COURSE_NOTES_DIRECTIVE, notesSegment].filter(Boolean).join('\n\n'),
      options.pedagogy
    );
    return [learnerBlock, ...(options.extras ?? [])].filter(Boolean).join('\n\n');
  };

  const sanitizedNotes = sanitizeLearnerContext(options.courseNotesText).trim();
  const initial = assemble(sanitizedNotes);
  if (sanitizeLearnerContext(initial).trim().length <= MAX_NOTE_LENGTH) return initial;

  const withoutNotes = sanitizeLearnerContext(assemble('')).trim();
  const available = Math.max(0, MAX_NOTE_LENGTH - withoutNotes.length - 4);
  const boundedNotes = truncateCodePoints(sanitizedNotes, available);
  let candidate = assemble(boundedNotes);
  while (sanitizeLearnerContext(candidate).trim().length > MAX_NOTE_LENGTH) {
    const excess = sanitizeLearnerContext(candidate).trim().length - MAX_NOTE_LENGTH;
    candidate = truncateCodePoints(candidate, Math.max(0, candidate.length - excess));
  }
  return candidate;
}
