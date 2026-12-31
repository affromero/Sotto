import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { VocabularyStudySession } from '@sotto/shared';
import { VocabularyRefill } from '@/components/learn/vocabulary/VocabularyRefill';

const fetchMock = vi.fn<typeof fetch>();
const id = '00000000-0000-4000-8000-000000000001';
const ready = { status: 'READY', canRetry: false, added: 1, nextSessionId: id, wordIds: ['word'] };
const request = {
  operationId: id,
  generation: 1,
  triggerSessionId: null,
  sourceHash: 'a'.repeat(64),
};
const current = crypto.randomUUID();
const currentRequest = { ...request, triggerSessionId: current };
const nextSwipeId = crypto.randomUUID();
const prepared = { ...ready, nextSwipeId };
const available = { status: 'NOT_NEEDED', canRetry: false, nextSwipeId };
const endpoint = '/api/v1/courses/course/vocabulary';
const start = { requestId: nextSwipeId, mode: 'FLASHCARDS', focus: 'SWIPE' };
const session: VocabularyStudySession = {
  status: 'ready_vocabulary',
  kind: 'VOCAB',
  sessionId: nextSwipeId,
  courseId: 'course',
  profileId: 'learner',
  mode: 'FLASHCARDS',
  focus: 'SWIPE',
  selfRatingSupported: true,
  nativeLang: 'en',
  targetLang: 'de',
  progressRevision: 0,
  writingDrafts: {},
  receipt: null,
  cards: [{ id: crypto.randomUUID(), prompt: 'Haus', feedback: null }],
};

function SwipePractice({ paused = false, autoPrepare = true, cycleSaved = false }) {
  const [next, setNext] = useState<VocabularyStudySession>();
  if (next) return <h2>{next.cards[0]!.prompt}</h2>;
  return (
    <VocabularyRefill
      courseId="course"
      profileId="learner"
      sessionId={current}
      swipe
      autoContinue={!paused}
      autoPrepare={autoPrepare}
      cycleSaved={cycleSaved}
      onContinue={setNext}
    />
  );
}

function submissions() {
  return fetchMock.mock.calls
    .filter(([, options]) => options?.method === 'POST')
    .map(([url, options]) => ({ url, body: JSON.parse(String(options?.body)) as unknown }));
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('new vocabulary', () => {
  it('prepares the first words only when the learner asks', async () => {
    const user = userEvent.setup();
    const first = { status: 'AVAILABLE', canRetry: false, request };
    fetchMock
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json(ready));
    render(<VocabularyRefill courseId="course" profileId="learner" onContinue={vi.fn()} />);
    const prepare = await screen.findByRole('button', { name: 'Prepare new words' });
    expect(prepare).toHaveAccessibleDescription(/first set.*recent words.*Provider fees may apply/);
    expect(submissions()).toEqual([]);
    await user.click(prepare);
    expect(await screen.findByRole('button', { name: 'Continue with new words' })).toBeEnabled();
    expect(submissions()).toEqual([{ url: `${endpoint}/refill`, body: request }]);
  });

  it('shows server guidance when refill admission conflicts with saved words', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ status: 'AVAILABLE', canRetry: false, request })
    );
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: 'The saved words changed. Open the dictionary.' }, { status: 409 })
    );
    render(
      <VocabularyRefill courseId="course" profileId="learner" autoPrepare onContinue={vi.fn()} />
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The saved words changed. Open the dictionary.'
    );
  });

  it.each(['leave', 'switch session'])('discards a pending continuation on %s', async (action) => {
    let resolve: (response: Response) => void = () => {};
    fetchMock.mockResolvedValueOnce(Response.json(ready));
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        })
    );
    const onContinue = vi.fn();
    const user = userEvent.setup();
    const view = render(
      <VocabularyRefill courseId="course" profileId="learner" onContinue={onContinue} />
    );
    await user.click(await screen.findByRole('button', { name: 'Continue with new words' }));
    if (action === 'leave') view.unmount();
    else {
      fetchMock.mockResolvedValueOnce(Response.json({ status: 'NOT_NEEDED', canRetry: false }));
      view.rerender(
        <VocabularyRefill
          courseId="course"
          profileId="learner"
          sessionId="new-session"
          onContinue={onContinue}
        />
      );
      expect(screen.queryByRole('button', { name: 'Continue with new words' })).toBeNull();
    }
    await act(async () => {
      resolve(Response.json({ ...session, sessionId: id, focus: undefined }));
    });
    expect((fetchMock.mock.calls[1]![1]?.signal as AbortSignal).aborted).toBe(true);
    expect(onContinue).not.toHaveBeenCalled();
  });
});

