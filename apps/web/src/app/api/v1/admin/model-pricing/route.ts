import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/api-keys';
import { isUserAdmin } from '@/lib/auth-guards';
import { errorResponse } from '@/lib/api-response';

// Paired iOS clients still request a list of model prices.
export async function GET(request: NextRequest) {
  const authed = await authenticateRequest(request);
  if (!authed) return errorResponse('Unauthorized', 401);
  if (!(await isUserAdmin(authed))) {
    return errorResponse('Forbidden', 403);
  }

  return NextResponse.json([]);
}
