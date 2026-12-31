import { test, expect, type CDPSession, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { memoryGraphResponseSchema } from '@sotto/shared';
import { prismaUnfiltered as database } from '@/lib/prisma';
import { setSiteConfig } from '@/lib/site-config';
import { seedBrowserLearner } from './learning-map-fixture';

const entries = [
  ['Bahnhof', 'station'],
  ['Fahrkarte', 'ticket'],
  ['Bäckerei', 'bakery'],
  ['Rechnung', 'bill'],
  ['Wohnung', 'apartment'],
  ['Schlüssel', 'key'],
  ['Fenster', 'window'],
  ['Treppe', 'stairs'],
  ['Wetter', 'weather'],
  ['Wolke', 'cloud'],
  ['Sonne', 'sun'],
  ['Regen', 'rain'],
  ['Termin', 'appointment'],
  ['Freundschaft', 'friendship'],
  ['Weltanschauung', 'worldview'],
];
test.use({ hasTouch: true });
test.afterAll(async () => database.$disconnect());

async function touchCard(browser: CDPSession, target: Locator, direction: 'left' | 'right' | 'up') {
  if (direction === 'up') {
    // Shrinking the viewport can anchor the page to the bottom of the card.
    // Start at the top so there is room for a real upward gesture.
    await target.page().evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await expect.poll(() => target.page().evaluate(() => window.scrollY)).toBe(0);
    await expect(target).toBeInViewport({ ratio: 1 });
  } else {
    await target.evaluate((element) =>
      element.scrollIntoView({ block: 'center', behavior: 'instant' })
    );
  }
  const bounds = await target.boundingBox();
  if (!bounds) throw new Error('Flashcard touch target is unavailable');
  const dx = direction === 'right' ? 132 : direction === 'left' ? -132 : 0;
  const dy = direction === 'up' ? -132 : 0;
  const start = { x: bounds.x + bounds.width / 2 - dx / 2, y: bounds.y + bounds.height / 2 };
  await browser.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
  if (dx || dy) {
    for (const fraction of [0.25, 0.5, 0.75, 1]) {
      await browser.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: start.x + dx * fraction, y: start.y + dy * fraction }],
      });
    }
  }
  await browser.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  return bounds.y;
}

async function touchCardWebKit(target: Locator, direction: 'left' | 'right' | 'up') {
  await target.evaluate((element) =>
    element.scrollIntoView({ block: 'center', behavior: 'instant' })
  );
  const bounds = await target.boundingBox();
  if (!bounds) throw new Error('Flashcard touch target is unavailable');
  const dx = direction === 'right' ? 132 : direction === 'left' ? -132 : 0;
  const dy = direction === 'up' ? -132 : 0;
  const startX = bounds.x + bounds.width / 2 - dx / 2;
  const startY = bounds.y + bounds.height / 2;
  return target.evaluate(
    (element, params) => {
      const pointerId = 7;
      const makeTouchEvent = (
        type: 'touchstart' | 'touchmove' | 'touchend',
        active: Array<{ identifier: number; clientX: number; clientY: number }>,
        changed: Array<{ identifier: number; clientX: number; clientY: number }> = active
      ) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'touches', { value: active });
        Object.defineProperty(event, 'targetTouches', { value: active });
        Object.defineProperty(event, 'changedTouches', { value: changed });
        return event;
      };
      const startTouch = { identifier: pointerId, clientX: params.startX, clientY: params.startY };
      element.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId,
          pointerType: 'touch',
          isPrimary: true,
          button: 0,
          clientX: params.startX,
          clientY: params.startY,
        })
      );
      element.dispatchEvent(makeTouchEvent('touchstart', [startTouch]));
      let prevented = false;
      for (const fraction of [0.25, 0.5, 0.75, 1]) {
        const x = params.startX + params.dx * fraction;
        const y = params.startY + params.dy * fraction;
        const moveEvent = makeTouchEvent('touchmove', [
          { identifier: pointerId, clientX: x, clientY: y },
        ]);
        element.dispatchEvent(moveEvent);
        if (moveEvent.defaultPrevented) prevented = true;
      }
      const endX = params.startX + params.dx;
      const endY = params.startY + params.dy;
      element.dispatchEvent(
        makeTouchEvent('touchend', [], [{ identifier: pointerId, clientX: endX, clientY: endY }])
      );
      element.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          cancelable: true,
          pointerId,
          pointerType: 'touch',
          isPrimary: true,
          button: 0,
          clientX: endX,
          clientY: endY,
        })
      );
      return { prevented };
    },
    { startX, startY, dx, dy }
  );
}

