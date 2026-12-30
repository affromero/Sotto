import { NextRequest, NextResponse } from 'next/server';
import { sottoRequestExecution } from '@/lib/sidedoor/credentials/runtime/provider-execution';
import { requiredLearningSkills, startPracticeRequestSchema } from '@sotto/shared';
import { resolveTimezone } from '@/lib/activity/heatmap';
import { resolveSkillRequirements } from '@/lib/learning/skill-requirements';
import { readPracticeHistory } from '@/lib/practice/plan/history';
import {
  planSteps,
  practiceBalance,
  type PracticePlan,
  type PlanKind,
} from '@/lib/practice/plan/steps';
import { LearningMapError } from '@/lib/learning-map/read';
import { MaterialAnalysisConflict } from '@/lib/course-materials/analysis/inventory';
import { learningMapJson } from '@/lib/learning-map/http';
import { accessOperation } from '@/lib/sidedoor/access/core/http';
import { RequestBodyTooLargeError } from 'thesidedoor-core/runtime/request';
import { authenticateRequest } from '@/lib/api-keys';
import { prisma, prismaUnfiltered } from '@/lib/prisma';
import { readCourseObjectiveMemory } from '@/lib/learning-map/objective-memory';
import { objectiveReviewCounts } from '@/lib/learning-map/adaptation/review';
import { errorResponse } from '@/lib/api-response';
import { logger } from '@/lib/logger';
import { PracticeCourseNotFoundError } from '@/lib/practice-service';
import { CourseNotesUnavailableError } from '@/lib/course-notes/scope';
import {
  requestPracticePreparation,
  practicePreparationProgress,
} from '@/lib/practice/preparation';
import { resumePractice } from '@/lib/practice/resume';
import { PreparationConflictError } from '@/lib/classes/preparation-state';
import {
  ProviderCreditsExhaustedError,
  speechCreditsMessage,
} from '@/lib/providers/shared/speech-availability';
import { introducedVocabularyWhere } from '@/lib/learning/vocabulary/memory';
import {
  assertVocabularyStudyOwner,
  vocabularyStudyStateSchema,
} from '@/lib/vocabulary/study-state';

type RouteParams = { params: Promise<{ courseId: string }> };

/** POST /api/courses/[courseId]/practice — start an ungated practice session. */
export function POST(request: NextRequest, context: RouteParams) {
  return accessOperation(request, !request.headers.has('authorization'), () =>
    start(request, context)
  );
}
async function start(request: NextRequest, { params }: RouteParams) {
  try {
    const authed = await authenticateRequest(request);
    if (!authed) return errorResponse('Unauthorized', 401);
    const { courseId } = await params;

    const parsed = startPracticeRequestSchema.safeParse(await learningMapJson(request));
    if (!parsed.success) return errorResponse('Invalid practice kind', 400);

    const operation = await requestPracticePreparation(
      courseId,
      parsed.data.kind,
      sottoRequestExecution(request, authed),
      {
        focusTargetId: parsed.data.focusTargetId,
        requestId: parsed.data.requestId,
        learningSelection: parsed.data.learningSelection,
        courseNotesOnly: parsed.data.courseNotesOnly,
      }
    );
    if (operation.status === 'COMPLETED')
      return NextResponse.json(await resumePractice(operation.sessionId, authed.userId));
    return NextResponse.json(practicePreparationProgress(operation), { status: 202 });
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return errorResponse('Invalid practice request.', 400);
    if (error instanceof RequestBodyTooLargeError)
      return errorResponse('Practice request exceeds its byte limit.', 413);
    if (error instanceof CourseNotesUnavailableError) return errorResponse(error.message, 422);
    if (error instanceof LearningMapError) return errorResponse(error.message, error.status);
    if (error instanceof MaterialAnalysisConflict)
      return errorResponse(error.message, error.status);
    if (error instanceof ProviderCreditsExhaustedError)
      return errorResponse(speechCreditsMessage(error), 402, { code: error.code });
    if (error instanceof PreparationConflictError) return errorResponse(error.message, 409);
    if (error instanceof PracticeCourseNotFoundError) return errorResponse('Course not found', 404);
    const message = error instanceof Error ? error.message : 'Failed to start practice';
    logger.error('Failed to start practice', { error: message });
    return errorResponse(message, 500);
  }
}

