import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { DictionaryWord, VocabularyStudySession } from '@sotto/shared';
import { VocabularyStudio } from '@/components/learn/vocabulary/VocabularyStudio';
import type { VocabularyImport } from '@/components/learn/vocabulary/VocabularyImports';

const replace = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace, push }) }));

const fetchMock = vi.fn<typeof fetch>();
const course = { courseId: 'german', courseName: 'German', support: null, profileId: 'learner' };
const endpoint = '/api/v1/courses/german/vocabulary?search=&state=all&page=1';
const importedWord: DictionaryWord = {
  id: 'word-1',
  lemma: 'Bahnhof',
  translation: 'station',
  acceptedMeanings: ['train station'],
  partOfSpeech: 'noun',
  pronunciation: null,
  mastery: 0,
  state: 'unseen',
  dueAt: null,
  lastReviewed: null,
  reviews: 0,
  sourceCount: 1,
  sources: [
    {
      materialId: 'material-1',
      name: 'Deutsch.txt',
      startOffset: 0,
      endOffset: 7,
      quote: 'Bahnhof = station',
      coordinateSystem: 'MATERIAL_CODEPOINTS',
      meaning: 'station',
    },
  ],
};

function dictionary(material: Partial<VocabularyImport> = {}, words: DictionaryWord[] = []) {
  return {
    words,
    total: words.length,
    page: 1,
    pages: 1,
    counts: { unseen: words.length, due: 0, strong: 0 },
    vocabularySupport: null,
    materials: [
      {
        id: 'material-1',
        name: 'Deutsch.txt',
        status: 'PENDING',
        error: null,
        processedChunks: 0,
        totalChunks: 0,
        entries: 0,
        ...material,
      },
    ],
  };
}

function session(overrides: Partial<VocabularyStudySession> = {}): VocabularyStudySession {
  return {
    status: 'ready_vocabulary',
    kind: 'VOCAB',
    sessionId: crypto.randomUUID(),
    courseId: course.courseId,
    profileId: course.profileId,
    mode: 'MEANING_RECALL',
    nativeLang: 'en',
    targetLang: 'de',
    progressRevision: 0,
    writingDrafts: {},
    cards: [{ id: crypto.randomUUID(), prompt: 'Bahnhof', feedback: null }],
    receipt: null,
    ...overrides,
  };
}

function wordsDue(words: DictionaryWord[] = [importedWord]) {
  return {
    ...dictionary({ status: 'COMPLETE' }, words),
    counts: { total: 21, unseen: 6, due: 12, strong: 2, delayedRecall: { correct: 6, total: 8 } },
  };
}

