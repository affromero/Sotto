'use client';

import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef } from 'react';
import { ArrowLeft, ArrowRight, Check, RotateCcw } from 'lucide-react';
import type { VocabularyStudyAction, VocabularyStudySession } from '@sotto/shared';
import { LocalPronunciation } from '../LocalPronunciation';
import { VocabularyExamples } from '../VocabularyExamples';
import { trackSwipe } from './trackSwipe';
import styles from './StudyCard.module.css';

type Rating = 'KNOWN' | 'UNKNOWN';

interface StudyCardProps {
  session: VocabularyStudySession;
  index: number;
  busy: boolean;
  canSwipe: boolean;
  pending: VocabularyStudyAction | null;
  saveError: string;
  draft: string;
  onDraftChange: (value: string) => void;
  onAct: (action: 'RATE' | 'REVEAL' | 'ANSWER', rating?: Rating) => void;
}

function Feedback({ session, index }: Pick<StudyCardProps, 'session' | 'index'>) {
  const feedback = session.cards[index]!.feedback!;
  const flashcard = session.mode === 'FLASHCARDS';
  const word = session.mode === 'WORD_RECALL';
  const positive = flashcard ? feedback.selfRating === 'KNOWN' : feedback.correct;
  const verdict = flashcard
    ? feedback.selfRating === 'KNOWN'
      ? 'Known'
      : feedback.selfRating === 'UNKNOWN'
        ? 'Still learning'
        : 'Study card'
    : positive
      ? 'Recalled'
      : 'Keep practicing';
  const answer = word ? feedback.lemma : feedback.meaning;
  const answerLanguage = word ? session.targetLang : session.nativeLang;
  const compare = feedback.outcome === 'ANSWERED' && feedback.answer !== answer;
  const alternatives =
    word || flashcard
      ? []
      : feedback.acceptedMeanings.filter(
          (meaning) => meaning !== answer && meaning !== feedback.answer
        );
  const verdictRef = useRef<HTMLParagraphElement>(null);
  const lemmaId = useId();
  const answerId = useId();
  useEffect(() => {
    verdictRef.current?.focus();
  }, []);

  return (
    <div className={styles.feedback} data-recalled={positive || undefined}>
      <p
        className={styles.verdict}
        ref={verdictRef}
        tabIndex={-1}
        aria-describedby={session.mode === 'LISTENING_RECALL' ? `${lemmaId} ${answerId}` : answerId}
      >
        {positive ? (
          <Check size={18} aria-hidden="true" />
        ) : (
          <RotateCcw size={17} aria-hidden="true" />
        )}
        {verdict}
      </p>
      {session.mode === 'LISTENING_RECALL' && (
        <h3 id={lemmaId} lang={session.targetLang} dir="auto">
          {feedback.lemma}
        </h3>
      )}
      <dl className={styles.comparison}>
        {compare && (
          <div>
            <dt>Your answer</dt>
            <dd lang={answerLanguage} dir="auto">
              {feedback.answer}
            </dd>
          </div>
        )}
        <div id={answerId}>
          <dt>{word ? 'Correct word' : 'Meaning'}</dt>
          <dd lang={answerLanguage} dir="auto">
            {answer}
          </dd>
        </div>
      </dl>
      {alternatives.length > 0 && (
        <p>
          Also accepted{' '}
          <span lang={session.nativeLang} dir="auto">
            {alternatives.join(' · ')}
          </span>
        </p>
      )}
      {feedback.outcome === 'REVEALED' && (
        <p>Revealing the answer does not count as a successful recall.</p>
      )}
      {feedback.scheduleUnchanged && !session.practiceOnly && (
        <p>
          {flashcard
            ? 'Your review date stayed the same.'
            : 'Another review already set the next date for this word.'}
        </p>
      )}
    </div>
  );
}

