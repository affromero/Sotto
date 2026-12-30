'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SottoSpinner } from '@/components/ui/SottoSpinner';
import { PracticeRunner, type PracticeStart } from './PracticeRunner';
import { PracticePlan } from './plan/PracticePlan';
import styles from './PracticePanel.module.css';
import type { PracticePreparing, LearningSkill } from '@sotto/shared';
import {
  startPracticeRequestSchema,
  startPracticeResponseSchema,
  type LearningSelectionRequest,
} from '@sotto/shared';

interface PracticePanelProps {
  courseId: string;
  courseName: string;
  initialSessionId?: string;
  initialFocusTargetId?: string | null;
  initialAutoMode?: string | null;
  initialKind?: string | null;
  initialCourseNotesOnly?: boolean;
  initialLearningSelection?: LearningSelectionRequest;
  onComplete?: () => void;
}

interface Overview {
  due: {
    vocab: number;
    grammar: number;
    objectives?: number;
    bySkill?: Partial<Record<LearningSkill, number>>;
  };
  totalVocab: number;
  recent: Array<{
    id: string;
    kind: string;
    vocabularyFormat?: string;
    status: string;
    score: number | null;
    startedAt?: string;
    completedAt?: string | null;
  }>;
}

type StartResponse = PracticeStart | PracticePreparing | { status: 'unavailable'; reason: string };

const KINDS: Array<{ kind: string; label: string; blurb: string }> = [
  {
    kind: 'FULL',
    label: 'Full catch-up',
    blurb: 'Mixed review across weak spots',
  },
  { kind: 'VOCAB', label: 'Vocabulary', blurb: 'Recall words from memory' },
  { kind: 'GRAMMAR', label: 'Grammar', blurb: 'Fresh grammar questions' },
  {
    kind: 'READING',
    label: 'Reading',
    blurb: 'Short passages + comprehension',
  },
  {
    kind: 'LISTENING',
    label: 'Listening',
    blurb: 'A short adaptive audio clip',
  },
  { kind: 'SPEAKING', label: 'Speaking', blurb: 'Say phrases, get feedback' },
  {
    kind: 'WRITING',
    label: 'Writing',
    blurb: 'Write a reply, get inline corrections',
  },
];

const UNAVAILABLE_COPY: Record<string, string> = {
  not_enough_vocab: 'Take a class first to build up some vocabulary to review.',
  nothing_due: "You're all caught up. Nothing is due for review right now.",
  no_content: 'Take a class first to unlock practice for this skill.',
};

type Phase = 'overview' | 'opening' | 'starting' | 'running' | 'unavailable';

/** At or above this, the session counts as passed rather than merely finished. */
const PASS_SCORE = 0.7;

type SessionState = { label: string; tone: 'progress' | 'passed' | 'done' };

function sessionState(session: Overview['recent'][number]): SessionState {
  if (session.status === 'ACTIVE') return { label: 'In progress', tone: 'progress' };
  if (session.status === 'GENERATING') return { label: 'Preparing', tone: 'progress' };
  if (session.status === 'FAILED') return { label: 'Generation failed', tone: 'done' };
  if (session.status === 'CANCELLED') return { label: 'Cancelled', tone: 'done' };
  if ((session.score ?? 0) >= PASS_SCORE) return { label: 'Passed', tone: 'passed' };
  return { label: 'Done', tone: 'done' };
}

