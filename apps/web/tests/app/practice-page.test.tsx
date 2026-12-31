import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PracticePage from '@/app/(dashboard)/learn/practice/page';

const boundary = vi.hoisted(() => ({ auth: vi.fn(), courses: vi.fn(), saved: vi.fn() }));
vi.mock('@/lib/auth', () => ({ auth: boundary.auth }));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    course: { findMany: boundary.courses },
    practiceSession: { findFirst: boundary.saved },
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

beforeEach(() => {
  boundary.auth.mockResolvedValue({ user: { id: 'learner' } });
  boundary.saved.mockImplementation(({ where }) =>
    where.courseId === 'de' && where.id === 'train' && where.course?.userId === 'learner'
      ? { id: 'train' }
      : null
  );
  boundary.courses.mockImplementation(
    async ({ where }: { where: { userId: string; id?: string } }) => {
      const rows = [
        { id: 'de', userId: 'learner', targetLang: 'de', curriculum: { title: 'German' } },
        { id: 'es', userId: 'learner', targetLang: 'es', curriculum: { title: 'Spanish' } },
        { id: 'private', userId: 'other', targetLang: 'fr', curriculum: { title: 'Private' } },
      ];
      return rows.filter(
        (row) => row.userId === where.userId && (!where.id || row.id === where.id)
      );
    }
  );
  vi.stubGlobal('fetch', async () =>
    Response.json({
      due: { vocab: 0, grammar: 0 },
      totalVocab: 0,
      recent: [{ id: 'review', kind: 'READING', status: 'ACTIVE', score: null }],
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('shows only the selected owned course when opened from its course card', async () => {
  render(await PracticePage({ searchParams: Promise.resolve({ course: 'de' }) }));
  expect(await screen.findByRole('link', { name: 'History for German' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Back to courses' })).toHaveAttribute('href', '/learn');
  expect(screen.getByRole('heading', { name: 'German' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Spanish' })).not.toBeInTheDocument();
});

it('offers placement when the learner has no courses', async () => {
  boundary.courses.mockResolvedValueOnce([]);
  render(await PracticePage({}));
  expect(screen.getByRole('heading', { name: 'Choose your first course' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Take placement test' })).toHaveAttribute(
    'href',
    '/learn/placement'
  );
  expect(screen.queryByRole('group', { name: 'Practice scope' })).not.toBeInTheDocument();
});

it('shows every owned course and links to the corresponding saved sessions', async () => {
  render(await PracticePage({}));
  for (const course of ['German', 'Spanish']) {
    const section = screen.getByRole('region', { name: course });
    const history = await within(section).findByRole('link', { name: `History for ${course}` });
    const heading = within(section).getByRole('heading', { name: 'Practice sessions' });
    const target = (history.getAttribute('href') ?? '').slice(1);
    expect(document.getElementById(target)).toBe(heading);
  }
  expect(screen.queryByRole('heading', { name: 'Private' })).not.toBeInTheDocument();
});

it('does not fall back to another course for an unowned selection', async () => {
  render(await PracticePage({ searchParams: Promise.resolve({ course: 'private' }) }));
  expect(screen.getByText('Course not found.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Choose another course' })).toHaveAttribute(
    'href',
    '/learn/practice'
  );
  expect(screen.queryByRole('heading', { name: 'German' })).not.toBeInTheDocument();
});

it('rejects ambiguous course links before opening saved work', async () => {
  render(
    await PracticePage({
      searchParams: Promise.resolve({ course: ['de', 'es'], session: 'train' }),
    })
  );
  expect(screen.getByText('Course not found.')).toBeInTheDocument();
  expect(screen.queryByText('Opening saved practice…')).not.toBeInTheDocument();
});

it('opens owned saved work without generating a new exercise from conflicting parameters', async () => {
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === '/api/v1/practice/train')
      return Response.json({
        status: 'ready',
        sessionId: 'train',
        kind: 'FULL',
        items: [
          {
            id: 'word',
            prompt: 'Find the station.',
            options: ['A', 'B', 'C', 'D'],
            skill: 'READING',
          },
        ],
      });
    return Response.json({ due: { vocab: 0, grammar: 0 }, totalVocab: 0, recent: [] });
  });
  render(
    await PracticePage({
      searchParams: Promise.resolve({
        course: 'de',
        session: 'train',
        target: 'other',
        kind: 'READING',
      }),
    })
  );
  expect(await screen.findByLabelText('Back to practice menu')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'German' })).toBeVisible();
  expect(requests).toContain('GET /api/v1/practice/train');
  expect(requests.some((request) => request.startsWith('POST'))).toBe(false);
});

it.each([
  { course: 'es' },
  {},
  { course: 'de', session: 'missing' },
  { course: 'de', session: ['train', 'other'] },
])('leaves the practice menu available for a stale or mismatched link %j', async (selection) => {
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? 'GET'} ${path}`);
    return Response.json({ due: { vocab: 0, grammar: 0 }, totalVocab: 0, recent: [] });
  });
  render(
    await PracticePage({
      searchParams: Promise.resolve({
        session: 'train',
        kind: 'FULL',
        ...selection,
      }),
    })
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('Saved practice is unavailable');
  expect(screen.getAllByRole('button', { name: 'Course review' })[0]).toBeEnabled();
  expect(requests.every((entry) => entry.startsWith('GET /api/v1/courses/'))).toBe(true);
});