/** GET /api/courses/[courseId]/practice — due counts per skill + recent sessions. */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const authed = await authenticateRequest(request);
    if (!authed) return errorResponse('Unauthorized', 401);
    const { courseId } = await params;

    const planning = request.nextUrl.searchParams.get('view') === 'plan';
    const course = await prisma.course.findFirst({
      where: { id: courseId, userId: authed.userId },
      select: {
        id: true,
        currentLevel: true,
        targetLang: true,
        nativeLang: true,
        user: planning ? { select: { timezone: true } } : false,
      },
    });
    if (!course) return errorResponse('Course not found', 404);

    const now = new Date();
    const memory = await readCourseObjectiveMemory(courseId, now);
    const objectiveDue = objectiveReviewCounts(
      memory.objectives,
      {
        level: course.currentLevel,
        targetLang: course.targetLang,
        kind: 'FULL',
      },
      now
    );
    const dueOrWeak = { OR: [{ dueAt: { lte: now } }, { mastery: { lt: 0.5 } }] };
    const [vocabDue, grammarDue, totalVocab, recent] = await Promise.all([
      prisma.learnerVocab.count({
        where: { courseId, AND: [dueOrWeak, introducedVocabularyWhere()] },
      }),
      prisma.learnerGrammar.count({
        where: {
          courseId,
          ...dueOrWeak,
          ...(memory.legacyGrammarExclusions.length ? { NOT: memory.legacyGrammarExclusions } : {}),
        },
      }),
      prisma.learnerVocab.count({ where: { courseId } }),
      planning
        ? []
        : prisma.practiceSession.findMany({
            where: { courseId },
            orderBy: { startedAt: 'desc' },
            take: 10,
            select: {
              id: true,
              courseId: true,
              kind: true,
              vocabularyStudy: true,
              practiceLevel: true,
              status: true,
              score: true,
              startedAt: true,
              completedAt: true,
            },
          }),
    ]);

    if (planning) {
      const requirements = await resolveSkillRequirements(sottoRequestExecution(request, authed), {
        scope: 'FULL',
        nativeLang: course.nativeLang,
        targetLang: course.targetLang,
        level: course.currentLevel,
      });
      const skills: PlanKind[] = requiredLearningSkills(requirements);
      if (totalVocab > 0) skills.push('VOCAB');
      const history = await readPracticeHistory(
        prismaUnfiltered,
        {
          courseId,
          userId: authed.userId,
          timeZone: resolveTimezone(course.user?.timezone),
          level: course.currentLevel,
        },
        now
      );
      const due = {
        ...objectiveDue.bySkill,
        GRAMMAR: grammarDue + (objectiveDue.bySkill.GRAMMAR ?? 0),
        VOCAB: vocabDue,
      };
      return NextResponse.json(
        {
          ...practiceBalance(history),
          days: history.days,
          steps: planSteps(history, due, skills),
          passage: history.passage,
          targetLang: course.targetLang,
        } satisfies PracticePlan,
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    return NextResponse.json({
      due: { vocab: vocabDue, grammar: grammarDue, ...objectiveDue },
      totalVocab,
      recent: recent.map(({ vocabularyStudy, courseId: sessionCourseId, ...session }) => {
        if (vocabularyStudy === null) {
          return session.kind === 'VOCAB' ? { ...session, vocabularyFormat: 'GENERATED' } : session;
        }
        const state = vocabularyStudyStateSchema.parse(vocabularyStudy);
        assertVocabularyStudyOwner(state, { ...session, courseId: sessionCourseId }, authed.userId);
        return { ...session, vocabularyFormat: state.mode };
      }),
    });
  } catch (error: unknown) {
    logger.error('Failed to load practice overview', {
      error: error instanceof Error ? error.message : String(error),
    });
    return errorResponse('Failed to load practice overview', 500);
  }
}
