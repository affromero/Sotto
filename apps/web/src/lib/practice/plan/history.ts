import { learningLevels, type CefrLevel } from '@sotto/shared';
import type { Prisma } from '@/generated/prisma/client';
import { localDayIso } from '@/lib/activity/heatmap';
import { speakingTaskMode } from '@/lib/learning-map/evidence/communicative-speaking';
import type { PracticeCounts } from './steps';

interface CourseScope {
  courseId: string;
  userId: string;
  level: CefrLevel;
  timeZone: string;
}

function shortPassage(items: Prisma.JsonValue): string | null {
  if (!Array.isArray(items)) return null;
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const text = item.passageText;
    if (typeof text === 'string' && text.trim() && text.length <= 2000) return text;
  }
  return null;
}

/** Read only metadata until we have seven active local days, including every session on day seven. */
export async function readPracticeHistory(
  database: Pick<Prisma.TransactionClient, 'practiceSession'>,
  { courseId, userId, level, timeZone }: CourseScope,
  now: Date
) {
  const days = new Set<string>();
  const counts: PracticeCounts['counts'] = {
    GRAMMAR: 0,
    READING: 0,
    WRITING: 0,
    LISTENING: 0,
    SPEAKING: 0,
    VOCAB: 0,
  };
  let communicative = 0;
  const candidates: string[] = [];
  const where = {
    courseId,
    course: { userId },
    status: 'COMPLETED',
    completedAt: { lte: now },
  } as const;
  let cursor: string | undefined;
  const size = 64;
  pages: while (true) {
    const batch = await database.practiceSession.findMany({
      where: { ...where, kind: { not: 'FULL' } },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: [{ completedAt: 'desc' }, { id: 'desc' }],
      take: size,
      select: {
        id: true,
        completedAt: true,
        kind: true,
        score: true,
        practiceLevel: true,
        prompts: { select: { learningObjectives: true } },
      },
    });
    for (const session of batch) {
      if (!session.completedAt || session.kind === 'FULL') continue;
      const day = localDayIso(session.completedAt, timeZone);
      if (!days.has(day) && days.size === 7) break pages;
      if (session.kind === 'SPEAKING') {
        const modes = new Set(
          session.prompts.map((prompt) => speakingTaskMode(prompt.learningObjectives))
        );
        if (modes.size !== 1) continue;
        if (modes.has('COMMUNICATIVE')) communicative++;
      }
      days.add(day);
      counts[session.kind]++;
      if (
        session.kind === 'READING' &&
        session.score === 1 &&
        session.practiceLevel &&
        learningLevels.indexOf(session.practiceLevel) <= learningLevels.indexOf(level) &&
        candidates.length < 5
      ) {
        candidates.push(session.id);
      }
    }
    if (batch.length < size) break;
    cursor = batch[batch.length - 1]!.id;
  }

  // Project a passage only. Answer keys, learner submissions and source metadata stay private.
  const readings = candidates.length
    ? await database.practiceSession.findMany({
        where: { ...where, id: { in: candidates }, kind: 'READING', score: 1 },
        orderBy: [{ completedAt: 'desc' }, { id: 'desc' }],
        select: { items: true },
      })
    : [];
  const passage = readings.map((reading) => shortPassage(reading.items)).find(Boolean) ?? null;
  return { counts, communicative, days: days.size, passage };
}
