'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowUp, ChevronDown, Layers, RotateCcw, Search } from 'lucide-react';
import {
  dictionaryResponseSchema,
  vocabularyStudyRequestSchema,
  vocabularyStudySessionSchema,
  type VocabularyStudyMode,
  type VocabularyStudySession,
  type VocabularySupport,
} from '@sotto/shared';
import { recommendedVocabularyMode } from '@/lib/vocabulary/study-state';
import { STUDY_MODES, VocabularyStudyRunner } from './VocabularyStudyRunner';
import { VocabularySupportSettings } from './VocabularySupportSettings';
import {
  MeaningEditor,
  WordDetails,
  canStudy,
  formatReviewDate,
  type MeaningWord,
} from './WordDetails';
import { VocabularyImports } from './VocabularyImports';
import { VocabularyRefill } from './VocabularyRefill';
import styles from './VocabularyStudio.module.css';

type Dictionary = ReturnType<typeof dictionaryResponseSchema.parse> & { notesOnly: boolean };
type Admission = ReturnType<typeof vocabularyStudyRequestSchema.parse>;
type Scope = { courseId: string; profileId: string };
type Choices = { mode: VocabularyStudyMode; selected: string[] };
type StudioProps = Scope & {
  courseName: string;
  coursePicker?: ReactNode;
  support: VocabularySupport | null;
  sessionId?: string;
  initialCourseNotesOnly?: boolean;
  initialWord?: MeaningWord;
};

const STATES = {
  all: 'All words',
  unseen: 'Unseen',
  learning: 'Learning',
  due: 'Due',
  strong: 'Strong',
};
const STATE_LABELS = {
  unseen: 'Unseen',
  introduced: 'Studied, unassessed',
  learning: 'Learning',
  due: 'Review due',
  strong: 'Strong',
};
const SWIPE_NOTICE =
  'After the last new word, Sotto sends recent words to your model for an automatic refill. Fees may apply.';

