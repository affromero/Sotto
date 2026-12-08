import { test, expect, type Page } from '@playwright/test';
import { prismaUnfiltered as database } from '@/lib/prisma';
import { seedClass } from '../class-fixture';
import { seedBrowserLearner, seedLearningMapCourse } from '../learning-map-fixture';

test.use({ viewport: { width: 375, height: 812 }, timezoneId: 'UTC' });
test.afterAll(async () => database.$disconnect());

async function signIn(page: Page, learnerName = 'Browser learner') {
  await page.goto('/access');
  await page.getByLabel(/password/i).fill('browser test household password');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: `Switch to ${learnerName}` }).click();
  await expect(page).toHaveURL(/\/(dashboard|learn)$/);
}

test('a learner schedules, cancels, and reschedules durable class preparation on mobile', async ({
  page,
}) => {
  const learner = await seedBrowserLearner('Browser preparation learner');
  const course = await seedLearningMapCourse('fr', 'A1', learner.id);
  await database.lesson.upsert({
    where: { curriculumId_slug: { curriculumId: course.curriculumId!, slug: 'browser-greetings' } },
    update: {},
    create: {
      curriculumId: course.curriculumId!,
      level: 'A1',
      order: 1,
      slug: 'browser-greetings',
      title: 'Greeting a friend',
      objective: 'Greet a friend in French',
      grammarPoints: ['present'],
      vocabThemes: ['greetings'],
      targetVocab: [{ lemma: 'bonjour', gloss: 'hello' }],
    },
  });
  await signIn(page, learner.name);
  await page.goto('/learn');
  const card = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: 'French browser learning map' }) });
  const endpoint = `/api/v1/courses/${course.id}/generation`;
  const readStatus = async () => {
    const response = await page.request.get(endpoint);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const schedule = async (hoursAhead: number) => {
    const scheduleForm = card.locator('details').filter({ hasText: 'Prepare a class later' });
    if (!(await scheduleForm.evaluate((element: HTMLDetailsElement) => element.open))) {
      await scheduleForm.getByText('Prepare a class later').click();
    }
    const time = new Date(Date.now() + hoursAhead * 3600_000).toISOString().slice(0, 16);
    await scheduleForm.getByLabel('Preparation time (your local time)').fill(time);
    await scheduleForm.getByLabel('Maximum model requests, including retries').fill('12');
    const response = page.waitForResponse(
      (reply) =>
        reply.request().method() === 'POST' && reply.url().endsWith(`/${course.id}/preparation`)
    );
    await scheduleForm.getByRole('button', { name: 'Schedule preparation' }).click();
    expect((await response).status()).toBe(202);
    const status = await readStatus();
    expect(status).toMatchObject({ operationId: expect.any(String), operationStatus: 'QUEUED' });
    return status.operationId;
  };

  const original = await schedule(1);
  await page.reload();
  await expect(card.getByText(/^Scheduled for /)).toBeVisible();
  await card.getByRole('button', { name: 'View preparation details' }).click();
  const cancel = card.getByRole('button', { name: 'Cancel generation' });
  await expect(cancel).toBeVisible();
  await expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true
  );
  await page.screenshot({ path: test.info().outputPath('scheduled-preparation-375.png') });
  await cancel.click();
  await expect.poll(async () => (await readStatus()).operationStatus).toBe('CANCELLED');
  const replacement = await schedule(2);
  expect(replacement).not.toBe(original);
  await cancel.click();
  await expect.poll(async () => (await readStatus()).operationStatus).toBe('CANCELLED');
});

test('a failed grammar quiz admits fresh questions and unlocks reading after a passing retry', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const fixture = await seedClass();
  const target = await database.courseClass.findUniqueOrThrow({
    where: { id: fixture.classId },
    select: { lessonId: true, skillRequirements: true },
  });
  // This scenario starts after the learner has already completed their first A1 class.
  await database.courseClass.create({
    data: {
      courseId: fixture.courseId,
      lessonId: target.lessonId,
      order: 0,
      status: 'PASSED',
      createdAt: new Date('2020-01-01T00:00:00Z'),
      ...(target.skillRequirements ? { skillRequirements: target.skillRequirements } : {}),
    },
  });
  await signIn(page);
  await page.goto(`/learn/class/${fixture.classId}`);
  await page.getByRole('button', { name: 'Begin the class' }).click();
  const questions = page.getByRole('region', { name: /^Question \d+$/ });
  await expect(questions).toHaveCount(fixture.counts.GRAMMAR);
  for (const question of await questions.all()) {
    await question.getByRole('button', { name: 'Option 2: Danke' }).click();
  }
  await expect(page.getByText('More practice needed')).toBeVisible();
  const admission = page.waitForResponse(
    (reply) =>
      reply.request().method() === 'POST' && reply.url().endsWith(`/classes/${fixture.classId}`)
  );
  await page
    .getByRole('region', { name: 'Grammar result' })
    .getByRole('button', { name: 'Practise with new questions' })
    .click();
  expect((await admission).status()).toBe(202);
  const freshQuestion = page.getByText('Which sentence greets Petra?');
  const retryFailure = page.getByText(/Class refresh failed|The new questions are not ready/i);
  await expect(freshQuestion.or(retryFailure).first()).toBeVisible({ timeout: 120_000 });
  await expect(freshQuestion).toBeVisible();
  await expect(page.getByText('Choose the greeting (grammar).')).toHaveCount(0);
  await expect(questions).toHaveCount(fixture.counts.GRAMMAR);
  for (const question of await questions.all()) {
    await question.getByRole('button', { name: /^Option \d+: Hallo,/ }).click();
    await expect(question.getByText('Correct', { exact: true })).toBeVisible();
  }
  await expect(page.getByText('Ready to continue')).toBeVisible();
  const clinic = page.getByRole('region', { name: 'Feedback Clinic' });
  await expect(clinic.getByText('Grammar: right choice', { exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Continue · Reading' }).click();
  await expect(page.getByRole('navigation', { name: 'Class location' })).toContainText('Reading');
  const reading = page.getByRole('region', { name: 'Reading', exact: true });
  await expect(reading).toBeFocused();
  await expect(reading.getByRole('heading', { name: 'Reading practice' })).toBeInViewport();
  await expect(
    reading.getByRole('heading', { name: 'Choose the greeting (reading).' }).first()
  ).toBeInViewport();
  await expect(page.getByText('Grammar: right choice', { exact: true })).toHaveCount(0);
  const navigation = page.getByRole('complementary', { name: 'Class navigation' });
  await expect(navigation.getByRole('button', { name: /^Speaking/ })).toBeInViewport({ ratio: 1 });
  await expect(navigation.getByRole('button', { name: /^Writing/ })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath('quiz-retry-375.png') });
});
