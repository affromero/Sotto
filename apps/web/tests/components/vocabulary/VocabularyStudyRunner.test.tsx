import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { VocabularyStudySession } from '@sotto/shared';
import { StudyRecap } from '@/components/learn/vocabulary/study/StudyRecap';
import { VocabularyStudyRunner } from '@/components/learn/vocabulary/VocabularyStudyRunner';

const fetchMock = vi.fn<typeof fetch>();
function session(mode: VocabularyStudySession['mode'] = 'MEANING_RECALL'): VocabularyStudySession {
  return {
    status: 'ready_vocabulary',
    kind: 'VOCAB',
    sessionId: crypto.randomUUID(),
    courseId: 'german',
    profileId: 'learner-1',
    mode,
    selfRatingSupported: true,
    nativeLang: 'en',
    targetLang: 'de',
    progressRevision: 0,
    writingDrafts: {},
    receipt: null,
    cards: [
      {
        id: crypto.randomUUID(),
        prompt:
          mode === 'LISTENING_RECALL'
            ? 'Listen, then write its meaning.'
            : mode === 'WORD_RECALL'
              ? 'station'
              : 'Bahnhof',
        feedback: null,
      },
    ],
  };
}
function feedback(
  start: VocabularyStudySession,
  outcome: 'STUDIED' | 'ANSWERED' = 'ANSWERED'
): VocabularyStudySession {
  return {
    ...start,
    progressRevision: 2,
    cards: start.cards.map((card) => ({
      ...card,
      feedback: {
        outcome,
        lemma: 'Bahnhof',
        meaning: 'station',
        acceptedMeanings: ['train station'],
        answer: outcome === 'ANSWERED' ? 'station' : '',
        correct: outcome === 'ANSWERED' ? true : null,
        reviewedAt: new Date().toISOString(),
      },
    })),
  };
}
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('dictionary recall and study', () => {
  it('keeps meanings private until the learner retrieves and checks an answer', async () => {
    const start = session();
    fetchMock.mockImplementation(async (_url, options) =>
      Response.json(options?.method === 'PATCH' ? { progressRevision: 1 } : feedback(start))
    );
    const user = userEvent.setup();
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Bahnhof' })).toBeInTheDocument();
    expect(screen.queryByText('station')).not.toBeInTheDocument();
    expect(screen.queryByText('train station')).not.toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Its meaning' }), 'station');
    await user.click(screen.getByRole('button', { name: 'Check answer' }));
    expect(await screen.findByText('Recalled')).toBeInTheDocument();
    expect(screen.getByText('station')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('retries the same frozen response after a lost acknowledgement', async () => {
    const start = session();
    let lost = true;
    const attempts: unknown[] = [];
    fetchMock.mockImplementation(async (_url, options) => {
      if (options?.method === 'PATCH') return Response.json({ progressRevision: 1 });
      attempts.push(JSON.parse(String(options?.body)));
      if (lost) {
        lost = false;
        throw new Error('Acknowledgement lost');
      }
      return Response.json(feedback(start));
    });
    const user = userEvent.setup();
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    await user.type(screen.getByRole('textbox', { name: 'Its meaning' }), 'station');
    await user.click(screen.getByRole('button', { name: 'Check answer' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('textbox')).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Retry saved response' }));
    expect(await screen.findByText('Recalled')).toBeInTheDocument();
    expect(attempts).toEqual([
      { action: 'ANSWER', expectedRevision: 1, itemId: start.cards[0]!.id, answer: 'station' },
      { action: 'ANSWER', expectedRevision: 1, itemId: start.cards[0]!.id, answer: 'station' },
    ]);
  });

  it('treats revealing a flashcard as still learning and finishes the session', async () => {
    const start = session('FLASHCARDS');
    fetchMock.mockImplementation(async (_url, options) => {
      const input = JSON.parse(String(options?.body));
      const studied = feedback(start, 'STUDIED');
      studied.cards[0]!.feedback!.selfRating = 'UNKNOWN';
      studied.ratingSummary = { known: 0, unknown: 1, studied: 0 };
      return Response.json(
        input.action === 'COMPLETE'
          ? {
              ...studied,
              progressRevision: 3,
              receipt: {
                version: 1,
                type: 'VOCABULARY_STUDY',
                mode: 'FLASHCARDS',
                score: null,
                correct: 0,
                total: 1,
                reviewed: 0,
                studied: 1,
                completedAt: new Date().toISOString(),
              },
            }
          : studied
      );
    });
    const user = userEvent.setup();
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Words reviewed' })).toHaveValue(0);
    expect(screen.getByRole('heading', { level: 1, name: 'Flashcards' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save and leave' })).toBeEnabled();
    expect(screen.queryByText('station')).not.toBeInTheDocument();
    const aids = within(screen.getByRole('group', { name: 'Study aids' }));
    expect(aids.getByRole('button', { name: 'Hear pronunciation' })).toBeVisible();
    expect(aids.getByRole('button', { name: 'See two examples' })).toBeVisible();
    const ratings = within(screen.getByRole('group', { name: 'Rate this word' }));
    const reveal = ratings.getByRole('button', { name: 'Reveal meaning' });
    const consequence = ratings.getByText('Revealing the meaning counts as still learning.');
    expect(consequence).toBeVisible();
    expect(
      consequence.compareDocumentPosition(reveal) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(reveal).toHaveAccessibleDescription(consequence.textContent);
    await user.click(reveal);
    expect(await screen.findByText('station')).toBeInTheDocument();
    expect(screen.getByText('Still learning')).toHaveAccessibleDescription('Meaning station');
    expect(screen.getByRole('progressbar', { name: 'Words reviewed' })).toHaveValue(1);
    expect(screen.queryByText('Recalled')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Finish session' }));
    expect(await screen.findByText(/0 known · 1 still learning/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '1 word studied' })).toHaveFocus();
    expect(screen.getByRole('heading', { level: 2, name: 'Words to revisit' })).toBeVisible();
    expect(screen.queryByText(/from an earlier set/)).toBeNull();
    expect(screen.queryByText('100%')).not.toBeInTheDocument();
    const revisit = screen.getByRole('region', { name: 'Words to revisit' });
    expect(
      within(revisit).getByRole('button', { name: 'Hear pronunciation · Bahnhof' })
    ).toBeEnabled();
  });

  it.each([
    'saved-only',
    'completed in another tab',
    'earlier known rating',
    'earlier reveal',
    'later revision',
    'paused at the last correction',
    'paused before a known word',
    'paused before a reveal',
    'paused before a known word and reloaded',
    'paused before a reveal and reloaded',
  ])(
    'keeps new words available manually without starting paid preparation for %s',
    async (scenario) => {
      const user = userEvent.setup();
      const start = session('FLASHCARDS');
      start.focus = 'SWIPE';
      if (scenario === 'saved-only') start.practiceOnly = true;
      const conflict = scenario === 'completed in another tab';
      const pauseAhead = scenario.startsWith('paused before');
      const reload = scenario.endsWith('and reloaded');
      const pause =
        scenario === 'paused at the last correction' ||
        scenario.startsWith('paused before a reveal');
      const reveal = pause || scenario === 'earlier reveal';
      if (scenario.startsWith('earlier'))
        start.cards.push({ id: crypto.randomUUID(), prompt: 'Baum', feedback: null });
      const completed = feedback(start, 'STUDIED');
      completed.progressRevision = scenario === 'later revision' ? 2 : completed.cards.length;
      completed.cards[0]!.feedback!.selfRating = conflict || reveal ? 'UNKNOWN' : 'KNOWN';
      if (completed.cards[1]) {
        completed.cards[1].feedback = {
          ...completed.cards[1].feedback!,
          lemma: 'Baum',
          meaning: 'tree',
          selfRating: 'UNKNOWN',
        };
      }
      completed.receipt = {
        version: 1,
        type: 'VOCABULARY_STUDY',
        mode: 'FLASHCARDS',
        score: null,
        correct: 0,
        total: completed.cards.length,
        reviewed: 0,
        studied: completed.cards.length,
        completedAt: new Date().toISOString(),
      };
      if (reload) fetchMock.mockRejectedValueOnce(new Error('Offline'));
      if (conflict)
        fetchMock.mockResolvedValueOnce(
          Response.json({ error: 'Another tab finished.' }, { status: 409 })
        );
      fetchMock.mockResolvedValueOnce(Response.json(completed)).mockResolvedValueOnce(
        Response.json({
          status: 'AVAILABLE',
          canRetry: false,
          nextSwipeId: crypto.randomUUID(),
          request: {
            operationId: crypto.randomUUID(),
            generation: 1,
            triggerSessionId: start.sessionId,
            sourceHash: 'a'.repeat(64),
          },
        })
      );
      const tab = render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
      const choice = () =>
        screen.getByRole('button', { name: reveal ? 'Reveal meaning' : 'Know it' });
      await waitFor(() => expect(choice()).toBeEnabled());
      if (pauseAhead) {
        const stop = screen.getByRole('switch', { name: 'Pause swiping after this set' });
        expect(stop).toHaveAccessibleDescription(
          /without opening another set or requesting more words/
        );
        expect(stop).not.toBeChecked();
        await user.click(stop);
        expect(stop).toBeChecked();
      }
      await user.click(choice());
      if (reload) {
        expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
        tab.unmount();
        render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
        await user.click(await screen.findByRole('button', { name: 'Retry saved response' }));
      }
      if (conflict)
        await user.click(await screen.findByRole('button', { name: 'Check saved progress' }));
      if (pause) {
        expect(await screen.findByText('station')).toBeVisible();
        if (pauseAhead) expect(screen.queryByRole('button', { name: 'Next word' })).toBeNull();
        await user.click(screen.getByRole('button', { name: 'See results' }));
      }
      expect(await screen.findByRole('button', { name: 'Prepare new words' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Swipe saved words' })).toBeEnabled();
      if (scenario === 'saved-only') {
        await user.click(await screen.findByRole('button', { name: 'Type meanings for this set' }));
        expect(screen.getByText('Extra practice')).toBeVisible();
        expect(screen.getByRole('textbox')).toBeEnabled();
      }
      expect(
        fetchMock.mock.calls.filter(
          ([url, options]) => String(url).includes('/courses/') && options?.method === 'POST'
        )
      ).toEqual([]);
    }
  );

  it('distinguishes misses from earlier sets from the current set score', async () => {
    const user = userEvent.setup();
    const completed = feedback(session('FLASHCARDS'), 'STUDIED');
    completed.focus = 'SWIPE';
    completed.receipt = {
      version: 1,
      type: 'VOCABULARY_STUDY',
      mode: 'FLASHCARDS',
      score: null,
      correct: 0,
      total: 1,
      reviewed: 0,
      studied: 1,
      completedAt: new Date().toISOString(),
    };
    const current = completed.cards[0]!;
    const rating = current.feedback!;
    rating.selfRating = 'UNKNOWN';
    fetchMock.mockResolvedValueOnce(Response.json({ status: 'AVAILABLE', canRetry: false }));
    render(
      <StudyRecap
        session={completed}
        live={false}
        cycleSaved={false}
        recentMisses={[
          {
            id: crypto.randomUUID(),
            prompt: 'Tisch',
            originSessionId: crypto.randomUUID(),
            feedback: { ...rating, lemma: 'Tisch', meaning: 'table', acceptedMeanings: [] },
          },
          { ...current, feedback: rating, originSessionId: completed.sessionId },
        ]}
        onDone={vi.fn()}
        onContinue={vi.fn()}
      />
    );
    const retry = await screen.findByRole('button', { name: 'Practice 2 words again' });
    expect(retry).toHaveAccessibleDescription('Includes 1 word from an earlier set.');
    expect(await screen.findByRole('button', { name: 'Prepare new words' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Back to vocabulary' })).toHaveFocus();
    await user.tab();
    expect(retry).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading', { level: 1, name: 'Extra practice' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Tisch' })).toHaveFocus();
  });

  it('rates a right swipe as known', async () => {
    const start = session('FLASHCARDS');
    fetchMock.mockImplementation(async (_url, options) => {
      const input = JSON.parse(String(options?.body));
      const rated = feedback(start, 'STUDIED');
      rated.cards[0]!.feedback!.selfRating = input.rating;
      return Response.json(rated);
    });
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Know it' })).toBeEnabled());
    const card = screen.getByRole('group', { name: 'Bahnhof' });
    const touch = { pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0 };
    fireEvent.pointerDown(card, { ...touch, clientX: 20, clientY: 20 });
    fireEvent.pointerCancel(card, touch);
    fireEvent.pointerUp(card, { ...touch, clientX: 160, clientY: 25 });
    expect(screen.getByRole('progressbar', { name: 'Words reviewed' })).toHaveValue(0);
    fireEvent.pointerDown(card, { ...touch, clientX: 20, clientY: 20 });
    fireEvent.pointerUp(card, { ...touch, clientX: 160, clientY: 25 });
    await screen.findByText('Known');
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toMatchObject({
      action: 'RATE',
      rating: 'KNOWN',
    });
  });

  it('claims horizontal touch movement without blocking vertical scroll or button touches', async () => {
    const start = session('FLASHCARDS');
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Know it' })).toBeEnabled());
    const card = screen.getByRole('group', { name: 'Bahnhof' });
    const dispatchTouch = (target: Element, type: string, x: number, y: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', {
        value: type === 'touchend' ? [] : [{ identifier: 1, clientX: x, clientY: y }],
      });
      target.dispatchEvent(event);
      return event;
    };

    dispatchTouch(card, 'touchstart', 200, 300);
    expect(dispatchTouch(card, 'touchmove', 160, 304).defaultPrevented).toBe(true);
    dispatchTouch(card, 'touchend', 160, 304);

    dispatchTouch(card, 'touchstart', 200, 300);
    expect(dispatchTouch(card, 'touchmove', 202, 240).defaultPrevented).toBe(false);
    dispatchTouch(card, 'touchend', 202, 240);

    const knowIt = screen.getByRole('button', { name: 'Know it' });
    dispatchTouch(knowIt, 'touchstart', 200, 300);
    expect(dispatchTouch(knowIt, 'touchmove', 150, 300).defaultPrevented).toBe(false);
    dispatchTouch(knowIt, 'touchend', 150, 300);
  });

  it('does not silently use unassessed flashcards on an older server', () => {
    const start = session('FLASHCARDS');
    delete start.selfRatingSupported;
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Know it' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Update your Sotto server');
  });

  it('reloads the saved card after a conflicting rating from another device', async () => {
    const start = session('FLASHCARDS');
    const saved = feedback(start, 'STUDIED');
    saved.cards[0]!.feedback!.selfRating = 'UNKNOWN';
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'Study changed.' }, { status: 409 }));
    fetchMock.mockResolvedValueOnce(Response.json(saved));
    const user = userEvent.setup();
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Know it' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Study changed.');
    await user.click(screen.getByRole('button', { name: 'Check saved progress' }));
    expect(await screen.findByText('Still learning')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry saved response' })).not.toBeInTheDocument();
  });

  it('retains an unconfirmed rating across a browser reload and retries the exact choice', async () => {
    const start = session('FLASHCARDS');
    fetchMock.mockRejectedValueOnce(new Error('Connection lost'));
    const user = userEvent.setup();
    const done = vi.fn();
    const rendered = render(<VocabularyStudyRunner start={start} onDone={done} />);
    await user.click(screen.getByRole('button', { name: 'Know it' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
    const first = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
    expect(screen.getByText(/retry the saved rating on this device/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Leave for now' }));
    expect(done).toHaveBeenCalled();
    rendered.unmount();
    const saved = feedback(start, 'STUDIED');
    saved.cards[0]!.feedback!.selfRating = 'KNOWN';
    fetchMock.mockResolvedValueOnce(Response.json(saved));
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Retry saved response' }));
    expect(await screen.findByText('Known')).toBeInTheDocument();
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]!.body))).toEqual(first);
  });

  it('keeps a rating for retry if the response belongs to another session', async () => {
    const start = session('FLASHCARDS');
    const wrong = feedback(start, 'STUDIED');
    wrong.sessionId = crypto.randomUUID();
    wrong.cards[0]!.feedback!.selfRating = 'KNOWN';
    fetchMock.mockResolvedValueOnce(Response.json(wrong));
    const user = userEvent.setup();
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Know it' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be verified');
    expect(screen.getByRole('button', { name: 'Retry saved response' })).toBeEnabled();
    expect(screen.queryByText('Known')).not.toBeInTheDocument();
  });

  it('keeps listening words hidden and withholds word-recall pronunciation before feedback', () => {
    const first = render(
      <VocabularyStudyRunner start={session('LISTENING_RECALL')} onDone={vi.fn()} />
    );
    expect(screen.queryByText('Bahnhof')).not.toBeInTheDocument();
    expect(screen.queryByText('station')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hear pronunciation' })).toBeInTheDocument();
    first.unmount();
    render(<VocabularyStudyRunner start={session('WORD_RECALL')} onDone={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'station' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hear pronunciation' })).not.toBeInTheDocument();
  });

  it.each([200, 422])(
    'protects another tab’s next rating when a delayed response returns %i',
    async (status) => {
      const first = session('FLASHCARDS');
      const confirmed = feedback(first, 'STUDIED');
      confirmed.cards[0]!.feedback!.selfRating = 'KNOWN';
      const second = { id: crypto.randomUUID(), prompt: 'Tisch', feedback: null };
      first.cards.push(second);
      confirmed.cards.push(second);
      const newer = JSON.stringify({
        action: 'RATE',
        expectedRevision: confirmed.progressRevision,
        itemId: second.id,
        rating: 'UNKNOWN',
      });
      const key = `vocabulary-rating:${first.profileId}:${first.courseId}:${first.sessionId}`;
      fetchMock.mockImplementationOnce(async () => {
        localStorage.setItem(key, newer);
        return Response.json(status === 200 ? confirmed : { error: 'Invalid choice.' }, { status });
      });
      const user = userEvent.setup();
      const tab = render(<VocabularyStudyRunner start={first} onDone={vi.fn()} />);
      await user.click(screen.getByRole('button', { name: 'Know it' }));
      if (status === 200) await screen.findByRole('heading', { name: 'Tisch' });
      else expect(await screen.findByRole('alert')).toHaveTextContent('Invalid choice.');
      expect(localStorage.getItem(key)).toBe(newer);
      tab.unmount();
      render(<VocabularyStudyRunner start={confirmed} onDone={vi.fn()} />);
      expect(await screen.findByRole('button', { name: 'Retry saved response' })).toBeEnabled();
      expect(screen.getByRole('heading', { name: 'Tisch' })).toBeVisible();
    }
  );

  it('can recover a newer saved swipe after a lost response in another tab', async () => {
    const first = session('FLASHCARDS');
    first.focus = 'SWIPE';
    const confirmed = feedback(first, 'STUDIED');
    confirmed.cards[0]!.feedback!.selfRating = 'UNKNOWN';
    const second = { id: crypto.randomUUID(), prompt: 'Tisch', feedback: null };
    first.cards.push(second);
    confirmed.cards.push(second);
    const key = `vocabulary-rating:${first.profileId}:${first.courseId}:${first.sessionId}`;
    const newer = JSON.stringify({
      action: 'RATE',
      expectedRevision: confirmed.progressRevision,
      itemId: second.id,
      rating: 'KNOWN',
    });
    fetchMock.mockRejectedValueOnce(new Error('Connection lost'));
    fetchMock.mockResolvedValueOnce(Response.json(confirmed));
    const user = userEvent.setup();
    render(<VocabularyStudyRunner start={first} onDone={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Reveal meaning' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
    localStorage.setItem(key, newer);
    await user.click(screen.getByRole('button', { name: 'Retry saved response' }));
    await user.click(await screen.findByRole('button', { name: 'Check saved progress' }));
    expect(await screen.findByRole('heading', { name: 'Tisch' })).toBeVisible();
    expect(screen.getByRole('switch', { name: 'Pause swiping after this set' })).toBeChecked();
    expect(localStorage.getItem(key)).toBe(newer);
    const rated = feedback(confirmed, 'STUDIED');
    rated.cards[1]!.feedback!.selfRating = 'KNOWN';
    fetchMock.mockResolvedValueOnce(Response.json(rated));
    await user.click(screen.getByRole('button', { name: 'Retry saved response' }));
    expect(await screen.findByText('Known')).toBeVisible();
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual(JSON.parse(newer));
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('lets the learner exit if another tab deleted the session', async () => {
    const done = vi.fn();
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: 'Practice not found.' }, { status: 404 })
    );
    const user = userEvent.setup();
    render(<VocabularyStudyRunner start={session('FLASHCARDS')} onDone={done} />);
    await user.click(screen.getByRole('button', { name: 'Know it' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Practice not found.');
    expect(screen.getByRole('heading', { level: 1, name: 'Practice not found.' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Back to vocabulary' }));
    expect(done).toHaveBeenCalled();
  });

  it('explains a full browser store before submitting a rating', async () => {
    const user = userEvent.setup();
    render(<VocabularyStudyRunner start={session('FLASHCARDS')} onDone={vi.fn()} />);
    const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    try {
      await user.click(screen.getByRole('button', { name: 'Know it' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Free up space or allow storage');
      expect(screen.getByRole('button', { name: 'Back to vocabulary' })).toBeEnabled();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      storage.mockRestore();
    }
  });

  it('resolves a conflicting reveal from the server without resubmitting it', async () => {
    const start = session();
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'Study changed.' }, { status: 409 }));
    fetchMock.mockResolvedValueOnce(Response.json(feedback(start)));
    const user = userEvent.setup();
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'I can’t recall it' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Study changed.');
    expect(screen.queryByRole('button', { name: 'Retry saved response' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Check saved progress' }));
    expect(await screen.findByText('Recalled')).toBeVisible();
    expect(screen.getByText('station')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps an unreadable rating until the learner verifies the same session on the server', async () => {
    const start = session('FLASHCARDS');
    const key = `vocabulary-rating:${start.profileId}:${start.courseId}:${start.sessionId}`;
    localStorage.setItem(key, '{');
    fetchMock.mockResolvedValueOnce(Response.json(session('FLASHCARDS')));
    fetchMock.mockResolvedValueOnce(Response.json(start));
    const user = userEvent.setup();
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not read a saved rating');
    expect(screen.getByRole('button', { name: 'Know it' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Back to vocabulary' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Use server progress' }));
    expect(await screen.findByText(/could not be verified/)).toBeVisible();
    expect(localStorage.getItem(key)).toBe('{');
    await user.click(screen.getByRole('button', { name: 'Use server progress' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Know it' })).toBeEnabled());
    expect(localStorage.getItem(key)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('recovers on the first verified reload when another tab corrupts storage during a swipe', async () => {
    const start = session('FLASHCARDS');
    const key = `vocabulary-rating:${start.profileId}:${start.courseId}:${start.sessionId}`;
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(Response.json(start));
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Know it' })).toBeEnabled());
    localStorage.setItem(key, '{');
    await user.click(screen.getByRole('button', { name: 'Know it' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(localStorage.getItem(key)).toBe('{');
    await user.click(screen.getByRole('button', { name: 'Use server progress' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Know it' })).toBeEnabled());
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('retries a miss after a different word and offers a private spelling round without changing progress', async () => {
    const start = feedback(session('FLASHCARDS'), 'STUDIED');
    start.focus = 'SWIPE';
    const first = start.cards[0]!;
    first.feedback!.selfRating = 'UNKNOWN';
    start.cards.push(
      {
        id: crypto.randomUUID(),
        prompt: 'Tisch',
        feedback: { ...first.feedback!, lemma: 'Tisch', meaning: 'table', acceptedMeanings: [] },
      },
      { id: crypto.randomUUID(), prompt: 'Sonne', feedback: null }
    );
    const user = userEvent.setup();
    render(<VocabularyStudyRunner start={start} onDone={vi.fn()} />);
    const byName = (name: string) => screen.getByRole('button', { name });
    await user.click(await screen.findByRole('button', { name: 'Recall 2 words' }));
    expect(screen.getByRole('heading', { name: 'Bahnhof' })).toHaveFocus();
    expect(screen.queryByText('station')).toBeNull();
    await user.type(screen.getByRole('textbox', { name: 'Its meaning' }), 'train{Enter}');
    expect(screen.getByText('Keep practicing')).toBeVisible();
    expect(screen.getByText('station')).toBeVisible();
    await user.click(byName('Next word'));
    expect(screen.getByRole('heading', { name: 'Tisch' })).toHaveFocus();
    await user.type(screen.getByRole('textbox'), 'TABLE{Enter}');
    expect(screen.getByText('Recalled')).toBeVisible();
    await user.click(byName('Next word'));
    expect(screen.getByRole('heading', { name: 'Bahnhof' })).toHaveFocus();
    expect(screen.getByRole('textbox')).toHaveValue('');
    await user.click(byName('Show answer'));
    expect(screen.queryByRole('button', { name: 'Next word' })).toBeNull();
    await user.click(byName('Try spelling'));
    expect(screen.getByRole('heading', { name: 'station' })).toHaveFocus();
    expect(screen.queryByText('Bahnhof')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Study aids' })).toBeNull();
    await user.type(screen.getByRole('textbox', { name: 'The word' }), 'bahnhof{Enter}');
    expect(screen.getByText('Keep practicing')).toBeVisible();
    expect(screen.getByText('Bahnhof')).toBeVisible();
    await user.click(byName('Next word'));
    await user.type(screen.getByRole('textbox'), 'Tisch{Enter}');
    await user.click(byName('Next word'));
    await user.type(screen.getByRole('textbox'), 'Bahnhof{Enter}');
    expect(screen.getByText('Recalled')).toBeVisible();
    await user.click(byName('Back to swiping'));
    expect(screen.getByRole('heading', { name: 'Sonne' })).toBeVisible();
    expect(screen.getByRole('progressbar')).toHaveValue(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('warns before leaving a draft that could not sync and keeps the pending edits for recovery', async () => {
    const start = session();
    const done = vi.fn();
    const user = userEvent.setup();
    fetchMock.mockImplementation(async () => Response.json({ error: 'Offline' }, { status: 503 }));
    const app = render(<VocabularyStudyRunner start={start} onDone={done} />);
    await user.type(screen.getByRole('textbox'), 'train');
    expect(screen.queryByText('Leave without syncing')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save and leave' }));
    expect(await screen.findByText(/Copy your answer before leaving/)).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Offline');
    expect(screen.getByRole('button', { name: 'Check saved progress' })).toBeEnabled();
    expect(done).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveValue('train');
    await user.click(screen.getByRole('button', { name: 'Leave without syncing' }));
    expect(done).toHaveBeenCalledWith('unconfirmed');
    app.unmount();
    render(<VocabularyStudyRunner start={start} onDone={done} />);
    expect(screen.getByRole('textbox')).toHaveValue('train');
  });

  it('retains a resumed draft and flushes the latest edit before leaving', async () => {
    const start = session();
    start.writingDrafts[start.cards[0]!.id] = 'train';
    const done = vi.fn();
    let saved: unknown;
    fetchMock.mockImplementation(async (_url, options) => {
      saved = JSON.parse(String(options?.body));
      return Response.json({ progressRevision: 1 });
    });
    const user = userEvent.setup();
    render(<VocabularyStudyRunner start={start} onDone={done} />);
    expect(screen.getByRole('textbox')).toHaveValue('train');
    await user.type(screen.getByRole('textbox'), ' station');
    await user.click(screen.getByRole('button', { name: 'Save and leave' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(saved).toEqual({
      writingDrafts: { [start.cards[0]!.id]: 'train station' },
      expectedRevision: 0,
    });
  });
});