function verifyStudy(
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

export function VocabularyStudio(props: StudioProps) {
  return <CourseVocabulary key={JSON.stringify([props.courseId, props.profileId])} {...props} />;
}

function vocabularyHref(courseId: string, sessionId?: string, notes = false) {
  const query = new URLSearchParams({ course: courseId });
  if (sessionId) query.set('session', sessionId);
  if (notes) query.set('scope', 'notes');
  return `/learn/vocabulary?${query}`;
}

function CourseVocabulary(props: StudioProps) {
  const { courseId, sessionId, initialCourseNotesOnly } = props;
  const router = useRouter();
  const [support, setSupport] = useState(props.support);
  const [choices, setChoices] = useState<Choices>(() => ({
    mode: recommendedVocabularyMode(props.support),
    selected: props.initialWord && canStudy(props.initialWord) ? [props.initialWord.id] : [],
  }));
  const [route, setRoute] = useState({ sessionId, initialCourseNotesOnly });
  const [active, setActive] = useState<string | VocabularyStudySession | undefined>(sessionId);
  const heading = useRef<HTMLHeadingElement>(null);
  const wasStudying = useRef(Boolean(sessionId));
  useEffect(() => {
    if (!active && wasStudying.current) heading.current?.focus();
    wasStudying.current = Boolean(active);
  }, [active]);
  const liveStudy = useRef<VocabularyStudySession | null>(null);
  useEffect(() => {
    liveStudy.current = typeof active === 'object' ? active : null;
    return () => {
      liveStudy.current = null;
    };
  }, [active]);

  // Keep the live runner when the URL catches up with a local admission or continuation.
  if (sessionId !== route.sessionId || initialCourseNotesOnly !== route.initialCourseNotesOnly) {
    setRoute({ sessionId, initialCourseNotesOnly });
    if (
      typeof active === 'string' ||
      active?.sessionId !== sessionId ||
      (initialCourseNotesOnly && !active?.courseNotesOnly)
    )
      setActive(sessionId);
  }

  function navigate(next?: VocabularyStudySession, notes = false) {
    setActive(next);
    router.replace(vocabularyHref(courseId, next?.sessionId, notes));
  }

  return (
    <div
      className={styles.root}
      role="region"
      aria-label={active ? `Vocabulary for ${props.courseName}` : 'Vocabulary'}
    >
      {typeof active === 'string' ? (
        <ResumeStudy
          key={active}
          {...props}
          sessionId={active}
          onReady={setActive}
          onBack={() => navigate(undefined, initialCourseNotesOnly)}
        />
      ) : active ? (
        <>
          {active.courseNotesOnly && (
            <p className={styles.scopeNotice} role="status">
              Practicing words from your course notes and uploaded materials.
            </p>
          )}
          <VocabularyStudyRunner
            start={active}
            onDone={() => {
              if (liveStudy.current === active) navigate(undefined, active.courseNotesOnly);
            }}
            onSessionChange={(next) => {
              if (
                liveStudy.current === active &&
                next.sessionId !== active.sessionId &&
                next.courseId === courseId &&
                next.profileId === props.profileId &&
                next.mode === 'FLASHCARDS' &&
                !next.courseNotesOnly &&
                next.focus === active.focus
              )
                navigate(next);
            }}
          />
        </>
      ) : (
        <VocabularyHome
          key={String(initialCourseNotesOnly)}
          {...props}
          heading={heading}
          support={support}
          choices={choices}
          onChoicesChange={setChoices}
          onSupportChange={(next) => {
            setSupport(next);
            setChoices((current) => ({ ...current, mode: recommendedVocabularyMode(next) }));
          }}
          onStart={(next) => navigate(next, next.courseNotesOnly)}
        />
      )}
    </div>
  );
}

function ResumeStudy({
  courseId,
  profileId,
  sessionId,
  initialCourseNotesOnly,
  onReady,
  onBack,
}: StudioProps & {
  sessionId: string;
  onReady: (session: VocabularyStudySession) => void;
  onBack: () => void;
}) {
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function resume() {
      try {
        const response = await fetch(`/api/v1/practice/${encodeURIComponent(sessionId)}`, {
          signal,
          cache: 'no-store',
          headers: { 'x-sotto-expected-profile-id': profileId },
        });
        if (!response.ok) throw new Error('Saved vocabulary study could not be loaded.');
        const session = verifyStudy(
          await response.json(),
          { courseId, profileId },
          {
            requestId: sessionId,
            courseNotesOnly: initialCourseNotesOnly,
          }
        );
        if (!signal.aborted) onReady(session);
      } catch (cause) {
        if (!signal.aborted)
          setError(cause instanceof Error ? cause.message : 'Study could not be loaded.');
      }
    }
    void resume();
    return () => controller.abort();
  }, [courseId, profileId, sessionId, initialCourseNotesOnly, retry, onReady]);
  return (
    <section className={styles.resume}>
      <h1>Vocabulary</h1>
      {error ? (
        <>
          <p role="alert" className={styles.error}>
            {error}
          </p>
          <button
            className={styles.primary}
            onClick={() => {
              setError('');
              setRetry((value) => value + 1);
            }}
          >
            Try again
          </button>
        </>
      ) : (
        <p role="status">Opening your saved practice…</p>
      )}
      <button className={styles.textButton} onClick={onBack}>
        <ArrowLeft size={18} aria-hidden="true" />
        Back to vocabulary
      </button>
    </section>
  );
}

