import type { Prisma } from '@/generated/prisma/client';

interface SeriesLesson {
  number: number;
  title: string;
  sessionId: string;
  completed: boolean;
}

export interface PracticeSeries {
  name: string;
  lessons: SeriesLesson[];
}

interface SavedMaterial {
  courseId: string;
  file: string;
  sessionId: string;
  completed: boolean;
}

export async function readPracticeSeries(
  database: Pick<Prisma.TransactionClient, '$queryRaw'>,
  userId: string
): Promise<Map<string, PracticeSeries[]>> {
  // Follow the frozen focus to the same owner's attached analysis. Project
  // names only and discard superseded retries before loading them into Node.
  const saved = await database.$queryRaw<SavedMaterial[]>`
    SELECT "courseId", file, "sessionId", completed FROM (
      SELECT DISTINCT ON (course.id, source.name)
        course.id AS "courseId", source.name AS file, attempt.id AS "sessionId",
        attempt.status = 'COMPLETED' AS completed, attempt."startedAt"
      FROM "Course" course
      JOIN "PracticeSession" attempt ON attempt."courseId" = course.id
      JOIN "MaterialAnalysis" analysis
        ON analysis.id = attempt."learningSelection"->'sourceFocus'->>'analysisId'
        AND analysis."attachedCourseId" = course.id AND analysis."userId" = course."userId"
      JOIN "MaterialAnalysisSource" source ON source."analysisId" = analysis.id
      WHERE course."userId" = ${userId}
        AND attempt.kind = 'FULL'
        AND (attempt.status = 'ACTIVE' OR
          (attempt.status = 'COMPLETED' AND jsonb_typeof(attempt."submissionResult") = 'object'))
        AND analysis.status IN ('COMPLETE', 'PARTIAL')
        AND source.name LIKE '%#%·%'
        AND NOT EXISTS (
          SELECT FROM "MaterialAnalysisSource" sibling
          WHERE sibling."analysisId" = analysis.id AND sibling.id <> source.id
        )
      ORDER BY course.id, source.name, attempt."startedAt" DESC, attempt.id DESC
    ) latest
    ORDER BY "startedAt" DESC, "sessionId" DESC
  `;

  const courses = new Map<string, Map<string, Map<number, SeriesLesson>>>();
  for (const row of saved) {
    const parts = /^(.+?)\s+#(\d{1,4})\s*·\s*(.+)\.[^.]+$/u.exec(row.file);
    if (!parts) continue;
    const name = parts[1].trim();
    const number = Number(parts[2]);
    const title = parts[3].trim();
    if (!name || !number || !title) continue;
    const groups = courses.get(row.courseId) ?? new Map<string, Map<number, SeriesLesson>>();
    courses.set(row.courseId, groups);
    const lessons = groups.get(name) ?? new Map<number, SeriesLesson>();
    groups.set(name, lessons);
    if (!lessons.has(number))
      lessons.set(number, { number, title, sessionId: row.sessionId, completed: row.completed });
  }
  const result = new Map<string, PracticeSeries[]>();
  for (const [courseId, groups] of courses) {
    result.set(
      courseId,
      Array.from(groups, ([name, lessons]) => ({
        name,
        lessons: [...lessons.values()].sort((a, b) => a.number - b.number),
      }))
    );
  }
  return result;
}
