import { z } from 'zod';

export const cefrLevelSchema = z.enum(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);

// Mirrors the Prisma `ClassStatus` enum.
export const classStatusSchema = z.enum([
  'LOCKED',
  'GENERATING',
  'AVAILABLE',
  'IN_PROGRESS',
  'SUBMITTED',
  'PASSED',
  'FAILED',
]);

// How a course's level was established (null on legacy courses placed before the
// field existed). Mirrors the Prisma PlacementSource enum.
export const placementSourceSchema = z.enum(['TEST', 'NOTES', 'NOTES_VERIFIED', 'MANUAL']);

// GET /api/v1/courses (auth: bearer)
// Mirrors the GET select in apps/web/src/app/api/v1/courses/route.ts.
export const courseSummarySchema = z.object({
  id: z.string(),
  nativeLang: z.string(),
  targetLang: z.string(),
  currentLevel: cefrLevelSchema,
  startLevel: cefrLevelSchema,
  placementSource: placementSourceSchema.nullable(),
  pedagogy: z.enum(['BALANCED', 'IMMERSION', 'GRAMMAR', 'COMMUNICATION', 'INTENSIVE']).optional(),
  activeClassId: z.string().nullable(),
  curriculum: z.object({ title: z.string() }),
  placement: z.object({ level: cefrLevelSchema, createdAt: z.string() }).nullable(),
  classes: z
    .array(
      z.object({
        id: z.string(),
        order: z.number().int(),
        status: classStatusSchema,
        attempt: z.number().int(),
        sourceTitle: z.string().nullable(),
        courseNotesOnly: z.boolean().optional(),
        createdAt: z.string(),
        submittedAt: z.string().nullable(),
        passedAt: z.string().nullable(),
        failedAt: z.string().nullable(),
        lesson: z.object({ title: z.string(), level: cefrLevelSchema }),
        submission: z
          .object({
            overallScore: z.number().nullable(),
            passed: z.boolean().nullable(),
            submittedAt: z.string(),
          })
          .nullable(),
      })
    )
    .optional(),
});

export const coursesListResponseSchema = z.object({
  courses: z.array(courseSummarySchema),
});
