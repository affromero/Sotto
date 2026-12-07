import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import { prismaUnfiltered as database } from '@/lib/prisma';
import { seedClass } from './class-fixture';
import { seedBrowserLearner } from './learning-map-fixture';

const binary = process.env.SOTTO_BROWSER_LINUX_TUI;
const terminalImage = process.env.SOTTO_BROWSER_LINUX_TUI_IMAGE;

test.beforeAll(async () => {
  const databaseUrl = new URL(process.env.DATABASE_URL ?? 'postgresql://unavailable');
  if (
    databaseUrl.hostname !== '127.0.0.1' ||
    !databaseUrl.pathname.startsWith('/sotto_browser_') ||
    !process.env.SOTTO_BROWSER_DIRECTORY
  )
    throw new Error('Use the isolated Sotto browser runner.');
  const owner = await database.user.findFirstOrThrow({ where: { name: 'Browser learner' } });
  const curriculum = await database.curriculum.findUniqueOrThrow({
    where: { nativeLang_targetLang: { nativeLang: 'en', targetLang: 'es' } },
  });
  const course = { userId: owner.id, nativeLang: 'en', targetLang: 'es' };
  await database.user.update({
    where: { id: owner.id },
    data: { hasCompletedOnboarding: true },
  });
  await database.course.upsert({
    where: { userId_nativeLang_targetLang: course },
    update: {},
    create: { ...course, curriculumId: curriculum.id },
  });
});

test.afterAll(() => database.$disconnect());

async function pairingToken(page: Page, profileId?: string) {
  await page.goto('/access');
  await page.getByLabel(/password/i).fill('browser test household password');
  await page.getByRole('button', { name: /sign in|continue|enter/i }).click();
  if (profileId) {
    await expect(page).toHaveURL(/\/profiles$/);
    const switchProfile = () =>
      page.request.post('/api/v1/profiles/switch', {
        data: { profileId },
        headers: { Origin: process.env.NEXT_PUBLIC_APP_URL! },
      });
    let selected = await switchProfile();
    if (selected.status() === 503) selected = await switchProfile();
    expect(selected.status(), await selected.text()).toBe(200);
  } else {
    await page.getByRole('button', { name: /Browser learner/ }).click();
    await expect(page).toHaveURL(/\/(welcome|dashboard|learn)$/);
  }
  await page.goto('/settings/devices');
  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/auth/pair') && response.request().method() === 'POST'
  );
  await page.getByRole('button', { name: 'Show pairing code' }).click();
  const pairing = await created;
  expect(pairing.ok()).toBe(true);
  await expect(page.getByAltText('QR code to connect a device to this account')).toBeVisible();
  const result = z.object({ connectUrl: z.string() }).parse(await pairing.json());
  const token = new URL(result.connectUrl).searchParams.get('token');
  if (!token) throw new Error('The browser did not return a pairing token.');
  return token;
}

test('a paired MCP client reads the same real courses as the browser learner', async ({
  page,
  baseURL,
}) => {
  if (!baseURL || !process.env.SOTTO_BROWSER_DIRECTORY)
    throw new Error('Use the isolated Sotto browser runner.');
  const token = await pairingToken(page);
  const paired = await page.request.post('/api/v1/auth/pair/redeem', { data: { token } });
  expect(paired.ok()).toBe(true);
  const credentials = z.object({ token: z.string().min(1) }).parse(await paired.json());
  const browserCourses = await page.request.get('/api/v1/courses');
  expect(browserCourses.ok()).toBe(true);
  const client = new Client({ name: 'sotto-browser-audit', version: '1.0.0' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve(__dirname, '../../../packages/mcp/src/index.ts')],
        env: {
          NODE_OPTIONS: '--import tsx',
          SOTTO_API_KEY: credentials.token,
          SOTTO_API_URL: baseURL,
        },
      })
    );
    const reply = await client.callTool({ name: 'list_courses', arguments: {} });
    expect(reply.isError).toBeFalsy();
    const text = z
      .object({ content: z.array(z.object({ text: z.string() })).length(1) })
      .parse(reply);
    expect(JSON.parse(text.content[0]!.text)).toEqual(await browserCourses.json());
  } finally {
    await client.close();
  }
});

