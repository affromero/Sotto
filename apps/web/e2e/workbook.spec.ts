import { expect, test } from '@playwright/test';
import { prismaUnfiltered as database } from '@/lib/prisma';

test.afterAll(async () => database.$disconnect());

test('a learner prints their mobile workbook without the private grading explanation', async ({
  page,
}) => {
  const user = await database.user.findFirstOrThrow({ where: { role: 'ADMIN' } });
  await database.user.update({
    where: { id: user.id },
    data: { hasCompletedOnboarding: true, showAgentUsageStatus: false },
  });
  const lesson = await database.lesson.findFirstOrThrow({
    where: { curriculum: { nativeLang: 'en', targetLang: 'es' }, slug: 'greetings' },
    include: { curriculum: { select: { title: true } } },
  });
  const course = await database.course.upsert({
    where: {
      userId_nativeLang_targetLang: { userId: user.id, nativeLang: 'en', targetLang: 'es' },
    },
    create: {
      userId: user.id,
      curriculumId: lesson.curriculumId,
      nativeLang: 'en',
      targetLang: 'es',
    },
    update: {},
  });
  const privateExplanation = 'BROWSER_WORKBOOK_PRIVATE_GRADING';
  const question = 'Which greeting would you use to say hello to a friend?';
  const cls = await database.courseClass.create({
    data: {
      courseId: course.id,
      lessonId: lesson.id,
      order: 1,
      sourceTitle: 'Workbook print practice',
      status: 'AVAILABLE',
      sections: {
        create: {
          skill: 'GRAMMAR',
          attempt: 1,
          seed: 'workbook-print-fixture',
          spec: {},
          status: 'READY',
          questions: {
            create: {
              order: 1,
              skill: 'GRAMMAR',
              question,
              options: ['Hola', 'Gracias', 'Adiós', 'Buenas noches'],
              correctIndex: 0,
              explanation: privateExplanation,
            },
          },
        },
      },
    },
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
  await page.goto('/learn');
  const card = page.getByRole('listitem').filter({
    has: page.getByRole('heading', { name: lesson.curriculum.title, exact: true }),
  });
  await card.getByText('Materials, settings and class history').click();
  await card.getByRole('link', { name: /Open Workbook print practice workbook/ }).click();
  await expect(page).toHaveURL(new RegExp(`/classes/${cls.id}/worksheet$`));
  const workbook = page.getByRole('main', { name: 'iPad workbook' });
  await expect(workbook.getByRole('heading', { name: lesson.title, exact: true })).toBeVisible();
  await expect(workbook.getByText(question, { exact: false })).toBeVisible();

  // Headless Chromium exposes PDF generation separately from its native print dialog.
  await page.evaluate(() => {
    window.print = () => document.body.setAttribute('data-worksheet-print-requested', 'true');
  });
  const print = page.getByRole('button', { name: 'Save this iPad workbook as a PDF' });
  await print.click();
  await expect(page.locator('body')).toHaveAttribute('data-worksheet-print-requested', 'true');
  await page.emulateMedia({ media: 'print' });
  await expect(print).toBeHidden();
  const pdf = await page.pdf({
    path: test.info().outputPath('learner-workbook.pdf'),
    preferCSSPageSize: true,
    printBackground: true,
  });
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: new Uint8Array(pdf) });
  try {
    const { text, total } = await parser.getText();
    expect(total).toBeGreaterThan(0);
    expect(text).toContain(lesson.title);
    expect(text.replace(/\s+/g, ' ')).toContain(question);
    expect(text).toContain('Hola');
    expect(text).not.toContain(privateExplanation);
  } finally {
    await parser.destroy();
  }
});