export function StudyCard({
  session,
  index,
  busy,
  canSwipe,
  pending,
  saveError,
  draft,
  onDraftChange,
  onAct,
}: StudyCardProps) {
  const card = session.cards[index]!;
  const flashcard = session.mode === 'FLASHCARDS';
  const word = session.mode === 'WORD_RECALL';
  const listening = session.mode === 'LISTENING_RECALL';
  const blocked = busy || pending !== null || !!saveError;
  const canRate =
    flashcard &&
    canSwipe &&
    !blocked &&
    !card.feedback &&
    !!session.profileId &&
    !!session.selfRatingSupported;
  const root = useRef<HTMLDivElement>(null);
  const prompt = useRef<HTMLDivElement>(null);
  const focused = useRef<string | null>(null);
  const headingId = useId();
  const consequenceId = useId();
  const keyboardId = useId();
  const rate = useEffectEvent((rating: Rating) => {
    if (canRate) onAct('RATE', rating);
  });
  // A gesture can begin as soon as the rating buttons paint as enabled.
  useLayoutEffect(() => {
    if (root.current && canRate) return trackSwipe(root.current, (rating) => rate(rating));
  }, [canRate, card.id]);
  useEffect(() => {
    if (card.feedback || focused.current === card.id || (flashcard && !canRate)) return;
    focused.current = card.id;
    prompt.current?.focus();
  }, [card.id, card.feedback, flashcard, canRate]);

  return (
    <div className={styles.stage}>
      <div
        ref={root}
        className={`${styles.root} ${canRate ? styles.draggable : ''}`}
        aria-busy={busy}
      >
        <div
          ref={prompt}
          className={styles.prompt}
          role="group"
          aria-labelledby={headingId}
          aria-describedby={canRate ? `${keyboardId} ${consequenceId}` : undefined}
          tabIndex={canRate ? 0 : -1}
          onKeyDown={(event) => {
            if (
              !canRate ||
              event.altKey ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.repeat
            )
              return;
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            onAct('RATE', event.key === 'ArrowRight' ? 'KNOWN' : 'UNKNOWN');
          }}
        >
          {!card.feedback && (
            <p className={styles.cue}>
              {word ? 'Meaning' : listening ? 'Listening' : 'What does this mean?'}
            </p>
          )}
          {canRate && (
            <>
              <span id={keyboardId} className={styles.keyboard}>
                Press Left to reveal the meaning or Right if you know it.
              </span>
              <p aria-hidden="true" className={styles.left}>
                <ArrowLeft size={18} />
                Release to reveal the meaning
              </p>
              <p aria-hidden="true" className={styles.right}>
                Release for “Know it”
                <ArrowRight size={18} />
              </p>
            </>
          )}
          <h2
            id={headingId}
            className={styles.word}
            data-long={card.prompt.length > 14 || undefined}
            lang={word ? session.nativeLang : listening ? undefined : session.targetLang}
            dir="auto"
          >
            {card.prompt}
          </h2>
        </div>
        {(!word || card.feedback) && (
          <div className={styles.aids} role="group" aria-label="Study aids" data-swipe-ignore>
            <LocalPronunciation
              key={card.id}
              profileId={session.profileId}
              endpoint={`/api/v1/practice/${session.sessionId}/vocabulary/${card.id}/audio`}
            />
            {flashcard && (
              <VocabularyExamples
                key={`examples-${card.id}`}
                sessionId={session.sessionId}
                cardId={card.id}
                profileId={session.profileId}
                revealed={!!card.feedback}
              />
            )}
          </div>
        )}
        {card.feedback && <Feedback session={session} index={index} />}
      </div>
      {!card.feedback &&
        (flashcard ? (
          <div className={styles.ratings} role="group" aria-label="Rate this word">
            <p id={consequenceId}>
              {session.practiceOnly
                ? 'Reveal means “still learning” for this round.'
                : 'Revealing the meaning counts as still learning.'}
            </p>
            <div className={styles.choices}>
              <button
                className={styles.learning}
                aria-describedby={consequenceId}
                disabled={!canRate}
                onClick={() => onAct('RATE', 'UNKNOWN')}
              >
                <ArrowLeft size={18} aria-hidden="true" /> Reveal meaning
              </button>
              <button
                className={styles.primary}
                disabled={!canRate}
                onClick={() => onAct('RATE', 'KNOWN')}
              >
                Know it <ArrowRight size={18} aria-hidden="true" />
              </button>
            </div>
            {pending?.action === 'RATE' && busy && <p role="status">Saving rating…</p>}
            {!session.selfRatingSupported ? (
              <p role="alert">Update your Sotto server to use flashcard ratings.</p>
            ) : !session.profileId ? (
              <p role="alert">Select your learner profile again to rate words.</p>
            ) : null}
          </div>
        ) : (
          <form
            className={styles.answer}
            onSubmit={(event) => {
              event.preventDefault();
              if (!blocked && draft.trim()) onAct('ANSWER');
            }}
          >
            <label htmlFor={`answer-${card.id}`}>{word ? 'The word' : 'Its meaning'}</label>
            <input
              id={`answer-${card.id}`}
              value={draft}
              maxLength={1000}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              lang={word ? session.targetLang : session.nativeLang}
              dir="auto"
              disabled={busy || pending !== null}
              onChange={(event) => onDraftChange(event.target.value)}
            />
            <button className={styles.primary} disabled={blocked || !draft.trim()}>
              {busy && pending?.action === 'ANSWER' ? 'Checking…' : 'Check answer'}
            </button>
            <button
              type="button"
              className={styles.quiet}
              disabled={blocked}
              onClick={() => onAct('REVEAL')}
            >
              I can’t recall it
            </button>
          </form>
        ))}
    </div>
  );
}