async function advance(milliseconds: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  replace.mockReset();
  push.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('keeps the original URL in history when leaving an unconfirmed rating', async () => {
  const saved = session({ mode: 'FLASHCARDS', focus: 'SWIPE', selfRatingSupported: true });
  fetchMock.mockImplementation(async (url, options) => {
    if (options?.method === 'POST') return Response.json({ error: 'Offline' }, { status: 503 });
    return Response.json(String(url).endsWith(saved.sessionId) ? saved : wordsDue());
  });
  render(<VocabularyStudio {...course} sessionId={saved.sessionId} />);
  await advance(0);
  fireEvent.click(screen.getByRole('button', { name: 'Know it' }));
  await advance(0);
  fireEvent.click(screen.getByRole('button', { name: 'Leave for now' }));
  await advance(0);
  expect(screen.getByRole('heading', { name: 'Vocabulary' })).toBeVisible();
  expect(push).toHaveBeenCalledWith('/learn/vocabulary?course=german');
  expect(replace).not.toHaveBeenCalled();
  localStorage.removeItem(
    `vocabulary-rating:${saved.profileId}:${saved.courseId}:${saved.sessionId}`
  );
});

describe('vocabulary import progress', () => {
  it('shows the available practice modes and lets learners select flashcards', async () => {
    fetchMock.mockResolvedValue(Response.json(dictionary({}, [importedWord])));
    render(<VocabularyStudio {...course} />);
    await advance(0);
    fireEvent.click(screen.getByText('Custom practice'));
    const flashcards = screen.getByRole('radio', { name: 'Flashcards' });
    expect(flashcards).toBeVisible();
    expect(screen.getByRole('radio', { name: 'Remember the meaning' })).toBeChecked();
    fireEvent.click(flashcards);
    expect(flashcards).toBeChecked();
  });
  it('follows extraction and indexing until imported words appear, then stops polling', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json(dictionary()))
      .mockResolvedValueOnce(Response.json(dictionary({ totalChunks: 2 })))
      .mockResolvedValueOnce(
        Response.json(dictionary({ status: 'ACTIVE', totalChunks: 2, processedChunks: 1 }))
      )
      .mockImplementation(async () =>
        Response.json(
          dictionary({ status: 'COMPLETE', totalChunks: 2, processedChunks: 2, entries: 1 }, [
            importedWord,
          ])
        )
      );
    render(<VocabularyStudio {...course} />);

    await advance(0);
    const imports = within(screen.getByRole('region', { name: 'Material vocabulary imports' }));
    expect(imports.getByText('Queued')).toBeVisible();
    expect(imports.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(imports.queryByRole('button', { name: 'Index all vocabulary' })).not.toBeInTheDocument();

    await advance(4000);
    expect(imports.getByText('Queued')).toBeVisible();
    expect(imports.getByRole('progressbar')).toHaveAttribute('value', '0');
    expect(imports.getByRole('progressbar')).toHaveAttribute('max', '2');

    await advance(4000);
    expect(imports.getByText('Indexing vocabulary')).toBeVisible();
    expect(imports.getByRole('progressbar')).toHaveAttribute('value', '1');
    expect(screen.queryByText('Bahnhof')).not.toBeInTheDocument();

    await advance(4000);
    expect(imports.getByText('Coverage verified')).toBeVisible();
    expect(imports.getByRole('progressbar')).toHaveAttribute('value', '2');
    expect(screen.getByText('Bahnhof')).toBeVisible();
    expect(screen.getByText('station')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Select Bahnhof' })).not.toBeChecked();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (const [url, options] of fetchMock.mock.calls) {
      expect(url).toBe(endpoint);
      expect(options?.method ?? 'GET').toBe('GET');
    }

    const completedRequests = fetchMock.mock.calls.length;
    await advance(60000);
    expect(fetchMock).toHaveBeenCalledTimes(completedRequests);
    expect(imports.getByText('Coverage verified')).toBeVisible();
    expect(screen.getByText('Bahnhof')).toBeVisible();
  });

  it('leaves genuinely unindexed material available for manual indexing without polling', async () => {
    fetchMock.mockImplementation(async () =>
      Response.json(dictionary({ status: 'NOT_INDEXED' }, [importedWord]))
    );
    render(<VocabularyStudio {...course} />);

    await advance(0);
    expect(screen.getByText('Ready to index')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Index all vocabulary' })).toBeEnabled();

    await advance(60000);
    expect(screen.getByText('Ready to index')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Index all vocabulary' })).toBeEnabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      endpoint,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(fetchMock.mock.calls[0]![1]?.method ?? 'GET').toBe('GET');
    fetchMock.mockResolvedValueOnce(Response.json({ status: 'PENDING' }));
    fetchMock.mockResolvedValueOnce(Response.json(dictionary({ status: 'PENDING' })));
    fireEvent.click(screen.getByRole('button', { name: 'Index all vocabulary' }));
    await advance(0);
    expect(screen.getByText('Queued')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/materials/material-1/vocabulary-index',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'x-sotto-expected-profile-id': course.profileId }),
      })
    );
  });

  it('sends courseNotesOnly without wordIds when course-notes-only vocabulary mode is enabled', async () => {
    let studyPayload: unknown = null;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/study') && init?.method === 'POST') {
        studyPayload = JSON.parse(String(init.body));
        return Response.json(
          { error: 'No vocabulary from your course notes is ready yet.' },
          { status: 422 }
        );
      }
      return Response.json(dictionary({ status: 'COMPLETE' }, [importedWord]));
    });

    render(<VocabularyStudio {...course} initialCourseNotesOnly />);
    await advance(0);

    const toggle = screen.getByRole('checkbox', { name: 'Course notes only' });
    expect(toggle).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Practice course notes' }));
    await advance(0);

    expect(studyPayload).toMatchObject({ courseNotesOnly: true, mode: 'MEANING_RECALL' });
    expect((studyPayload as Record<string, unknown>).wordIds).toBeUndefined();
    expect((studyPayload as Record<string, unknown>).focus).toBeUndefined();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'No vocabulary from your course notes is ready yet.'
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Bahnhof' }));
    expect(toggle).not.toBeChecked();
  });
});