async function finishFlashcards(page: Page, continuous = false) {
  const progress = page.getByRole('progressbar', { name: 'Words reviewed' });
  await expect(progress).toBeVisible();
  const cards = Number(await progress.getAttribute('max'));
  expect(cards).toBeGreaterThan(0);
  for (let index = 0; index < cards; index++) {
    await page.getByRole('button', { name: 'Know it', exact: true }).click();
    if (continuous && index + 1 === cards) return;
    await expect(progress).toHaveAttribute('value', String(index + 1));
  }
  await page.getByRole('button', { name: 'Finish session' }).click();
  await expect(page.getByText('Session complete', { exact: true })).toBeVisible();
}

async function finishSelectionAndLeave(page: Page) {
  // Let the status panel disappear between pressing and releasing Back.
  const pressed = Promise.withResolvers<void>();
  await page.route(
    '**/vocabulary/refill?*',
    async (route) => {
      await pressed.promise;
      await route.continue();
    },
    { times: 1 }
  );
  try {
    await finishFlashcards(page);
    const pending = page.getByText('Checking for more words…', { exact: true });
    const back = page.getByRole('button', { name: 'Back to vocabulary' });
    const practice = page.getByRole('button', { name: 'Type meanings for this set' });
    await expect(pending).toBeVisible();
    await back.hover();
    const backBounds = await back.boundingBox();
    const practiceBounds = await practice.boundingBox();
    await page.mouse.down();
    pressed.resolve();
    await expect(pending).toHaveCount(0);
    expect(await back.boundingBox()).toEqual(backBounds);
    expect(await practice.boundingBox()).toEqual(practiceBounds);
    await page.mouse.up();
    await expect(page.getByRole('button', { name: 'Clear selection' })).toBeVisible();
  } finally {
    pressed.resolve();
  }
}