test('a paired terminal learner opens a class, saves an answer, and resumes it', async ({
  page,
  baseURL,
}) => {
  test.skip(
    !binary || !terminalImage,
    'Supply the Linux sotto binary and its local runtime image.'
  );
  test.setTimeout(150_000);
  if (!binary || !terminalImage || !baseURL || !process.env.SOTTO_BROWSER_DIRECTORY)
    throw new Error('Use the isolated Sotto browser runner.');

  const server = new URL(baseURL);
  expect(server.hostname).toBe('127.0.0.1');
  server.hostname = 'host.docker.internal';
  const profile = await mkdtemp(join(process.env.SOTTO_BROWSER_DIRECTORY, 'terminal-profile-'));
  const container = [
    'run',
    '--rm',
    '-i',
    '--pull',
    'never',
    '--user',
    `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
    '--env',
    'XDG_CONFIG_HOME=/profile',
    '--mount',
    `type=bind,src=${profile},dst=/profile`,
    '--mount',
    `type=bind,src=${binary},dst=/usr/local/bin/sotto,readonly`,
    terminalImage,
  ];
  const cli = (args: string[], input?: string) =>
    new Promise<string>((resolve, reject) => {
      const process = execFile(
        'docker',
        [...container, 'sotto', ...args],
        { timeout: 30_000 },
        (error, stdout, stderr) => {
          if (error) reject(new Error(stderr || error.message));
          else resolve(stdout);
        }
      );
      process.stdin?.end(input);
    });

  try {
    const learner = await seedBrowserLearner('Terminal test learner');
    const fixture = await seedClass(learner.id);
    const firstQuestion = await database.lessonQuestion.findFirstOrThrow({
      where: { section: { classId: fixture.classId }, skill: 'GRAMMAR' },
      orderBy: { order: 'asc' },
    });
    const token = await pairingToken(page, learner.id);
    expect(
      await cli(['login', '--server', server.origin, '--as', 'audit'], `${token}\n`)
    ).toContain('Logged in');
    const identity = await cli(['whoami']);
    expect(identity).toContain(learner.name);
    expect(identity).not.toContain('cached');
    const response = await page.request.get('/api/v1/courses');
    expect(response.ok()).toBe(true);
    const { courses } = z
      .object({
        courses: z.array(z.object({ id: z.string(), curriculum: z.object({ title: z.string() }) })),
      })
      .parse(await response.json());
    expect(courses.map(({ id }) => id)).toEqual([fixture.courseId]);
    const courseTitle = courses[0]!.curriculum.title;

    async function inCourse(
      run: (send: (keys: string, expected?: string) => Promise<void>) => Promise<void>
    ) {
      const terminal = spawn(
        'docker',
        [
          ...container,
          'script',
          '-qefc',
          'stty rows 40 cols 120; TERM=xterm-256color sotto',
          '/dev/null',
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );
      let output = '';
      terminal.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
      });
      terminal.stderr.on('data', (chunk: Buffer) => {
        output += chunk.toString();
      });
      const exited = new Promise<number | null>((resolve, reject) => {
        terminal.once('exit', resolve);
        terminal.once('error', reject);
      });
      const shows = (text: string) =>
        expect
          .poll(() => stripVTControlCharacters(output).replace(/\s/g, ''), { timeout: 25_000 })
          .toContain(text.replace(/\s/g, ''));
      async function send(keys: string, expected?: string) {
        output = '';
        terminal.stdin.write(keys);
        if (expected) await shows(expected);
      }
      try {
        await shows('enter open');
        await shows(courseTitle);
        await send('\r', 'words tracked');
        await run(send);
        await send('q', 'enter open');
        terminal.stdin.end('q');
        expect(await exited).toBe(0);
      } finally {
        terminal.kill();
      }
    }

    await inCourse(async (send) => {
      await send('m', 'Hallo');
      await send('q', 'words tracked');
      await send('l', 'confident /');
      await send('q', 'words tracked');
      await send('c', 'Status: AVAILABLE');
      await send('\r', 'Press Enter after reading to continue.');
      await send('\r', `Q1/${fixture.counts.GRAMMAR}: Choose the greeting (grammar).`);
      await send('1');
      await expect
        .poll(async () => {
          const saved = await database.courseClass.findUniqueOrThrow({
            where: { id: fixture.classId },
          });
          return saved.learnerAnswers;
        })
        .toMatchObject({ [firstQuestion.id]: 0 });
      await send('q', 'words tracked');
    });
    await inCourse(async (send) => {
      await send('c', `Q2/${fixture.counts.GRAMMAR}: Choose the greeting (grammar).`);
      await send('q', 'words tracked');
    });
    expect(await cli(['logout'])).toContain('Logged out');
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