function VocabularyHome({
  heading,
  courseId,
  courseName,
  coursePicker,
  initialWord,
  profileId,
  support,
  initialCourseNotesOnly = false,
  onStart,
  onSupportChange,
  choices,
  onChoicesChange,
}: StudioProps & {
  heading: RefObject<HTMLHeadingElement | null>;
  onStart: (session: VocabularyStudySession) => void;
  onSupportChange: (next: VocabularySupport | null) => void;
  choices: Choices;
  onChoicesChange: (next: Choices) => void;
}) {
  const [dictionary, setDictionary] = useState<Dictionary | null>(null);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [state, setState] = useState('all');
  const [page, setPage] = useState(1);
  const [courseNotesOnly, setCourseNotesOnly] = useState(initialCourseNotesOnly);
  const [linkedWord, setLinkedWord] = useState(
    initialWord && !canStudy(initialWord) ? initialWord : undefined
  );
  const { mode } = choices;
  const counts = dictionary?.counts;
  const selected = courseNotesOnly || counts?.hasStudyWords === false ? [] : choices.selected;
  const preferred = recommendedVocabularyMode(support);
  const [customOpen, setCustomOpen] = useState(
    initialCourseNotesOnly || selected.length > 0 || mode !== preferred
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<Admission | null>(null);
  const admission = useRef<AbortController | null>(null);
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh((value) => value + 1), []);
  const base = `/api/v1/courses/${encodeURIComponent(courseId)}/vocabulary`;
  const filtered = Boolean(search || state !== 'all');
  const total = counts?.total;
  const importing = dictionary?.materials.some((material) =>
    ['PENDING', 'ACTIVE'].includes(material.status)
  );
  const locked = pending !== null;
  const resumeSessionId =
    dictionary?.notesOnly === courseNotesOnly ? dictionary.resumeSessionId : undefined;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const query = new URLSearchParams({ search, state, page: String(page) });
        if (courseNotesOnly) query.set('scope', 'notes');
        const response = await fetch(`${base}?${query}`, {
          signal,
          headers: { 'x-sotto-expected-profile-id': profileId },
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? 'Dictionary could not be loaded.');
        const parsed = dictionaryResponseSchema.safeParse(data);
        if (!parsed.success) throw new Error('The dictionary could not be verified.');
        if (signal.aborted) return;
        setDictionary((previous) => {
          const next = parsed.data;
          // A search total is only a count of matches, even with older servers.
          const total =
            next.counts.total ?? (search || state !== 'all' ? previous?.counts.total : next.total);
          return { ...next, notesOnly: courseNotesOnly, counts: { ...next.counts, total } };
        });
        setLoadError('');
      } catch (cause) {
        if (!signal.aborted)
          setLoadError(cause instanceof Error ? cause.message : 'Dictionary could not be loaded.');
      }
    }
    const timer = setTimeout(() => void load(), search ? 200 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [base, profileId, search, state, page, courseNotesOnly, refresh]);

  useEffect(() => {
    if (!importing) return;
    const timer = setTimeout(reload, 4000);
    return () => clearTimeout(timer);
  }, [dictionary, importing, reload]);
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
    } catch (cause) {
      if (!signal.aborted)
        setError(cause instanceof Error ? cause.message : 'The response was lost. Try again.');
    } finally {
      if (!signal.aborted) {
        admission.current = null;
        setBusy(false);
      }
    }
  }

  const custom = {
    mode,
    ...(courseNotesOnly
      ? { courseNotesOnly: true }
      : selected.length
        ? { wordIds: selected }
        : mode === 'FLASHCARDS'
          ? { focus: 'SWIPE' as const }
          : {}),
  };
  const due = counts?.due ?? 0;
  const reviewSize = Math.min(due, 8);
  const delayed = counts?.delayedRecall;
  const empty = total === 0 && !selected.length;
  const needsMeanings = !empty && counts?.hasStudyWords === false;
  const addingMeaning = courseNotesOnly ? undefined : linkedWord;
  const onlyWord = needsMeanings && total === 1 ? dictionary?.words[0] : undefined;
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const defineButton = useRef<HTMLButtonElement>(null);
  const showingEditor = Boolean(addingMeaning && dictionary);
  useEffect(() => {
    if (showingEditor) editorHeading.current?.focus();
  }, [showingEditor]);
  const showSelectionHelp = !selected.length && dictionary?.words.some(canStudy);
  const selectedWord = initialWord && selected.length === 1 && selected[0] === initialWord.id;

  return (
    <>
      <header className={styles.header}>
        <Link href="/learn" className={styles.back}>
          <ArrowLeft size={18} aria-hidden="true" />
          Back to courses
        </Link>
        <div className={styles.course}>
          <div>
            <h1 ref={heading} tabIndex={-1}>
              Vocabulary
            </h1>
            {coursePicker ?? <p>{courseName}</p>}
          </div>
          <Image
            className={styles.mobileArt}
            src="/illustrations/vocabulary.webp"
            alt=""
            width={90}
            height={60}
            unoptimized
          />
        </div>
      </header>
      {loadError && (
        <div className={styles.feedback}>
          <p role="alert" className={styles.error}>
            {loadError}
          </p>
          <button className={styles.secondary} onClick={reload}>
            Reload dictionary
          </button>
        </div>
      )}
      {!dictionary && !loadError && <p role="status">Loading your dictionary…</p>}
      {(dictionary || courseNotesOnly) && (
        <section className={styles.practice} aria-label="Vocabulary practice">
          {addingMeaning && (
            <div className={styles.overview} id="add-meaning" tabIndex={-1}>
              <div>
                {addingMeaning.lemma.trim() ? (
                  <>
                    <h2 ref={editorHeading} tabIndex={-1}>
                      Add a meaning for <bdi>{addingMeaning.lemma}</bdi>
                    </h2>
                    <MeaningEditor
                      word={addingMeaning}
                      base={base}
                      profileId={profileId}
                      onCancel={() => {
                        setLinkedWord(undefined);
                        requestAnimationFrame(() =>
                          (defineButton.current ?? heading.current)?.focus()
                        );
                      }}
                      onSaved={() => {
                        setLinkedWord(undefined);
                        if (initialWord?.id === addingMeaning.id) {
                          onChoicesChange({ mode, selected: [addingMeaning.id] });
                          setCustomOpen(true);
                        }
                        reload();
                        heading.current?.focus();
                      }}
                    />
                  </>
                ) : (
                  <p>This entry has no word to practice.</p>
                )}
              </div>
            </div>
          )}
          {resumeSessionId && !locked && !selectedWord && (
            <Link
              href={vocabularyHref(courseId, resumeSessionId, courseNotesOnly)}
              prefetch={false}
              className={styles.back}
            >
              Resume unfinished session
            </Link>
          )}
          {selectedWord ? (
            <div className={styles.overview}>
              <h2>
                Practice <bdi>{initialWord.lemma}</bdi>
              </h2>
              <button
                className={styles.primary}
                disabled={locked}
                onClick={() => void begin(custom)}
              >
                Practice selection
              </button>
            </div>
          ) : (
            !courseNotesOnly &&
            !addingMeaning && (
              <div className={styles.overview}>
                <div>
                  {empty || needsMeanings ? (
                    <>
                      <h2>
                        {importing
                          ? 'Adding your words'
                          : needsMeanings
                            ? 'Add a meaning to start'
                            : 'Your first words'}
                      </h2>
                      {importing ? (
                        <p>We’re looking for vocabulary in your course materials.</p>
                      ) : (
                        <>
                          {onlyWord?.lemma.trim() ? (
                            <div className={styles.actions}>
                              <button
                                className={styles.secondary}
                                ref={defineButton}
                                onClick={() => setLinkedWord(onlyWord)}
                              >
                                Define <bdi>{onlyWord.lemma}</bdi>
                              </button>
                            </div>
                          ) : (
                            <p>
                              {needsMeanings
                                ? 'Choose a word in your dictionary below, or prepare a new set.'
                                : 'Start a set here or add words from your course materials.'}
                            </p>
                          )}
                          <VocabularyRefill
                            courseId={courseId}
                            profileId={profileId}
                            swipe
                            autoPrepare={false}
                            onContinue={onStart}
                          />
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <h2>
                        {due > 0 && <span>{due} due</span>}
                        {counts?.unseen
                          ? `${due > 0 ? ' · ' : ''}${counts.unseen} new ${counts.unseen === 1 ? 'word' : 'words'}`
                          : !due && 'Keep practicing'}
                      </h2>
                      {due > 0 ? (
                        <p id="due-help">
                          {preferred === 'WORD_RECALL'
                            ? `Write ${reviewSize} ${due === 1 ? 'word from its meaning' : 'words from their meanings'}.`
                            : preferred === 'LISTENING_RECALL'
                              ? `Listen to ${reviewSize} ${due === 1 ? 'word and type its meaning' : 'words and type their meanings'}.`
                              : `Type the ${due === 1 ? 'meaning of 1 word' : `meanings of ${reviewSize} words`}.`}
                        </p>
                      ) : (
                        <p>Swipe through new words first, then revisit familiar ones.</p>
                      )}
                      <div className={styles.actions}>
                        {due > 0 && (
                          <button
                            className={styles.primary}
                            aria-describedby="due-help"
                            disabled={locked}
                            onClick={() => void begin({ mode: preferred, focus: 'DUE' })}
                          >
                            <RotateCcw size={18} aria-hidden="true" />
                            Review due
                          </button>
                        )}
                        <button
                          className={due ? styles.secondary : styles.primary}
                          aria-describedby="swipe-help"
                          disabled={locked}
                          onClick={() => void begin({ mode: 'FLASHCARDS', focus: 'SWIPE' })}
                        >
                          <Layers size={19} aria-hidden="true" />
                          Swipe words
                        </button>
                      </div>
                      <p className={styles.caption} id="swipe-help">
                        {SWIPE_NOTICE}
                      </p>
                      {!due && counts?.nextDueAt && (
                        <p className={styles.caption}>
                          Next review {formatReviewDate(counts.nextDueAt)}
                        </p>
                      )}
                    </>
                  )}
                  {delayed && delayed.total > 0 && (
                    <p className={styles.recall}>
                      You recalled {delayed.correct} of {delayed.total} after a day or more.
                    </p>
                  )}
                </div>
                <Image
                  className={styles.illustration}
                  src="/illustrations/vocabulary.webp"
                  alt=""
                  width={210}
                  height={140}
                  unoptimized
                />
              </div>
            )
          )}
          <details
            className={styles.custom}
            id="custom-practice"
            open={customOpen}
            onToggle={(event) => setCustomOpen(event.currentTarget.open)}
          >
            <summary>
              Custom practice
              <ChevronDown size={18} aria-hidden="true" />
            </summary>
            <fieldset className={styles.modes} disabled={locked}>
              <legend>Practice mode</legend>
              {Object.entries(STUDY_MODES).map(([key, value]) => (
                <label className={styles.mode} key={key}>
                  <input
                    type="radio"
                    name="vocabulary-mode"
                    value={key}
                    checked={mode === key}
                    onChange={() => onChoicesChange({ selected, mode: key as VocabularyStudyMode })}
                  />
                  {value.title}
                </label>
              ))}
            </fieldset>
            <label className={styles.mode}>
              <input
                type="checkbox"
                checked={courseNotesOnly}
                disabled={locked}
                onChange={(event) => {
                  setCourseNotesOnly(event.target.checked);
                  setLinkedWord(undefined);
                  onChoicesChange({ mode, selected: [] });
                }}
              />
              Course notes only
            </label>
            <p>
              {empty || needsMeanings
                ? courseNotesOnly
                  ? 'Practice needs a word from your course notes with a meaning.'
                  : 'Practice needs a word and its meaning.'
                : courseNotesOnly
                  ? 'Practice a set from your saved course notes and uploaded materials.'
                  : selected.length
                    ? `Practice only the ${selected.length} ${selected.length === 1 ? 'word' : 'words'} you checked.`
                    : mode === 'FLASHCARDS'
                      ? `Swipe through new words first. ${SWIPE_NOTICE}`
                      : 'Practice a mix of due and new words, or check individual words below.'}
            </p>
            {!selected.length && (
              <button
                className={styles.primary}
                disabled={locked || empty || needsMeanings || !dictionary}
                onClick={() => void begin(custom)}
              >
                {courseNotesOnly ? 'Practice course notes' : 'Start practice'}
              </button>
            )}
          </details>
          {(busy || error) && (
            <div className={styles.feedback}>
              {busy ? (
                <p role="status">Opening practice…</p>
              ) : (
                <>
                  <p role="alert" className={styles.error}>
                    {error}
                  </p>
                  {pending && (
                    <button className={styles.primary} onClick={() => void begin(pending)}>
                      Retry saved attempt
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      )}
      {dictionary && (
        <>
          <section aria-label="Dictionary" className={styles.dictionary}>
            <div className={styles.title}>
              <h2>Dictionary</h2>
              <span role="status">
                {filtered
                  ? `${dictionary.total} ${dictionary.total === 1 ? 'result' : 'results'}`
                  : `${total} ${total === 1 ? 'word' : 'words'}`}
              </span>
            </div>
            <div className={styles.tools}>
              <label className={styles.search}>
                <Search size={18} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Find a word"
                  placeholder="Word or meaning"
                  value={search}
                  maxLength={100}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setPage(1);
                  }}
                />
              </label>
              <label className={styles.filter}>
                <select
                  value={state}
                  aria-label="Show"
                  onChange={(event) => {
                    setState(event.target.value);
                    setPage(1);
                  }}
                >
                  {Object.entries(STATES).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
                <ChevronDown size={16} aria-hidden="true" />
              </label>
            </div>
            {showSelectionHelp && (
              <p id="word-selection-help" className={styles.scopeNotice}>
                {courseNotesOnly
                  ? 'Select words to switch from course notes to a custom set.'
                  : 'Select words to practice together.'}
              </p>
            )}
            {selected.length > 0 && (
              <div className={styles.selection} id="selection" tabIndex={-1}>
                <span role="status">{selected.length} / 24 selected</span>
                <button
                  className={styles.textButton}
                  disabled={locked}
                  onClick={() => onChoicesChange({ mode, selected: [] })}
                >
                  Clear selection
                </button>
                <a
                  href="#custom-practice"
                  className={styles.textButton}
                  aria-label={`Change practice mode, currently ${STUDY_MODES[mode].title}`}
                  onClick={() => setCustomOpen(true)}
                >
                  {STUDY_MODES[mode].title}
                </a>
                {!selectedWord && (
                  <button
                    className={styles.primary}
                    disabled={locked}
                    onClick={() => void begin(custom)}
                  >
                    Practice selection
                  </button>
                )}
              </div>
            )}
            {dictionary.words.length === 0 ? (
              <div className={styles.empty}>
                <p>
                  {filtered
                    ? 'No words match this view.'
                    : 'Words from practice and course materials will appear here.'}
                </p>
                {filtered && (
                  <button
                    className={styles.textButton}
                    onClick={() => {
                      setSearch('');
                      setState('all');
                      setPage(1);
                    }}
                  >
                    Show all words
                  </button>
                )}
              </div>
            ) : (
              <ul
                className={styles.words}
                aria-describedby={showSelectionHelp ? 'word-selection-help' : undefined}
              >
                {dictionary.words.map((word) => (
                  <li key={word.id} className={styles.row}>
                    <label className={styles.check}>
                      <input
                        type="checkbox"
                        aria-label={`Select ${word.lemma.trim() || 'entry without a word'}`}
                        checked={selected.includes(word.id)}
                        disabled={
                          locked ||
                          !canStudy(word) ||
                          (!selected.includes(word.id) && selected.length >= 24)
                        }
                        onChange={(event) => {
                          const checked = event.target.checked;
                          if (checked) {
                            setCourseNotesOnly(false);
                            setLinkedWord(undefined);
                            setCustomOpen(true);
                          }
                          onChoicesChange({
                            mode,
                            selected: checked
                              ? [...selected, word.id]
                              : selected.filter((id) => id !== word.id),
                          });
                        }}
                      />
                    </label>
                    <details className={styles.word}>
                      <summary>
                        <span className={styles.entry}>
                          <strong>{word.lemma.trim() || 'Word missing'}</strong>
                          <span>
                            {word.translation.trim() || (word.lemma.trim() && 'Meaning needed')}
                          </span>
                        </span>
                        {canStudy(word) && (
                          <span className={styles.wordState} data-state={word.state}>
                            {STATE_LABELS[word.state]}
                          </span>
                        )}
                        <ChevronDown size={18} aria-hidden="true" />
                      </summary>
                      <WordDetails
                        word={word}
                        base={base}
                        profileId={profileId}
                        editingAbove={addingMeaning?.id === word.id}
                        onSaved={reload}
                      />
                    </details>
                    {word.id === selected.at(-1) && (
                      <a href="#selection" className={styles.selectionLink}>
                        <ArrowUp size={16} aria-hidden="true" />
                        View {selected.length} selected {selected.length === 1 ? 'word' : 'words'}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {dictionary.pages > 1 && (
              <nav className={styles.pagination} aria-label="Dictionary pages">
                <button
                  className={styles.secondary}
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  Previous
                </button>
                <span>
                  {page} / {dictionary.pages}
                </span>
                <button
                  className={styles.secondary}
                  disabled={page >= dictionary.pages}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </button>
              </nav>
            )}
          </section>
          <VocabularyImports
            materials={dictionary.materials}
            profileId={profileId}
            onChanged={reload}
          />
        </>
      )}
      <details className={styles.help}>
        <summary>
          How practice works and vocabulary support
          <ChevronDown size={18} aria-hidden="true" />
        </summary>
        <p>
          Swipe to rate a word yourself. Swiping through words you’ve already reviewed keeps their
          next review dates. Choose Review due to check your recall on up to eight words at a time.
        </p>
        <p>
          Recall after a day counts checks at least 24 hours after the previous recorded review,
          among your last 100 typed or listening checks. Flashcard ratings don’t count as correct
          answers.
        </p>
        <VocabularySupportSettings
          courseId={courseId}
          profileId={profileId}
          current={support}
          onSaved={onSupportChange}
        />
      </details>
    </>
  );
}
