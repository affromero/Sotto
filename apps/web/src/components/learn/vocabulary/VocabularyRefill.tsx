'use client';

import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  vocabularyRefillResponseSchema,
  vocabularyStudySessionSchema,
  type VocabularyRefillResponse,
  type VocabularyStudySession,
} from '@sotto/shared';
import styles from './VocabularyStudyRunner.module.css';

interface VocabularyRefillProps {
  courseId: string;
  profileId?: string;
  sessionId?: string;
  swipe?: boolean;
  autoContinue?: boolean;
  autoPrepare?: boolean;
  cycleSaved?: boolean;
  reviewing?: boolean;
  onReplay?: () => void;
  onContinue: (session: VocabularyStudySession) => void;
}

export function VocabularyRefill(props: VocabularyRefillProps) {
  return (
    <CourseVocabularyRefill
      key={JSON.stringify([props.courseId, props.profileId, props.sessionId, props.swipe])}
      {...props}
    />
  );
}

function CourseVocabularyRefill({
  courseId,
  profileId,
  sessionId,
  swipe = false,
  autoContinue = false,
  autoPrepare = false,
  cycleSaved = false,
  reviewing = false,
  onReplay,
  onContinue,
}: VocabularyRefillProps) {
  const feeId = useId();
  const [status, setValue] = useState<VocabularyRefillResponse | null>(null);
  const [failedAttempt, setFailedAttempt] = useState<{
    target: VocabularyRefillResponse;
    message: string;
  } | null>(null);
  const value = failedAttempt?.target ?? status;
  const [loadError, setError] = useState('');
  const error =
    failedAttempt?.message ||
    loadError ||
    (!profileId ? 'The current learner could not be verified.' : '');
  const [revision, setRevision] = useState(0);
  const [starting, setStarting] = useState(false);
  const prepare = useRef<'prepare' | 'retry' | null>(autoPrepare ? 'prepare' : null);
  const [attempted, setAttempted] = useState(false);
  const allowAdvance = useRef(autoContinue);
  const continuation = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    allowAdvance.current = autoContinue && !reviewing;
    if (reviewing || (swipe && !autoContinue)) prepare.current = null;
    if (reviewing) continuation.current?.abort();
  }, [autoContinue, reviewing, swipe]);
  useEffect(
    () => () => {
      continuation.current?.abort();
    },
    []
  );
  const endpoint = `/api/v1/courses/${encodeURIComponent(courseId)}/vocabulary/refill`;
  useEffect(() => {
    if (!profileId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;
    async function request(method: 'GET' | 'POST', body?: unknown) {
      const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
      const response = await fetch(`${endpoint}${method === 'GET' ? query : ''}`, {
        method,
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          'x-sotto-expected-profile-id': profileId!,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const data = await readResponse(
        response,
        'New words are unavailable. Check the server and try again.'
      );
      const parsed = vocabularyRefillResponseSchema.safeParse(data);
      if (!parsed.success) throw new Error('The new words could not be verified.');
      return parsed.data;
    }
    async function check() {
      try {
        let result = await request('GET');
        if (controller.signal.aborted) return;
        // A request to prepare covers the first status check only. Polling never buys another set.
        const intent = prepare.current;
        prepare.current = null;
        if (
          (intent === 'prepare' && result.status === 'AVAILABLE') ||
          (intent === 'retry' && result.status === 'FAILED' && result.canRetry)
        ) {
          if (!result.request || result.request.triggerSessionId !== (sessionId ?? null))
            throw new Error('The refill request could not be verified.');
          if (swipe && result.nextSwipeId)
            setValue({ status: 'PENDING', canRetry: false, nextSwipeId: result.nextSwipeId });
          result = await request('POST', result.request);
        }
        if (controller.signal.aborted) return;
        if (result.status === 'READY' && (!result.nextSessionId || !result.wordIds?.length))
          throw new Error('The new words could not be verified.');
        if (
          swipe &&
          result.status === 'READY' &&
          (!result.nextSwipeId ||
            result.nextSwipeId === sessionId ||
            result.nextSwipeId === result.nextSessionId)
        )
          throw new Error('Update your Sotto server to continue swiping.');
        setValue(result);
        setError('');
        if (result.status === 'PENDING') {
          if (++polls >= 180) setError('New words are still preparing. Check their status again.');
          else timer = setTimeout(() => void check(), 2000);
        }
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(
            cause instanceof Error
              ? cause.message
              : 'New words could not be loaded. Check their status and try again.'
          );
      }
    }
    void check();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [courseId, endpoint, profileId, revision, sessionId, swipe]);

  const nextId = swipe ? value?.nextSwipeId : value?.nextSessionId;
  const ready = Boolean(
    nextId &&
    nextId !== sessionId &&
    ((value?.status === 'READY' && value.wordIds?.length) ||
      (swipe && value?.status === 'NOT_NEEDED'))
  );
  const saved = Boolean(swipe && sessionId && nextId && nextId !== sessionId && !ready);
  const automatic =
    swipe && autoContinue && !reviewing && !error && !attempted && (ready || (cycleSaved && saved));
  const openNext = useEffectEvent(() => {
    void continuePractice(true);
  });

  useEffect(() => {
    if (!automatic) return;
    const timer = setTimeout(() => openNext(), 0);
    return () => clearTimeout(timer);
  }, [automatic]);

  async function continuePractice(automatic = false) {
    if (continuation.current || (!ready && !saved) || !value || !nextId || !profileId) return;
    const controller = new AbortController();
    continuation.current = controller;
    setAttempted(true);
    setValue(value);
    setFailedAttempt(null);
    setStarting(true);
    setError('');
    try {
      const response = await fetch(
        `/api/v1/courses/${encodeURIComponent(courseId)}/vocabulary/study`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json', 'x-sotto-expected-profile-id': profileId },
          body: JSON.stringify({
            requestId: nextId,
            mode: 'FLASHCARDS',
            ...(swipe ? { focus: 'SWIPE' } : { wordIds: value?.wordIds }),
          }),
        }
      );
      const body = await readResponse(response, 'The new practice could not be opened. Try again.');
      const parsed = vocabularyStudySessionSchema.safeParse(body);
      if (!parsed.success) throw new Error('The new practice could not be verified. Try again.');
      const session = parsed.data;
      if (
        session.sessionId !== nextId ||
        session.courseNotesOnly ||
        (swipe ? session.focus !== 'SWIPE' : session.focus !== undefined) ||
        session.courseId !== courseId ||
        session.profileId !== profileId ||
        session.mode !== 'FLASHCARDS'
      )
        throw new Error('The new practice could not be verified. Try again.');
      if (!controller.signal.aborted && (!automatic || allowAdvance.current)) onContinue(session);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setFailedAttempt({
          target: value,
          message: cause instanceof Error ? cause.message : 'The new practice could not be opened.',
        });
      }
    } finally {
      if (continuation.current === controller) {
        continuation.current = null;
        setStarting(false);
      }
    }
  }

  if (reviewing || (value?.status === 'NOT_NEEDED' && !ready && !error && !swipe)) return null;
  const canPrepare = value?.status === 'AVAILABLE' && !error;
  const canRetry = value?.status === 'FAILED' && value.canRetry && !error;
  const noSuccessor = swipe && value?.status === 'NOT_NEEDED' && !ready;
  return (
    <section className={styles.refill} aria-live="polite">
      {(!value || value.status === 'PENDING') && !error && (
        <p role="status">
          {value ? 'Preparing new words…' : 'Checking for more words…'}
          {value && autoContinue && !cycleSaved && ' They’ll open automatically.'}
        </p>
      )}
      {noSuccessor && <p>Return to your dictionary to start another set.</p>}
      {canPrepare && saved && !starting && !automatic && (
        <p>You’ve seen all your new words. Keep swiping without changing your review dates.</p>
      )}
      {saved &&
        (starting || automatic ? (
          <p role="status">Opening saved words…</p>
        ) : (
          <button className={styles.primary} onClick={() => void continuePractice()}>
            {failedAttempt ? 'Retry opening words' : 'Swipe saved words'}
          </button>
        ))}
      {ready && (
        <>
          {starting || automatic ? (
            <p role="status">Opening your next words…</p>
          ) : (
            <>
              <p>
                {value?.added ? `${value.added} new words are ready.` : 'More words are ready.'}
              </p>
              <button className={styles.primary} onClick={() => void continuePractice()}>
                {failedAttempt ? 'Retry opening words' : 'Continue with new words'}
              </button>
            </>
          )}
        </>
      )}
      {value?.status === 'FAILED' && <p>{value.error ?? 'New words could not be prepared.'}</p>}
      {error && <p role="alert">{error}</p>}
      {onReplay && ((!ready && !saved) || failedAttempt || starting) && (
        <button className={styles.secondary} onClick={onReplay}>
          Keep swiping these words
        </button>
      )}
      {(canPrepare || canRetry) && (
        <p id={feeId} className={styles.fee}>
          {sessionId
            ? 'Preparing more words sends recent words to your model. Provider fees may apply.'
            : 'Your model prepares the first set. Sotto shares recent words with it for automatic refills. Provider fees may apply.'}
        </p>
      )}
      {(error || canPrepare || canRetry) && (
        <button
          className={saved ? styles.secondary : styles.primary}
          aria-describedby={canPrepare || canRetry ? feeId : undefined}
          disabled={starting}
          onClick={() => {
            prepare.current = error ? null : canPrepare ? 'prepare' : 'retry';
            setFailedAttempt(null);
            setValue(null);
            setError('');
            setRevision((current) => current + 1);
          }}
        >
          {canPrepare ? 'Prepare new words' : error ? 'Check new words' : 'Try again for new words'}
        </button>
      )}
    </section>
  );
}

async function readResponse(response: Response, fallback: string): Promise<unknown> {
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) return body;
  const message =
    body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
      ? body.error
      : fallback;
  throw new Error(message);
}
