'use client';

import { useEffect, useRef, useState } from 'react';
import {
  vocabularyStudyRequestSchema,
  vocabularyStudySessionSchema,
  type VocabularyStudySession,
} from '@sotto/shared';

type Admission = ReturnType<typeof vocabularyStudyRequestSchema.parse>;
type Scope = { courseId: string; profileId: string };

export function vocabularyHref(courseId: string, sessionId?: string, notes = false) {
  const query = new URLSearchParams({ course: courseId });
  if (sessionId) query.set('session', sessionId);
  if (notes) query.set('scope', 'notes');
  return `/learn/vocabulary?${query}`;
}

export function verifyStudy(
  body: unknown,
  { courseId, profileId }: Scope,
  expected: Pick<Admission, 'requestId' | 'mode' | 'focus' | 'courseNotesOnly'>
) {
  const parsed = vocabularyStudySessionSchema.safeParse(body);
  const problem = 'This vocabulary session could not be verified. Please try again.';
  if (!parsed.success) throw new Error(problem);
  const session = parsed.data;
  if (
    session.sessionId !== expected.requestId ||
    session.courseId !== courseId ||
    !profileId ||
    session.profileId !== profileId ||
    (session.receipt && session.receipt.mode !== session.mode) ||
    (session.practiceOnly && session.focus !== 'SWIPE') ||
    (session.focus === 'DUE' && session.cards.length > 8) ||
    !vocabularyStudyRequestSchema.safeParse({
      requestId: session.sessionId,
      mode: session.mode,
      focus: session.focus,
      courseNotesOnly: session.courseNotesOnly,
    }).success ||
    (expected.courseNotesOnly && !session.courseNotesOnly) ||
    (expected.mode &&
      (session.mode !== expected.mode ||
        session.focus !== expected.focus ||
        Boolean(session.courseNotesOnly) !== Boolean(expected.courseNotesOnly)))
  )
    throw new Error(problem);
  return session;
}

export function useStudyAdmission(
  { courseId, profileId }: Scope,
  onStart: (next: VocabularyStudySession) => void
) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<Admission | null>(null);
  const admission = useRef<AbortController | null>(null);
  const base = `/api/v1/courses/${encodeURIComponent(courseId)}/vocabulary`;
  useEffect(() => () => admission.current?.abort(), []);

  async function begin(options: Omit<Admission, 'requestId'>) {
    if (admission.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    admission.current = controller;
    const input = pending ?? { requestId: crypto.randomUUID(), ...options };
    setPending(input);
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${base}/study`, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json', 'x-sotto-expected-profile-id': profileId },
        body: JSON.stringify(input),
      });
      const data = await response.json();
      if (signal.aborted) return;
      if (!response.ok) {
        if (response.status < 500) setPending(null);
        throw new Error(data.error ?? 'Study could not be started.');
      }
      onStart(verifyStudy(data, { courseId, profileId }, input));
      setPending(null);
    } catch (cause) {
      if (!signal.aborted)
        setError(cause instanceof Error ? cause.message : 'The response was lost. Try again.');
    } finally {
      if (admission.current === controller) {
        admission.current = null;
        setBusy(false);
        if (signal.aborted) setError('Opening this session was interrupted. Try again.');
      }
    }
  }

  return { begin, busy, pending, error };
}