describe('continuing a swipe session', () => {
  it('refuses to pay for another session’s refill', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ status: 'AVAILABLE', canRetry: false, request })
    );
    render(<SwipePractice />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be verified');
    expect(submissions()).toEqual([]);
  });

  it('does not buy a generation if a pending request drains before the next poll', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(Response.json({ status: 'PENDING', canRetry: false }))
      .mockResolvedValueOnce(
        Response.json({ status: 'AVAILABLE', canRetry: false, request: currentRequest })
      );
    render(<SwipePractice />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('status')).toHaveTextContent('Preparing');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole('button', { name: 'Prepare new words' })).toBeEnabled();
    expect(submissions()).toEqual([]);
  });

  it('only checks status after losing a preparation response', async () => {
    const user = userEvent.setup();
    const first = { status: 'AVAILABLE', canRetry: false, request: currentRequest };
    fetchMock
      .mockResolvedValueOnce(Response.json(first))
      .mockRejectedValueOnce(new Error('Connection lost'))
      .mockResolvedValueOnce(Response.json(first));
    render(<SwipePractice />);
    await user.click(await screen.findByRole('button', { name: 'Check new words' }));
    expect(await screen.findByRole('button', { name: 'Prepare new words' })).toBeEnabled();
    expect(submissions()).toEqual([{ url: `${endpoint}/refill`, body: currentRequest }]);
  });

  it('does not start generation after the learner pauses during the first check', async () => {
    const checking = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(checking.promise);
    const view = render(<SwipePractice />);
    expect(screen.getByRole('status')).toHaveTextContent('Checking');
    view.rerender(<SwipePractice paused />);
    await act(async () =>
      checking.resolve(
        Response.json({
          status: 'AVAILABLE',
          canRetry: false,
          request: currentRequest,
        })
      )
    );
    expect(await screen.findByRole('button', { name: 'Prepare new words' })).toBeEnabled();
    expect(submissions()).toEqual([]);
  });

  it('preserves a lost opening and its exact target when a status poll finishes later', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(Response.json({ status: 'PENDING', nextSwipeId, canRetry: false }))
      .mockRejectedValueOnce(new Error('Opening failed'))
      .mockResolvedValueOnce(Response.json({ ...prepared, nextSwipeId: crypto.randomUUID() }))
      .mockResolvedValueOnce(Response.json(session));
    render(<SwipePractice autoPrepare={false} cycleSaved />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Opening failed');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    vi.useRealTimers();
    const user = userEvent.setup();
    expect(screen.getByRole('alert')).toHaveTextContent('Opening failed');
    await user.click(screen.getByRole('button', { name: 'Retry opening words' }));
    expect(screen.getByRole('heading', { name: 'Haus' })).toBeVisible();
    const opening = { url: `${endpoint}/study`, body: start };
    expect(submissions()).toEqual([opening, opening]);
  });

  it.each(['PENDING', 'FAILED'])(
    'offers saved words when new words are %s without retrying generation',
    async (status) => {
      const user = userEvent.setup();
      fetchMock.mockResolvedValueOnce(Response.json({ status, nextSwipeId, canRetry: false }));
      fetchMock.mockResolvedValueOnce(Response.json({ ...session, practiceOnly: true }));
      render(<SwipePractice />);
      const saved = await screen.findByRole('button', { name: 'Swipe saved words' });
      expect(submissions()).toEqual([]);
      await user.click(saved);
      expect(await screen.findByRole('heading', { name: 'Haus' })).toBeVisible();
      expect(submissions()).toEqual([{ url: `${endpoint}/study`, body: start }]);
    }
  );

  it('retains the saved deck when generation cannot be authorized', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(
      Response.json({ status: 'AVAILABLE', nextSwipeId, canRetry: false, request: currentRequest })
    );
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: 'Set up your model first.' }, { status: 422 })
    );
    fetchMock.mockResolvedValueOnce(Response.json({ ...session, practiceOnly: true }));
    render(<SwipePractice />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Set up your model first.');
    await user.click(screen.getByRole('button', { name: 'Swipe saved words' }));
    expect(await screen.findByRole('heading', { name: 'Haus' })).toBeVisible();
    expect(submissions()).toEqual([
      { url: `${endpoint}/refill`, body: currentRequest },
      { url: `${endpoint}/study`, body: start },
    ]);
  });

  it('keeps turning through saved sets without spending on another refill', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ status: 'AVAILABLE', nextSwipeId, canRetry: false, request })
    );
    fetchMock.mockResolvedValueOnce(Response.json({ ...session, practiceOnly: true }));
    render(<SwipePractice autoPrepare={false} cycleSaved />);
    expect(await screen.findByRole('heading', { name: 'Haus' })).toBeVisible();
    expect(submissions()).toEqual([{ url: `${endpoint}/study`, body: start }]);
  });

  it.each([available, prepared])(
    'opens the verified next set automatically for $status',
    async (result) => {
      fetchMock
        .mockResolvedValueOnce(Response.json(result))
        .mockResolvedValueOnce(Response.json(session));
      render(<SwipePractice />);

      expect(await screen.findByRole('heading', { name: 'Haus' })).toBeVisible();
      expect(fetchMock).toHaveBeenCalledWith(
        `${endpoint}/refill?sessionId=${current}`,
        expect.objectContaining({
          method: 'GET',
          headers: { 'x-sotto-expected-profile-id': 'learner' },
        })
      );
      expect(submissions()).toEqual([{ url: `${endpoint}/study`, body: start }]);
    }
  );

  it.each([undefined, current])(
    'returns to the dictionary without generating when the next ID is %s',
    async (nextSwipeId) => {
      fetchMock.mockResolvedValueOnce(Response.json({ ...available, nextSwipeId }));
      render(<SwipePractice />);

      expect(
        await screen.findByText('Return to your dictionary to start another set.')
      ).toBeVisible();
      expect(screen.queryByRole('button')).toBeNull();
      expect(submissions()).toEqual([]);
    }
  );

  it.each([undefined, current, id])(
    'rejects a missing or reused swipe successor %s',
    async (nextSwipeId) => {
      fetchMock.mockResolvedValueOnce(Response.json({ ...ready, nextSwipeId }));
      render(<SwipePractice />);

      expect(await screen.findByRole('alert')).toHaveTextContent('Update your Sotto server');
      expect(submissions()).toEqual([]);
    }
  );

  it('can recheck a stale handoff after another tab finishes the successor', async () => {
    const user = userEvent.setup();
    fetchMock
      .mockResolvedValueOnce(Response.json(prepared))
      .mockResolvedValueOnce(
        Response.json({ error: 'Already finished elsewhere.' }, { status: 409 })
      )
      .mockResolvedValueOnce(Response.json({ status: 'NOT_NEEDED', canRetry: false }));
    render(<SwipePractice />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Already finished elsewhere.');
    await user.click(screen.getByRole('button', { name: 'Check new words' }));
    expect(
      await screen.findByText('Return to your dictionary to start another set.')
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry opening words' })).toBeNull();
    expect(submissions()).toEqual([{ url: `${endpoint}/study`, body: start }]);
  });

  it('keeps extra practice open if the learner pauses while the next set is opening', async () => {
    const user = userEvent.setup();
    const opening = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    fetchMock
      .mockResolvedValueOnce(Response.json(available))
      .mockImplementationOnce(() => {
        started.resolve();
        return opening.promise;
      })
      .mockResolvedValueOnce(Response.json(session));
    const view = render(<SwipePractice />);
    expect(await screen.findByText('Opening your next words…')).toBeVisible();
    await act(async () => started.promise);
    view.rerender(<SwipePractice paused />);
    await act(async () => opening.resolve(Response.json(session)));

    const resume = await screen.findByRole('button', { name: 'Continue with new words' });
    expect(screen.queryByRole('heading')).toBeNull();
    await user.click(resume);
    expect(await screen.findByRole('heading', { name: 'Haus' })).toBeVisible();
  });

  it('lets the learner stay on the last cards even while a manually opened set is in flight', async () => {
    const user = userEvent.setup();
    const opening = Promise.withResolvers<Response>();
    fetchMock.mockResolvedValueOnce(Response.json(available)).mockReturnValueOnce(opening.promise);
    const onContinue = vi.fn();
    const view = render(
      <VocabularyRefill
        courseId="course"
        profileId="learner"
        sessionId={current}
        swipe
        onReplay={() => showReview(true)}
        onContinue={onContinue}
      />
    );
    function showReview(reviewing: boolean) {
      view.rerender(
        <VocabularyRefill
          courseId="course"
          profileId="learner"
          sessionId={current}
          swipe
          reviewing={reviewing}
          onReplay={() => showReview(true)}
          onContinue={onContinue}
        />
      );
    }
    await user.click(await screen.findByRole('button', { name: 'Continue with new words' }));
    await user.click(await screen.findByRole('button', { name: 'Keep swiping these words' }));
    expect(screen.queryByRole('status')).toBeNull();
    await act(async () => opening.resolve(Response.json(session)));
    showReview(false);
    expect(await screen.findByRole('button', { name: 'Continue with new words' })).toBeEnabled();
    expect(onContinue).not.toHaveBeenCalled();
  });

  it('retries a lost start with the same swipe identity only after confirmation', async () => {
    const user = userEvent.setup();
    fetchMock
      .mockResolvedValueOnce(Response.json(prepared))
      .mockRejectedValueOnce(new Error('Connection lost'))
      .mockResolvedValueOnce(Response.json(session));
    render(<SwipePractice />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
    const attempt = { url: `${endpoint}/study`, body: start };
    expect(submissions()).toEqual([attempt]);
    await user.click(screen.getByRole('button', { name: 'Retry opening words' }));
    expect(await screen.findByRole('heading', { name: 'Haus' })).toBeVisible();
    expect(submissions()).toEqual([attempt, attempt]);
  });

  it.each([
    { profileId: 'other' },
    { courseId: 'other' },
    { sessionId: current },
    { courseNotesOnly: true },
    { focus: undefined },
    { mode: 'WORD_RECALL', focus: 'DUE' },
  ])('keeps the previous set when the server opens a different practice %j', async (changes) => {
    fetchMock
      .mockResolvedValueOnce(Response.json(available))
      .mockResolvedValueOnce(Response.json({ ...session, ...changes }));
    render(<SwipePractice />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The new practice could not be verified'
    );
    expect(screen.getByRole('button', { name: 'Retry opening words' })).toBeEnabled();
  });

  it('rechecks a resumed set before manually preparing words and uses the latest request', async () => {
    const user = userEvent.setup();
    const saved = { ...request, triggerSessionId: current };
    const latest = { ...saved, operationId: crypto.randomUUID(), generation: 2 };
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ status: 'AVAILABLE', canRetry: false, request: saved, nextSwipeId })
      )
      .mockResolvedValueOnce(
        Response.json({ status: 'AVAILABLE', canRetry: false, request: latest })
      )
      .mockResolvedValueOnce(Response.json({ ...prepared, nextSessionId: latest.operationId }));
    render(<SwipePractice paused autoPrepare={false} />);

    const prepare = await screen.findByRole('button', { name: 'Prepare new words' });
    expect(prepare).toHaveAccessibleDescription(/recent words.*Provider fees may apply/);
    expect(screen.getByText(/You’ve seen all your new words/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Swipe saved words' })).toBeEnabled();
    expect(submissions()).toEqual([]);
    await user.click(prepare);
    expect(await screen.findByRole('button', { name: 'Continue with new words' })).toBeEnabled();
    expect(submissions()).toEqual([{ url: `${endpoint}/refill`, body: latest }]);
  });

  it('stops a requested retry if the server now reports an uncertain outcome', async () => {
    const user = userEvent.setup();
    const failure = {
      status: 'FAILED',
      canRetry: true,
      request: { ...request, triggerSessionId: current },
    };
    const error = 'The vocabulary refill needs server recovery before another request.';
    fetchMock
      .mockResolvedValueOnce(Response.json(failure))
      .mockResolvedValueOnce(Response.json({ status: 'FAILED', canRetry: false, error }));
    render(<SwipePractice />);

    const retry = await screen.findByRole('button', { name: 'Try again for new words' });
    expect(retry).toHaveAccessibleDescription(/recent words.*Provider fees may apply/);
    await user.click(retry);
    expect(await screen.findByText(error)).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
    expect(submissions()).toEqual([]);
  });

  it('polls a pending refill without resubmitting it and leaves new words ready while paused', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(Response.json({ status: 'PENDING', canRetry: false }))
      .mockResolvedValueOnce(Response.json(prepared));
    const view = render(<SwipePractice />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Preparing new words… They’ll open automatically.'
    );
    view.rerender(<SwipePractice paused />);
    expect(screen.getByRole('status')).not.toHaveTextContent('automatically');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole('button', { name: 'Continue with new words' })).toBeEnabled();
    expect(submissions()).toEqual([]);
  });
});
