import { prismaUnfiltered as database } from '@/lib/prisma';
import { createInitialCourse } from '@/lib/placement-course';
import { setSiteConfig } from '@/lib/site-config';
import { invalidateServerInfra } from '@/lib/server-config';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import {
  createSottoProfile,
  prepareSottoProfile,
  selectSottoProfile,
} from '@/lib/sidedoor/access/core/profiles';
import { sharedAccess, SHARED_SESSION_COOKIE } from '@/lib/sidedoor/access/core/service';
import type { SottoProviderExecution } from '@/lib/sidedoor/credentials/runtime/provider-execution';

export async function seedBrowserLearner(name: string) {
  const owner = await database.user.findFirstOrThrow({ where: { name: 'Browser learner' } });
  const token = await sharedAccess.enterHousehold('browser test household password');
  const request = new Request(process.env.NEXT_PUBLIC_APP_URL!, {
    headers: { cookie: `${SHARED_SESSION_COOKIE}=${token}` },
  });
  try {
    const prepared = prepareSottoProfile(name);
    return await sottoTransaction(database, async (transaction) => {
      await selectSottoProfile(transaction, request, owner.id);
      const profile = await createSottoProfile(transaction, request, prepared, null);
      return { id: profile.id, name: prepared.name };
    });
  } finally {
    await sharedAccess.logout(token);
  }
}

/** Initial placement is permitted. No objective evidence or completed band is fabricated. */
export async function seedLearningMapCourse(
  target: 'fr' | 'ja',
  level: 'A1' | 'A2',
  userId?: string
) {
  const user = userId
    ? await database.user.findUniqueOrThrow({ where: { id: userId } })
    : await database.user.findFirstOrThrow({ where: { name: 'Browser learner' } });
  await database.user.update({
    where: { id: user.id },
    data: {
      hasCompletedOnboarding: true,
      preferredAiProvider: 'local',
      preferredAiModel: 'local:browser-fixture',
      preferredSttModel: 'browser-fixture',
    },
  });
  await setSiteConfig(
    {
      aiProvider: 'local',
      aiModel: 'browser-fixture',
      aiBaseUrl: `${process.env.SOTTO_BROWSER_PROVIDER}/v1`,
      ttsProvider: 'local',
      ttsBaseUrl: process.env.SOTTO_BROWSER_PROVIDER!,
      sttProvider: 'local',
      sttModel: 'browser-fixture',
      sttBaseUrl: `${process.env.SOTTO_BROWSER_PROVIDER}/v1`,
    },
    user.id
  );
  invalidateServerInfra();
  const curriculum = await database.curriculum.upsert({
    where: { nativeLang_targetLang: { nativeLang: 'en', targetLang: target } },
    update: {},
    create: {
      nativeLang: 'en',
      targetLang: target,
      title: `${target === 'fr' ? 'French' : 'Japanese'} browser learning map`,
    },
  });
  const execution: SottoProviderExecution = {
    userId: user.id,
    authorize: async (transaction) => {
      await transaction.user.findUniqueOrThrow({ where: { id: user.id } });
      return { userId: user.id };
    },
  };
  return sottoTransaction(database, (transaction) =>
    createInitialCourse(
      transaction,
      {
        userId: user.id,
        native: 'en',
        target,
        curriculumId: curriculum.id,
        level,
        source: 'MANUAL',
      },
      execution
    )
  );
}
