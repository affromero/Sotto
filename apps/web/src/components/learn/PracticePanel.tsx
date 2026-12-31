'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronRight,
  Headphones,
  History,
  Layers,
  ListChecks,
  Mic,
  PenLine,
  SpellCheck,
  Trash2,
} from 'lucide-react';
import { SottoSpinner } from '@/components/ui/SottoSpinner';
import { PracticeRunner, type PracticeStart } from './PracticeRunner';
import { PracticePlan } from './plan/PracticePlan';
import styles from './PracticePanel.module.css';
import type { PracticePreparing, LearningSkill } from '@sotto/shared';
import {
  startPracticeRequestSchema,
  startPracticeResponseSchema,
  vocabularyStudyModeSchema,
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

const KINDS = [
  {
    kind: 'FULL',
    label: 'Full catch-up',
    blurb: 'Practice several skills together',
    icon: ListChecks,
  },
  {
    kind: 'VOCAB',
    label: 'Vocabulary',
    blurb: 'Flashcards and recall',
    icon: Layers,
  },
  { kind: 'GRAMMAR', label: 'Grammar', blurb: 'Use patterns in context', icon: SpellCheck },
  {
    kind: 'READING',
    label: 'Reading',
    blurb: 'Read a short passage',
    icon: BookOpen,
  },
  {
    kind: 'LISTENING',
    label: 'Listening',
    blurb: 'Listen for key details',
    icon: Headphones,
  },
  { kind: 'SPEAKING', label: 'Speaking', blurb: 'Get pronunciation feedback', icon: Mic },
  {
    kind: 'WRITING',
    label: 'Writing',
    blurb: 'Write a reply and get feedback',
    icon: PenLine,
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

type SessionState = {
  label: string;
  tone: 'progress' | 'passed' | 'done';
  action: 'Resume' | 'View status' | 'View results';
};

function sessionState(session: Overview['recent'][number]): SessionState {
  if (session.status === 'ACTIVE')
    return { label: 'In progress', tone: 'progress', action: 'Resume' };
  if (session.status === 'GENERATING')
    return { label: 'Preparing', tone: 'progress', action: 'Resume' };
  if (session.status === 'FAILED')
    return { label: 'Generation failed', tone: 'done', action: 'View status' };
  if (session.status === 'CANCELLED')
    return { label: 'Cancelled', tone: 'done', action: 'View status' };
  if ((session.score ?? 0) >= PASS_SCORE)
    return { label: 'Passed', tone: 'passed', action: 'View results' };
  return { label: 'Done', tone: 'done', action: 'View results' };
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
  const courseHeading = useId();
  const historyHeading = useId();
  const autoStarted = useRef(false);
  const canToggleScope = !initialFocusTargetId && !initialLearningSelection;
  const [courseNotesOnly, setCourseNotesOnly] = useState(
    Boolean(initialCourseNotesOnly && canToggleScope)
  );
  const [overview, setOverview] = useState<Overview | null>(null);
  const [overviewUnavailable, setOverviewUnavailable] = useState(false);
  const [phase, setPhase] = useState<Phase>(initialSessionId ? 'opening' : 'overview');
  const [start, setStart] = useState<PracticeStart | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [selectedKind, setSelectedKind] = useState<string | null>(null);
  const [preparation, setPreparation] = useState<PracticePreparing | null>(null);
  const pendingSessionId = useRef<string | null>(null);
  const overviewController = useRef<AbortController | null>(null);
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
    overviewController.current?.abort();
    const controller = new AbortController();
    overviewController.current = controller;
    const { signal } = controller;
    try {
      const res = await fetch(`/api/v1/courses/${courseId}/practice`, { signal });
      if (!res.ok) throw new Error('Practice overview unavailable');
      const next: Overview = await res.json();
      if (signal.aborted) return;
      setOverview(next);
      setOverviewUnavailable(false);
    } catch {
      if (signal.aborted) return;
      setOverview(null);
      setOverviewUnavailable(true);
    }
  }, [courseId]);

  useEffect(() => {
    void (async () => {
      await loadOverview();
    })();
    return () => overviewController.current?.abort();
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
            <ArrowLeft size={18} aria-hidden="true" />
            Practice menu
          </button>
          <h2 className={styles.courseName}>{courseName}</h2>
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

  const reviewCounts: Record<string, number | undefined> = {
    FULL: overview
      ? overview.due.vocab + overview.due.grammar + (overview.due.objectives ?? 0)
      : undefined,
    GRAMMAR: overview ? overview.due.grammar + (overview.due.bySkill?.GRAMMAR ?? 0) : undefined,
    READING: overview?.due.bySkill?.READING,
    WRITING: overview?.due.bySkill?.WRITING,
    LISTENING: overview?.due.bySkill?.LISTENING,
    SPEAKING: overview?.due.bySkill?.SPEAKING,
  };

  return (
    <section className={`${styles.root} ${styles.overview}`} aria-labelledby={courseHeading}>
      <header className={styles.header}>
        <h2 id={courseHeading} className={styles.courseName}>
          {courseName}
        </h2>
        {overview && overview.recent.length > 0 && (
          <a
            className={styles.historyLink}
            href={`#${historyHeading}`}
            aria-label={`History for ${courseName}`}
          >
            <History size={17} aria-hidden="true" />
            History
          </a>
        )}
        {canToggleScope && (
          <div className={styles.scopeToggle} role="group" aria-label="Practice scope">
            <button
              type="button"
              aria-pressed={!courseNotesOnly}
              disabled={phase === 'starting'}
              onClick={() => setCourseNotesOnly(false)}
            >
              Course review
            </button>
            <button
              type="button"
              aria-pressed={courseNotesOnly}
              disabled={phase === 'starting'}
              onClick={() => setCourseNotesOnly(true)}
            >
              Course notes only
            </button>
          </div>
        )}
      </header>

      {initialLearningSelection && (
        <p className={styles.notice} role="status">
          Focused practice at {initialLearningSelection.level}. Your course level stays the same.
        </p>
      )}
      {courseNotesOnly && (
        <p className={styles.notice} role="status">
          New exercises use only your saved notes and uploaded materials.
        </p>
      )}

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

      {overviewUnavailable && phase === 'overview' && (
        <p className={styles.notice} role="alert">
          Couldn’t load your review counts or saved sessions.{' '}
          <button type="button" className={styles.linkButton} onClick={() => void loadOverview()}>
            Retry
          </button>
        </p>
      )}

      <div className={styles.menu}>
        <div className={styles.skills}>
          <ul className={styles.kindList} role="list" aria-label="Practice options">
            {KINDS.map(({ kind, label, blurb, icon: Icon }) => {
              const count = courseNotesOnly ? undefined : reviewCounts[kind];
              const full = kind === 'FULL';
              const Arrow = full ? ArrowRight : ChevronRight;
              return (
                <li key={kind} data-skill={kind}>
                  <button
                    type="button"
                    className={full ? styles.catchUp : styles.skill}
                    onClick={() => void startKind(kind)}
                    disabled={phase === 'starting'}
                    aria-busy={phase === 'starting'}
                    aria-label={`Practice ${label}${count ? `, ${count} to review` : ''}`}
                  >
                    <span className={styles.skillIcon}>
                      <Icon size={21} aria-hidden="true" />
                    </span>
                    <span className={styles.kindCopy}>
                      <strong>{label}</strong>
                      {count !== undefined && count > 0 ? (
                        <span className={styles.reviewCount}>{count} to review</span>
                      ) : (
                        <span>{blurb}</span>
                      )}
                    </span>
                    <Arrow size={18} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
          {phase === 'overview' && canToggleScope && !courseNotesOnly && (
            <PracticePlan courseId={courseId} start={(kind) => void startKind(kind)} />
          )}
        </div>

        {overview && overview.recent.length > 0 && (
          <section className={styles.recent} aria-labelledby={`${courseHeading} ${historyHeading}`}>
            <h3 id={historyHeading} tabIndex={-1} className={styles.recentHeading}>
              <History size={20} aria-hidden="true" />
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
                const actionLabel = state.action === 'Resume' ? 'Resume' : `${state.action} for`;
                const actionName = `${actionLabel} ${description} practice`;
                const disabled = phase === 'starting' || deletingId === session.id;
                const dictionarySession =
                  session.kind === 'VOCAB' &&
                  vocabularyStudyModeSchema.safeParse(session.vocabularyFormat).success;
                return (
                  <li key={session.id} className={styles.recentRow}>
                    <div className={styles.sessionInfo}>
                      <strong>{label}</strong>
                      <time dateTime={session.startedAt}>
                        {started}
                        {ordinal}
                      </time>
                    </div>
                    <div className={styles.sessionResult}>
                      <span className={styles[state.tone]}>{state.label}</span>
                      {session.score !== null && <span>{Math.round(session.score * 100)}%</span>}
                    </div>
                    <div className={styles.sessionActions}>
                      {dictionarySession && !disabled ? (
                        <Link
                          className={styles.resumeButton}
                          href={`/learn/vocabulary?${new URLSearchParams({ course: courseId, session: session.id })}`}
                          prefetch={false}
                          aria-label={actionName}
                        >
                          {state.action}
                        </Link>
                      ) : (
                        <button
                          type="button"
                          className={styles.resumeButton}
                          onClick={() => void resumeSession(session.id)}
                          disabled={disabled}
                          aria-label={actionName}
                        >
                          {state.action}
                        </button>
                      )}
                      <button
                        type="button"
                        className={styles.deleteButton}
                        onClick={() => void deleteSession(session.id, description)}
                        disabled={deletingId === session.id}
                        aria-label={`Delete ${description} session`}
                        title="Delete session"
                      >
                        {deletingId === session.id ? (
                          'Deleting…'
                        ) : (
                          <Trash2 size={17} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </section>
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
  return `Started ${date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`;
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
