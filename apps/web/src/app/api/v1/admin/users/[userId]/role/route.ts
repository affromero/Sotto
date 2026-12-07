import { auth } from '@/lib/auth';
import { errorResponse } from '@/lib/api-response';

export async function PATCH() {
  const session = await auth();
  if (!session?.user) return errorResponse('Unauthorized', 401);
  if (!session.isOwner) return errorResponse('Forbidden', 403);

  return errorResponse('User role updates are no longer supported', 410);
}
