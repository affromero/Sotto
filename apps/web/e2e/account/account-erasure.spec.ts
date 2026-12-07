import { expect, test } from '@playwright/test';
import { prismaUnfiltered as database } from '@/lib/prisma';
import { seedBrowserLearner } from '../learning-map-fixture';

test.afterAll(() => database.$disconnect());

test('a learner can cancel account deletion, then confirm it without affecting the owner', async ({
  page,
  baseURL,
}) => {
  const databaseUrl = new URL(process.env.DATABASE_URL ?? 'postgresql://unavailable');
  if (
    !baseURL ||
    !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname) ||
    databaseUrl.hostname !== '127.0.0.1' ||
    !databaseUrl.pathname.startsWith('/sotto_browser_') ||
    !process.env.SOTTO_BROWSER_DIRECTORY
  )
    throw new Error('Use the isolated Sotto browser runner.');

  const learner = await seedBrowserLearner('Browser erasure fixture');
  await database.user.update({
    where: { id: learner.id },
    data: { hasCompletedOnboarding: true },
  });
  await page.goto('/access');
  await page.getByLabel(/password/i).fill('browser test household password');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: `Switch to ${learner.name}` }).click();
  await expect(page).toHaveURL(/\/(dashboard|learn)$/);
  await page.goto('/settings');

  const erase = page.getByRole('button', { name: 'Delete Account', exact: true });
  await erase.click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(erase).toBeVisible();
  expect(await database.user.count({ where: { id: learner.id } })).toBe(1);

  await erase.click();
  const committed = page.waitForResponse(
    (response) =>
      response.request().method() === 'DELETE' && response.url().endsWith('/api/v1/users/me')
  );
  await page.getByRole('button', { name: 'Yes, Delete My Account', exact: true }).click();
  expect([200, 202]).toContain((await committed).status());
  await expect(page).toHaveURL(new URL('/access', baseURL).href);
  await expect(page.getByRole('heading', { name: 'Open Sotto' })).toBeVisible();
  await expect.poll(() => database.user.count({ where: { id: learner.id } })).toBe(0);
  expect(await database.user.count({ where: { name: 'Browser learner' } })).toBe(1);
  const response = await page.request.get('/api/v1/users/me');
  expect(response.status()).toBe(401);
});