test('imported words progress through review, refill, resumed study, and the memory graph', async ({
  page,
  browserName,
}) => {
  test.setTimeout(180_000);
  const user = await seedBrowserLearner(
    `Browser vocabulary learner ${test.info().repeatEachIndex + 1}`
  );
  await database.user.update({
    where: { id: user.id },
    data: {
      hasCompletedOnboarding: true,
      showAgentUsageStatus: false,
      preferredAiProvider: 'local',
      preferredAiModel: 'local:browser-fixture',
      preferredTtsProvider: 'local',
      preferredTtsModel: 'local',
    },
  });
  await setSiteConfig(
    {
      ttsProvider: 'local',
      ttsBaseUrl: process.env.SOTTO_BROWSER_PROVIDER!,
      ttsVoices: 'fixture-voice',
      aiProvider: 'local',
      aiModel: 'browser-fixture',
      aiBaseUrl: `${process.env.SOTTO_BROWSER_PROVIDER}/v1`,
    },
    user.id
  );
  const curriculum = await database.curriculum.upsert({
    where: { nativeLang_targetLang: { nativeLang: 'en', targetLang: 'de' } },
    create: { nativeLang: 'en', targetLang: 'de', title: 'German vocabulary browser' },
    update: {},
  });
  const course = await database.course.create({
    data: {
      userId: user.id,
      curriculumId: curriculum.id,
      nativeLang: 'en',
      targetLang: 'de',
      vocabularySupport: 'MEANING_RECALL',
    },
  });
  const incomplete = await database.learnerVocab.upsert({
    where: { courseId_lemma: { courseId: course.id, lemma: 'Gedächtnis' } },
    create: {
      courseId: course.id,
      lemma: 'Gedächtnis',
      translation: '\u00a0',
      mastery: 0.005,
      reps: 1,
      lastReviewed: new Date(Date.now() - 25 * 60 * 60 * 1000),
    },
    update: { translation: '\u00a0', mastery: 0.005, reps: 1, lastReviewed: new Date() },
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/access');
  await page.getByLabel(/password/i).fill('browser test household password');
  await page.getByRole('button', { name: /sign in|continue|enter/i }).click();
  await expect(page).toHaveURL(/\/profiles$/);
  await page.getByRole('button', { name: `Switch to ${user.name}` }).click();
  await expect(page).toHaveURL(/\/(dashboard|learn)$/);
  await page.goto('/learn');
  await page.getByRole('link', { name: /Vocabulary Swipe or practice recall/ }).click();
  await expect(page.getByRole('heading', { name: 'Add a meaning to start' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Prepare new words' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Swipe words' })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Select Gedächtnis' })).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('vocabulary-incomplete-375.png') });
  const define = page.getByRole('button', { name: 'Define Gedächtnis' });
  const vocabularyArt = page.locator('img[src*="vocabulary.webp"]:visible').first();
  await expect(vocabularyArt).toBeVisible();
  const artBox = (await vocabularyArt.boundingBox())!;
  expect((await define.boundingBox())!.y).toBeGreaterThan(artBox.y + artBox.height);
  await define.click();
  await expect(page.getByRole('heading', { name: 'Add a meaning for Gedächtnis' })).toBeFocused();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(define).toBeFocused();
  await page.goto(`/learn/vocabulary?course=${course.id}&word=${incomplete.id}`);
  await expect(page.getByRole('heading', { name: 'Add a meaning for Gedächtnis' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Prepare new words' })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('vocabulary-editor-375.png') });
  await page.getByRole('textbox', { name: 'Primary meaning' }).fill('memory');
  await page.getByRole('button', { name: 'Save meanings' }).click();
  await expect(page.getByRole('button', { name: 'Practice selection' })).toBeEnabled();
  expect(await database.vocabularyRefill.findUnique({ where: { courseId: course.id } })).toBeNull();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/learn');
  const card = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: curriculum.title, exact: true }) });
  const courseArt = card.locator('img[src*="flight.webp"]:visible').first();
  await expect(card.getByRole('link', { name: /Vocabulary 1 word due for review/ })).toBeVisible();
  await expect(courseArt).toBeVisible();
  await expect
    .poll(() => courseArt.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(card.getByRole('button', { name: 'Review 1 word' })).toBeInViewport({ ratio: 1 });
  const options = card.getByText('Class options', { exact: true });
  await options.click();
  for (const name of ['Review rigor', 'Review reasoning effort']) {
    const control = card.getByRole('combobox', { name });
    await expect(control).toBeVisible();
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await options.click();
  await card.getByText('Materials, settings and class history').click();
  const teaching = card.getByRole('combobox', { name: 'Teaching approach' });
  await expect(teaching).toBeVisible();
  expect((await teaching.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await card.getByRole('button', { name: /Course notes/ }).click();
  await card.getByLabel('Choose original files').setInputFiles({
    name: 'Vocab Deutsch.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(entries.map(([lemma, meaning]) => `${lemma} = ${meaning}`).join('\n')),
  });
  await card.getByRole('button', { name: 'Upload originals', exact: true }).click();
  await expect(
    card.getByText('Original files saved. Page processing continues in the background.', {
      exact: true,
    })
  ).toBeVisible();
  await card.getByRole('link', { name: 'View vocabulary and import progress' }).click();
  await expect(page.getByRole('heading', { name: 'Vocabulary', exact: true })).toBeVisible();
  await expect(vocabularyArt).toBeVisible();
  await expect
    .poll(() => vocabularyArt.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await expect(
    page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Words' })
  ).toHaveAttribute('aria-current', 'page');
  const uploadedVocabulary = page
    .getByRole('region', { name: 'Material vocabulary imports' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: 'Vocab Deutsch.txt', exact: true }) });
  await expect(uploadedVocabulary.getByText('Coverage verified', { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  const meter = uploadedVocabulary.getByRole('progressbar', { name: /verified sections/ });
  await expect(meter).toBeVisible();
  expect((await meter.boundingBox())!.height).toBeGreaterThanOrEqual(8);
  expect(
    await database.learnerVocab.count({
      where: { courseId: course.id, lemma: { in: entries.map(([lemma]) => lemma!) } },
    })
  ).toBe(entries.length);
  const word = await database.learnerVocab.findUniqueOrThrow({
    where: { courseId_lemma: { courseId: course.id, lemma: 'Bahnhof' } },
  });
  expect(word).toMatchObject({ mastery: 0, reps: 0, lastReviewed: null, introducedAt: null });
  await expect(page.getByRole('button', { name: 'Review due' })).toBeEnabled();
  await page.getByRole('link', { name: 'Back to courses' }).click();
  await card.getByRole('button', { name: 'Review 1 word' }).click();
  await expect(page).toHaveURL(
    (url) => url.pathname === '/learn/vocabulary' && url.searchParams.has('session')
  );
  await expect(page.getByRole('heading', { name: 'Gedächtnis', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeHidden();
  await expect(page.getByRole('progressbar', { name: 'Words reviewed' })).toHaveAttribute(
    'max',
    '1'
  );
  await page.getByRole('textbox', { name: 'Its meaning' }).fill('memory');
  await page.getByRole('button', { name: 'Check answer' }).click();
  await page.getByRole('button', { name: 'Finish session' }).click();
  await page.getByRole('button', { name: 'Back to vocabulary' }).click();
  await expect(page.getByText(/You recalled 1 of 1 after a day or more/i)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review due' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Select Bahnhof', exact: true }).check();
  await page.getByRole('link', { name: /Change practice mode/ }).click();
  await page.getByRole('radio', { name: 'Flashcards' }).check();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    '**/vocabulary/study',
    async (route) => {
      started.resolve();
      await release.promise;
      await route.continue();
    },
    { times: 1 }
  );
  await page.getByRole('button', { name: 'Practice selection' }).click();
  try {
    await started.promise;
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
  } finally {
    release.resolve();
  }
  await expect(page).toHaveURL((url) => url.searchParams.has('session'));
  const drawer = page.getByRole('dialog', { name: 'Main navigation' });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Close navigation menu' }).click();
  await expect(page.getByRole('button', { name: 'Save and leave' })).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'Bahnhof', exact: true })).toBeVisible();
  await expect(page.getByText('station', { exact: true })).toHaveCount(0);
  const studyAids = page.getByRole('group', { name: 'Study aids' });
  const ratingControls = page.getByRole('group', { name: 'Rate this word' });
  for (const button of await studyAids.or(ratingControls).getByRole('button').all()) {
    const bounds = await button.boundingBox();
    expect(bounds?.width).toBeGreaterThanOrEqual(44);
    expect(bounds?.height).toBeGreaterThanOrEqual(44);
  }
  await expect(
    ratingControls.getByRole('button', { name: 'Reveal meaning' })
  ).toHaveAccessibleDescription('Revealing the meaning counts as still learning.');
  const knowIt = ratingControls.getByRole('button', { name: 'Know it', exact: true });
  await expect(knowIt).toBeEnabled();
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      (theme) => document.documentElement.setAttribute('data-theme', theme),
      theme
    );
    await expect(knowIt, `Know it in ${theme}`).toHaveCSS('opacity', '1');
    const { color, backgroundColor } = await knowIt.evaluate((button) => {
      const style = getComputedStyle(button);
      return { color: style.color, backgroundColor: style.backgroundColor };
    });
    const luminance = (color: string) => {
      const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
      if (!rgb) throw new Error(`Expected opaque sRGB for Know it in ${theme}, got ${color}`);
      const linear = (value: string) => {
        const channel = Number(value) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linear(rgb[1]!) + 0.7152 * linear(rgb[2]!) + 0.0722 * linear(rgb[3]!);
    };
    const foreground = luminance(color);
    const background = luminance(backgroundColor);
    expect(
      (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05),
      `Know it in ${theme}`
    ).toBeGreaterThanOrEqual(4.5);
  }
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await page.screenshot({ path: test.info().outputPath('vocabulary-study-375.png') });
  await studyAids.getByRole('button', { name: 'Hear pronunciation' }).click();
  await expect
    .poll(
      async () =>
        (await database.vocabularyPronunciation.findFirst({ where: { courseId: course.id } }))
          ?.status
    )
    .toBe('READY');
  const replay = studyAids.getByRole('button', { name: 'Hear again' });
  await expect(replay).toBeEnabled();
  const player = studyAids.locator('audio');
  await expect
    .poll(() => player.evaluate((audio: HTMLAudioElement) => audio.currentTime))
    .toBeGreaterThan(0);
  await expect(studyAids.getByRole('alert')).toHaveCount(0);
  const audio = await database.vocabularyPronunciation.findFirstOrThrow({
    where: { courseId: course.id },
  });
  const playback = await player.evaluateHandle((audio: HTMLAudioElement) => {
    const state = { restarted: false };
    audio.addEventListener(
      'playing',
      () => {
        state.restarted = true;
      },
      { once: true }
    );
    return state;
  });
  await replay.click();
  await expect.poll(() => playback.evaluate((state) => state.restarted)).toBe(true);
  await playback.dispose();
  await expect(studyAids.getByRole('alert')).toHaveCount(0);
  expect(
    await database.vocabularyPronunciation.findUniqueOrThrow({ where: { id: audio.id } })
  ).toEqual(audio);
  await page.getByRole('button', { name: 'Reveal meaning' }).click();
  await expect(page.getByText('station', { exact: true })).toBeVisible();
  expect(
    (await database.learnerVocab.findUniqueOrThrow({ where: { id: word.id } })).lastReviewed
  ).not.toBeNull();
  expect(
    await database.learnerReviewEvent.count({
      where: { vocabId: word.id, assessment: 'FLASHCARD_SELF_ASSESSMENT', quality: 0 },
    })
  ).toBe(1);
  await page.getByRole('button', { name: 'Finish session' }).click();
  await expect(page.getByText('0 known · 1 still learning.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Practice 1 word again' }).click();
  await expect(page.getByRole('heading', { name: 'Extra practice', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Bahnhof', level: 2 })).toBeFocused();
  await expect(page.getByText('station', { exact: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Its meaning' }).fill('station');
  await page.getByRole('button', { name: 'Check answer' }).click();
  await page.getByRole('button', { name: 'See results' }).click();
  expect(await database.learnerReviewEvent.count({ where: { vocabId: word.id } })).toBe(1);
  await page.getByRole('button', { name: 'Back to vocabulary' }).click();
  await page.getByRole('radio', { name: 'Remember the meaning' }).check();
  await page.getByRole('button', { name: 'Practice selection' }).click();
  await page.getByRole('textbox', { name: 'Its meaning' }).fill('station');
  await page.getByRole('textbox', { name: 'Its meaning' }).press('Enter');
  await expect(page.getByText('Recalled', { exact: true })).toBeVisible();
  const recalled = await database.learnerVocab.findUniqueOrThrow({ where: { id: word.id } });
  expect(recalled.reps).toBe(1);
  expect(recalled.mastery).toBeGreaterThan(0);
  expect(
    await database.learnerReviewEvent.count({
      where: { vocabId: word.id, assessment: 'MEANING_RECALL' },
    })
  ).toBe(1);
  await page.getByRole('button', { name: 'Finish session' }).click();
  const result = page.getByRole('heading', { level: 1, name: '1 of 1 correct this round' });
  await expect(result).toBeFocused();
  await page.reload();
  await expect(result).toBeVisible();
  expect(
    await database.learnerReviewEvent.count({
      where: { vocabId: word.id, assessment: 'MEANING_RECALL' },
    })
  ).toBe(1);
  await page.getByRole('button', { name: 'Back to vocabulary' }).click();
  const reviewedWord = page.getByRole('listitem').filter({
    has: page.getByRole('checkbox', { name: 'Select Bahnhof', exact: true }),
  });
  await reviewedWord.locator('summary').first().click();
  await expect(reviewedWord.getByText('2 recorded reviews', { exact: false })).toBeVisible();
  for (const [width, height, theme] of [
    [375, 812, 'light'],
    [812, 375, 'light'],
    [375, 812, 'dark'],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      (value) => document.documentElement.setAttribute('data-theme', value),
      theme
    );
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    const title = page.getByRole('heading', { name: 'Vocabulary', exact: true });
    await expect(title).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const heading = await title.evaluate((node) => ({
      widthOverflow: node.scrollWidth - node.clientWidth,
      heightOverflow: node.scrollHeight - node.clientHeight,
      size: parseFloat(getComputedStyle(node).fontSize),
    }));
    expect(heading.widthOverflow).toBeLessThanOrEqual(1);
    expect(heading.heightOverflow).toBeLessThanOrEqual(1);
    expect(heading.size).toBeGreaterThanOrEqual(24);
    const back = page.getByRole('link', { name: 'Back to courses' });
    const titleBox = (await title.boundingBox())!;
    const backBox = (await back.boundingBox())!;
    expect(
      titleBox.x + titleBox.width <= backBox.x + 1 || titleBox.y + titleBox.height <= backBox.y + 1
    ).toBe(true);
    expect(backBox.height).toBeGreaterThanOrEqual(44);
    for (const button of await page
      .getByRole('region', { name: 'Vocabulary', exact: true })
      .getByRole('button')
      .all()) {
      if (!(await button.isVisible())) continue;
      const bounds = await button.boundingBox();
      if (bounds) expect(bounds.height, await button.innerText()).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({
      path: test.info().outputPath(`vocabulary-${width}-${height}-${theme}.png`),
      fullPage: true,
    });
    await page.screenshot({
      path: test.info().outputPath(`vocabulary-viewport-${width}-${height}-${theme}.png`),
    });
  }

  for (const [lemma] of entries) {
    await page.getByRole('checkbox', { name: `Select ${lemma}`, exact: true }).check();
  }
  await page.getByRole('link', { name: /Change practice mode/ }).click();
  await page.getByRole('radio', { name: 'Flashcards' }).check();
  await page.getByRole('button', { name: 'Practice selection' }).click();
  await finishSelectionAndLeave(page);
  expect(await database.learnerVocab.findUniqueOrThrow({ where: { id: word.id } })).toMatchObject({
    lastReviewed: recalled.lastReviewed,
    dueAt: recalled.dueAt,
    mastery: recalled.mastery,
  });
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await page.getByRole('button', { name: 'Swipe words' }).click();
  await expect(page).toHaveURL((url) => url.searchParams.has('session'));
  const familiar = new URL(page.url()).searchParams.get('session')!;
  const saved = page.getByRole('button', { name: 'Swipe saved words' });
  const prepare = page.getByRole('button', { name: 'Prepare new words' });
  await expect(page.getByText(/Swipe through familiar words/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reveal meaning' })).toHaveAccessibleDescription(
    /still learning.*this round/
  );
  await finishFlashcards(page, true);
  await expect(prepare).toBeEnabled();
  await saved.click();
  await expect(page).toHaveURL(
    (url) => url.searchParams.has('session') && url.searchParams.get('session') !== familiar
  );
  const cycling = new URL(page.url()).searchParams.get('session')!;
  await finishFlashcards(page, true);
  await expect(page).toHaveURL(
    (url) => url.searchParams.has('session') && url.searchParams.get('session') !== cycling
  );
  const paused = new URL(page.url()).searchParams.get('session')!;
  expect(paused).not.toBe(familiar);
  const stop = page.getByRole('switch', { name: 'Pause swiping after this set' });
  await expect(stop).toBeEnabled();
  await stop.click();
  await expect(stop).toBeChecked();
  await finishFlashcards(page, true);
  await expect(prepare).toBeEnabled();
  await saved.click();
  await expect(page).toHaveURL(
    (url) => url.searchParams.has('session') && url.searchParams.get('session') !== paused
  );
  const trigger = new URL(page.url()).searchParams.get('session')!;
  await expect(stop).toBeEnabled();
  await expect(stop).not.toBeChecked();
  await page.reload();
  await expect(page.getByText(/Swipe through familiar words/)).toBeVisible();
  await finishFlashcards(page, true);
  await expect(saved).toBeEnabled();
  await expect(prepare).toBeEnabled();
  expect(await database.vocabularyRefill.findUnique({ where: { courseId: course.id } })).toBeNull();
  await prepare.click();
  await expect(page).toHaveURL(
    (url) => url.searchParams.has('session') && url.searchParams.get('session') !== trigger,
    { timeout: 60_000 }
  );
  const nextSession = new URL(page.url()).searchParams.get('session')!;
  expect(
    await database.learnerReviewEvent.count({
      where: { practiceSessionId: { in: [familiar, cycling, paused, trigger] } },
    })
  ).toBe(0);
  const refill = await database.vocabularyRefill.findUniqueOrThrow({
    where: { courseId: course.id },
  });
  expect(refill).toMatchObject({
    generation: 1,
    status: 'READY',
    added: 4,
    triggerSessionId: trigger,
  });
  expect(refill.wordIds).toHaveLength(4);
  const wordHeading = page
    .getByRole('region', { name: 'Flashcards' })
    .getByRole('heading', { level: 2 });
  await expect(wordHeading).toBeVisible();
  const firstWord = await database.learnerVocab.findUniqueOrThrow({
    where: { courseId_lemma: { courseId: course.id, lemma: await wordHeading.innerText() } },
  });
  expect(refill.wordIds).toContain(firstWord.id);
  expect(firstWord).toMatchObject({ mastery: 0, reps: 0, introducedAt: null });
  const reviewedCount = page.getByRole('progressbar', { name: 'Words reviewed' });
  await expect(page.getByRole('button', { name: 'Know it', exact: true })).toBeEnabled();
  const touchBrowser = browserName === 'chromium' ? await page.context().newCDPSession(page) : null;
  if (touchBrowser) {
    await touchBrowser.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await page.setViewportSize({ width: 375, height: 340 });
    const beforeScroll = await touchCard(touchBrowser, wordHeading, 'up');
    await expect
      .poll(async () => Math.abs((await wordHeading.boundingBox())!.y - beforeScroll))
      .toBeGreaterThan(16);
    await page.setViewportSize({ width: 375, height: 812 });
  } else {
    const vertical = await touchCardWebKit(wordHeading, 'up');
    expect(vertical.prevented).toBe(false);
  }
  await expect(reviewedCount).toHaveAttribute('value', '0');
  await expect(wordHeading).toHaveText(firstWord.lemma);
  if (touchBrowser) {
    await touchCard(touchBrowser, wordHeading, 'right');
  } else {
    const horizontal = await touchCardWebKit(wordHeading, 'right');
    expect(horizontal.prevented).toBe(true);
  }
  await expect(reviewedCount).toHaveAttribute('value', '1');
  await expect(wordHeading).not.toHaveText(firstWord.lemma);
  await expect(page.getByRole('button', { name: 'Hear pronunciation' })).toHaveCount(1);
  await page.reload();
  await expect(page).toHaveURL((url) => url.searchParams.get('session') === nextSession);
  await expect(wordHeading).toBeVisible();
  await expect(wordHeading).not.toHaveText(firstWord.lemma);
  await expect(reviewedCount).toHaveAttribute('value', '1');
  const reviews = await database.learnerReviewEvent.findMany({
    where: { practiceSessionId: nextSession },
  });
  expect(reviews).toHaveLength(1);
  expect(reviews[0]).toMatchObject({
    vocabId: firstWord.id,
    assessment: 'FLASHCARD_SELF_ASSESSMENT',
    quality: 1,
  });
  const savedWord = await database.learnerVocab.findUniqueOrThrow({ where: { id: firstWord.id } });
  expect(savedWord.mastery).toBeGreaterThan(0);
  expect(savedWord.introducedAt).not.toBeNull();
  const footer = page.getByText('Revealing the meaning counts as still learning.');
  const bottomNavigation = page.getByRole('navigation', { name: 'Mobile navigation' });
  const assertMobileFooterClearance = async (bottomInset: number) => {
    await expect(bottomNavigation).toBeHidden();
    await expect(page.getByRole('button', { name: 'Open navigation menu' })).toBeHidden();
    const exit = page.getByRole('button', { name: 'Save and leave' });
    for (const action of [
      exit,
      stop,
      ratingControls.getByRole('button', { name: 'Know it' }),
      ratingControls.getByRole('button', { name: 'Reveal meaning' }),
    ]) {
      await expect(action).toBeInViewport({ ratio: 1 });
      const box = (await action.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height - bottomInset);
    }
    const note = (await footer.boundingBox())!;
    const reveal = (await ratingControls
      .getByRole('button', { name: 'Reveal meaning' })
      .boundingBox())!;
    expect(reveal.y - note.y - note.height).toBeGreaterThanOrEqual(8);
    expect(reveal.y).toBeGreaterThan(page.viewportSize()!.height * 0.6);
  };
  if (browserName === 'chromium') {
    const browserViewport = await page.context().newCDPSession(page);
    try {
      await browserViewport.send('Emulation.setSafeAreaInsetsOverride', {
        insets: { bottom: 34, bottomMax: 34 },
      });
      await assertMobileFooterClearance(34);
      await page.screenshot({
        path: test.info().outputPath('vocabulary-refill-safe-area-375.png'),
      });
      await page.setViewportSize({ width: 375, height: 590 });
      await ratingControls.getByRole('button', { name: 'Know it' }).focus();
      await page.keyboard.press('Tab');
      await expect(stop).toBeFocused();
      await expect
        .poll(() => stop.evaluate((control) => control.getBoundingClientRect().bottom))
        .toBeLessThanOrEqual(590 - 34);
    } finally {
      await page.setViewportSize({ width: 375, height: 812 });
      await browserViewport.send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
      await browserViewport.detach();
    }
  } else {
    await assertMobileFooterClearance(0);
  }
  await page.screenshot({ path: test.info().outputPath('vocabulary-refill-resumed-375.png') });
  const secondWord = await database.learnerVocab.findUniqueOrThrow({
    where: { courseId_lemma: { courseId: course.id, lemma: await wordHeading.innerText() } },
  });
  await expect(page.getByRole('button', { name: 'Reveal meaning', exact: true })).toBeEnabled();
  if (touchBrowser) {
    await touchCard(touchBrowser, wordHeading, 'left');
  } else {
    const horizontal = await touchCardWebKit(wordHeading, 'left');
    expect(horizontal.prevented).toBe(true);
  }
  await expect(reviewedCount).toHaveAttribute('value', '2');
  await expect(page.getByText('Still learning', { exact: true })).toBeVisible();
  expect(
    await database.learnerReviewEvent.findFirstOrThrow({
      where: { practiceSessionId: nextSession, vocabId: secondWord.id },
    })
  ).toMatchObject({ assessment: 'FLASHCARD_SELF_ASSESSMENT', quality: 0 });
  await page.getByRole('button', { name: 'Next word' }).tap();
  await expect(wordHeading).not.toHaveText(secondWord.lemma);
  await expect(page.getByRole('button', { name: 'Hear pronunciation' })).toHaveCount(1);
  if (touchBrowser) {
    await touchBrowser.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await touchBrowser.detach();
  }
  const thirdWord = await wordHeading.innerText();
  await wordHeading.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const mouseTarget = (await wordHeading.boundingBox())!;
  const mouseY = mouseTarget.y + mouseTarget.height / 2;
  await page.mouse.move(mouseTarget.x + mouseTarget.width / 3, mouseY);
  await page.mouse.down();
  await page.mouse.move(page.viewportSize()!.width - 2, mouseY, { steps: 8 });
  await page.mouse.up();
  await expect(reviewedCount).toHaveAttribute('value', '3');
  await expect(wordHeading).not.toHaveText(thirdWord);

  const fourthWord = await wordHeading.innerText();
  await page.getByRole('button', { name: 'Recall 1 word' }).click();
  await expect(page.getByRole('heading', { name: secondWord.lemma, exact: true })).toBeFocused();
  await expect(page.getByText(secondWord.translation, { exact: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Its meaning' }).fill(secondWord.translation);
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.getByText('Recalled', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Try spelling' }).click();
  await expect(
    page.getByRole('heading', { name: secondWord.translation, exact: true })
  ).toBeVisible();
  await expect(page.getByText(secondWord.lemma, { exact: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'The word' }).fill(secondWord.lemma);
  await page.getByRole('button', { name: 'Check answer' }).click();
  await page.getByRole('button', { name: 'Back to swiping' }).click();
  await expect(wordHeading).toHaveText(fourthWord);
  await page.getByRole('button', { name: 'Save and leave' }).click();
  await page.getByRole('link', { name: 'Resume unfinished session' }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('session') === nextSession);
  await expect(wordHeading).toHaveText(fourthWord);
  await expect(reviewedCount).toHaveAttribute('value', '3');
  expect(
    await database.learnerReviewEvent.count({ where: { practiceSessionId: nextSession } })
  ).toBe(3);

  // Reopening a set with an unsent rating must not restore automatic paid preparation.
  await stop.click();
  await expect(stop).toBeChecked();
  await page.route(`**/api/v1/practice/${nextSession}/vocabulary`, (route) => route.abort(), {
    times: 1,
  });
  await page.getByRole('button', { name: 'Reveal meaning' }).tap();
  const retry = page.getByRole('button', { name: 'Retry saved response' });
  await expect(retry).toBeEnabled();
  await page.reload();
  await expect(retry).toBeEnabled();
  await expect(stop).toBeChecked();
  await retry.tap();
  await expect(page.getByText('Still learning', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next word' })).toHaveCount(0);
  await page.getByRole('button', { name: 'See results' }).tap();
  await expect(prepare).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Practice 2 words again' })).toBeVisible();
  expect(
    await database.vocabularyRefill.findUniqueOrThrow({ where: { courseId: course.id } })
  ).toMatchObject({ generation: 1, triggerSessionId: trigger });

  await page.getByRole('button', { name: 'Back to vocabulary' }).click();
  await expect(bottomNavigation).toBeVisible();
  const menu = page.getByRole('button', { name: 'Open navigation menu' });
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.width).toBeGreaterThanOrEqual(44);
  expect(menuBox.height).toBeGreaterThanOrEqual(44);
  const graphResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1/courses/${course.id}/graph` && response.ok()
  );
  await page.getByRole('button', { name: 'Open your menu' }).click();
  await page.getByRole('menuitem', { name: 'Memory graph' }).click();
  await expect(page.getByRole('heading', { name: 'Memory Graph', exact: true })).toBeVisible();
  const graph = memoryGraphResponseSchema.parse(await (await graphResponse).json());
  expect(graph.nodes).toContainEqual(
    expect.objectContaining({
      id: savedWord.id,
      label: savedWord.lemma,
      strength: savedWord.mastery,
    })
  );
  const memory = page.getByRole('region', { name: 'Interactive memory graph' });
  await expect(
    memory.getByRole('img', { name: 'Vocabulary and grammar memory graph' })
  ).toBeVisible();
  await memory.getByRole('button', { name: 'Grammar', exact: true }).click();
  const vocab = memory.getByRole('button', { name: 'Vocab', exact: true });
  await vocab.click();
  await expect(vocab).toHaveAttribute('aria-pressed', 'true');
  await expect(
    memory.getByText(`${graph.nodes.filter((node) => node.kind === 'vocab').length} visible`, {
      exact: true,
    })
  ).toBeVisible();
  const browse = memory.getByRole('button', { name: 'Browse this view' });
  await browse.focus();
  await page.keyboard.press('Enter');
  const items = memory.getByRole('list', { name: 'Items in this graph view' });
  await expect(items).toBeVisible();
  await expect(items.getByRole('button').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(items).toBeHidden();
  await expect(memory.getByRole('searchbox')).toBeFocused();
  const snapshot = page.waitForEvent('download');
  await memory.getByRole('button', { name: 'Export graph snapshot as PNG' }).click();
  const download = await snapshot;
  expect(download.suggestedFilename()).toMatch(/memory-graph\.png$/);
  const pngPath = test.info().outputPath('memory-graph-375.png');
  await download.saveAs(pngPath);
  const png = await readFile(pngPath);
  expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]));
});
