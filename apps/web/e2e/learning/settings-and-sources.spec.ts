import { expect, test, type Page } from '@playwright/test';
import { prismaUnfiltered as database } from '@/lib/prisma';
import { seedBrowserLearner, seedLearningMapCourse } from '../learning-map-fixture';

test.use({ viewport: { width: 375, height: 812 }, isMobile: true, colorScheme: 'light' });
test.afterAll(async () => database.$disconnect());

async function signIn(page: Page, learnerName: string) {
  await page.goto('/access');
  await page.getByLabel(/password/i).fill('browser test household password');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: `Switch to ${learnerName}` }).click();
  await expect(page).toHaveURL(/\/(dashboard|learn)$/);
}

test('a learner can jump to another course and open its dictionary with the keyboard', async ({
  page,
}) => {
  const learner = await seedBrowserLearner('Browser language switcher');
  const french = await seedLearningMapCourse('fr', 'A1', learner.id);
  const japanese = await seedLearningMapCourse('ja', 'A2', learner.id);
  const source = await database.curriculum.findUniqueOrThrow({
    where: { id: japanese.curriculumId! },
  });
  const destination = await database.curriculum.findUniqueOrThrow({
    where: { id: french.curriculumId! },
  });
  await signIn(page, learner.name);
  await page.goto('/learn');
  const items = page.getByRole('listitem');
  const start = items.getByLabel(`Switch course from ${source.title}`);
  const label = `Switch course from ${destination.title}`;
  const selected = items.filter({ has: page.getByLabel(label) });
  const heading = selected.getByLabel(label);
  const takeClass = selected.getByRole('button', { name: 'Take a class at this level' });
  await expect(takeClass).toBeEnabled();
  await start.focus();
  await page.keyboard.press('Enter');
  const course = page.getByRole('navigation', { name: `Other courses from ${source.title}` });
  const target = course.getByRole('link', { name: destination.title });
  await page.keyboard.press('Tab');
  await expect(target).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport({ ratio: 1 });
  const dictionary = selected.getByRole('link', { name: /Vocabulary/ });
  await expect(dictionary).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Tab');
  await expect(selected.getByRole('link', { name: 'Confirm your level' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(takeClass).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dictionary).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(
    (url) => url.pathname === '/learn/vocabulary' && url.searchParams.get('course') === french.id
  );
  await expect(page.getByText(destination.title, { exact: true }).first()).toBeVisible();
});

test('a sourced class rejects an unreadable link and lets the learner edit their source', async ({
  page,
}) => {
  const learner = await seedBrowserLearner('Browser invalid source learner');
  const course = await seedLearningMapCourse('fr', 'A1', learner.id);
  const curriculum = await database.curriculum.findUniqueOrThrow({
    where: { id: course.curriculumId! },
  });
  await database.lesson.upsert({
    where: { curriculumId_order: { curriculumId: curriculum.id, order: 1 } },
    create: {
      curriculumId: curriculum.id,
      order: 1,
      slug: 'browser-greetings',
      level: 'A1',
      title: 'Greeting a friend',
      objective: 'Greet a friend in French',
      grammarPoints: ['present'],
      vocabThemes: ['greetings'],
      targetVocab: [{ lemma: 'bonjour', gloss: 'hello' }],
    },
    update: {},
  });
  const classCount = await database.courseClass.count({ where: { courseId: course.id } });
  await signIn(page, learner.name);
  await page.goto('/learn');
  const card = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: curriculum.title, exact: true }) });
  const details = card.getByText('Materials, settings and class history');
  await expect(card.getByRole('button', { name: /Class about/ })).toBeHidden();
  await details.press('Enter');
  await card.getByRole('button', { name: /Class about/ }).click();
  const source = card.getByRole('textbox', { name: 'Paste an article, paper, or video link' });
  const url = `${process.env.SOTTO_BROWSER_PROVIDER}/unreadable-source-fixture`;
  await source.fill(url);
  await details.click();
  await expect(source).toBeHidden();
  await details.click();
  await expect(source).toHaveValue(url);
  const result = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith(`/courses/${course.id}/next-class`)
  );
  await card.getByRole('button', { name: 'Build a class from this link' }).click();
  expect((await result).status()).toBe(422);
  const alert = card.getByRole('alert');
  await expect(alert).toHaveText('The class source could not be read. Try another source.');
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(source).toHaveAccessibleDescription(
    'The class source could not be read. Try another source.'
  );
  const sourceBottom = await source.evaluate((element) => element.getBoundingClientRect().bottom);
  const alertTop = await alert.evaluate((element) => element.getBoundingClientRect().top);
  expect(alertTop - sourceBottom).toBeLessThan(24);
  const mobileNavigationTop = await page
    .getByRole('navigation', { name: 'Mobile navigation' })
    .evaluate((element) => element.getBoundingClientRect().top);
  await expect
    .poll(() => alert.evaluate((element) => element.getBoundingClientRect().bottom))
    .toBeLessThan(mobileNavigationTop);
  await expect(source).toBeInViewport({ ratio: 1 });
  await expect(source).toHaveValue(url);
  await expect(card.getByRole('button', { name: 'Build a class from this link' })).toBeEnabled();
  expect(await database.courseClass.count({ where: { courseId: course.id } })).toBe(classCount);
  await page.screenshot({ path: test.info().outputPath('sourced-class-rejection-375.png') });
  await source.fill('https://example.org/another-article');
  await expect(alert).toHaveCount(0);
  await expect(source).toHaveAccessibleDescription('');
  await expect(source).toHaveValue('https://example.org/another-article');
  const lastTopic = card.getByRole('button', { name: 'A turning point in history' });
  await lastTopic.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await expect(lastTopic).toBeInViewport({ ratio: 1 });
  const topicBottom = await lastTopic.evaluate((element) => element.getBoundingClientRect().bottom);
  expect(topicBottom).toBeLessThan(mobileNavigationTop);
  await lastTopic.click({ trial: true });
  const topicSize = await lastTopic.boundingBox();
  expect(topicSize?.height).toBeGreaterThanOrEqual(44);
});

