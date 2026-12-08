import { expect, test, type Page } from '@playwright/test';
import { getBlueprint } from '@/lib/exam-blueprint';
import { prismaUnfiltered as database } from '@/lib/prisma';
import { setSiteConfig } from '@/lib/site-config';

test.afterAll(async () => database.$disconnect());

async function prepareExamCourse() {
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
    where: { nativeLang_targetLang: { nativeLang: 'en', targetLang: 'de' } },
    create: {
      nativeLang: 'en',
      targetLang: 'de',
      title: 'German greetings',
      lessons: {
        create: {
          level: 'A1',
          order: 1,
          slug: 'greetings',
          title: 'Greeting friends',
          objective: 'Greet a friend',
          grammarPoints: ['present'],
          vocabThemes: ['greetings'],
          targetVocab: [{ lemma: 'Hallo', gloss: 'hello' }],
        },
      },
    },
    update: {},
  });
  const course = await database.course.upsert({
    where: {
      userId_nativeLang_targetLang: { userId: user.id, nativeLang: 'en', targetLang: 'de' },
    },
    create: {
      userId: user.id,
      curriculumId: curriculum.id,
      nativeLang: 'en',
      targetLang: 'de',
      currentLevel: 'A1',
    },
    update: {},
  });
  return { user, course, curriculum };
}

async function openExamHub(page: Page, userId: string, courseId: string) {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/access');
  await page.getByLabel(/password/i).fill('browser test household password');
  await page.getByRole('button', { name: /sign in|continue|enter/i }).click();
  await expect(page).toHaveURL(/\/profiles$/);
  const profile = await page.request.post('/api/v1/profiles/switch', {
    data: { profileId: userId },
    headers: { Origin: process.env.NEXT_PUBLIC_APP_URL! },
  });
  expect(profile.status()).toBe(200);
  const examHub = `/learn/exams?course=${courseId}`;
  await page.goto(examHub);
  return examHub;
}

