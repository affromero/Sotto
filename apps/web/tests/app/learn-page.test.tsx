import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LearnPage from '@/app/(dashboard)/learn/page';

const boundary = vi.hoisted(() => ({
  auth: vi.fn(),
  courses: vi.fn(),
  series: vi.fn(),
  activity: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ auth: boundary.auth }));
vi.mock('@/lib/prisma', () => ({
  prisma: { course: { findMany: boundary.courses }, $queryRaw: async () => [] },
}));
vi.mock('@/lib/practice/series', () => ({ readPracticeSeries: boundary.series }));
vi.mock('@/lib/activity/heatmap', () => ({ getActivityData: boundary.activity }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const lesson = {
  id: 'cafe',
  order: 5,
  status: 'IN_PROGRESS',
  attempt: 1,
  courseNotesOnly: false,
  sourceTitle: null,
  createdAt: new Date(),
  submittedAt: null,
  passedAt: null,
  failedAt: null,
  lesson: { level: 'A2', title: 'Ordering a coffee' },
  submission: null,
};
const spanish = {
  id: 'spanish',
  nativeLang: 'en',
  targetLang: 'es',
  currentLevel: 'A2',
  placementSource: 'TEST',
  activeClassId: lesson.id,
  pedagogy: 'BALANCED',
  vocabularySupport: null,
  curriculum: { title: 'Everyday Spanish' },
  classes: [lesson],
  _count: { vocab: 2 },
};
beforeEach(() => {
  boundary.auth.mockResolvedValue({ user: { id: 'learner' } });
  boundary.series.mockResolvedValue(new Map());
  boundary.activity.mockResolvedValue({
    todayIso: '2026-04-20',
    days: new Map(),
    timeZone: 'UTC',
    currentStreak: 0,
    longestStreak: 0,
  });
  vi.stubGlobal('fetch', async () => Response.json({ status: 'IDLE' }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('offers placement and language choices before enrollment', async () => {
  boundary.courses.mockResolvedValue([]);
  render(await LearnPage());
  expect(screen.getByRole('link', { name: 'Take placement test' })).toHaveAttribute(
    'href',
    '/learn/placement'
  );
  expect(screen.getByRole('link', { name: 'Spanish' })).toHaveAttribute(
    'href',
    '/learn/placement?native=en&target=es'
  );
  expect(screen.queryByRole('link', { name: 'English' })).toBeNull();
});

it('keeps the active class, due count and numbered practice scoped to each course', async () => {
  boundary.courses.mockResolvedValue([
    spanish,
    {
      ...spanish,
      id: 'french',
      targetLang: 'fr',
      activeClassId: null,
      curriculum: { title: 'French' },
      classes: [],
      _count: { vocab: 1 },
    },
  ]);
  boundary.series.mockResolvedValue(
    new Map([
      [
        'spanish',
        [
          {
            name: 'Travel',
            lessons: [
              { number: 3, title: 'Ask for directions', sessionId: 'three', completed: true },
              { number: 4, title: 'Catch a train', sessionId: 'four', completed: false },
            ],
          },
        ],
      ],
    ])
  );
  render(await LearnPage());
  const heading = screen.getByRole('heading', { name: 'Everyday Spanish' });
  const course = within(heading.closest('li')!);
  await screen.findAllByText('No class is being prepared.');
  const current = course.getByText('Ordering a coffee', { selector: 'p' });
  expect(current).toBeVisible();
  expect(current).toHaveTextContent('Class 5 · Ordering a coffee');
  expect(await course.findByRole('button', { name: 'Resume active class' })).toBeVisible();
  expect(course.getByRole('link', { name: /Vocabulary 2 words due for review/ })).toHaveAttribute(
    'href',
    '/learn/vocabulary?course=spanish'
  );
  expect(screen.getByRole('link', { name: /Vocabulary 1 word due for review/ })).toHaveAttribute(
    'href',
    '/learn/vocabulary?course=french'
  );
  expect(course.getByRole('link', { name: /Learning map and level requirements/ })).toHaveAttribute(
    'href',
    '/learn/map?course=spanish'
  );
  expect(course.getByRole('link', { name: 'Manage or remove Everyday Spanish' })).not.toBeVisible();
  fireEvent.click(course.getByText('Practice · Travel'));
  expect(course.getByRole('link', { name: /#4 Catch a train Resume/ })).toHaveAttribute(
    'href',
    '/learn/practice?course=spanish&session=four'
  );
  expect(course.getByRole('link', { name: /#3 Ask for directions Review/ })).toBeVisible();
  fireEvent.click(screen.getByText('Add language'));
  expect(screen.queryByRole('link', { name: 'Spanish' })).toBeNull();
  expect(screen.getByRole('link', { name: 'German' })).toBeVisible();
});

it('invites learners to study without marking incomplete words or fresh imports as due', async () => {
  boundary.courses.mockResolvedValue([{ ...spanish, _count: { vocab: 0 } }]);
  render(await LearnPage());
  await screen.findByText('No class is being prepared.');
  expect(screen.getByRole('link', { name: /Vocabulary Swipe or practice recall/ })).toHaveAttribute(
    'href',
    '/learn/vocabulary?course=spanish'
  );
});

it('does not resume a lower level lesson after placement, but keeps a notes refresher accessible', async () => {
  const old = { ...lesson, lesson: { level: 'A1', title: 'An earlier lesson' } };
  boundary.courses.mockResolvedValue([{ ...spanish, classes: [old] }]);
  const view = render(await LearnPage());
  expect(await screen.findByRole('button', { name: 'Take a class at this level' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Resume active class' })).toBeNull();
  view.unmount();
  boundary.courses.mockResolvedValue([
    { ...spanish, classes: [{ ...old, courseNotesOnly: true }] },
  ]);
  render(await LearnPage());
  expect(await screen.findByRole('button', { name: 'Resume active class' })).toBeVisible();
});

it('keeps vocabulary reachable when preparation status fails', async () => {
  boundary.courses.mockResolvedValue([spanish]);
  vi.stubGlobal('fetch', async () => Response.json({ error: 'Unavailable' }, { status: 503 }));
  render(await LearnPage());
  expect(await screen.findByRole('button', { name: 'Retry preparation status' })).toBeVisible();
  expect(screen.getByRole('link', { name: /^Vocabulary/ })).toHaveAttribute(
    'href',
    '/learn/vocabulary?course=spanish'
  );
});