describe('vocabulary practice', () => {
  it('offers deliberate preparation and enables practice after a missing meaning is saved', async () => {
    let word = { ...importedWord, translation: '  \t' };
    fetchMock.mockImplementation(async (url, options) => {
      if (String(url).endsWith('/refill'))
        return Response.json({ status: 'AVAILABLE', canRetry: false });
      if (options?.method === 'PATCH') {
        word = { ...word, ...JSON.parse(String(options.body)) };
        return Response.json({ saved: true });
      }
      return Response.json({
        ...dictionary({ status: 'COMPLETE' }, [word]),
        counts: {
          total: 1,
          unseen: 0,
          due: 1,
          strong: 0,
          hasStudyWords: Boolean(word.translation.trim()),
        },
      });
    });
    render(<VocabularyStudio {...course} />);
    await advance(0);
    expect(screen.getByRole('heading', { name: 'Add a meaning to start' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Prepare new words' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Swipe words' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review due' })).toBeNull();
    expect(screen.queryByText('Select words to practice together.')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Select Bahnhof' })).toBeDisabled();
    fireEvent.click(screen.getByText('Custom practice'));
    expect(screen.getByRole('button', { name: 'Start practice' })).toBeDisabled();
    fireEvent.click(screen.getByText('Meaning needed'));
    fireEvent.click(screen.getByRole('button', { name: 'Add meaning for Bahnhof' }));
    expect(screen.getByRole('button', { name: 'Save meanings' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Primary meaning'), { target: { value: 'station' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save meanings' }));
    await advance(1);
    expect(screen.getByText('station')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Select Bahnhof' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Swipe words' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Start practice' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Prepare new words' })).toBeNull();
    expect(fetchMock.mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true);
  });

  it('opens the only unfinished word from the practice panel without preparing a paid set', async () => {
    let word = { ...importedWord, translation: '' };
    fetchMock.mockImplementation(async (url, options) => {
      if (String(url).endsWith('/refill'))
        return Response.json({ status: 'AVAILABLE', canRetry: false });
      if (options?.method === 'PATCH') {
        word = { ...word, ...JSON.parse(String(options.body)) };
        return Response.json({ saved: true });
      }
      return Response.json({
        ...dictionary({ status: 'COMPLETE' }, [word]),
        counts: {
          total: 1,
          unseen: 1,
          due: 0,
          strong: 0,
          hasStudyWords: Boolean(word.translation),
        },
      });
    });
    render(<VocabularyStudio {...course} />);
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Define Bahnhof' }));
    expect(screen.getByRole('heading', { name: 'Add a meaning for Bahnhof' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Prepare new words' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Primary meaning'), { target: { value: 'station' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save meanings' }));
    await advance(1);
    expect(screen.getByRole('button', { name: 'Swipe words' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Practice selection' })).toBeNull();
    expect(fetchMock.mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true);
  });

  it('keeps missing meanings editable while waiting for an active material import', async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({
        ...dictionary({ status: 'ACTIVE' }, [{ ...importedWord, translation: '' }]),
        counts: { total: 1, unseen: 0, due: 0, strong: 0, hasStudyWords: false },
      })
    );
    render(<VocabularyStudio {...course} />);
    await advance(0);
    expect(screen.getByRole('heading', { name: 'Adding your words' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Prepare new words' })).toBeNull();
    fireEvent.click(screen.getByText('Meaning needed'));
    expect(screen.getByRole('button', { name: 'Add meaning for Bahnhof' })).toBeEnabled();
    expect(fetchMock.mock.calls.every(([url]) => String(url) === endpoint)).toBe(true);
  });

  it('keeps an incomplete notes dictionary scoped without initiating a course refill', async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({
        ...dictionary({ status: 'COMPLETE' }, [{ ...importedWord, translation: '' }]),
        counts: { total: 1, unseen: 0, due: 0, strong: 0, hasStudyWords: false },
      })
    );
    render(<VocabularyStudio {...course} initialCourseNotesOnly />);
    await advance(0);
    expect(screen.getByRole('checkbox', { name: 'Course notes only' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Practice course notes' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Prepare new words' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Select Bahnhof' })).toBeDisabled();
    fireEvent.click(screen.getByText('Meaning needed'));
    expect(screen.getByRole('button', { name: 'Add meaning for Bahnhof' })).toBeEnabled();
    expect(fetchMock.mock.calls.every(([url]) => String(url) === `${endpoint}&scope=notes`)).toBe(
      true
    );
  });

  it('shares one editor with memory and clears it when switching to notes', async () => {
    const linked = { ...importedWord, translation: '', dueAt: '2026-04-12T10:00:00.000Z' };
    fetchMock.mockImplementation(async () => Response.json(wordsDue([linked])));
    render(<VocabularyStudio {...course} initialWord={linked} />);
    await advance(0);
    fireEvent.click(screen.getByText('Meaning needed'));
    expect(screen.getByRole('link', { name: 'Add meaning' })).toHaveAttribute(
      'href',
      '#add-meaning'
    );
    expect(screen.getByLabelText('Primary meaning')).toBeVisible();
    expect(screen.queryByText(/Next review/)).toBeNull();
    fireEvent.click(screen.getByText('Custom practice'));
    const notes = screen.getByRole('checkbox', { name: 'Course notes only' });
    fireEvent.click(notes);
    await advance(0);
    expect(screen.queryByLabelText('Primary meaning')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add meaning for Bahnhof' })).toBeEnabled();
    fireEvent.click(notes);
    await advance(0);
    expect(screen.queryByLabelText('Primary meaning')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Practice selection' })).toBeNull();
  });

  it('retains usable selections when filtering to an entry without a word', async () => {
    const incomplete = { ...importedWord, id: 'missing', lemma: '\n ', translation: 'missing' };
    fetchMock.mockImplementation(async (url) =>
      Response.json({
        ...wordsDue(String(url) === endpoint ? [importedWord, incomplete] : [incomplete]),
        counts: { total: 2, unseen: 1, due: 0, strong: 0, hasStudyWords: true },
      })
    );
    render(<VocabularyStudio {...course} />);
    await advance(0);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Bahnhof' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missing' } });
    await advance(200);
    expect(screen.getByText('1 result')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Practice selection' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Swipe words' })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: 'Select entry without a word' })).toBeDisabled();
    fireEvent.click(screen.getByText('Word missing'));
    expect(screen.getByText('This entry has no word to practice.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Edit meanings|Hear pronunciation/ })).toBeNull();
  });

  it('shows the supplied course picker in place of the static course name', async () => {
    fetchMock.mockImplementation(async () => Response.json(wordsDue()));
    render(<VocabularyStudio {...course} coursePicker={<button>Switch languages</button>} />);
    await advance(0);
    expect(screen.getByRole('button', { name: 'Switch languages' })).toBeVisible();
    expect(screen.queryByText('German')).not.toBeInTheDocument();
  });

  it('uses a saved listening preference on the next review without reloading the page', async () => {
    fetchMock.mockImplementation(async (url) => {
      if (String(url).endsWith('/vocabulary-support'))
        return Response.json({ vocabularySupport: 'LISTENING_RECOGNITION' });
      if (String(url).endsWith('/study'))
        return Response.json({ error: 'Practice unavailable.' }, { status: 422 });
      return Response.json(wordsDue());
    });
    render(<VocabularyStudio {...course} />);
    await advance(0);
    fireEvent.click(screen.getByText('How practice works and vocabulary support'));
    fireEvent.click(screen.getByRole('radio', { name: /miss them when listening/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save vocabulary support' }));
    await advance(0);
    expect(screen.getByRole('button', { name: 'Review due' })).toHaveAccessibleDescription(
      /Listen to 8 words/
    );
    fireEvent.click(screen.getByRole('button', { name: 'Review due' }));
    await advance(0);
    expect(screen.getByRole('alert')).toHaveTextContent('Practice unavailable.');
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)![1]?.body))).toEqual({
      requestId: expect.any(String),
      mode: 'LISTENING_RECALL',
      focus: 'DUE',
    });
  });

  it('keeps adaptive practice and notes flashcards bounded without changing the course-wide queue', async () => {
    fetchMock.mockImplementation(async (_, options) =>
      options?.method === 'POST'
        ? Response.json({ error: 'Practice unavailable.' }, { status: 422 })
        : Response.json(wordsDue())
    );
    render(<VocabularyStudio {...course} />);
    await advance(0);
    fireEvent.click(screen.getByText('Custom practice'));
    fireEvent.click(screen.getByRole('button', { name: 'Start practice' }));
    await advance(0);
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)![1]?.body))).toEqual({
      requestId: expect.any(String),
      mode: 'MEANING_RECALL',
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Flashcards' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Course notes only' }));
    await advance(0);
    expect(screen.queryByRole('button', { name: 'Swipe words' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Practice course notes' }));
    await advance(0);
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)![1]?.body))).toEqual({
      requestId: expect.any(String),
      mode: 'FLASHCARDS',
      courseNotesOnly: true,
    });
  });

  it('keeps the landing page at rest and offers due review in the preferred mode after an empty search', async () => {
    fetchMock.mockImplementation(async (url, options) => {
      if (options?.method === 'POST') {
        const input = JSON.parse(String(options.body));
        return Response.json(
          session({ sessionId: input.requestId, mode: input.mode, focus: input.focus })
        );
      }
      return Response.json(String(url) === endpoint ? wordsDue() : wordsDue([]));
    });
    render(<VocabularyStudio {...course} support="WORD_RECALL" />);
    await advance(0);
    expect(screen.getByRole('link', { name: 'Back to courses' })).toHaveAttribute('href', '/learn');
    expect(screen.getByText('21 words')).toBeVisible();
    expect(screen.getByText('You recalled 6 of 8 after a day or more.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Swipe words' })).toHaveAccessibleDescription(
      /After the last new word.*auto-refill sends recent words to your model.*Fees may apply/
    );
    expect(screen.getByRole('button', { name: 'Review due' })).toHaveAccessibleDescription(
      /8 words/
    );
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'xyz' } });
    await advance(200);
    expect(screen.getByText('No words match this view.')).toBeVisible();
    expect(screen.getByText('0 results')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Swipe words' })).toBeEnabled();
    expect(fetchMock.mock.calls.every(([, options]) => !options?.method)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Review due' }));
    await advance(0);
    const request = fetchMock.mock.calls.at(-1)![1]!;
    const input = JSON.parse(String(request.body));
    expect(input).toEqual({ requestId: expect.any(String), mode: 'WORD_RECALL', focus: 'DUE' });
    expect(request.headers).toMatchObject({ 'x-sotto-expected-profile-id': course.profileId });
    expect(screen.getByRole('region', { name: 'Find the word' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Vocabulary for German' })).toBeVisible();
    expect(replace).toHaveBeenCalledWith(
      `/learn/vocabulary?course=german&session=${input.requestId}`
    );
  });

  it.each(['Swipe words', 'Start practice'])(
    'starts unscoped flashcards with %s and retries the original attempt',
    async (action) => {
      const sent: string[] = [];
      fetchMock.mockImplementation(async (_, options) => {
        if (options?.method !== 'POST')
          return Response.json(dictionary({ status: 'COMPLETE' }, [importedWord]));
        sent.push(String(options.body));
        if (sent.length === 1) throw new Error('Lost response');
        return Response.json(
          session({ sessionId: JSON.parse(sent[0]!).requestId, mode: 'FLASHCARDS', focus: 'SWIPE' })
        );
      });
      render(<VocabularyStudio {...course} />);
      await advance(0);
      expect(screen.queryByRole('button', { name: 'Review due' })).toBeNull();
      if (action === 'Start practice') {
        fireEvent.click(screen.getByText('Custom practice'));
        fireEvent.click(screen.getByRole('radio', { name: 'Flashcards' }));
      }
      fireEvent.click(screen.getByRole('button', { name: action }));
      await advance(0);
      expect(screen.getByRole('alert')).toHaveTextContent('Lost response');
      expect(screen.getByRole('button', { name: 'Swipe words' })).toBeDisabled();
      expect(screen.getByRole('checkbox', { name: 'Select Bahnhof' })).toBeDisabled();
      expect(JSON.parse(sent[0]!)).toEqual({
        requestId: expect.any(String),
        mode: 'FLASHCARDS',
        focus: 'SWIPE',
      });
      fireEvent.click(screen.getByRole('button', { name: 'Retry saved attempt' }));
      await advance(0);
      expect(sent[1]).toEqual(sent[0]);
      expect(screen.getByRole('region', { name: 'Flashcards' })).toBeVisible();
    }
  );

  it('retains finite, checked flashcards across filters and returning from a session', async () => {
    fetchMock.mockImplementation(async (url, options) => {
      if (options?.method === 'POST') {
        const input = JSON.parse(String(options.body));
        return Response.json(session({ sessionId: input.requestId, mode: input.mode }));
      }
      return Response.json(String(url) === endpoint ? wordsDue() : wordsDue([]));
    });
    render(<VocabularyStudio {...course} />);
    await advance(0);
    expect(screen.getByText('Select words to practice together.')).toBeVisible();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Bahnhof' }));
    expect(screen.queryByText('Select words to practice together.')).toBeNull();
    expect(screen.getByRole('link', { name: 'View 1 selected word' })).toHaveAttribute(
      'href',
      '#selection'
    );
    expect(screen.getByText('Practice mode')).not.toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: /Change practice mode/ }));
    expect(screen.getByText('Practice mode')).toBeVisible();
    fireEvent.click(screen.getByRole('radio', { name: 'Flashcards' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'due' } });
    await advance(0);
    expect(screen.getByText('No words match this view.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Practice selection' }));
    await advance(0);
    const input = JSON.parse(String(fetchMock.mock.calls.at(-1)![1]?.body));
    expect(input).toEqual({
      requestId: expect.any(String),
      mode: 'FLASHCARDS',
      wordIds: [importedWord.id],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save and leave' }));
    await advance(0);
    expect(screen.getByRole('checkbox', { name: 'Select Bahnhof' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Flashcards' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.getByText('Select words to practice together.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Start practice' })).toBeVisible();
  });

  it('links back to the course’s unfinished study without admitting another session', async () => {
    const resumeSessionId = crypto.randomUUID();
    fetchMock.mockResolvedValueOnce(Response.json({ ...wordsDue(), resumeSessionId }));
    render(<VocabularyStudio {...course} />);
    await advance(0);
    expect(screen.getByRole('link', { name: 'Resume unfinished session' })).toHaveAttribute(
      'href',
      `/learn/vocabulary?course=german&session=${resumeSessionId}`
    );
  });

  it('keeps the notes-only resume link after saving and leaving a practice', async () => {
    const saved = session({ courseNotesOnly: true });
    fetchMock.mockImplementation(async (url) => {
      if (String(url) === `/api/v1/practice/${saved.sessionId}`) return Response.json(saved);
      const scoped = String(url) === `${endpoint}&scope=notes`;
      return Response.json({
        ...wordsDue([]),
        resumeSessionId: scoped ? saved.sessionId : undefined,
      });
    });
    render(<VocabularyStudio {...course} sessionId={saved.sessionId} initialCourseNotesOnly />);
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Save and leave' }));
    await advance(0);

    expect(replace).toHaveBeenCalledWith('/learn/vocabulary?course=german&scope=notes');
    expect(screen.getByRole('link', { name: 'Resume unfinished session' })).toHaveAttribute(
      'href',
      `/learn/vocabulary?course=german&session=${saved.sessionId}&scope=notes`
    );
  });

  it('hides an unrelated resume link while checking course notes', async () => {
    const general = crypto.randomUUID();
    const notes = Promise.withResolvers<Response>();
    fetchMock.mockImplementation(async (url) =>
      String(url) === endpoint
        ? Response.json({ ...wordsDue(), resumeSessionId: general })
        : notes.promise
    );
    render(<VocabularyStudio {...course} />);
    await advance(0);
    const resume = () => screen.queryByRole('link', { name: 'Resume unfinished session' });
    expect(resume()).toHaveAttribute('href', `/learn/vocabulary?course=german&session=${general}`);
    fireEvent.click(screen.getByText('Custom practice'));
    const toggle = screen.getByRole('checkbox', { name: 'Course notes only' });
    fireEvent.click(toggle);
    expect(resume()).toBeNull();
    await advance(0);
    await act(async () => notes.resolve(Response.json(wordsDue())));
    expect(resume()).toBeNull();
    fireEvent.click(toggle);
    await advance(0);
    expect(resume()).toHaveAttribute('href', `/learn/vocabulary?course=german&session=${general}`);
  });

  it('keeps a missed word available for recall when the swipe URL catches up', async () => {
    const first = session({ mode: 'FLASHCARDS', focus: 'SWIPE', selfRatingSupported: true });
    const next = session({
      mode: 'FLASHCARDS',
      focus: 'SWIPE',
      selfRatingSupported: true,
      cards: [{ id: crypto.randomUUID(), prompt: 'Gleis', feedback: null }],
    });
    const reviewed = {
      ...first,
      progressRevision: 1,
      cards: [
        {
          ...first.cards[0],
          feedback: {
            outcome: 'STUDIED',
            selfRating: 'UNKNOWN',
            reviewedAt: new Date().toISOString(),
            lemma: 'Bahnhof',
            meaning: 'station',
            answer: '',
            acceptedMeanings: [],
            correct: null,
          },
        },
      ],
      receipt: {
        version: 1,
        type: 'VOCABULARY_STUDY',
        mode: 'FLASHCARDS',
        total: 1,
        correct: 0,
        reviewed: 0,
        studied: 1,
        score: null,
        completedAt: new Date().toISOString(),
      },
    };
    fetchMock.mockImplementation(async (url, options) => {
      if (String(url).includes('/refill?'))
        return Response.json({
          status: 'NOT_NEEDED',
          nextSwipeId: next.sessionId,
          canRetry: false,
        });
      if (String(url).endsWith('/study')) return Response.json(next);
      if (options?.method === 'POST') return Response.json(reviewed);
      return Response.json(first);
    });
    const { rerender } = render(<VocabularyStudio {...course} sessionId={first.sessionId} />);
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Reveal meaning' }));
    await advance(0);
    expect(screen.getByText('station')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Next word' }));
    await advance(1);
    await advance(1);
    expect(screen.getByRole('heading', { name: 'Gleis' })).toBeVisible();
    rerender(<VocabularyStudio {...course} sessionId={next.sessionId} />);
    fireEvent.click(screen.getByRole('button', { name: 'Recall 1 word' }));
    expect(screen.queryByText('station')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Bahnhof' })).toBeVisible();
    fireEvent.change(screen.getByRole('textbox', { name: 'Its meaning' }), {
      target: { value: 'station' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check answer' }));
    expect(screen.getByText('Recalled')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Back to swiping' }));
    expect(screen.getByRole('heading', { name: 'Gleis' })).toBeVisible();
    expect(screen.getByRole('progressbar', { name: 'Words reviewed' })).toHaveValue(0);
  });

  it('starts first practice only after continuing with prepared words', async () => {
    const sessionId = crypto.randomUUID();
    const request = {
      operationId: crypto.randomUUID(),
      generation: 1,
      triggerSessionId: null,
      sourceHash: 'a'.repeat(64),
    };
    fetchMock.mockImplementation(async (url, options) => {
      if (String(url).endsWith('/refill') && options?.method !== 'POST')
        return Response.json({ status: 'AVAILABLE', canRetry: false, request });
      if (String(url).endsWith('/refill'))
        return Response.json({
          status: 'READY',
          canRetry: false,
          nextSessionId: request.operationId,
          nextSwipeId: sessionId,
          wordIds: ['new-word'],
          added: 1,
        });
      if (options?.method === 'POST')
        return Response.json(session({ mode: 'FLASHCARDS', focus: 'SWIPE', sessionId }));
      return Response.json(dictionary({ status: 'COMPLETE' }));
    });
    render(<VocabularyStudio {...course} />);
    await advance(0);
    expect(screen.getByText('Your first words')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Swipe words' })).toBeNull();
    expect(fetchMock.mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Prepare new words' }));
    await advance(0);
    expect(replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Continue with new words' }));
    await advance(0);
    expect(screen.getByRole('region', { name: 'Flashcards' })).toBeVisible();
    expect(replace).toHaveBeenCalledWith(`/learn/vocabulary?course=german&session=${sessionId}`);
  });

  it('keeps an edited meaning and pronunciation request scoped to the visible word and learner', async () => {
    let changed = importedWord;
    fetchMock.mockImplementation(async (url, options) => {
      if (String(url).endsWith('/audio'))
        return Response.json({ status: 'FAILED', error: 'Audio unavailable.' });
      if (options?.method === 'PATCH') {
        changed = { ...importedWord, ...JSON.parse(String(options.body)) };
        return Response.json({ saved: true });
      }
      return Response.json(dictionary({ status: 'COMPLETE' }, [changed]));
    });
    render(<VocabularyStudio {...course} />);
    await advance(0);
    fireEvent.click(screen.getByText('Bahnhof'));
    fireEvent.click(screen.getByText('1 source location'));
    const word = within(screen.getByRole('region', { name: 'Dictionary' }));
    expect(word.getByRole('link', { name: 'Deutsch.txt' })).toHaveAttribute(
      'href',
      '/api/v1/materials/material-1/file'
    );
    fireEvent.click(word.getByRole('button', { name: 'Hear pronunciation' }));
    await advance(0);
    expect(word.getByRole('alert')).toHaveTextContent('Audio unavailable.');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/courses/german/vocabulary/word-1/audio',
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-sotto-expected-profile-id': 'learner' }),
      })
    );
    fireEvent.click(word.getByRole('button', { name: 'Edit meanings for Bahnhof' }));
    fireEvent.change(word.getByLabelText('Primary meaning'), {
      target: { value: 'railway station' },
    });
    fireEvent.change(word.getByLabelText(/Other accepted meanings/), {
      target: { value: ' station \n train station \n' },
    });
    fireEvent.click(word.getByRole('button', { name: 'Save meanings' }));
    await advance(0);
    expect(word.getByText('railway station')).toBeVisible();
    expect(word.getByText('Also accepted · station, train station')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/courses/german/vocabulary/word-1',
      expect.objectContaining({
        method: 'PATCH',
        headers: expect.objectContaining({ 'x-sotto-expected-profile-id': 'learner' }),
      })
    );
  });
});

describe('vocabulary session identity', () => {
  it('rechecks the scope when the saved session link changes to notes only', async () => {
    const saved = session();
    fetchMock.mockImplementation(async () => Response.json(saved));
    const { rerender } = render(<VocabularyStudio {...course} sessionId={saved.sessionId} />);
    await advance(0);
    expect(screen.getByRole('region', { name: 'Remember the meaning' })).toBeVisible();
    rerender(<VocabularyStudio {...course} sessionId={saved.sessionId} initialCourseNotesOnly />);
    await advance(0);
    expect(screen.getByRole('alert')).toHaveTextContent(/could not be verified/);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('ignores a late save-and-leave navigation after another study opens', async () => {
    const first = session();
    const second = session({ mode: 'WORD_RECALL' });
    fetchMock.mockImplementation(async (url) =>
      Response.json(String(url).endsWith(first.sessionId) ? first : second)
    );
    const { rerender } = render(<VocabularyStudio {...course} sessionId={first.sessionId} />);
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Save and leave' }));
    rerender(<VocabularyStudio {...course} sessionId={second.sessionId} />);
    await advance(0);
    expect(screen.getByRole('region', { name: 'Find the word' })).toBeVisible();
    expect(replace).not.toHaveBeenCalled();
  });

  it('returns keyboard focus to the dictionary after saving an exercise', async () => {
    const saved = session();
    fetchMock.mockImplementation(async (url) =>
      Response.json(String(url).endsWith(saved.sessionId) ? saved : wordsDue())
    );
    render(<VocabularyStudio {...course} sessionId={saved.sessionId} />);
    await advance(0);
    expect(screen.getByRole('group', { name: 'Bahnhof' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Save and leave' }));
    await advance(0);
    expect(screen.getByRole('heading', { name: 'Vocabulary' })).toHaveFocus();
  });

  it('keeps an admitted session active when its own URL arrives and replaces it on a new resume', async () => {
    const other = session({ mode: 'WORD_RECALL' });
    fetchMock.mockImplementation(async (url, options) => {
      if (options?.method === 'POST')
        return Response.json(
          session({ sessionId: JSON.parse(String(options.body)).requestId, focus: 'DUE' })
        );
      if (String(url).endsWith(other.sessionId)) return Response.json(other);
      return Response.json(wordsDue());
    });
    const { rerender } = render(<VocabularyStudio {...course} />);
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Review due' }));
    await advance(0);
    const current = JSON.parse(String(fetchMock.mock.calls.at(-1)![1]?.body)).requestId;
    expect(screen.getByRole('region', { name: 'Remember the meaning' })).toBeVisible();
    rerender(<VocabularyStudio {...course} sessionId={current} />);
    await advance(0);
    expect(screen.getByRole('region', { name: 'Remember the meaning' })).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalledWith(`/api/v1/practice/${current}`, expect.anything());
    rerender(<VocabularyStudio {...course} sessionId={other.sessionId} />);
    expect(screen.getByRole('status')).toHaveTextContent('Opening your saved practice');
    await advance(0);
    expect(screen.getByRole('region', { name: 'Find the word' })).toBeVisible();
  });

  it.each([
    { courseId: 'another-course' },
    { profileId: 'other-profile' },
    { profileId: undefined },
    { sessionId: crypto.randomUUID() },
    { mode: 'MEANING_RECALL' },
    { focus: undefined },
    { courseNotesOnly: true },
  ] as Partial<VocabularyStudySession>[])(
    'refuses a different swipe admission %j',
    async (change) => {
      fetchMock.mockImplementation(async (_, options) =>
        options?.method === 'POST'
          ? Response.json(
              session({
                sessionId: JSON.parse(String(options.body)).requestId,
                mode: 'FLASHCARDS',
                focus: 'SWIPE',
                ...change,
              })
            )
          : Response.json(wordsDue())
      );
      render(<VocabularyStudio {...course} />);
      await advance(0);
      fireEvent.click(screen.getByRole('button', { name: 'Swipe words' }));
      await advance(0);
      expect(screen.getByRole('alert')).toHaveTextContent(/could not be verified/);
      expect(screen.getByRole('button', { name: 'Retry saved attempt' })).toBeVisible();
      expect(replace).not.toHaveBeenCalled();
    }
  );

  it.each([
    { courseId: 'another-course' },
    { profileId: 'other-profile' },
    { sessionId: crypto.randomUUID() },
    { mode: 'FLASHCARDS', focus: 'DUE' },
    { mode: 'MEANING_RECALL', focus: 'SWIPE' },
    { focus: 'DUE', courseNotesOnly: true },
    { practiceOnly: true },
  ] as Partial<VocabularyStudySession>[])(
    'keeps a mismatched saved session %j out of the runner with a way back',
    async (change) => {
      const sessionId = crypto.randomUUID();
      fetchMock.mockImplementation(async (url) =>
        String(url) === endpoint
          ? Response.json(wordsDue())
          : Response.json(session({ sessionId, ...change }))
      );
      render(<VocabularyStudio {...course} sessionId={sessionId} />);
      expect(screen.getByRole('status')).toHaveTextContent('Opening your saved practice');
      expect(screen.queryByRole('region', { name: 'Dictionary' })).toBeNull();
      await advance(0);
      expect(screen.getByRole('alert')).toHaveTextContent('could not be verified');
      expect(screen.queryByRole('progressbar')).toBeNull();
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/v1/practice/${sessionId}`,
        expect.objectContaining({ headers: { 'x-sotto-expected-profile-id': course.profileId } })
      );
      fireEvent.click(screen.getByRole('button', { name: 'Back to vocabulary' }));
      await advance(0);
      expect(screen.getByRole('region', { name: 'Dictionary' })).toBeVisible();
      expect(replace).toHaveBeenCalledWith('/learn/vocabulary?course=german');
    }
  );

  it('ignores a late resume response after the requested session changes', async () => {
    const first = session();
    const second = session({ mode: 'WORD_RECALL', focus: 'DUE' });
    let resolveFirst!: (value: Response) => void;
    fetchMock.mockImplementation(async (url) =>
      String(url).endsWith(first.sessionId)
        ? new Promise<Response>((resolve) => {
            resolveFirst = resolve;
          })
        : Response.json(second)
    );
    const { rerender } = render(<VocabularyStudio {...course} sessionId={first.sessionId} />);
    rerender(<VocabularyStudio {...course} sessionId={second.sessionId} />);
    await advance(0);
    expect(screen.getByRole('region', { name: 'Find the word' })).toBeVisible();
    resolveFirst(Response.json(first));
    await advance(0);
    expect(screen.getByRole('region', { name: 'Find the word' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Dictionary' })).toBeNull();
  });

  it('ignores late admissions after switching profiles', async () => {
    let finish!: () => void;
    fetchMock.mockImplementation(async (_, options) => {
      if (options?.method !== 'POST') return Response.json(wordsDue());
      const input = JSON.parse(String(options.body));
      return new Promise<Response>((resolve) => {
        finish = () =>
          resolve(
            Response.json(
              session({ sessionId: input.requestId, mode: 'FLASHCARDS', focus: 'SWIPE' })
            )
          );
      });
    });
    const { rerender } = render(<VocabularyStudio {...course} />);
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Swipe words' }));
    rerender(<VocabularyStudio {...course} profileId="someone-else" />);
    finish();
    await advance(0);
    expect(screen.getByRole('region', { name: 'Dictionary' })).toBeVisible();
    expect(replace).not.toHaveBeenCalled();
  });
});