test('a mobile learner saves appearance and switches audio off and back on across reloads', async ({
  page,
}) => {
  const learner = await seedBrowserLearner('Browser settings learner');
  const course = await seedLearningMapCourse('fr', 'A1', learner.id);
  await signIn(page, learner.name);
  await page.goto('/settings');
  const mode = page.getByRole('group', { name: 'Color mode' });
  await mode.getByRole('button', { name: 'Dark', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect
    .poll(async () =>
      database.user.findUnique({
        where: { id: course.userId },
        select: { themeMode: true },
      })
    )
    .toEqual({ themeMode: 'dark' });

  const speech = page.getByRole('region', { name: 'Speech selection' });
  await speech.getByRole('button', { name: 'Disable audio' }).click();
  await expect(speech.getByText(/^Audio disabled\. Text learning continues/)).toBeVisible();
  await page.reload();
  await expect(mode.getByRole('button', { name: 'Dark', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(speech.getByText(/^Audio disabled\. Text learning continues/)).toBeVisible();
  await speech.getByRole('button', { name: /^Turn on.*default/ }).click();
  await expect(speech.getByText(/^Configured speech:/)).toBeVisible();
  await page.reload();
  await expect(speech.getByText(/^Configured speech:/)).toBeVisible();
  await expect(speech.getByRole('button', { name: /^Use .*default/ })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.screenshot({ path: test.info().outputPath('mobile-settings-375.png') });
});

test('unauthenticated PWA manifest, service worker, and icons load without auth redirects', async ({
  page,
  request,
}) => {
  const manifestRes = await request.get('/manifest.json', { maxRedirects: 0 });
  expect(manifestRes.status()).toBe(200);
  expect(manifestRes.headers()['content-type']).toContain('application/json');
  const manifest = (await manifestRes.json()) as {
    short_name: string;
    display: string;
    icons: Array<{ src: string; type?: string; purpose?: string }>;
  };
  expect(manifest).toMatchObject({ short_name: 'Sotto', display: 'standalone' });
  expect(manifest.icons.length).toBeGreaterThan(0);

  const swRes = await request.get('/sw.js', { maxRedirects: 0 });
  expect(swRes.status()).toBe(200);
  expect(swRes.headers()['content-type']).toMatch(/javascript/);

  const assetPaths = new Set([
    '/brand/sotto-mark.svg',
    '/apple-touch-icon.png',
    ...manifest.icons.map((icon) => icon.src),
  ]);
  for (const assetPath of assetPaths) {
    const assetRes = await request.get(assetPath, { maxRedirects: 0 });
    expect(assetRes.status(), `Expected 200 OK for public asset ${assetPath}`).toBe(200);
    const contentType = assetRes.headers()['content-type'] ?? '';
    expect(contentType, `Unexpected HTML response for ${assetPath}`).not.toContain('text/html');
    expect((await assetRes.body()).byteLength).toBeGreaterThan(0);
  }

  await page.goto('/access');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.json');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    'href',
    '/apple-touch-icon.png'
  );
});

test('mobile Chromium recognizes the app manifest as installable', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'Manifest installability is queried through Chromium DevTools.'
  );
  await page.goto('/download');
  const browserPage = await page.context().newCDPSession(page);
  try {
    const manifest = await browserPage.send('Page.getAppManifest');
    expect(manifest.errors).toEqual([]);
    expect(JSON.parse(manifest.data ?? '{}')).toMatchObject({
      short_name: 'Sotto',
      display: 'standalone',
    });
    const installability = await browserPage.send('Page.getInstallabilityErrors');
    expect(installability.installabilityErrors).toEqual([]);
  } finally {
    await browserPage.detach();
  }
});
