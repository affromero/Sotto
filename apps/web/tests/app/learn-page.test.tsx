import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LearnPage from '@/app/(dashboard)/learn/page';

const boundary = vi.hoisted(() => ({
  auth: vi.fn(),
  courses: vi.fn(),
  series: vi.fn(),
  activity: vi.fn(),
  push: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ auth: boundary.auth }));
vi.mock('@/lib/prisma', () => ({
  prisma: { course: { findMany: boundary.courses }, $queryRaw: async () => [] },
}));
vi.mock('@/lib/practice/series', () => ({ readPracticeSeries: boundary.series }));
vi.mock('@/lib/activity/heatmap', () => ({ getActivityData: boundary.activity }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: boundary.push, refresh: vi.fn() }),
}));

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
  const otherCourses = screen.getByLabelText('Other courses from Everyday Spanish');
  expect(otherCourses).not.toBeVisible();
  const switcher = course.getByLabelText('Switch course from Everyday Spanish');
  fireEvent.click(switcher);
  expect(otherCourses).toBeVisible();
  expect(switcher).toHaveAccessibleDescription('English → Spanish A2 Elementary');
  const french = screen.getByLabelText('Switch course from French');
  expect(within(otherCourses).getByRole('link', { name: /French/ })).toHaveAttribute(
    'href',
    `#${french.id}`
  );
  expect(within(otherCourses).queryByRole('link', { name: /Everyday Spanish/ })).toBeNull();
  expect(course.getByRole('heading', { level: 3, name: 'Ordering a coffee' })).toBeVisible();
  expect(course.getByText('Class 5 · In progress')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Your first class' })).toBeVisible();
  expect(screen.getAllByRole('heading', { name: 'Your activity' })).toHaveLength(1);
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
  fireEvent.click(screen.getByText('Add'));
  expect(screen.queryByRole('link', { name: 'Spanish' })).toBeNull();
  expect(screen.getByRole('link', { name: 'German' })).toBeVisible();
});

it('invites learners to study without marking incomplete words or fresh imports as due', async () => {
  boundary.courses.mockResolvedValue([{ ...spanish, _count: { vocab: 0 } }]);
  render(await LearnPage());
  expect(screen.queryByLabelText(/Switch course from/)).toBeNull();
  await screen.findByText('No class is being prepared.');
  expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
  expect(screen.getByRole('link', { name: /Vocabulary Swipe or practice recall/ })).toHaveAttribute(
    'href',
    '/learn/vocabulary?course=spanish'
  );
});

it('uses the newly saved preference for the next course review without reloading', async () => {
  boundary.courses.mockResolvedValue([spanish]);
  let updatedFor: string | null = null;
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (url.endsWith('/vocabulary-support')) {
      updatedFor = new Headers(options?.headers).get('x-sotto-expected-profile-id');
      return Response.json({});
    }
    if (!url.endsWith('/study')) return Response.json({ status: 'IDLE' });
    const body = JSON.parse(String(options?.body));
    return Response.json({ error: `Requested ${body.mode} for ${body.focus}` }, { status: 409 });
  });
  render(await LearnPage());
  fireEvent.click(await screen.findByText('Materials, settings and class history'));
  fireEvent.click(await screen.findByRole('radio', { name: /miss them when listening/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Save vocabulary support' }));
  expect(await screen.findByText(/Saved. Applies to your next class/)).toBeVisible();
  expect(updatedFor).toBe('learner');
  fireEvent.click(screen.getByRole('button', { name: 'Review 2 words' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Requested LISTENING_RECALL for DUE');
});

it('opens a bounded due review from the course and reuses its request after a lost response', async () => {
  boundary.courses.mockResolvedValue([
    { ...spanish, _count: { vocab: 12 }, vocabularySupport: 'WORD_RECALL' },
  ]);
  const admissions: string[] = [];
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (!url.endsWith('/study')) return Response.json({ status: 'IDLE' });
    expect(url).toBe('/api/v1/courses/spanish/vocabulary/study');
    expect(new Headers(options?.headers).get('x-sotto-expected-profile-id')).toBe('learner');
    const body = JSON.parse(String(options?.body));
    admissions.push(body.requestId);
    expect(body).toEqual({ requestId: expect.any(String), mode: 'WORD_RECALL', focus: 'DUE' });
    if (admissions.length === 1) throw new Error('No response');
    return Response.json({
      status: 'ready_vocabulary',
      kind: 'VOCAB',
      sessionId: body.requestId,
      courseId: 'spanish',
      profileId: 'learner',
      mode: body.mode,
      focus: body.focus,
      nativeLang: 'en',
      targetLang: 'es',
      progressRevision: 0,
      writingDrafts: {},
      cards: [{ id: crypto.randomUUID(), prompt: 'dinner', feedback: null }],
      receipt: null,
    });
  });
  render(await LearnPage());
  const review = await screen.findByRole('button', { name: 'Review 8 words' });
  expect(screen.getByRole('link', { name: /Vocabulary 12 words due/ })).toBeVisible();
  expect(admissions).toEqual([]);
  fireEvent.click(review);
  expect(await screen.findByRole('alert')).toHaveTextContent('No response');
  expect(boundary.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.getByRole('button', { name: 'Opening…' })).toBeDisabled();
  expect(await screen.findByRole('button', { name: 'Review 8 words' })).toBeEnabled();
  expect(admissions[1]).toBe(admissions[0]);
  expect(boundary.push).toHaveBeenCalledWith(
    `/learn/vocabulary?course=spanish&session=${admissions[0]}`
  );
});

it.each(['profile', 'course', 'mode', 'oversized set'])(
  'refuses a shortcut response with the wrong %s before navigation',
  async (invalid) => {
    boundary.courses.mockResolvedValue([spanish]);
    vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
      if (!url.endsWith('/study')) return Response.json({ status: 'IDLE' });
      const input = JSON.parse(String(options?.body));
      return Response.json({
        status: 'ready_vocabulary',
        kind: 'VOCAB',
        sessionId: input.requestId,
        courseId: invalid === 'course' ? 'french' : 'spanish',
        profileId: invalid === 'profile' ? 'someone-else' : 'learner',
        mode: invalid === 'mode' ? 'WORD_RECALL' : input.mode,
        focus: 'DUE',
        nativeLang: 'en',
        targetLang: 'es',
        progressRevision: 0,
        writingDrafts: {},
        cards: Array.from({ length: invalid === 'oversized set' ? 9 : 2 }, () => ({
          id: crypto.randomUUID(),
          prompt: 'la cena',
          feedback: null,
        })),
        receipt: null,
      });
    });
    render(await LearnPage());
    fireEvent.click(await screen.findByRole('button', { name: 'Review 2 words' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be verified');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(boundary.push).not.toHaveBeenCalled();
  }
);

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
  expect(screen.getByRole('heading', { level: 3, name: 'An earlier lesson' })).toBeVisible();
  expect(screen.getByText('Course notes · In progress')).toBeVisible();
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