test('a learner grades writing and reopens the scored result of a saved practice exam', async ({
  page,
}) => {
  const { user, course } = await prepareExamCourse();
  const blueprint = getBlueprint('GOETHE', 'A1');
  const explanation = 'Hallo is an informal greeting.';
  const responseText = 'Guten Morgen, mein Freund!';
  const exam = await database.mockExam.create({
    data: {
      userId: user.id,
      courseId: course.id,
      institution: blueprint.institution,
      level: blueprint.level,
      blueprintId: blueprint.id,
      status: 'READY',
      sections: {
        create: blueprint.sections.map(({ skill, part, format, weight }, index) => ({
          skill,
          part,
          format,
          weight,
          order: index + 1,
          status: skill === 'READING' || skill === 'WRITING' ? 'READY' : 'FAILED',
          ...(skill === 'READING' && {
            questions: {
              create: {
                order: 1,
                skill,
                question: 'Which phrase greets a friend?',
                options: ['Hallo!', 'Danke!', 'Bitte!', 'Tschüss!'],
                correctIndex: 0,
                explanation,
              },
            },
          }),
          ...(skill === 'WRITING' && {
            writingPrompts: { create: { order: 1, task: 'Greet a friend.' } },
          }),
        })),
      },
    },
  });
  const examHub = await openExamHub(page, user.id, course.id);
  const historyCard = page.getByRole('button', { name: /Goethe-Zertifikat A1/ });
  await historyCard.click();
  await expect(page).toHaveURL(new RegExp(`/learn/exams/${exam.id}$`));
  await expect(page.getByText(explanation, { exact: true })).toHaveCount(0);
  await expect(
    page.getByText('This section could not be generated. The rest of the exam still counts.')
  ).toHaveCount(2);
  await page.getByRole('radio', { name: 'Hallo!', exact: true }).check();
  await page.getByRole('textbox', { name: 'Your writing response' }).fill(responseText);
  await page.getByRole('button', { name: 'Submit response' }).click();
  await expect(page.getByText('Submitted · 100%.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Submit exam' }).click();
  await expect(page.getByText('A1 borderline (mock)', { exact: true })).toBeVisible();
  await expect(page.getByText('Overall 50%', { exact: true })).toBeVisible();
  await expect(page.getByText(explanation, { exact: true })).toBeVisible();

  await page.goto(examHub);
  await expect(historyCard).toHaveText(/A1 borderline \(mock\).*50%/);
  await historyCard.click();
  await expect(
    page.getByText('You completed the reading and writing sections successfully.')
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit exam' })).toHaveCount(0);
  const saved = await database.mockExam.findUniqueOrThrow({
    where: { id: exam.id },
    include: { submission: { include: { sectionResults: true } } },
  });
  expect(saved.status).toBe('SCORED');
  expect(saved.submission).toMatchObject({
    overallScore: 0.5,
    sectionResults: expect.arrayContaining([
      expect.objectContaining({ skill: 'READING', score: 1 }),
      expect.objectContaining({ skill: 'WRITING', score: 1 }),
      expect.objectContaining({ skill: 'LISTENING', score: 0 }),
      expect.objectContaining({ skill: 'SPEAKING', score: 0 }),
    ]),
  });
  const freshCourse = await database.course.findUniqueOrThrow({ where: { id: course.id } });
  expect(freshCourse.currentLevel).toBe(course.currentLevel);
});

test('a learner starts a mock exam and receives all four generated sections and audio', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { user, course, curriculum } = await prepareExamCourse();
  await database.user.update({
    where: { id: user.id },
    data: { preferredTtsProvider: 'local', preferredTtsModel: 'local' },
  });
  await setSiteConfig(
    {
      ttsProvider: 'local',
      ttsBaseUrl: process.env.SOTTO_BROWSER_PROVIDER!,
      ttsVoices: 'fixture-voice',
    },
    user.id
  );
  await database.lesson.upsert({
    where: { curriculumId_slug: { curriculumId: curriculum.id, slug: 'berlin-station-exam' } },
    create: {
      curriculumId: curriculum.id,
      level: 'A1',
      order: 2,
      slug: 'berlin-station-exam',
      title: 'At the Berlin station',
      objective: 'Navigate the Berlin station',
      grammarPoints: ['present'],
      vocabThemes: ['train travel'],
      targetVocab: [{ lemma: 'Fahrkarte', gloss: 'ticket' }],
    },
    update: {},
  });
  await openExamHub(page, user.id, course.id);
  await page.getByRole('button', { name: 'Start the exam', exact: true }).click();
  await expect(page).toHaveURL(/\/learn\/exams\/[^/?]+$/, { timeout: 90_000 });
  const id = new URL(page.url()).pathname.split('/').at(-1);
  const exam = await database.mockExam.findUniqueOrThrow({
    where: { id },
    include: {
      sections: {
        include: { questions: true, writingPrompts: true, speakingPrompts: true },
      },
    },
  });
  expect(exam.status).toBe('READY');
  expect(exam.sections).toHaveLength(4);
  expect(exam.sections.map(({ skill, status }) => ({ skill, status }))).toEqual(
    expect.arrayContaining(
      ['READING', 'LISTENING', 'WRITING', 'SPEAKING'].map((skill) => ({ skill, status: 'READY' }))
    )
  );
  for (const part of ['Lesen', 'Hören', 'Schreiben', 'Sprechen']) {
    await expect(page.getByRole('heading', { name: part, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('group', { name: 'Where do Mara and Emil meet?' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Your writing response' })).toHaveCount(2);
  await expect(page.getByText('Guten Morgen, wo ist der Bahnhof?', { exact: true })).toBeVisible();
  const audio = page.locator('audio[aria-label="Listening audio"]');
  await expect(audio).toBeVisible({ timeout: 60_000 });
  await audio.evaluate((element: HTMLAudioElement) => element.play());
  await expect
    .poll(() => audio.evaluate((element: HTMLAudioElement) => element.currentTime))
    .toBeGreaterThan(0);
  await audio.evaluate((element: HTMLAudioElement) => element.pause());
  const lastReadingQuestion = page.getByRole('group', { name: 'What does Emil get?' });
  const lastReadingChoice = lastReadingQuestion.getByRole('radio', { name: 'Tea', exact: true });
  const choiceLabel = lastReadingQuestion.getByText('Tea', { exact: true });
  const bottomNavigation = page.getByRole('navigation', { name: 'Mobile navigation' });
  await choiceLabel.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const [choice, nav] = await Promise.all([
    choiceLabel.boundingBox(),
    bottomNavigation.boundingBox(),
  ]);
  expect(choice?.y).toBeGreaterThanOrEqual(0);
  expect(choice && nav ? nav.y - choice.y - choice.height : -1).toBeGreaterThanOrEqual(8);
  await choiceLabel.click();
  await expect(lastReadingChoice).toBeChecked();
  await page.screenshot({ path: test.info().outputPath('generated-mock-exam-375.png') });
});
