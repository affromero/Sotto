import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { authenticateRequest } from '@/lib/api-keys';
import { isUserAdmin } from '@/lib/auth-guards';
import { errorResponse } from '@/lib/api-response';
import { listAdminPreparationFailures } from '@/lib/admin/preparation-failures';

export const dynamic = 'force-dynamic';

const querySchema = z.object({
  courseId: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export async function GET(request: NextRequest) {
  const authed = await authenticateRequest(request);
  if (!authed) return errorResponse('Unauthorized', 401);
  if (!(await isUserAdmin(authed))) return errorResponse('Forbidden', 403);

  const params = request.nextUrl.searchParams;
  const parsed = querySchema.safeParse({
    courseId: params.get('courseId') ?? undefined,
    limit: params.get('limit') ?? undefined,
  });
  if (!parsed.success) return errorResponse(parsed.error.flatten(), 400);

  const failures = await listAdminPreparationFailures(parsed.data);
  return NextResponse.json(
    { failures },
    {
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}