export function PracticePanel({
  courseId,
  courseName,
  initialFocusTargetId = null,
  initialSessionId,
  initialAutoMode = null,
  initialKind = null,
  initialCourseNotesOnly = false,
  initialLearningSelection,
  onComplete,
}: PracticePanelProps) {
  const router = useRouter();
  const autoStarted = useRef(false);
  const canToggleScope = !initialFocusTargetId && !initialLearningSelection;
  const [courseNotesOnly, setCourseNotesOnly] = useState(
    Boolean(initialCourseNotesOnly && canToggleScope)
  );
  const [overview, setOverview] = useState<Overview | null>(null);
  const [phase, setPhase] = useState<Phase>(initialSessionId ? 'opening' : 'overview');
  const [start, setStart] = useState<PracticeStart | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [selectedKind, setSelectedKind] = useState<string | null>(null);
  const [preparation, setPreparation] = useState<PracticePreparing | null>(null);
  const pendingSessionId = useRef<string | null>(null);
  const startController = useRef<AbortController | null>(null);
  useEffect(() => () => startController.current?.abort(), []);

  const acceptPreparation = useCallback((value: PracticePreparing) => {
    pendingSessionId.current = value.sessionId;
    setPreparation(value);
    if (['FAILED', 'CANCELLED'].includes(value.preparationStatus)) {
      setMessage(value.message);
      setPhase('unavailable');
    } else {
      setPhase('starting');
    }
  }, []);

  const loadOverview = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/courses/${courseId}/practice`);
      if (res.ok) setOverview((await res.json()) as Overview);
    } catch {
      /* non-fatal. The picker still works */
    }
  }, [courseId]);

  useEffect(() => {
    void (async () => {
      await loadOverview();
    })();
  }, [loadOverview]);

  const startKind = useCallback(
    async (kind: string, focusTargetId?: string | null) => {
      const notesScope = courseNotesOnly && !focusTargetId && !initialLearningSelection;
      if (kind === 'VOCAB' && !focusTargetId) {
        const query = new URLSearchParams({ course: courseId });
        if (notesScope) query.set('scope', 'notes');
        router.push(`/learn/vocabulary?${query.toString()}`);
        return;
      }
      setPhase('starting');
      setSelectedKind(kind);
      setError('');
      setMessage('');
      setPreparation(null);
      const controller = new AbortController();
      startController.current?.abort();
      startController.current = controller;
      const requestId = crypto.randomUUID();
      pendingSessionId.current = requestId;
      try {
        const res = await fetch(`/api/v1/courses/${courseId}/practice`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            startPracticeRequestSchema.parse({
              kind,
              requestId,
              ...(focusTargetId ? { focusTargetId } : {}),
              ...(initialLearningSelection ? { learningSelection: initialLearningSelection } : {}),
              ...(notesScope ? { courseNotesOnly: true } : {}),
            })
          ),
          signal: controller.signal,
        });
        const body: unknown = await res.json();
        if (controller.signal.aborted || startController.current !== controller) return;
        if (!res.ok) {
          setError(readPracticeError(body));
          setPhase('overview');
          return;
        }
        const data = startPracticeResponseSchema.parse(body);
        if (data.status === 'unavailable') {
          setMessage(
            UNAVAILABLE_COPY[data.reason] ?? 'Practice is not available yet for this skill.'
          );
          setPhase('unavailable');
          return;
        }
        if (data.status === 'preparing') {
          acceptPreparation(data);
          return;
        }
        setStart(data);
        setPhase('running');
      } catch {
        // An abort is the learner cancelling; cancelPractice already reset the
        // panel, so there is nothing to report.
        if (controller.signal.aborted || startController.current !== controller) return;
        setError('The request acknowledgement was lost. Check whether this attempt was saved.');
      } finally {
        if (startController.current === controller) startController.current = null;
      }
    },
    [courseId, courseNotesOnly, acceptPreparation, initialLearningSelection, router]
  );

  const [deletingId, setDeletingId] = useState<string | null>(null);

  /// Discarding a session the learner does not intend to finish. The row goes
  /// immediately; a failure puts it back by reloading the overview.
  const deleteSession = useCallback(
    async (sessionId: string, label: string) => {
      if (!window.confirm(`Delete this ${label} session? Its answers and recordings go with it.`)) {
        return;
      }

      setDeletingId(sessionId);
      setError('');
      try {
        const res = await fetch(`/api/v1/practice/${sessionId}`, {
          method: 'DELETE',
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          setError(body.error ?? 'Could not delete that session. Please try again.');
        }
      } catch {
        setError('Network error. Please try again.');
      } finally {
        setDeletingId(null);
        void loadOverview();
      }
    },
    [loadOverview]
  );

  const resumeSession = useCallback(
    async (sessionId: string) => {
      setError('');
      setMessage('');
      setPhase('opening');
      const controller = new AbortController();
      startController.current?.abort();
      startController.current = controller;
      try {
        const res = await fetch(`/api/v1/practice/${encodeURIComponent(sessionId)}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setError('That session could not be reopened. Start a new one.');
          setPhase('overview');
          void loadOverview();
          return;
        }
        const data = (await res.json()) as StartResponse;
        if (controller.signal.aborted) return;
        if (data.status === 'preparing') {
          acceptPreparation(data);
          return;
        }
        if (data.status === 'unavailable') {
          setMessage(UNAVAILABLE_COPY[data.reason] ?? 'Practice is unavailable.');
          setPhase('unavailable');
          return;
        }
        setStart(data);
        setPhase('running');
      } catch {
        if (controller.signal.aborted) return;
        setError('Network error. Please try again.');
        setPhase('overview');
      } finally {
        if (startController.current === controller) startController.current = null;
      }
    },
    [loadOverview, acceptPreparation]
  );

  const cancelPractice = useCallback(
    async (recover = false) => {
      const sessionId = pendingSessionId.current;
      if (
        recover &&
        !window.confirm(
          'An interrupted provider request may have incurred charges. Recover this attempt after execution cleanup is confirmed?'
        )
      )
        return;
      startController.current?.abort();
      startController.current = null;
      if (!sessionId) {
        setPhase('overview');
        return;
      }
      try {
        const response = await fetch(`/api/v1/practice/${sessionId}/generation`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: recover ? 'recover' : 'cancel',
            ...(recover ? { acknowledgeUnknownOutcome: true } : {}),
          }),
        });
        const result = await response.json();
        if (!response.ok) {
          setError(result.error ?? 'Could not cancel practice generation.');
          return;
        }
        acceptPreparation(result as PracticePreparing);
      } catch {
        setError('Could not confirm cancellation. Reopen this saved attempt to check its status.');
      }
    },
    [acceptPreparation]
  );

  const checkPreparation = useCallback(
    async (isActive: () => boolean = () => true) => {
      const sessionId = pendingSessionId.current;
      if (!sessionId) return;
      try {
        const response = await fetch(`/api/v1/practice/${sessionId}`);
        const data = (await response.json()) as StartResponse & {
          error?: string;
        };
        if (!isActive()) return;
        if (!response.ok) {
          setError(data.error ?? 'Could not check saved practice generation.');
          return;
        }
        setError('');
        if (data.status === 'preparing') {
          acceptPreparation(data);
          return;
        }
        if (data.status === 'unavailable') {
          setMessage(UNAVAILABLE_COPY[data.reason] ?? 'Practice is unavailable.');
          setPhase('unavailable');
          return;
        }
        setPreparation(null);
        setStart(data);
        setPhase('running');
      } catch {
        if (isActive())
          setError(
            'Could not check generation. Reopen the saved attempt or check its status again.'
          );
      }
    },
    [acceptPreparation]
  );

  useEffect(() => {
    if (phase !== 'starting' || !preparation) return;
    if (preparation.preparationStatus === 'UNRESOLVED') return;
    let active = true;
    const timer = window.setTimeout(() => void checkPreparation(() => active), 1500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [phase, preparation, checkPreparation]);

  useEffect(() => {
    if (!initialSessionId || autoStarted.current) return;
    const timer = window.setTimeout(() => {
      if (autoStarted.current) return;
      autoStarted.current = true;
      void resumeSession(initialSessionId);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialSessionId, resumeSession]);

  useEffect(() => {
    if (initialSessionId || !initialFocusTargetId || autoStarted.current) return;
    const kind = initialAutoMode === 'sentences' ? 'READING' : 'FULL';
    const timer = window.setTimeout(() => {
      if (autoStarted.current) return;
      autoStarted.current = true;
      void startKind(kind, initialFocusTargetId);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialAutoMode, initialFocusTargetId, initialSessionId, startKind]);

  useEffect(() => {
    if (initialSessionId || !initialKind || initialFocusTargetId || autoStarted.current) return;
    const normalizedKind = initialKind.toUpperCase();
    if (!KINDS.some((item) => item.kind === normalizedKind)) return;
    const timer = window.setTimeout(() => {
      if (autoStarted.current) return;
      autoStarted.current = true;
      void startKind(normalizedKind);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialFocusTargetId, initialKind, initialSessionId, startKind]);

  function backToOverview() {
    autoStarted.current = true;
    startController.current?.abort();
    startController.current = null;
    setStart(null);
    setPreparation(null);
    setPhase('overview');
    void loadOverview();
  }

  if (phase === 'opening') {
    return (
      <div className={styles.root}>
        <p role="status">Opening saved practice…</p>
        <button type="button" className={styles.linkButton} onClick={backToOverview}>
          Back to practice menu
        </button>
      </div>
    );
  }

  if (phase === 'running' && start) {
    return (
      <div className={styles.root}>
        <header className={styles.runHeader}>
          <button
            type="button"
            className={styles.backLink}
            onClick={backToOverview}
            aria-label="Back to practice menu"
          >
            ← Practice menu
          </button>
        </header>
        {initialLearningSelection && (
          <p role="status">
            Focused practice at {initialLearningSelection.level}. Your course level stays the same.
          </p>
        )}
        {start.courseNotesOnly && (
          <p role="status">
            Course notes refresher. Focused only on your saved notes and uploaded materials.
          </p>
        )}
        <PracticeRunner courseId={courseId} start={start} onDone={onComplete ?? backToOverview} />
      </div>
    );
  }

  const dueBadge: Record<string, number | undefined> = {
    FULL: overview
      ? overview.due.vocab + overview.due.grammar + (overview.due.objectives ?? 0)
      : undefined,
    VOCAB: overview?.due.vocab,
    GRAMMAR: overview ? overview.due.grammar + (overview.due.bySkill?.GRAMMAR ?? 0) : undefined,
    READING: overview?.due.bySkill?.READING,
    WRITING: overview?.due.bySkill?.WRITING,
    LISTENING: overview?.due.bySkill?.LISTENING,
    SPEAKING: overview?.due.bySkill?.SPEAKING,
  };

  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <h2 className={styles.courseName}>{courseName}</h2>
        {initialLearningSelection && (
          <p role="status">
            Focused practice at {initialLearningSelection.level}. Your course level stays the same.
          </p>
        )}
        <p className={styles.subtitle}>
          {courseNotesOnly
            ? 'Focused only on your saved course notes and uploaded materials.'
            : 'Quick, ungated review. Separate from your graded classes.'}
        </p>
        {canToggleScope && (
          <div className={styles.scopeToggle} role="group" aria-label="Practice scope">
            <button
              type="button"
              className={`${styles.scopeOption} ${!courseNotesOnly ? styles.scopeActive : ''}`}
              aria-pressed={!courseNotesOnly}
              disabled={phase === 'starting'}
              onClick={() => setCourseNotesOnly(false)}
            >
              Course review
            </button>
            <button
              type="button"
              className={`${styles.scopeOption} ${courseNotesOnly ? styles.scopeActive : ''}`}
              aria-pressed={courseNotesOnly}
              disabled={phase === 'starting'}
              onClick={() => setCourseNotesOnly(true)}
            >
              Course notes only
            </button>
          </div>
        )}
      </header>

      {phase === 'starting' && (
        <div className={styles.startingPanel} role="status" aria-live="polite">
          <SottoSpinner size="medium" ariaLabel="Building practice" />
          <div>
            <p className={styles.startingTitle}>Building {kindLabel(selectedKind)} practice</p>
            <p className={styles.startingText}>
              {preparation?.message ?? 'Saving your practice request.'}
            </p>
            <button
              type="button"
              className={styles.cancelButton}
              onClick={() => void cancelPractice(preparation?.preparationStatus === 'UNRESOLVED')}
            >
              {preparation?.preparationStatus === 'UNRESOLVED'
                ? 'Recover interrupted attempt'
                : 'Cancel generation'}
            </button>
            {error && (
              <button
                type="button"
                className={styles.cancelButton}
                onClick={() => void checkPreparation()}
              >
                Check saved status
              </button>
            )}
            <button type="button" className={styles.linkButton} onClick={backToOverview}>
              Practice menu
            </button>
          </div>
        </div>
      )}

      {phase === 'unavailable' && (
        <p className={styles.notice} role="status">
          {message}{' '}
          <button type="button" className={styles.linkButton} onClick={() => setPhase('overview')}>
            Pick another
          </button>
        </p>
      )}

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      {phase === 'overview' && canToggleScope && !courseNotesOnly && (
        <PracticePlan courseId={courseId} start={(kind) => void startKind(kind)} />
      )}

      <ul className={styles.kindList} role="list">
        {KINDS.map(({ kind, label, blurb }) => {
          const due = courseNotesOnly ? undefined : dueBadge[kind];
          return (
            <li key={kind}>
              <button
                type="button"
                className={styles.kindCard}
                onClick={() => void startKind(kind)}
                disabled={phase === 'starting'}
                aria-busy={phase === 'starting'}
                aria-label={`Practice ${label}${due ? `, ${due} due` : ''}`}
              >
                <span className={styles.kindLabel}>{label}</span>
                <span className={styles.kindBlurb}>{blurb}</span>
                {due !== undefined && due > 0 && (
                  <span className={styles.dueBadge} aria-hidden="true">
                    {due} due
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>

      {overview && overview.recent.length > 0 && (
        <section className={styles.recent} aria-labelledby="recent-practice-heading">
          <h3 id="recent-practice-heading" className={styles.recentHeading}>
            Practice sessions
          </h3>
          <ul className={styles.recentList} role="list">
            {overview.recent.map((session) => {
              const state = sessionState(session);
              const label = sessionLabel(session);
              const started = sessionStart(session.startedAt) || 'Started earlier';
              const matching = overview.recent.filter(
                (other) =>
                  sessionLabel(other) === label &&
                  (sessionStart(other.startedAt) || 'Started earlier') === started
              );
              const ordinal =
                matching.length > 1
                  ? ` · ${matching.findIndex((other) => other.id === session.id) + 1} of ${matching.length}`
                  : '';
              const description = `${label}, ${started}${ordinal}`;
              const completed = session.status === 'COMPLETED';
              return (
                <li key={session.id} className={styles.recentRow}>
                  <span className={styles.recentKind}>{label}</span>
                  <time
                    className={styles.recentTime}
                    dateTime={session.startedAt}
                    suppressHydrationWarning
                  >
                    {started}
                    {ordinal}
                  </time>
                  <span className={`${styles.badge} ${styles[state.tone]}`}>{state.label}</span>
                  {session.score !== null && (
                    <span className={styles.recentScore}>{Math.round(session.score * 100)}%</span>
                  )}
                  {
                    <button
                      type="button"
                      className={styles.resumeButton}
                      onClick={() => void resumeSession(session.id)}
                      disabled={phase === 'starting' || deletingId === session.id}
                      aria-label={`${completed ? 'View results for' : 'Resume'} ${description} practice`}
                    >
                      {completed ? 'View results' : 'Resume'}
                    </button>
                  }
                  <button
                    type="button"
                    className={styles.deleteButton}
                    onClick={() => void deleteSession(session.id, description)}
                    disabled={deletingId === session.id}
                    aria-label={`Delete ${description} session`}
                  >
                    {deletingId === session.id ? 'Deleting…' : 'Delete'}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

function kindLabel(kind: string | null): string {
  return KINDS.find((item) => item.kind === kind)?.label ?? 'your';
}

function sessionLabel(session: Overview['recent'][number]): string {
  if (session.kind !== 'VOCAB') return kindLabel(session.kind);
  const labels: Record<string, string> = {
    GENERATED: 'Vocabulary · Exercises',
    FLASHCARDS: 'Vocabulary · Flashcards',
    MEANING_RECALL: 'Vocabulary · Remember the meaning',
    WORD_RECALL: 'Vocabulary · Find the word',
    LISTENING_RECALL: 'Vocabulary · Listen and remember',
  };
  return labels[session.vocabularyFormat ?? ''] ?? 'Vocabulary';
}

function sessionStart(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `Started ${date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })}`;
}

function readPracticeError(data: unknown): string {
  if (
    data !== null &&
    typeof data === 'object' &&
    'error' in data &&
    typeof data.error === 'string'
  )
    return data.error;
  return 'Could not start practice. Try again.';
}
