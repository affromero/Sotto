'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  vocabularyStudyActionSchema,
  vocabularyStudySessionSchema,
  type VocabularyStudyAction,
  type VocabularyStudySession,
} from '@sotto/shared';
import {
  flushLearningProgress,
  ProgressSaveError,
  retainedLearningProgress,
  useLearningProgress,
} from '../progress/useLearningProgress';
import { LearningSaveRecovery } from '../progress/LearningSaveRecovery';
import { StudyCard } from './study/StudyCard';
import { PracticeRound, StudyRecap, type ReviewedCard } from './study/StudyRecap';
import styles from './VocabularyStudyRunner.module.css';

export const STUDY_MODES = {
  FLASHCARDS: {
    title: 'Flashcards',
    hint: 'Swipe left to reveal or right if you know it.',
  },
  MEANING_RECALL: {
    title: 'Remember the meaning',
    hint: 'Try to remember the meaning before checking.',
  },
  WORD_RECALL: {
    title: 'Find the word',
    hint: 'Write the word with its accents and capital letters.',
  },
  LISTENING_RECALL: {
    title: 'Listen and remember',
    hint: 'Play the pronunciation, then write its meaning from memory.',
  },
} as const;

type ExitStudy = (reason?: 'unconfirmed') => void;

export function VocabularyStudyRunner({
  start,
  onDone,
  onSessionChange,
}: {
  start: VocabularyStudySession;
  onDone: ExitStudy;
  onSessionChange?: (session: VocabularyStudySession) => void;
}) {
  const [current, setCurrent] = useState(start);
  const [recent, setRecent] = useState<ReviewedCard[]>([]);
  const [cycleSaved, setCycleSaved] = useState(false);
  return (
    <VocabularyStudyRunnerContent
      key={current.sessionId}
      start={current}
      recent={recent}
      cycleSaved={cycleSaved}
      onDone={onDone}
      onContinue={(next, missed) => {
        setRecent(missed);
        setCycleSaved(Boolean(next.practiceOnly));
        setCurrent(next);
        onSessionChange?.(next);
      }}
    />
  );
}

function swipeMisses(recent: ReviewedCard[], session: VocabularyStudySession) {
  if (session.focus !== 'SWIPE') return [];
  const words = new Map(recent.map((card) => [card.feedback.lemma, card]));
  for (const card of session.cards) {
    if (card.feedback?.selfRating !== 'UNKNOWN') continue;
    words.delete(card.feedback.lemma);
    words.set(card.feedback.lemma, {
      ...card,
      feedback: card.feedback,
      originSessionId: session.sessionId,
    });
  }
  return [...words.values()].slice(-8);
}

function sameStudy(a: VocabularyStudySession, b: VocabularyStudySession) {
  return (
    a.sessionId === b.sessionId &&
    a.courseId === b.courseId &&
    a.mode === b.mode &&
    a.focus === b.focus &&
    a.practiceOnly === b.practiceOnly &&
    Boolean(a.courseNotesOnly) === Boolean(b.courseNotesOnly) &&
    a.profileId === b.profileId &&
    a.cards.length === b.cards.length &&
    a.cards.every((item, position) => item.id === b.cards[position]?.id)
  );
}

function readRating(
  raw: string,
  session: VocabularyStudySession,
  input?: VocabularyStudyAction | null
) {
  const saved = vocabularyStudyActionSchema.parse(JSON.parse(raw));
  if (saved.action !== 'RATE') throw new Error('Invalid saved rating.');
  const index = session.cards.findIndex((item) => item.id === saved.itemId);
  if (index < 0) throw new Error('Saved rating belongs to another card.');
  const matches =
    input?.action === 'RATE' &&
    saved.itemId === input.itemId &&
    saved.expectedRevision === input.expectedRevision &&
    saved.rating === input.rating;
  return { saved, index, matches };
}

