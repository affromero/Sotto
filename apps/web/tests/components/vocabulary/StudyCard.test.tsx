import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { VocabularyStudySession } from '@sotto/shared';
import { StudyCard } from '@/components/learn/vocabulary/study/StudyCard';

function study(mode: VocabularyStudySession['mode'] = 'FLASHCARDS') {
  const session: VocabularyStudySession = {
    status: 'ready_vocabulary',
    kind: 'VOCAB',
    sessionId: crypto.randomUUID(),
    courseId: 'course',
    profileId: 'learner',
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
          mode === 'WORD_RECALL' ? 'station' : mode === 'LISTENING_RECALL' ? 'Listen' : 'Bahnhof',
        feedback: null,
      },
    ],
  };
  return {
    session,
    index: 0,
    busy: false,
    canSwipe: mode === 'FLASHCARDS',
    pending: null,
    saveError: '',
    draft: '',
    onDraftChange: vi.fn(),
    onAct: vi.fn(),
  };
}

const correction = {
  outcome: 'ANSWERED' as const,
  lemma: 'Bahnhof',
  meaning: 'station',
  acceptedMeanings: ['railway station'],
  answer: 'railway',
  correct: false,
  reviewedAt: new Date().toISOString(),
};

describe('StudyCard', () => {
  it('compares the saved attempt with the correct meaning and accepted alternatives', () => {
    const props = study('LISTENING_RECALL');
    props.session.cards[0]!.feedback = correction;
    render(<StudyCard {...props} draft="a later edit" />);
    expect(screen.getByText('Keep practicing')).toHaveFocus();
    expect(screen.getByText('Keep practicing')).toHaveAccessibleDescription(
      'Bahnhof Meaning station'
    );
    expect(screen.queryByRole('button', { name: 'Check answer' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Rate this word' })).toBeNull();
    expect(screen.getByText('railway')).toHaveAttribute('lang', 'en');
    expect(screen.getByText('station')).toHaveAttribute('lang', 'en');
    expect(screen.getByText('railway station')).toBeVisible();
    expect(screen.getByText('Bahnhof')).toHaveAttribute('lang', 'de');
    expect(screen.queryByText('a later edit')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('compares the exact spelling without offering native meanings as target answers', () => {
    const props = study('WORD_RECALL');
    props.session.cards[0]!.feedback = { ...correction, answer: 'bahnhof' };
    render(<StudyCard {...props} />);
    expect(screen.getByText('Keep practicing')).toHaveAccessibleDescription('Correct word Bahnhof');
    expect(screen.getByText('bahnhof')).toHaveAttribute('lang', 'de');
    expect(screen.getByText('Bahnhof')).toHaveAttribute('lang', 'de');
    expect(screen.getByRole('heading', { name: 'station' })).toHaveAttribute('lang', 'en');
    expect(screen.queryByText('railway station')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hear pronunciation' })).toBeEnabled();
  });

  it('does not present a reveal as a typed answer', () => {
    const props = study('MEANING_RECALL');
    props.session.cards[0]!.feedback = { ...correction, outcome: 'REVEALED', answer: '' };
    render(<StudyCard {...props} />);
    expect(screen.getByText('station')).toBeVisible();
    expect(screen.getByText(/does not count as a successful recall/)).toBeVisible();
    expect(screen.queryByText('What does this mean?')).not.toBeInTheDocument();
    expect(screen.queryByText('Your answer')).not.toBeInTheDocument();
  });

  it('explains why a late answer did not change the next review date', () => {
    const props = study('MEANING_RECALL');
    props.session.focus = 'DUE';
    props.session.cards[0]!.feedback = {
      ...correction,
      outcome: 'REVEALED',
      answer: '',
      scheduleUnchanged: true,
    };
    render(<StudyCard {...props} />);
    expect(
      screen.getByText('Another review already set the next date for this word.')
    ).toBeVisible();
    expect(screen.queryByText(/schedules more practice/)).not.toBeInTheDocument();
  });

  it('shows when rating a reviewed flashcard left the date unchanged', () => {
    const props = study();
    props.session.cards[0]!.feedback = {
      ...correction,
      outcome: 'STUDIED',
      correct: null,
      answer: '',
      selfRating: 'KNOWN',
      scheduleUnchanged: true,
    };
    const { rerender } = render(<StudyCard {...props} />);
    expect(screen.getByText('Known')).toBeVisible();
    expect(screen.getByText('Your review date stayed the same.')).toBeVisible();
    rerender(
      <StudyCard {...props} session={{ ...props.session, focus: 'SWIPE', practiceOnly: true }} />
    );
    expect(screen.queryByText('Your review date stayed the same.')).not.toBeInTheDocument();
    expect(screen.queryByText('Recalled')).not.toBeInTheDocument();
  });

  it('explains how a reveal counts when practicing familiar words', () => {
    const props = study();
    render(
      <StudyCard {...props} session={{ ...props.session, focus: 'SWIPE', practiceOnly: true }} />
    );
    expect(screen.getByRole('button', { name: 'Reveal meaning' })).toHaveAccessibleDescription(
      /still learning.*this round/
    );
  });

  it('enables ratings with arrows only when the prompt has keyboard focus', async () => {
    const props = study();
    const user = userEvent.setup();
    render(<StudyCard {...props} />);
    expect(screen.getByRole('group', { name: 'Bahnhof' })).toHaveFocus();
    expect(screen.getByRole('group', { name: 'Bahnhof' })).toHaveAccessibleDescription(
      /Press Left.*Right.*Revealing the meaning counts as still learning/
    );
    await user.tab();
    expect(screen.getByRole('button', { name: 'Hear pronunciation' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(props.onAct).not.toHaveBeenCalled();
    await user.tab({ shift: true });
    expect(screen.getByRole('group', { name: 'Bahnhof' })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(props.onAct).toHaveBeenCalledWith('RATE', 'UNKNOWN');
    await user.keyboard('{ArrowRight}');
    expect(props.onAct).toHaveBeenCalledWith('RATE', 'KNOWN');
  });

  it('focuses each new swipe batch after saved ratings are checked', () => {
    const props = study();
    props.session.focus = 'SWIPE';
    const { rerender } = render(<StudyCard {...props} canSwipe={false} />);
    expect(screen.getByRole('group', { name: 'Bahnhof' })).not.toHaveFocus();
    rerender(<StudyCard {...props} />);
    expect(screen.getByRole('group', { name: 'Bahnhof' })).toHaveFocus();
    const next = study();
    next.session.cards[0]!.prompt = 'Gleis';
    next.session.focus = 'SWIPE';
    screen.getByRole('button', { name: 'Know it' }).focus();
    rerender(<StudyCard {...next} />);
    expect(screen.getByRole('group', { name: 'Gleis' })).toHaveFocus();
  });

  it('keeps native button activation separate from keyboard and gesture shortcuts', async () => {
    const user = userEvent.setup();
    const props = study();
    const ratings: string[] = [];
    render(
      <StudyCard {...props} onAct={(action, rating) => ratings.push(`${action} ${rating}`)} />
    );
    const known = screen.getByRole('button', { name: 'Know it' });
    const learning = screen.getByRole('button', { name: 'Reveal meaning' });
    expect(learning).toHaveAccessibleDescription('Revealing the meaning counts as still learning.');
    known.focus();
    await user.keyboard('{ArrowLeft}{Enter}');
    learning.focus();
    await user.keyboard('{ArrowRight} ');
    fireEvent.pointerDown(known, { pointerId: 1, button: 0, clientX: 25 });
    fireEvent.pointerUp(known, { pointerId: 1, button: 0, clientX: 165 });
    expect(ratings).toEqual(['RATE KNOWN', 'RATE UNKNOWN']);
  });

  it('cancels a swipe if a second touch joins, scrolling starts, or the drag returns', () => {
    const props = study();
    render(<StudyCard {...props} />);
    const prompt = screen.getByRole('heading', { name: 'Bahnhof' });
    const start = {
      pointerId: 1,
      pointerType: 'touch',
      button: 0,
      isPrimary: true,
      clientX: 170,
      clientY: 100,
    };
    fireEvent.pointerDown(prompt, start);
    fireEvent.pointerDown(document.body, { ...start, pointerId: 2, isPrimary: false });
    fireEvent.pointerUp(prompt, { ...start, clientX: 20 });
    fireEvent.pointerDown(prompt, start);
    fireEvent.pointerMove(prompt, { ...start, clientY: 180 });
    fireEvent.pointerUp(prompt, { ...start, clientX: 20 });
    fireEvent.pointerDown(prompt, start);
    fireEvent.pointerMove(prompt, { ...start, clientX: 20 });
    fireEvent.pointerUp(prompt, { ...start, clientX: 149 });
    expect(props.onAct).not.toHaveBeenCalled();
    fireEvent.pointerDown(prompt, start);
    fireEvent.pointerUp(prompt, { ...start, clientX: 20 });
    expect(props.onAct).toHaveBeenCalledWith('RATE', 'UNKNOWN');
  });

  it('rates only on release at the threshold, including after a change of direction', () => {
    const props = study();
    render(<StudyCard {...props} />);
    const heading = screen.getByRole('heading', { name: 'Bahnhof' });
    const point = { isPrimary: true, pointerId: 5, clientX: 120, clientY: 80, button: 0 };
    fireEvent.pointerDown(heading, point);
    fireEvent.pointerMove(heading, { ...point, clientX: 200 });
    fireEvent.pointerMove(heading, point);
    fireEvent.pointerUp(heading, { ...point, clientX: 199 });
    fireEvent.pointerDown(heading, point);
    fireEvent.pointerMove(heading, { ...point, clientX: 215 });
    fireEvent.pointerMove(heading, { ...point, clientX: 40 });
    expect(props.onAct).not.toHaveBeenCalled();
    fireEvent.pointerUp(heading, { ...point, clientX: 40 });
    expect(props.onAct).toHaveBeenCalledWith('RATE', 'UNKNOWN');
  });

  it('allows a learner to select an example sentence without rating the word', async () => {
    const props = study();
    const user = userEvent.setup();
    vi.stubGlobal('fetch', async () =>
      Response.json({
        status: 'READY',
        request: { operationId: crypto.randomUUID(), retryOf: null, sourceHash: 'a'.repeat(64) },
        canRetry: false,
        examples: [
          { sentence: 'Am Bahnhof.', translation: null },
          { sentence: 'Wo ist der Bahnhof?', translation: null },
        ],
      })
    );
    try {
      render(<StudyCard {...props} />);
      await user.click(screen.getByRole('button', { name: 'See two examples' }));
      const sentence = await screen.findByText('Wo ist der Bahnhof?');
      fireEvent.pointerDown(sentence, { pointerId: 1, button: 0, clientX: 25 });
      fireEvent.pointerUp(sentence, { pointerId: 1, button: 0, clientX: 165 });
      expect(props.onAct).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Know it' })).toBeEnabled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('cancels an in-flight gesture when a rating is awaiting confirmation', () => {
    const props = study();
    const { rerender } = render(<StudyCard {...props} />);
    const prompt = screen.getByRole('heading', { name: 'Bahnhof' });
    const start = {
      pointerId: 1,
      pointerType: 'touch',
      button: 0,
      isPrimary: true,
      clientX: 170,
      clientY: 100,
    };
    fireEvent.pointerDown(prompt, start);
    rerender(
      <StudyCard
        {...props}
        pending={{
          action: 'RATE',
          itemId: props.session.cards[0]!.id,
          expectedRevision: 0,
          rating: 'KNOWN',
        }}
      />
    );
    fireEvent.pointerUp(prompt, { ...start, clientX: 20 });
    expect(screen.getByRole('button', { name: 'Know it' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reveal meaning' })).toBeDisabled();
    expect(props.onAct).not.toHaveBeenCalled();
  });
});
