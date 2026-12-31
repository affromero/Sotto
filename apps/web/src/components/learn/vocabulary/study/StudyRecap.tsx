'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Layers, RotateCcw } from 'lucide-react';
import type { VocabularyStudySession } from '@sotto/shared';
import { vocabularyAnswerMatches } from '@/lib/vocabulary/study-state';
import { VocabularyRefill } from '../VocabularyRefill';
import { LocalPronunciation } from '../LocalPronunciation';
import { trackSwipe } from './trackSwipe';
import cardStyles from './StudyCard.module.css';
import styles from '../VocabularyStudyRunner.module.css';

type Review = 'SWIPE' | 'RECALL';
export type ReviewedCard = VocabularyStudySession['cards'][number] & {
  feedback: NonNullable<VocabularyStudySession['cards'][number]['feedback']>;
  // The last eight misses can span several swipe sets.
  originSessionId?: string;
};

interface RecapProps {
  session: VocabularyStudySession;
  live: boolean;
  cycleSaved: boolean;
  recentMisses: ReviewedCard[];
  onDone: () => void;
  onContinue: (session: VocabularyStudySession) => void;
}

export function StudyRecap({
  session,
  live,
  cycleSaved,
  recentMisses,
  onDone,
  onContinue,
}: RecapProps) {
  const [review, setReview] = useState<Review | null>(null);
  const [paused, setPaused] = useState(!live);
  const receipt = session.receipt!;
  const flashcards = session.mode === 'FLASHCARDS';
  const swipe = session.focus === 'SWIPE';
  const [showResults, setShowResults] = useState(!live || !swipe);
  const title = useRef<HTMLHeadingElement>(null);
  const earlierHint = useId();
  useEffect(() => {
    if (showResults && !review) title.current?.focus();
  }, [review, showResults]);
  useEffect(() => {
    if (showResults) return;
    // Avoid flashing the whole answer list between two immediately available batches.
    const timer = setTimeout(() => setShowResults(true), 350);
    return () => clearTimeout(timer);
  }, [showResults]);
  const rated = session.ratingSummary;
  const cards = session.cards.filter((card): card is ReviewedCard => Boolean(card.feedback));
  const misses = swipe
    ? recentMisses
    : cards.filter(({ feedback }) =>
        flashcards ? feedback.selfRating === 'UNKNOWN' : !feedback.correct
      );
  const queue = review === 'RECALL' && misses.length ? misses : cards;
  const earlier = misses.filter(
    (card) => card.originSessionId && card.originSessionId !== session.sessionId
  ).length;

  function begin(mode: Review) {
    setPaused(true);
    setReview(mode);
  }

  return (
    <section className={styles.root} aria-label="Study results">
      {showResults && (
        <button className={styles.back} onClick={onDone}>
          <ArrowLeft size={18} aria-hidden="true" /> Back to vocabulary
        </button>
      )}
      {showResults && !review && (
        <header className={styles.recap}>
          {flashcards ? (
            <Layers className={styles.completed} size={36} aria-hidden="true" />
          ) : (
            <div className={styles.score} aria-hidden="true">
              <svg viewBox="0 0 80 80" width="80" height="80">
                <circle cx="40" cy="40" r="35" />
                <circle
                  cx="40"
                  cy="40"
                  r="35"
                  pathLength="100"
                  strokeDasharray={`${(receipt.correct * 100) / receipt.total} 100`}
                />
              </svg>
              <Check size={34} strokeWidth={2.5} />
            </div>
          )}
          <p className={styles.eyebrow}>{swipe ? 'Flashcards' : 'Session complete'}</p>
          <h1 ref={title} tabIndex={-1} className={styles.title}>
            {flashcards
              ? `${receipt.studied} ${receipt.studied === 1 ? 'word' : 'words'} studied`
              : `${receipt.correct} of ${receipt.total} correct this round`}
          </h1>
          <p className={styles.summary}>
            {flashcards
              ? rated
                ? `${rated.known} known · ${rated.unknown} still learning.${rated.studied ? ` ${rated.studied} studied without a rating.` : ''}`
                : 'You can now check what you remember.'
              : misses.length
                ? 'Try the missed words again. Your score and review dates stay the same.'
                : 'Come back at your next review to see what you remember.'}
          </p>
        </header>
      )}
      {showResults && !review && cards.length > 0 && (
        <div className={styles.tools}>
          <button
            className={swipe ? styles.secondary : styles.primary}
            aria-describedby={earlier ? earlierHint : undefined}
            onClick={() => begin('RECALL')}
          >
            <RotateCcw size={18} aria-hidden="true" />
            {misses.length
              ? `Practice ${misses.length} ${misses.length === 1 ? 'word' : 'words'} again`
              : flashcards
                ? 'Type meanings for this set'
                : 'Test yourself again'}
          </button>
          {earlier > 0 && (
            <p className={styles.hint} id={earlierHint}>
              {earlier === 1
                ? 'Includes 1 word from an earlier set.'
                : `Includes ${earlier} words from earlier sets.`}
            </p>
          )}
        </div>
      )}
      {/* Keep the exit and practice actions still while the refill status changes. */}
      {flashcards && !session.courseNotesOnly && (
        <div className={styles.refillSlot} hidden={!showResults}>
          <VocabularyRefill
            courseId={session.courseId}
            profileId={session.profileId}
            sessionId={session.sessionId}
            onContinue={onContinue}
            swipe={swipe}
            autoPrepare={live && swipe && !session.practiceOnly && !cycleSaved}
            autoContinue={swipe && !paused}
            reviewing={Boolean(review)}
            cycleSaved={cycleSaved}
            onReplay={
              swipe && showResults && !review && cards.length ? () => begin('SWIPE') : undefined
            }
          />
        </div>
      )}
      {showResults && review && queue.length > 0 && (
        <PracticeRound
          review={review}
          session={session}
          cards={queue}
          onEnd={() => setReview(null)}
        />
      )}
      {showResults && !review && misses.length > 0 && (
        <section className={styles.misses} aria-label="Words to revisit">
          <h2>Words to revisit</h2>
          <dl>
            {misses.map(({ id, feedback, originSessionId }) => (
              <div key={id}>
                <dt lang={session.targetLang} dir="auto">
                  {feedback.lemma}
                </dt>
                <dd lang={session.nativeLang} dir="auto">
                  {feedback.meaning}
                </dd>
                <dd>
                  <LocalPronunciation
                    endpoint={`/api/v1/practice/${originSessionId ?? session.sessionId}/vocabulary/${id}/audio`}
                    profileId={session.profileId}
                    forWord={feedback.lemma}
                  />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </section>
  );
}

// Only committed feedback enters this exercise. It never submits another review event.
export function PracticeRound({
  session,
  cards,
  review,
  finishLabel = 'See results',
  onEnd,
}: {
  session: VocabularyStudySession;
  cards: ReviewedCard[];
  review: Review;
  finishLabel?: string;
  onEnd: () => void;
}) {
  const [spelling, setSpelling] = useState(false);
  const [index, setIndex] = useState(0);
  const [repeat, setRepeat] = useState<ReviewedCard[]>([]);
  const queue = [...cards, ...repeat];
  const card = queue[index % queue.length]!;
  const last = review !== 'SWIPE' && index + 1 === queue.length;
  return (
    <>
      <PracticeAgain
        key={`${spelling}-${index}`}
        review={review}
        session={session}
        card={card}
        spelling={spelling}
        nextLabel={last ? finishLabel : 'Next word'}
        onNext={(correct) => {
          if (last) return onEnd();
          // Give a missed word one more try only when another card comes between.
          if (review === 'RECALL' && !correct && index < cards.length)
            setRepeat((previous) => [...previous, card]);
          setIndex((position) => position + 1);
        }}
        onSpell={
          last && !spelling && session.mode === 'FLASHCARDS'
            ? () => {
                setRepeat([]);
                setIndex(0);
                setSpelling(true);
              }
            : undefined
        }
      />
      <button className={styles.secondary} onClick={onEnd}>
        End extra practice
      </button>
    </>
  );
}

function PracticeAgain({
  review,
  session,
  card,
  nextLabel,
  onNext,
  spelling,
  onSpell,
}: {
  review: Review;
  session: VocabularyStudySession;
  card: ReviewedCard;
  nextLabel: string;
  onNext: (correct: boolean) => void;
  spelling: boolean;
  onSpell?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const prompt = useRef<HTMLHeadingElement>(null);
  const correction = useRef<HTMLDivElement>(null);
  const [answer, setAnswer] = useState('');
  const [revealed, setRevealed] = useState(false);
  const swipe = review === 'SWIPE';
  const mode = spelling
    ? 'WORD_RECALL'
    : session.mode === 'FLASHCARDS'
      ? 'MEANING_RECALL'
      : session.mode;
  const word = mode === 'WORD_RECALL';
  const { feedback } = card;
  const correct =
    revealed &&
    Boolean(answer.trim()) &&
    vocabularyAnswerMatches(feedback, mode, answer, session.nativeLang);
  useEffect(() => {
    if (revealed) correction.current?.focus();
    else prompt.current?.focus();
  }, [revealed]);

  useLayoutEffect(() => {
    if (!root.current || !swipe || revealed) return;
    return trackSwipe(root.current, (rating) => {
      if (rating === 'UNKNOWN') setRevealed(true);
      else onNext(true);
    });
  }, [swipe, revealed, onNext]);

  return (
    <div
      ref={root}
      className={`${styles.replay} ${swipe && !revealed ? cardStyles.draggable : ''}`}
    >
      <h1 className={styles.eyebrow}>Extra practice</h1>
      <p className={styles.hint}>Your score and review dates stay the same.</p>
      <h2
        className={styles.title}
        ref={prompt}
        tabIndex={swipe && !revealed ? 0 : -1}
        dir="auto"
        lang={mode === 'LISTENING_RECALL' ? 'en' : word ? session.nativeLang : session.targetLang}
        onKeyDown={(event) => {
          if (!swipe || revealed || event.repeat || event.altKey || event.ctrlKey || event.metaKey)
            return;
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          if (event.key === 'ArrowLeft') setRevealed(true);
          else onNext(true);
        }}
      >
        {spelling ? feedback.meaning : card.prompt}
      </h2>
      {mode === 'LISTENING_RECALL' && (
        <LocalPronunciation
          endpoint={`/api/v1/practice/${session.sessionId}/vocabulary/${card.id}/audio`}
          profileId={session.profileId}
        />
      )}
      {revealed ? (
        <>
          <div ref={correction} tabIndex={-1} className={styles.correction}>
            {answer.trim() && <p>{correct ? 'Recalled' : 'Keep practicing'}</p>}
            {mode === 'LISTENING_RECALL' && (
              <p lang={session.targetLang} dir="auto">
                {feedback.lemma}
              </p>
            )}
            <strong lang={word ? session.targetLang : session.nativeLang} dir="auto">
              {word ? feedback.lemma : feedback.meaning}
            </strong>
            {answer.trim() && !correct && (
              <p>
                Your answer was <bdi>{answer}</bdi>.
              </p>
            )}
          </div>
          <div className={styles.tools}>
            {onSpell && (
              <button className={styles.primary} onClick={onSpell}>
                Try spelling
              </button>
            )}
            <button
              className={onSpell ? styles.secondary : styles.primary}
              onClick={() => onNext(correct)}
            >
              {nextLabel}
            </button>
          </div>
        </>
      ) : swipe ? (
        <div className={styles.tools}>
          <button className={styles.secondary} onClick={() => setRevealed(true)}>
            <ArrowLeft size={18} aria-hidden="true" /> Show meaning
          </button>
          <button className={styles.primary} onClick={() => onNext(true)}>
            Next word <ArrowRight size={18} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (answer.trim()) setRevealed(true);
          }}
        >
          <label>
            {word ? 'The word' : 'Its meaning'}
            <input
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              maxLength={1000}
              autoComplete="off"
              autoCorrect="off"
              lang={word ? session.targetLang : session.nativeLang}
              autoCapitalize="off"
              spellCheck={false}
              dir="auto"
            />
          </label>
          <div className={styles.tools}>
            <button className={styles.primary} disabled={!answer.trim()}>
              Check answer
            </button>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => {
                setAnswer('');
                setRevealed(true);
              }}
            >
              Show answer
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
