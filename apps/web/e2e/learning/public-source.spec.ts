import { expect, test } from '@playwright/test';
import { prismaUnfiltered as database } from '@/lib/prisma';
import { seedBrowserLearner, seedLearningMapCourse } from '../learning-map-fixture';

test.use({ viewport: { width: 375, height: 812 }, isMobile: true });
test.afterAll(async () => database.$disconnect());

test('a learner opens a class created from the public IANA source', async ({ page }) => {
  test.skip(process.env.SOTTO_TEST_PUBLIC_SOURCE !== '1', 'Requires an anonymous public IANA read');
  test.setTimeout(180_000);
  const learner = await seedBrowserLearner('Browser public source learner');
  await seedLearningMapCourse('fr', 'A1', learner.id);
  const curriculum = await database.curriculum.findUniqueOrThrow({
    where: { nativeLang_targetLang: { nativeLang: 'en', targetLang: 'es' } },
  });
  await database.user.update({
    where: { id: learner.id },
    data: { preferredTtsProvider: 'disabled' },
  });
  await database.lesson.create({
    data: {
      curriculumId: curriculum.id,
      level: 'A2',
      order: 2,
      slug: 'domains',
      title: 'Los dominios de IANA',
      objective: 'Describe rules and uses of reserved domains.',
      grammarPoints: ['present tense agreement'],
      vocabThemes: ['internet'],
      targetVocab: [{ lemma: 'dominio', gloss: 'domain' }],
    },
  });
  const course = await database.course.create({
    data: {
      userId: learner.id,
      nativeLang: 'en',
      targetLang: 'es',
      curriculumId: curriculum.id,
      startLevel: 'A2',
      currentLevel: 'A2',
    },
  });
  await page.goto('/access');
  await page.getByLabel(/password/i).fill('browser test household password');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: `Switch to ${learner.name}` }).click();
  await expect(page).toHaveURL(/\/(dashboard|learn)$/);
  await page.goto('/learn');
  const card = page.getByRole('listitem').filter({
    has: page.getByRole('heading', { name: curriculum.title, exact: true }),
  });
  const sourceUrl = 'https://www.iana.org/domains/reserved';
  await card.getByText('Materials, settings and class history').click();
  await card.getByRole('button', { name: /Class about/ }).click();
  await card
    .getByRole('textbox', { name: 'Paste an article, paper, or video link' })
    .fill(sourceUrl);
  const result = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith(`/courses/${course.id}/next-class`),
    { timeout: 120_000 }
  );
  await card.getByRole('button', { name: 'Build a class from this link' }).click();
  expect((await result).status()).toBe(201);
  await expect(page).toHaveURL(/\/learn\/class\//);
  await expect(page.getByRole('link', { name: 'IANA-managed Reserved Domains' })).toHaveAttribute(
    'href',
    sourceUrl
  );
  expect(
    await database.courseClass.findFirst({ where: { courseId: course.id, sourceUrl } })
  ).toMatchObject({ status: 'AVAILABLE' });
  await page.screenshot({ path: test.info().outputPath('sourced-class-375.png') });
});
