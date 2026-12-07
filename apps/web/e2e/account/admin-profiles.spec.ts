import { expect, test } from '@playwright/test';
import { prismaUnfiltered as database } from '@/lib/prisma';

test.use({ viewport: { width: 375, height: 812 }, isMobile: true });
test.afterAll(async () => database.$disconnect());

test('an owner manages a learner profile and checks system health', async ({ page }) => {
  const owner = await database.user.findFirstOrThrow({ where: { name: 'Browser learner' } });
  await database.user.update({
    where: { id: owner.id },
    data: { hasCompletedOnboarding: true },
  });
  const notice = await database.notification.create({
    data: {
      userId: owner.id,
      type: 'PLATFORM_ANNOUNCEMENT',
      title: 'Owner-only audit message',
      message: 'This announcement belongs to the owner profile.',
    },
  });
  const notificationRequests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/notifications' || path === '/api/v1/notifications/stream') {
      notificationRequests.push(path);
    }
  });

  await page.goto('/access');
  await page.getByLabel(/password/i).fill('browser test household password');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page).toHaveURL(/\/profiles$/);
  const scriptsHeld = Promise.withResolvers<void>();
  const releaseScripts = Promise.withResolvers<void>();
  const learner = page.getByRole('button', { name: 'Switch to Browser learner' });
  await page.route('**/_next/static/chunks/*.js', async (route) => {
    scriptsHeld.resolve();
    await releaseScripts.promise;
    await route.continue();
  });
  try {
    await page.reload({ waitUntil: 'commit' });
    await scriptsHeld.promise;
    await expect(page.getByRole('status')).toHaveText('Getting profiles ready…');
    await expect(learner).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Manage profiles' })).toBeDisabled();
    expect(notificationRequests).toEqual([]);
  } finally {
    releaseScripts.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
  await expect(learner).toBeEnabled();
  const selected = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().endsWith('/api/v1/profiles/switch')
  );
  await learner.click();
  expect((await selected).status()).toBe(200);
  await expect(page).toHaveURL(/\/(learn|dashboard)$/);
  await page.getByRole('button', { name: /^Notifications - \d+ unread$/ }).click();
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toContainText(notice.title);
  expect(notificationRequests).toContain('/api/v1/notifications');
  expect(notificationRequests).toContain('/api/v1/notifications/stream');

  await page.goto('/play');
  await expect(page).toHaveURL(/\/play$/);
  await page.getByRole('button', { name: /^Notifications - \d+ unread$/ }).click();
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toContainText(notice.title);

  await page.goto('/profiles');
  await page.getByRole('button', { name: /Add learner/ }).click();
  await page.getByLabel('Name', { exact: true }).fill('Browser admin fixture');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/(learn|welcome|dashboard)$/);
  await database.user.updateMany({
    where: { name: 'Browser admin fixture' },
    data: { hasCompletedOnboarding: true },
  });
  const learnerNotifications = page.waitForResponse((response) =>
    response.url().endsWith('/api/v1/notifications')
  );
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/(learn|dashboard)$/);
  expect((await learnerNotifications).ok()).toBe(true);
  await page.getByRole('button', { name: 'Notifications - no unread', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Notifications' })).not.toContainText(notice.title);

  await page.goto('/profiles');
  await page.getByRole('button', { name: 'Switch to Browser learner' }).click();
  await expect(page).toHaveURL(/\/(learn|dashboard)$/);
  await page.getByRole('button', { name: /^Notifications - \d+ unread$/ }).click();
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toContainText(notice.title);
  await page.goto('/profiles');
  await page.getByRole('button', { name: 'Manage profiles' }).click();
  await page.getByRole('button', { name: 'Edit Browser admin fixture' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Browser renamed fixture');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit Browser renamed fixture' })).toBeVisible();

  await page.goto('/admin/users');
  await expect(page.getByRole('heading', { name: 'Users & access' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Search learners' }).fill('Browser renamed fixture');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('row', { name: /Browser renamed fixture/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Browser learner/ })).toHaveCount(0);

  await page.goto('/admin/health');
  await expect(page.getByRole('heading', { name: 'System Health' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Queues' })).toBeVisible();
  const health = page.waitForResponse((response) => response.url().endsWith('/api/v1/health'));
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  expect((await health).ok()).toBe(true);
  await expect(page.getByRole('row', { name: /class-preparation/ })).toBeVisible();

  await page.goto('/profiles');
  await page.getByRole('button', { name: 'Manage profiles' }).click();
  await page.getByRole('button', { name: 'Edit Browser renamed fixture' }).click();
  const deleted = page.waitForResponse(
    (response) =>
      response.request().method() === 'DELETE' && /\/api\/v1\/profiles\/[^/]+$/.test(response.url())
  );
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  expect((await deleted).status()).toBe(202);
  await expect(page.getByRole('button', { name: 'Edit Browser learner' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Browser renamed fixture' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Switch to Browser renamed fixture' })).toHaveCount(
    0
  );
  await database.notification.delete({ where: { id: notice.id } });
  await database.user.update({
    where: { id: owner.id },
    data: { hasCompletedOnboarding: owner.hasCompletedOnboarding },
  });
});
