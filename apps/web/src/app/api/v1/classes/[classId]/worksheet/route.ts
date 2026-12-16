import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/api-keys';
import { errorResponse } from '@/lib/api-response';
import { logger } from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { prismaUnfiltered } from '@/lib/prisma';
import { buildClassDocument } from '@/lib/class-document';
import { classIntroFromSeed } from '@/lib/classes/class-intro';
import { resolveClassLessonDisplay } from '@/lib/course-notes/scope';
import { worksheetPdfQueue } from '@/lib/queue';
import { randomUUID } from 'node:crypto';
import { prepareJob } from 'thesidedoor-core/runtime/outbox';
import { requireOriginalSottoAdmission } from '@/lib/sidedoor/access/core/request-identity';
import { capturePrerequisiteOwnership } from '@/lib/classes/help/lifecycle/prerequisite-ownership';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { deliverSottoJob, sottoJobOutbox } from '@/lib/sidedoor/jobs/core/job-delivery';
import { SIDEDOOR_STATE_ID } from '@/lib/sidedoor/access/state/store';
import { getAppBaseUrl } from '@/lib/urls';

type RouteParams = { params: Promise<{ classId: string }> };

/**
 * GET /api/classes/[classId]/worksheet
 * Returns the ClassDocument render contract plus the current worksheetPdfUrl (may be null).
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const authed = await authenticateRequest(request);
    if (!authed) return errorResponse('Unauthorized', 401);
    const { classId } = await params;

    const cls = await prisma.courseClass.findFirst({
      where: { id: classId, course: { userId: authed.userId } },
      include: {
        course: { select: { nativeLang: true, targetLang: true } },
        lesson: {
          select: {
            title: true,
            level: true,
            objective: true,
            grammarPoints: true,
            targetVocab: true,
          },
        },
        sections: {
          include: {
            questions: { orderBy: { order: 'asc' } },
            prompts: { orderBy: { order: 'asc' } },
            writingPrompts: { orderBy: { order: 'asc' } },
          },
        },
      },
    });

    if (!cls) return errorResponse('Class not found', 404);

    const appBaseUrl = getAppBaseUrl();
    const grammarPoints = Array.isArray(cls.lesson.grammarPoints)
      ? (cls.lesson.grammarPoints as string[])
      : [];
    const targetVocab = Array.isArray(cls.lesson.targetVocab)
      ? (cls.lesson.targetVocab as Array<{ lemma: string; gloss: string; pos?: string }>)
      : [];
    const displayLesson = resolveClassLessonDisplay(cls);
    const intro = classIntroFromSeed(cls.adaptiveSeed, {
      level: displayLesson.level,
      nativeLang: cls.course.nativeLang,
      targetLang: cls.course.targetLang,
      title: displayLesson.title,
      objective: displayLesson.objective,
      grammarPoints,
      targetVocab,
      sourceTitle: cls.sourceTitle,
    });

    const document = await buildClassDocument(
      {
        id: cls.id,
        nativeLang: cls.course.nativeLang,
        targetLang: cls.course.targetLang,
        lesson: displayLesson,
        intro,
        sections: cls.sections.map((s) => ({
          id: s.id,
          skill: s.skill,
          questions: s.questions.map((q) => ({
            id: q.id,
            order: q.order,
            question: q.question,
            options: q.options,
            passageRef: q.passageRef,
            passageText: q.passageText,
            correctIndex: q.correctIndex,
            explanation: q.explanation ?? '',
          })),
          prompts: s.prompts.map((p) => ({
            id: p.id,
            order: p.order,
            targetPhrase: p.targetPhrase,
            translation: p.translation,
            ipa: p.ipa,
          })),
          writingPrompts: s.writingPrompts.map((p) => ({
            id: p.id,
            order: p.order,
            task: p.task,
            guidance: p.guidance,
          })),
        })),
      },
      { isAnswerKey: false, appBaseUrl }
    );

    return NextResponse.json({ document, worksheetPdfUrl: cls.worksheetPdfUrl ?? null });
  } catch (error: unknown) {
    logger.error('Failed to load worksheet', {
      error: error instanceof Error ? error.message : String(error),
    });
    return errorResponse('Failed to load worksheet', 500);
  }
}

/**
 * POST /api/classes/[classId]/worksheet
 * Enqueues a WORKSHEET_PDF job. Returns 202 immediately.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const authed = await authenticateRequest(request);
    if (!authed) return errorResponse('Unauthorized', 401);
    const { classId } = await params;

    const operationId = randomUUID();
    const record = await sottoTransaction(
      prismaUnfiltered,
      async (database) => {
        await requireOriginalSottoAdmission(database, request, authed);
        const cls = await database.courseClass.findFirst({
          where: { id: classId, course: { userId: authed.userId } },
          select: { id: true, courseId: true, updatedAt: true },
        });
        if (!cls) return null;
        const ownership = await capturePrerequisiteOwnership(
          database,
          cls.id,
          cls.courseId,
          authed.userId
        );
        return sottoJobOutbox(database).enqueue(
          prepareJob({
            id: operationId,
            namespace: SIDEDOOR_STATE_ID,
            handler: 'worksheet-pdf',
            version: 2,
            payload: {
              classId,
              classUpdatedAt: cls.updatedAt.getTime(),
              appBaseUrl: getAppBaseUrl(),
            },
            scopes: ownership.scopes,
            delivery: { attempts: 2, priority: 0, availableAt: 0 },
          })
        );
      },
      { signal: request.signal }
    );
    if (!record) return errorResponse('Class not found', 404);
    await deliverSottoJob({
      database: prismaUnfiltered,
      queue: worksheetPdfQueue,
      operationId,
      fingerprint: record.fingerprint,
      version: 2,
    });

    return NextResponse.json({ status: 'PENDING', operationId }, { status: 202 });
  } catch (error: unknown) {
    logger.error('Failed to enqueue worksheet PDF job', {
      error: error instanceof Error ? error.message : String(error),
    });
    return errorResponse('Failed to enqueue worksheet PDF job', 500);
  }
}
