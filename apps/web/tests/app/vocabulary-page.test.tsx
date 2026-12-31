import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import VocabularyPage from '@/app/(dashboard)/learn/vocabulary/page';

const boundary = vi.hoisted(() => ({ auth: vi.fn(), courses: vi.fn(), word: vi.fn() }));
vi.mock('@/lib/auth', () => ({ auth: boundary.auth }));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    course: { findMany: boundary.courses },
    learnerVocab: { findFirst: boundary.word },
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));

beforeEach(() => {
  boundary.auth.mockResolvedValue({ user: { id: 'learner' } });
  boundary.word.mockImplementation(({ where }) =>
    where.course?.userId === 'learner' && where.courseId === 'de' && where.id === 'station'
      ? { id: 'station', lemma: 'Bahnhof' }
      : null
  );
  boundary.courses.mockImplementation(({ where }) =>
    [
      { id: 'es', userId: 'learner', currentLevel: 'A2', curriculum: { title: 'Spanish' } },
      { id: 'de', userId: 'learner', currentLevel: 'B1', curriculum: { title: 'German' } },
      { id: 'fr', userId: 'other', currentLevel: 'C1', curriculum: { title: 'French' } },
    ].filter((course) => course.userId === where.userId)
  );
  vi.stubGlobal('fetch', async () =>
    Response.json({
      words: [],
      materials: [],
      vocabularySupport: null,
      total: 0,
      page: 1,
      pages: 1,
      counts: { total: 0, due: 0, strong: 0, unseen: 0 },
    })
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('lets a learner switch dictionaries without carrying over study or notes scope', async () => {
  render(await VocabularyPage({ searchParams: Promise.resolve({ course: 'de', scope: 'notes' }) }));
  expect(screen.getByRole('heading', { name: 'Vocabulary' })).toBeVisible();
  fireEvent.click(screen.getByText('German'));
  expect(screen.getByRole('link', { name: /Spanish/ })).toHaveAttribute(
    'href',
    '/learn/vocabulary?course=es'
  );
  expect(screen.queryByText(/French/)).toBeNull();
});

it('handles repeated word parameters before opening a dictionary', async () => {
  render(
    await VocabularyPage({ searchParams: Promise.resolve({ course: 'de', word: ['one', 'two'] }) })
  );
  expect(screen.getByText('This vocabulary link is invalid.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Open vocabulary' })).toHaveAttribute(
    'href',
    '/learn/vocabulary'
  );
});

it('rejects a foreign course instead of showing another dictionary', async () => {
  render(await VocabularyPage({ searchParams: Promise.resolve({ course: 'fr' }) }));
  expect(screen.getByText('This course is unavailable.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Back to courses' })).toHaveAttribute('href', '/learn');
  expect(screen.queryByRole('region', { name: 'Vocabulary' })).toBeNull();
});

it('guides learners without a course to enrollment', async () => {
  boundary.courses.mockResolvedValue([]);
  render(await VocabularyPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText('Start a course to build your dictionary.')).toBeVisible();
});

it('opens a finite selection for a word from the learner’s current memory graph', async () => {
  render(
    await VocabularyPage({ searchParams: Promise.resolve({ course: 'de', word: 'station' }) })
  );
  expect(await screen.findByRole('heading', { name: 'Practice Bahnhof' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Practice selection' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Swipe words' })).toBeNull();
});

it('rejects a graph word from a different dictionary', async () => {
  render(
    await VocabularyPage({ searchParams: Promise.resolve({ course: 'es', word: 'station' }) })
  );
  expect(screen.getByText('This word is unavailable in this course.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Open dictionary' })).toHaveAttribute(
    'href',
    '/learn/vocabulary?course=es'
  );
});
