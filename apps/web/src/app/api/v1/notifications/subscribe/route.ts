import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { authenticateRequest } from '@/lib/api-keys';
import { prisma } from '@/lib/prisma';
import { UrlResolutionError, UrlValidationError, validateUrl } from '@/lib/url-validator';

import { errorResponse } from '@/lib/api-response';

const subscribeSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
});

const checkSchema = z.object({ check: subscribeSchema });

const unsubscribeSchema = z.object({
  endpoint: z.string().url(),
});

export async function POST(request: NextRequest) {
  const authResult = await authenticateRequest(request);
  if (!authResult) {
    return errorResponse('Unauthorized', 401);
  }

  const body = await request.json();
  // A read request must never look like a registration to older servers.
  const check = checkSchema.safeParse(body);
  if (check.success) {
    const { endpoint, keys } = check.data.check;
    const device = await prisma.pushSubscription.findFirst({
      where: { userId: authResult.userId, endpoint, ...keys },
      select: { id: true },
    });
    return NextResponse.json({ subscribed: Boolean(device) });
  }
  const parsed = subscribeSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse('Invalid subscription data', 400);
  }

  const { endpoint, keys } = parsed.data;
  try {
    await validateUrl(endpoint, ['https:']);
  } catch (error) {
    if (!(error instanceof UrlValidationError)) throw error;
    // Every delivery checks the address again, so a temporary DNS failure can be retried.
    if (!(error instanceof UrlResolutionError)) {
      return errorResponse('Invalid subscription data', 400);
    }
  }

  await prisma.pushSubscription.upsert({
    where: { endpoint },
    create: {
      userId: authResult.userId,
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
    },
    update: {
      userId: authResult.userId,
      p256dh: keys.p256dh,
      auth: keys.auth,
    },
  });

  return NextResponse.json({ subscribed: true });
}

export async function DELETE(request: NextRequest) {
  const authResult = await authenticateRequest(request);
  if (!authResult) {
    return errorResponse('Unauthorized', 401);
  }

  const body = await request.json();
  const parsed = unsubscribeSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse('Invalid request', 400);
  }

  await prisma.pushSubscription.deleteMany({
    where: {
      endpoint: parsed.data.endpoint,
      userId: authResult.userId,
    },
  });

  return NextResponse.json({ subscribed: false });
}