// Another tab can have moved on and saved a different card while our POST was in flight.
function clearRating(key: string, raw: string) {
  if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
}

function VocabularyStudyRunnerContent({
  start,
  recent,
  cycleSaved,
  onDone,
  onContinue,
}: {
  start: VocabularyStudySession;
  recent: ReviewedCard[];
  cycleSaved: boolean;
  onDone: ExitStudy;
  onContinue: (session: VocabularyStudySession, missed: ReviewedCard[]) => void;
}) {
  const [session, setSession] = useState(start);
  const [index, setIndex] = useState(() => {
    const next = start.cards.findIndex((card) => !card.feedback);
    return next < 0 ? start.cards.length - 1 : next;
  });
  const endpoint = `/api/v1/practice/${start.sessionId}`;
  const [drafts, setDrafts] = useState(
    () =>
      retainedLearningProgress(
        endpoint,
        { writingDrafts: start.writingDrafts },
        start.progressRevision
      ).writingDrafts ?? {}
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<VocabularyStudyAction | null>(null);
  const [sessionConflict, setSessionConflict] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [ratingReady, setRatingReady] = useState(
    () => start.mode !== 'FLASHCARDS' || !start.selfRatingSupported || !start.profileId
  );
  const [ratingStorageError, setRatingStorageError] = useState(false);
  const unreadable = useRef<string | null>(null);
  const submitting = useRef(false);
  const [showLastMeaning, setShowLastMeaning] = useState(false);
  const [finishedHere, setFinishedHere] = useState(false);
  const [pauseAfterSet, setPauseAfterSet] = useState(false);
  const pauseHelp = useId();
  const [reviewing, setReviewing] = useState(false);
  const leaveWarning = useRef<HTMLDivElement>(null);
  const showWarning = useRef(false);
  const flashcards = session.mode === 'FLASHCARDS';
  const saveError = useLearningProgress(
    endpoint,
    { writingDrafts: drafts },
    !session.receipt && !flashcards,
    session.progressRevision
  );
  const card = session.cards[index]!;
  const description = STUDY_MODES[session.mode];
  const awaitingConfirmation = pending !== null && !busy;
  const ratingKey = `vocabulary-rating:${start.profileId ?? ''}:${start.courseId}:${start.sessionId}`;
  const canSwipe =
    flashcards &&
    !session.receipt &&
    !card.feedback &&
    !busy &&
    !pending &&
    !saveError &&
    ratingReady &&
    !ratingStorageError &&
    Boolean(session.profileId) &&
    Boolean(session.selfRatingSupported);

  useEffect(() => {
    if (start.mode !== 'FLASHCARDS' || !start.selfRatingSupported || !start.profileId) {
      return;
    }
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(ratingKey);
        if (raw !== null) {
          const { saved, index: savedIndex } = readRating(raw, start);
          setPending(saved);
          setIndex(savedIndex);
          // A stored rating says nothing about permission to request a paid refill.
          if (start.focus === 'SWIPE') setPauseAfterSet(true);
          setError('A saved rating needs confirmation. Retry it to continue.');
        }
      } catch {
        unreadable.current = raw;
        setRatingStorageError(true);
        setError(
          raw === null
            ? 'Allow storage on this device to save flashcard ratings.'
            : 'This device could not read a saved rating. Use server progress to replace the unreadable rating.'
        );
      }
      setRatingReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [ratingKey, start]);

  useEffect(() => {
    if (busy || !showWarning.current) return;
    showWarning.current = false;
    leaveWarning.current?.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
  }, [busy, saveError]);

  async function leave() {
    setBusy(true);
    setError('');
    try {
      await flushLearningProgress(endpoint, '', session.progressRevision);
      onDone();
    } catch (cause) {
      if (cause instanceof ProgressSaveError && !flashcards) {
        showWarning.current = true;
        return;
      }
      setError(
        cause instanceof Error ? cause.message : 'Your progress must be saved before leaving.'
      );
    } finally {
      setBusy(false);
    }
  }

  async function act(
    action: 'ANSWER' | 'REVEAL' | 'RATE' | 'COMPLETE',
    rating?: 'KNOWN' | 'UNKNOWN'
  ) {
    if (submitting.current || (action === 'RATE' && !rating && !pending)) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const revision = await flushLearningProgress(endpoint, '', session.progressRevision);
      const input =
        pending ??
        (action === 'ANSWER'
          ? { action, expectedRevision: revision, itemId: card.id, answer: drafts[card.id] ?? '' }
          : action === 'REVEAL'
            ? { action, expectedRevision: revision, itemId: card.id }
            : action === 'RATE'
              ? { action, expectedRevision: revision, itemId: card.id, rating: rating! }
              : { action, expectedRevision: revision });
      let submittedRating: string | null = null;
      if (input.action === 'RATE') {
        if (!session.profileId) throw new Error('The current learner could not be verified.');
        let retained: string | null = null;
        try {
          retained = localStorage.getItem(ratingKey);
          submittedRating = retained ?? JSON.stringify(input);
          if (retained !== null && !readRating(retained, session, input).matches) {
            setPending(input);
            setSessionConflict(true);
            setError('Another tab saved a different rating. Check saved progress to continue.');
            return;
          }
          if (retained === null) localStorage.setItem(ratingKey, submittedRating);
        } catch {
          unreadable.current = retained;
          setRatingStorageError(true);
          throw new Error(
            'Your rating could not be saved. Free up space or allow storage on this device.'
          );
        }
      }
      setPending(input);
      const response = await fetch(`${endpoint}/vocabulary`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session.profileId && { 'x-sotto-expected-profile-id': session.profileId }),
        },
        body: JSON.stringify(input),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        if ([401, 403, 404, 410].includes(response.status)) setUnavailable(true);
        else if (response.status === 409) setSessionConflict(true);
        else if ([400, 422].includes(response.status)) {
          if (submittedRating !== null) clearRating(ratingKey, submittedRating);
          setPending(null);
        }
        throw new Error(
          body && typeof body === 'object' && 'error' in body
            ? String(body.error)
            : 'Your answer could not be checked.'
        );
      }
      const updated = vocabularyStudySessionSchema.parse(body);
      if (!sameStudy(session, updated))
        throw new Error(
          'The saved vocabulary response could not be verified. Retry the saved response.'
        );
      if (
        input.action === 'RATE' &&
        updated.cards.find((item) => item.id === input.itemId)?.feedback?.selfRating !==
          input.rating
      )
        throw new Error('The server did not confirm this rating. Retry the saved response.');
      // Retrying an earlier rating can return a set that another device already finished.
      // Only the final swipe and its single revision can start the next set automatically.
      const unanswered = session.cards.filter((item) => !item.feedback);
      const finalSwipe =
        input.action === 'RATE' &&
        unanswered.length === 1 &&
        unanswered[0]!.id === input.itemId &&
        updated.progressRevision === input.expectedRevision + 1;
      const live = Boolean(
        updated.receipt && !session.receipt && (updated.focus !== 'SWIPE' || finalSwipe)
      );
      if (input.action === 'RATE') {
        if (submittedRating !== null) clearRating(ratingKey, submittedRating);
        if (input.rating === 'KNOWN') {
          const next = updated.cards.findIndex((item) => !item.feedback);
          if (next >= 0) setIndex(next);
        } else if (updated.focus === 'SWIPE' && live) {
          setShowLastMeaning(true);
        }
      }
      setFinishedHere(live);
      setSession(updated);
      setPending(null);
    } catch (cause) {
      if (cause instanceof ProgressSaveError && !flashcards) return;
      setError(
        cause instanceof Error
          ? cause.message
          : 'The response was lost. Retry to check your saved answer.'
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function checkSavedProgress() {
    setBusy(true);
    try {
      const response = await fetch(endpoint, {
        cache: 'no-store',
        headers: session.profileId ? { 'x-sotto-expected-profile-id': session.profileId } : {},
      });
      if (!response.ok) {
        if ([401, 403, 404, 410].includes(response.status)) setUnavailable(true);
        throw new Error('Saved practice could not be loaded.');
      }
      const latest = vocabularyStudySessionSchema.parse(await response.json());
      if (!sameStudy(session, latest)) throw new Error('The saved practice could not be verified.');
      const next = latest.cards.findIndex((item) => !item.feedback);
      if (flashcards) {
        let raw: string | null = null;
        try {
          raw = localStorage.getItem(ratingKey);
          const restored =
            raw !== null && raw !== unreadable.current ? readRating(raw, latest, pending) : null;
          if (restored && !restored.matches) {
            setSession(latest);
            setIndex(restored.index);
            setPending(restored.saved);
            if (latest.focus === 'SWIPE') setPauseAfterSet(true);
            setSessionConflict(false);
            setRatingStorageError(false);
            setError('Another tab saved a rating for this card. Retry it to continue.');
            return;
          }
          if (raw !== null) clearRating(ratingKey, raw);
          unreadable.current = null;
        } catch {
          unreadable.current = raw;
          setRatingStorageError(true);
          throw new Error(
            raw === null
              ? 'Allow storage on this device to save flashcard ratings.'
              : 'This device could not read a saved rating. Use server progress to replace the unreadable rating.'
          );
        }
        setRatingStorageError(false);
      } else setDrafts(latest.writingDrafts);
      setSession(latest);
      setIndex(next < 0 ? latest.cards.length - 1 : next);
      setPending(null);
      setSessionConflict(false);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Saved practice could not be loaded.');
    } finally {
      setBusy(false);
    }
  }

  const missed = swipeMisses(recent, session);
  if (unavailable)
    return (
      <section className={styles.root} aria-label={description.title}>
        <h1 className={styles.error}>
          <span role="alert">{error || 'This session is no longer available.'}</span>
        </h1>
        <button className={styles.secondary} onClick={() => onDone()}>
          Back to vocabulary
        </button>
      </section>
    );
  if (reviewing && missed.length) {
    return (
      <section className={styles.root} aria-label="Recall recent words">
        <PracticeRound
          session={session}
          cards={missed}
          review="RECALL"
          finishLabel="Back to swiping"
          onEnd={() => setReviewing(false)}
        />
      </section>
    );
  }

  if (session.receipt && ratingReady && !pending && !showLastMeaning && !ratingStorageError)
    return (
      <StudyRecap
        session={session}
        cycleSaved={cycleSaved}
        recentMisses={missed}
        live={finishedHere && !pauseAfterSet}
        onDone={() => onDone()}
        onContinue={(next) => onContinue(next, missed)}
      />
    );

  const nextIndex = session.cards.findIndex((item) => !item.feedback);
  const unconfirmedRating = pending?.action === 'RATE' && !busy;
  return (
    <section className={`${styles.root} ${styles.active}`} aria-label={description.title}>
      <header className={styles.topline}>
        <h1 className={styles.eyebrow}>
          {session.mode === 'MEANING_RECALL'
            ? 'Recall'
            : session.mode === 'LISTENING_RECALL'
              ? 'Listening'
              : description.title}
        </h1>
        {!showLastMeaning && (
          <button
            className={styles.exit}
            onClick={() =>
              ratingStorageError || unconfirmedRating ? onDone('unconfirmed') : void leave()
            }
            disabled={busy}
          >
            <X size={18} aria-hidden="true" />
            {ratingStorageError
              ? 'Back to vocabulary'
              : unconfirmedRating
                ? 'Leave for now'
                : 'Save and leave'}
          </button>
        )}
      </header>
      <div className={styles.track}>
        <progress
          className={styles.progress}
          max={session.cards.length}
          value={session.cards.filter((item) => item.feedback).length}
          aria-label="Words reviewed"
        />
        <span>
          {index + 1} / {session.cards.length}
        </span>
      </div>
      {!card.feedback ? (
        <p className={styles.hint}>
          {session.practiceOnly ? (
            'Swipe through familiar words. Your review dates stay the same.'
          ) : flashcards ? (
            <>
              <span className={styles.touchHint}>{description.hint}</span>
              <span className={styles.keyHint}>
                Use the left arrow to reveal or the right arrow if you know it.
              </span>
            </>
          ) : (
            description.hint
          )}
        </p>
      ) : (
        flashcards &&
        card.feedback.selfRating === 'UNKNOWN' && (
          <p className={styles.hint}>Say the word and its meaning together.</p>
        )
      )}
      <StudyCard
        key={card.id}
        session={session}
        index={index}
        busy={busy}
        canSwipe={canSwipe}
        pending={pending}
        saveError={saveError}
        draft={drafts[card.id] ?? ''}
        onDraftChange={(value) => setDrafts((current) => ({ ...current, [card.id]: value }))}
        onAct={act}
      />
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {unconfirmedRating && !ratingStorageError && (
        <p className={styles.hint}>You can leave and retry the saved rating on this device.</p>
      )}
      {awaitingConfirmation && !sessionConflict && (
        <button
          className={styles.primary}
          onClick={() =>
            void act(pending!.action, pending!.action === 'RATE' ? pending!.rating : undefined)
          }
        >
          Retry saved response
        </button>
      )}
      {(sessionConflict || ratingStorageError) && (
        <button
          className={styles.primary}
          disabled={busy}
          onClick={() => void checkSavedProgress()}
        >
          {ratingStorageError ? 'Use server progress' : 'Check saved progress'}
        </button>
      )}
      <LearningSaveRecovery endpoint={endpoint} error={saveError} />
      {saveError && !flashcards && !busy && (
        <div ref={leaveWarning} className={styles.unsynced}>
          <p>
            Your draft hasn’t synced. Copy your answer before leaving in case it can’t be recovered.
          </p>
          <button className={styles.secondary} onClick={() => onDone('unconfirmed')}>
            Leave without syncing
          </button>
        </div>
      )}
      <div className={styles.actions}>
        {showLastMeaning && (
          <button
            className={styles.secondary}
            onClick={() => {
              setFinishedHere(false);
              setShowLastMeaning(false);
            }}
          >
            See results
          </button>
        )}
        {card.feedback &&
          !(showLastMeaning && pauseAfterSet) &&
          !pending &&
          !ratingStorageError &&
          (nextIndex >= 0 || showLastMeaning ? (
            <button
              className={styles.primary}
              disabled={busy}
              onClick={() => (showLastMeaning ? setShowLastMeaning(false) : setIndex(nextIndex))}
            >
              Next word
            </button>
          ) : (
            <button
              className={styles.primary}
              disabled={busy || awaitingConfirmation}
              onClick={() => void act('COMPLETE')}
            >
              {busy ? 'Saving…' : 'Finish session'}
            </button>
          ))}
      </div>
      <div className={styles.sessionTools}>
        {canSwipe && missed.length > 0 && (
          <button className={styles.secondary} onClick={() => setReviewing(true)}>
            Recall {missed.length} {missed.length === 1 ? 'word' : 'words'}
          </button>
        )}

        {session.focus === 'SWIPE' && !session.receipt && session.selfRatingSupported && (
          <>
            <button
              type="button"
              role="switch"
              aria-checked={pauseAfterSet}
              aria-describedby={pauseHelp}
              className={styles.pause}
              onClick={() => setPauseAfterSet((value) => !value)}
              disabled={busy || !ratingReady || ratingStorageError}
            >
              <span aria-hidden="true" />
              Pause swiping after this set
            </button>
            <p id={pauseHelp} hidden>
              Show results without opening another set or requesting more words.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
