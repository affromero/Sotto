import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { z } from 'zod';
import { prismaUnfiltered as database } from '@/lib/prisma';
import { captureConfiguredSottoCredentialProbe } from '@/lib/providers/shared/credential-validation';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import {
  captureSottoCredentialOwner,
  sottoCredentialStorage,
} from '@/lib/sidedoor/credentials/runtime/provider-credentials';
import { seedClass } from '../class-fixture';

test.afterAll(() => database.$disconnect());

const liveClientFrame = z.object({
  setup: z
    .object({
      model: z.string(),
      generationConfig: z.object({
        translationConfig: z.object({ targetLanguageCode: z.enum(['de', 'en']) }),
      }),
    })
    .optional(),
  realtimeInput: z.object({ audio: z.object({ data: z.string() }).optional() }).optional(),
});

test('a mobile learner starts translation, reverses it, and saves the session', async ({
  page,
}) => {
  const fixture = await seedClass();
  const { course } = await database.courseClass.findUniqueOrThrow({
    where: { id: fixture.classId },
    select: { course: { select: { id: true, userId: true } } },
  });
  const values = { apiKey: 'fixture-live-key' };
  await sottoTransaction(database, async (transaction) => {
    const storage = await sottoCredentialStorage(transaction, 'ai', 'google');
    const owner = await captureSottoCredentialOwner(transaction, course.userId);
    const probe = await captureConfiguredSottoCredentialProbe(transaction, 'ai', 'google', values);
    if (probe.kind === 'unsupported') throw new Error('Expected a supported Live credential.');
    await storage.owned.replace(
      storage.owned.prepareReplacement(
        { ...storage.slot, owner },
        {
          expectedHeadRevision: null,
          credentialRevision: randomUUID(),
          values,
          binding: probe.binding,
          availability: 'enabled',
          label: 'Browser Live fixture',
          metadata: { createdAt: Date.now(), updatedAt: Date.now(), lastUsedAt: null },
        }
      )
    );
  });

  const languages: string[] = [];
  const microphoneFrames: string[] = [];
  await page.routeWebSocket('wss://generativelanguage.googleapis.com/**', (socket) => {
    let language = '';
    socket.onMessage((message) => {
      const frame = liveClientFrame.parse(JSON.parse(message.toString()));
      if (frame.setup) {
        expect(socket.url()).toContain('.v1beta.GenerativeService.BidiGenerateContentConstrained');
        expect(socket.url()).toContain('sotto-live-translation-fixture');
        expect(frame.setup.model).toBe('models/gemini-4-live-translate');
        language = frame.setup.generationConfig.translationConfig.targetLanguageCode;
        languages.push(language);
        socket.send(JSON.stringify({ setupComplete: {} }));
      }
      if (frame.realtimeInput?.audio?.data && !microphoneFrames.includes(language)) {
        microphoneFrames.push(language);
        socket.send(
          JSON.stringify({
            serverContent: {
              inputTranscription: { text: 'A butterfly in the garden.', finished: true },
              outputTranscription: {
                text: language === 'de' ? 'Schmetterling im Garten.' : 'A butterfly outside.',
                finished: true,
              },
            },
          })
        );
      }
    });
  });

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/access');
  await page.getByLabel(/password/i).fill('browser test household password');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'Browser learner' }).click();
  await expect(page).toHaveURL(/\/(dashboard|learn)$/);
  await page.goto(`/learn/live?course=${course.id}`);
  await page.getByRole('button', { name: 'Start talking' }).click();
  await expect(page.getByText('Schmetterling im Garten.')).toBeVisible();
  await page.getByRole('button', { name: /Switch direction/ }).click();
  await expect(page.getByText('A butterfly outside.')).toBeVisible();
  expect(languages).toEqual(['de', 'en']);
  expect(microphoneFrames).toEqual(['de', 'en']);

  const saved = page.waitForResponse((response) =>
    response.url().endsWith('/api/v1/live-translate/session')
  );
  await page.getByRole('button', { name: 'End conversation' }).click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  expect(await response.json()).toEqual({ added: 1 });
  await expect(page.getByText('Added 1 new word to your review.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start talking' })).toBeVisible();
});
