import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { prismaUnfiltered as database } from '@/lib/prisma';

test.afterAll(async () => database.$disconnect());

test('uploaded PDF and text pages become cited source context on the learning map', async ({
  page,
}) => {
  test.setTimeout(180_000);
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
    create: { nativeLang: 'en', targetLang: 'de', title: 'German source materials' },
    update: { title: 'German source materials' },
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
    },
    update: {},
  });

  const pdfSentence = 'Die Fahrkarten werden am Schalter verkauft.';
  const doc = await page.context().newPage();
  let pdf: Buffer;
  try {
    await doc.setContent(`<!doctype html><html lang="de"><p>${pdfSentence}</p></html>`);
    pdf = await doc.pdf();
  } finally {
    await doc.close();
  }
  const textSentence = 'Der Zug ist schon angekommen.';
  const files = [
    { name: 'Ticket office.pdf', mimeType: 'application/pdf', buffer: pdf, sentence: pdfSentence },
    {
      name: 'Station announcements.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(textSentence),
      sentence: textSentence,
    },
  ];

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/access');
  await page.getByLabel(/password/i).fill('browser test household password');
  await page.getByRole('button', { name: /sign in|continue|enter/i }).click();
  await expect(page).toHaveURL(/\/profiles$/);
  const switchProfile = () =>
    page.request.post('/api/v1/profiles/switch', {
      data: { profileId: user.id },
      headers: { Origin: process.env.NEXT_PUBLIC_APP_URL! },
    });
  let profile = await switchProfile();
  if (profile.status() === 503) profile = await switchProfile();
  expect(profile.status(), await profile.text()).toBe(200);
  await page.goto('/learn');
  const card = page.getByRole('listitem').filter({
    has: page.getByRole('heading', { name: curriculum.title, exact: true }),
  });
  const details = card.getByText('Materials, settings and class history');
  await details.click();
  const openNotes = card.getByRole('button', { name: /Course notes/ });
  await openNotes.click();
  await card
    .getByLabel('Choose original files')
    .setInputFiles(files.map(({ name, mimeType, buffer }) => ({ name, mimeType, buffer })));
  await card.getByRole('button', { name: 'Upload originals', exact: true }).click();
  await expect(
    card.getByText('Original files saved. Page processing continues in the background.')
  ).toBeVisible();
  const originals: string[] = [];
  for (const { name, mimeType, buffer, sentence } of files) {
    const ledger = card.getByRole('region', { name: `Processing ${name}` });
    await ledger.getByRole('button', { name: 'Inspect page 1 text' }).click({ timeout: 60_000 });
    await ledger.getByRole('button', { name: 'Read embedded text' }).click();
    await expect(ledger.getByText(sentence, { exact: true })).toBeVisible();
    const material = await database.courseMaterial.findFirstOrThrow({
      where: { courseId: course.id, userId: user.id, name },
    });
    expect(material.originalSha256).toBe(createHash('sha256').update(buffer).digest('hex'));
    if (mimeType === 'application/pdf') {
      expect(material.processingStatus).toBe('PARTIAL');
      await expect(ledger.getByText('Visual recognition unavailable')).toBeVisible();
    } else {
      expect(material.processingStatus).toBe('READY');
    }
    const original = await page.request.get(
      (await ledger.getByRole('link', { name: 'Download original' }).getAttribute('href'))!
    );
    expect(original.status()).toBe(200);
    expect(await original.body()).toEqual(buffer);
    originals.push(material.id);
  }

  await page.reload();
  await details.click();
  await openNotes.click();
  const analysisPanel = card.getByRole('region', { name: 'Analyze course materials' });
  for (const { name } of files) await analysisPanel.getByRole('checkbox', { name }).check();
  await analysisPanel.getByRole('button', { name: 'Analyze teaching focuses' }).click();
  await expect(analysisPanel.getByText('Source analysis: partial.', { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await expect(analysisPanel.getByText('1 unresolved page entry', { exact: true })).toBeVisible();
  const analysis = await database.materialAnalysis.findFirstOrThrow({
    where: { intendedCourseId: course.id, status: 'PARTIAL' },
    include: { sources: true },
  });
  expect(analysis.sources.map((source) => source.materialId).sort()).toEqual(originals.sort());
  expect(analysis.coverage).toMatchObject({
    analyzedChunks: 2,
    readableTextComplete: true,
    originalContentComplete: false,
  });
  await card.getByRole('link', { name: /Learning map and level requirements/ }).click();
  const library = page.getByRole('region', { name: 'Classes from your materials' });
  await library
    .getByRole('button', {
      name: /Ticket office\.pdf.*Station announcements\.txt|Station announcements\.txt.*Ticket office\.pdf/,
    })
    .click();
  await library.getByRole('button', { name: /Passive at the ticket counter/ }).click();
  await library.getByText('Source evidence (1 excerpt)', { exact: true }).click();
  const excerpt = library.getByText(pdfSentence, { exact: true });
  const originalLink = library.getByRole('link', { name: 'Open original at page 1' });
  await expect(originalLink).toHaveAttribute(
    'href',
    /\/file\?variant=original&disposition=inline#page=1$/
  );
  await originalLink.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const bottomNavigation = page.getByRole('navigation', { name: 'Mobile navigation' });
  const [quote, link, nav] = await Promise.all([
    excerpt.boundingBox(),
    originalLink.boundingBox(),
    bottomNavigation.boundingBox(),
  ]);
  expect(quote?.y).toBeGreaterThanOrEqual(0);
  expect(quote && nav ? nav.y - quote.y - quote.height : -1).toBeGreaterThanOrEqual(8);
  expect(link && nav ? nav.y - link.y - link.height : -1).toBeGreaterThanOrEqual(8);
  await originalLink.click({ trial: true });
  await page.screenshot({
    path: test.info().outputPath('course-material-source-evidence-375.png'),
  });
});
