import { createHash } from 'node:crypto';
import { prismaUnfiltered } from '@/lib/prisma';
import { SIDEDOOR_STATE_ID } from '@/lib/sidedoor/access/state/store';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { preparationSchema, type ClassPreparation } from '@/lib/classes/preparation-state';
import {
  learningFailureReason,
  readLearningFailure,
} from '@/lib/classes/quality/teaching-failure-store';
import { canResumeClassPreparation } from '@/lib/classes/preparation/resume';
import {
  formatLearningFailureDiagnostics,
  type FormattedFailureDiagnostics,
} from './preparation-failure-format';

const PREPARATION_STATE_PREFIX = `${SIDEDOOR_STATE_ID}:class-preparation:`;

interface AdminPreparationUsageSummary {
  loggedCalls: number;
  measuredTokenCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalCost: number | null;
}

export interface AdminPreparationFailureRecord {
  operationId: string;
  courseId: string;
  userId: string;
  learnerLabel: string;
  courseLabel: string;
  level: string;
  status: ClassPreparation['status'];
  failure: ClassPreparation['failure'];
  aiProvider: string;
  aiModel: string;
  reviewMode: ClassPreparation['reviewMode'] | 'thorough';
  reviewEffort: ClassPreparation['reviewEffort'] | null;
  updatedAt: string;
  createdAt: string;
  canResume: boolean;
  failureReason: string | null;
  usage: AdminPreparationUsageSummary;
  diagnostics: FormattedFailureDiagnostics | null;
  diagnosticError: string | null;
}

function preparationStateId(courseId: string): string {
  return `${PREPARATION_STATE_PREFIX}${createHash('sha256').update(courseId).digest('hex')}`;
}

type UsageRow = {
  operation_id: string;
  logged_calls: number;
  measured_input_calls: number;
  measured_output_calls: number;
  measured_cost_calls: number;
  input_tokens: number | null;
  output_tokens: number | null;
  total_cost: number | null;
};

async function loadUsageByOperation(
  operations: readonly ClassPreparation[]
): Promise<Map<string, AdminPreparationUsageSummary>> {
  const map = new Map<string, AdminPreparationUsageSummary>();
  if (!operations.length) return map;
  const userIds = [...new Set(operations.map((op) => op.userId))];
  const opIds = [...new Set(operations.map((op) => op.id))];
  const minCreatedAt = new Date(Math.min(...operations.map((op) => op.createdAt)) - 60_000);
  const rows = await prismaUnfiltered.$queryRaw<UsageRow[]>`
    SELECT
      metadata->>'classPreparationId' AS operation_id,
      COUNT(*)::int AS logged_calls,
      COUNT("inputTokens")::int AS measured_input_calls,
      COUNT("outputTokens")::int AS measured_output_calls,
      COUNT("totalCost")::int AS measured_cost_calls,
      SUM("inputTokens")::int AS input_tokens,
      SUM("outputTokens")::int AS output_tokens,
      SUM("totalCost")::float AS total_cost
    FROM "ApiUsageLog"
    WHERE "userId" = ANY(${userIds}::text[])
      AND "createdAt" >= ${minCreatedAt}
      AND metadata->>'classPreparationId' = ANY(${opIds}::text[])
    GROUP BY metadata->>'classPreparationId'
  `;
  for (const row of rows) {
    map.set(row.operation_id, {
      loggedCalls: row.logged_calls,
      measuredTokenCalls: Math.min(row.measured_input_calls, row.measured_output_calls),
      inputTokens: row.measured_input_calls > 0 ? row.input_tokens : null,
      outputTokens: row.measured_output_calls > 0 ? row.output_tokens : null,
      totalCost: row.measured_cost_calls > 0 ? row.total_cost : null,
    });
  }
  return map;
}

/**
 * List recent FAILED or UNRESOLVED class preparations across courses (latest record per course)
 * along with their persisted review diagnostics and logged token usage.
 */
export async function listAdminPreparationFailures(
  options: { courseId?: string; limit?: number } = {}
): Promise<AdminPreparationFailureRecord[]> {
  const limit = Math.max(1, Math.min(100, options.limit ?? 25));
  const stateRows = options.courseId
    ? await prismaUnfiltered.sidedoorState.findMany({
        where: { id: preparationStateId(options.courseId) },
        select: { state: true },
      })
    : await prismaUnfiltered.$queryRaw<Array<{ state: unknown }>>`
        SELECT state
        FROM "SidedoorState"
        WHERE id LIKE ${`${PREPARATION_STATE_PREFIX}%`}
      `;

  const failedOperations: ClassPreparation[] = [];
  for (const row of stateRows) {
    const parsed = preparationSchema.safeParse(row.state);
    if (!parsed.success) continue;
    if (!['FAILED', 'UNRESOLVED'].includes(parsed.data.status)) continue;
    if (options.courseId && parsed.data.courseId !== options.courseId) continue;
    failedOperations.push(parsed.data);
  }

  failedOperations.sort((left, right) => right.updatedAt - left.updatedAt);
  const selected = failedOperations.slice(0, limit);
  if (!selected.length) return [];

  const [courses, usageByOp] = await Promise.all([
    prismaUnfiltered.course.findMany({
      where: { id: { in: [...new Set(selected.map((op) => op.courseId))] } },
      select: {
        id: true,
        nativeLang: true,
        targetLang: true,
        currentLevel: true,
        user: { select: { name: true, email: true } },
      },
    }),
    loadUsageByOperation(selected),
  ]);
  const courseById = new Map(courses.map((course) => [course.id, course]));

  const results: AdminPreparationFailureRecord[] = [];
  for (const operation of selected) {
    const course = courseById.get(operation.courseId);
    const learnerLabel = course?.user.name || course?.user.email || operation.userId;
    const courseLabel = course
      ? `${course.targetLang.toUpperCase()} (${course.nativeLang.toUpperCase()})`
      : operation.courseId;
    const level =
      operation.requirements?.level ?? course?.currentLevel ?? operation.courseLevel ?? '?';

    let diagnostics: FormattedFailureDiagnostics | null = null;
    let failureReason: string | null = null;
    let canResume = false;
    let diagnosticError: string | null = null;

    try {
      const inspected = await sottoTransaction(prismaUnfiltered, async (database) => {
        const stored = await readLearningFailure(database, operation);
        const resumable = stored
          ? await canResumeClassPreparation(database, operation, { failure: stored })
          : false;
        return { stored, resumable };
      });
      canResume = inspected.resumable;
      if (inspected.stored) {
        failureReason = learningFailureReason(inspected.stored);
        diagnostics = formatLearningFailureDiagnostics(inspected.stored);
      }
    } catch (error) {
      diagnosticError =
        error instanceof Error ? error.message : 'Stored failure diagnostic could not be read.';
    }

    results.push({
      operationId: operation.id,
      courseId: operation.courseId,
      userId: operation.userId,
      learnerLabel,
      courseLabel,
      level,
      status: operation.status,
      failure: operation.failure,
      aiProvider: operation.selection.provider,
      aiModel: operation.selection.model,
      reviewMode: operation.reviewMode ?? 'thorough',
      reviewEffort: operation.reviewEffort ?? null,
      updatedAt: new Date(operation.updatedAt).toISOString(),
      createdAt: new Date(operation.createdAt).toISOString(),
      canResume,
      failureReason,
      usage: usageByOp.get(operation.id) ?? {
        loggedCalls: 0,
        measuredTokenCalls: 0,
        inputTokens: null,
        outputTokens: null,
        totalCost: null,
      },
      diagnostics,
      diagnosticError,
    });
  }

  return results;
}
