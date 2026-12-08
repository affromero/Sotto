import { expect, test } from '@playwright/test';
import type { ApiKeyCreated } from '@sotto/shared';
import { Queue, Worker } from 'bullmq';
import { createRedisConnection } from '@/lib/redis';
import { prismaUnfiltered as database } from '@/lib/prisma';
import { seedBrowserLearner } from '../learning-map-fixture';

test.use({ viewport: { width: 375, height: 812 }, isMobile: true });
test.afterAll(async () => database.$disconnect());

test('an owner reviews operations, saves settings, retries work, and revokes a client key', async ({
  page,
  request,
}) => {
  const owner = await database.user.findFirstOrThrow({ where: { name: 'Browser learner' } });
  await database.user.update({
    where: { id: owner.id },
    data: { hasCompletedOnboarding: true, showAgentUsageStatus: false },
  });
  const episode = await database.episode.create({
    data: { userId: owner.id, topic: 'Admin audit', title: 'Admin audit lesson', status: 'FAILED' },
  });
  const usage = await database.apiUsageLog.create({
    data: {
      userId: owner.id,
      service: 'local-admin-fixture',
      modelId: 'browser-fixture',
      category: 'script_generation',
      totalCost: 0.25,
      inputTokens: 150,
      outputTokens: 80,
      durationMs: 123,
    },
  });
  const connection = createRedisConnection('admin-browser-fixture');
  const queueName = 'waveform-generation';
  const queue = new Queue(queueName, { connection });
  const worker = new Worker(
    queueName,
    async () => {
      throw new Error('Disposable admin queue failure');
    },
    { connection }
  );
  try {
    const retryable = await queue.add('admin-audit-retry', {}, { jobId: 'admin-audit-retry' });
    const clearable = await queue.add('admin-audit-clear', {}, { jobId: 'admin-audit-clear' });
    await expect.poll(() => retryable.getState()).toBe('failed');
    await expect.poll(() => clearable.getState()).toBe('failed');
    await worker.close();

    await page.goto('/access');
    await page.getByLabel(/password/i).fill('browser test household password');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Switch to Browser learner' }).click();
    await expect(page).toHaveURL(/\/(learn|dashboard)$/);

    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    await page.getByRole('link', { name: 'Full cost report' }).click();
    await expect(page.getByRole('heading', { name: 'Usage & cost' })).toBeVisible();
    await expect(page.getByText(/local-admin-fixture/)).toBeVisible();
    await expect(page.getByText('Cost by learner', { exact: true })).toBeVisible();

    await page.goto('/admin/system');
    await expect(page.getByRole('heading', { name: 'System', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Reset learning data', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Confirm learning-data reset' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Confirm learning-data reset' })).toHaveCount(0);
    await page.getByRole('link', { name: /^Lessons/ }).click();
    await expect(page.getByRole('heading', { name: 'Lessons', exact: true })).toBeVisible();
    await page.getByRole('textbox', { name: 'Search lessons' }).fill(episode.title);
    await page.getByRole('combobox', { name: 'Filter by status' }).selectOption('FAILED');
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    const lesson = page.getByRole('row', { name: /Admin audit lesson/ });
    await expect(lesson).toBeVisible();
    await expect(lesson).toContainText(/failed/i);

    await page.goto('/admin/users');
    await expect(page.getByRole('heading', { name: 'Users & access' })).toBeVisible();
    await expect(page.getByRole('row', { name: /Browser learner/ })).toContainText('Owner');
    await page.goto('/admin/health');
    await expect(page.getByRole('heading', { name: 'System Health' })).toBeVisible();

    await page.goto('/admin/site-config');
    await expect(page.getByRole('heading', { name: 'Admin Settings' })).toBeVisible();
    const liveModel = page.getByLabel('Live model', { exact: true });
    const originalModel = await liveModel.inputValue();
    const save = page.getByRole('button', { name: 'Save changes', exact: true });
    await liveModel.fill('gemini-4-live-translate');
    await save.click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await page.reload();
    await expect(liveModel).toHaveValue('gemini-4-live-translate');
    await liveModel.fill(originalModel);
    await save.click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();

    await page.goto('/admin/providers');
    await expect(page.getByRole('heading', { name: 'Providers & models' })).toBeVisible();
    await page.getByRole('tab', { name: /keys/i }).click();
    await expect(page.getByText('AI provider keys', { exact: true })).toBeVisible();
    await page.getByRole('tab', { name: /test/i }).click();
    await expect(page.getByRole('tab', { name: 'Test', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await page.goto('/admin/models');
    await expect(page.getByRole('heading', { name: 'Model Tester' })).toBeVisible();

    await page.goto('/admin/queues');
    await expect(page.getByRole('heading', { name: 'Queues' })).toBeVisible();
    await page.getByRole('checkbox', { name: 'Auto-refresh' }).uncheck();
    await page
      .getByRole('searchbox', { name: 'Search queues by name or description' })
      .fill(queueName);
    const queueRow = page.getByRole('row', { name: /waveform-generation/ });
    await queueRow.getByRole('button', { name: 'View Failed (2)' }).click();
    await expect(queueRow.getByText('Disposable admin queue failure')).toHaveCount(2);
    await queueRow.getByRole('button', { name: 'Retry', exact: true }).first().click();
    await expect
      .poll(() => queue.getJobCounts('failed', 'waiting'))
      .toMatchObject({
        failed: 1,
        waiting: 1,
      });
    page.once('dialog', (dialog) => dialog.dismiss());
    await queueRow.getByRole('button', { name: 'Clear All' }).click();
    await expect.poll(() => queue.getFailedCount()).toBe(1);
    page.once('dialog', (dialog) => dialog.accept());
    await queueRow.getByRole('button', { name: 'Clear All' }).click();
    await expect.poll(() => queue.getFailedCount()).toBe(0);

    await page.goto('/settings');
    await page.getByRole('button', { name: 'Delete Account', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Yes, Delete My Account' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Yes, Delete My Account' })).toHaveCount(0);
    await page.getByRole('link', { name: /connect a device/i }).click();
    await expect(page.getByRole('heading', { name: 'Connect a device' })).toBeVisible();
    await page.getByLabel('Key Name', { exact: true }).fill('Disposable admin browser key');
    const created = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && response.url().endsWith('/api/v1/keys')
    );
    await page.getByRole('button', { name: 'Create Key', exact: true }).click();
    const key = (await (await created).json()) as ApiKeyCreated;
    const createdDialog = page.getByRole('dialog', { name: 'API Key Created' });
    await expect(createdDialog).toBeVisible();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await createdDialog.getByRole('button', { name: 'Copy', exact: true }).click();
    await expect(createdDialog.getByText('Key copied to clipboard')).toBeVisible();
    expect(
      await page.evaluate(async (expected) => {
        const matches = (await navigator.clipboard.readText()) === expected;
        await navigator.clipboard.writeText('');
        return matches;
      }, key.key)
    ).toBe(true);
    await createdDialog.getByRole('button', { name: 'Done', exact: true }).click();
    const bearer = { authorization: `Bearer ${key.key}` };
    expect((await request.get('/api/v1/courses', { headers: bearer })).status()).toBe(200);
    const revoked = page.waitForResponse(
      (response) =>
        response.request().method() === 'DELETE' && response.url().endsWith(`/keys/${key.id}`)
    );
    await page.getByRole('button', { name: 'Revoke', exact: true }).click();
    expect((await revoked).ok()).toBe(true);
    await expect(page.getByRole('heading', { name: 'Inactive Keys (1)' })).toBeVisible();
    expect((await request.get('/api/v1/courses', { headers: bearer })).status()).toBe(401);
    await page.reload();
    const keys = page.getByRole('region', { name: 'API keys for clients and scripts' });
    await expect(keys.getByText('Disposable admin browser key', { exact: true })).toHaveCount(1);
    await expect(keys.getByRole('heading', { name: 'Inactive Keys (1)' })).toBeVisible();
  } finally {
    await worker.close();
    for (const jobId of ['admin-audit-retry', 'admin-audit-clear']) {
      await queue.remove(jobId);
    }
    await queue.close();
    connection.disconnect();
    await database.apiUsageLog.delete({ where: { id: usage.id } });
    await database.episode.delete({ where: { id: episode.id } });
    await database.user.update({
      where: { id: owner.id },
      data: {
        hasCompletedOnboarding: owner.hasCompletedOnboarding,
        showAgentUsageStatus: owner.showAgentUsageStatus,
      },
    });
  }
});

test('legacy role data cannot grant admin access or change the role shown to the owner', async ({
  page,
}) => {
  const owner = await database.user.findFirstOrThrow({ where: { name: 'Browser learner' } });
  const learner = await seedBrowserLearner('Browser legacy role learner');
  await database.user.update({
    where: { id: owner.id },
    data: { hasCompletedOnboarding: true, showAgentUsageStatus: false },
  });
  await database.user.update({
    where: { id: learner.id },
    data: { hasCompletedOnboarding: true, showAgentUsageStatus: false, role: 'ADMIN' },
  });
  try {
    await page.goto('/access');
    await page.getByLabel(/password/i).fill('browser test household password');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Switch to Browser learner' }).click();
    await expect(page).toHaveURL(/\/(learn|dashboard)$/);

    await page.goto('/admin/users');
    const row = page.getByRole('row', { name: /Browser legacy role learner/ });
    await expect(row.getByRole('cell', { name: 'Learner', exact: true })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'User role' })).toHaveCount(0);
    const retirement = await page.request.patch(`/api/v1/admin/users/${learner.id}/role`, {
      data: { role: 'USER' },
    });
    expect(retirement.status()).toBe(410);
    const stored = await database.user.findUniqueOrThrow({ where: { id: learner.id } });
    expect(stored.role).toBe('ADMIN');

    await page.goto('/profiles');
    await page.getByRole('button', { name: `Switch to ${learner.name}` }).click();
    await expect(page).toHaveURL(/\/(learn|dashboard)$/);
    await page.goto('/admin/users');
    await expect(page).toHaveURL(/\/(learn|dashboard)$/);
    expect((await page.request.get('/api/v1/admin/site-config')).status()).toBe(403);
  } finally {
    await database.user.update({
      where: { id: learner.id },
      data: { role: 'USER' },
    });
    await database.user.update({
      where: { id: owner.id },
      data: {
        hasCompletedOnboarding: owner.hasCompletedOnboarding,
        showAgentUsageStatus: owner.showAgentUsageStatus,
      },
    });
  }
});
