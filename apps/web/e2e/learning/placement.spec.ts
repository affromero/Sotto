import { expect, test } from '@playwright/test';
import { prismaUnfiltered as database } from '@/lib/prisma';

test.afterAll(async () => database.$disconnect());

test('generated placement creates an A2 course from the learner’s answers', async ({ page }) => {
  const user = await database.user.findFirstOrThrow({ where: { role: 'ADMIN' } });
  await database.user.update({
    where: { id: user.id },
    data: {
      hasCompletedOnboarding: true,
      showAgentUsageStatus: false,
      preferredAiProvider: 'local',
      preferredAiModel: 'local:browser-fixture',
    },
  });
  const curriculum = await database.curriculum.upsert({
    where: { nativeLang_targetLang: { nativeLang: 'en', targetLang: 'it' } },
    create: { nativeLang: 'en', targetLang: 'it', title: 'Italian placement browser' },
    update: {},
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/access');
  await page.getByLabel(/password/i).fill('browser test household password');
  await page.getByRole('button', { name: /sign in|continue|enter/i }).click();
  await expect(page).toHaveURL(/\/profiles$/);
  const profile = await page.request.post('/api/v1/profiles/switch', {
    data: { profileId: user.id },
    headers: { Origin: process.env.NEXT_PUBLIC_APP_URL! },
  });
  expect(profile.status()).toBe(200);
  await page.goto('/learn/placement?native=en&target=it');
  await page.getByRole('button', { name: /Take the placement test/ }).click();
  const progress = page.getByRole('progressbar', { name: /questions answered/ });
  await expect(progress).toHaveAttribute('aria-valuemax', '24', { timeout: 60_000 });
  expect(
    await database.course.findFirst({ where: { userId: user.id, curriculumId: curriculum.id } })
  ).toBeNull();

  const correctChoices = ['mi', 'Thank you', 'Un caffè', 'abitiamo'];
  for (let index = 0; index < 24; index++) {
    await page
      .getByRole('radio', {
        name: index < 8 ? correctChoices[index % correctChoices.length] : "I don't know",
        exact: true,
      })
      .click();
    if (index < 23) await page.getByRole('button', { name: 'Next question' }).click();
  }
  await expect(progress).toHaveAttribute('aria-valuenow', '24');
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(page.getByLabel('Assigned level: A2')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Start learning at your assigned level' }).click();
  await expect(page.getByRole('heading', { name: curriculum.title })).toBeVisible();
  const course = await database.course.findFirstOrThrow({
    where: { userId: user.id, curriculumId: curriculum.id },
  });
  expect(course.currentLevel).toBe('A2');
  const result = await database.placementResult.findUniqueOrThrow({
    where: { courseId: course.id },
  });
  expect(result.level).toBe('A2');
  expect(result.responses).toEqual([
    ...Array.from({ length: 8 }, () => expect.objectContaining({ correct: true })),
    ...Array.from({ length: 16 }, () => expect.objectContaining({ correct: false })),
  ]);
  const session = await database.placementSession.findFirstOrThrow({
    where: { userId: user.id, nativeLang: 'en', targetLang: 'it' },
  });
  expect(session.status).toBe('ACCEPTED');
  expect(session.acceptedReceiptId).not.toBeNull();
});
