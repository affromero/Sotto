'use client';

import { useEffect, useRef, useState } from 'react';
import { courseNotesPageSchema } from '@sotto/shared';
import { ChevronRight, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import styles from './CourseNotesPanel.module.css';
import { MaterialUploader } from './course-materials/MaterialUploader';
import { CourseAnalysisPanel } from './course-materials/CourseAnalysisPanel';
import { MaterialProcessingPanel } from '@/components/course-materials/MaterialProcessingPanel';
import { LegacyMaterialText } from './course-materials/LegacyMaterialText';

const MAX_NOTE_LENGTH = 12000;

interface CourseNotesPanelProps {
  courseId: string;
  nativeLang: string;
  targetLang: string;
  activeClassId?: string | null;
  profileId?: string;
}

interface GenerationProgress {
  status: string;
  classId: string | null;
  detail?: string;
}

interface NotesResponse {
  body?: string;
  addedVocabulary?: number;
  imported?: number;
  vocabularyIndexing?: 'queued';
  failed?: number;
  error?: string;
}

type NotesPage = ReturnType<typeof courseNotesPageSchema.parse>;

type Phase = 'idle' | 'loading' | 'saving';

async function readInventory(courseId: string, current: AbortController, after?: string) {
  const query = after ? `?${new URLSearchParams({ after })}` : '';
  const response = await fetch(`/api/v1/courses/${encodeURIComponent(courseId)}/notes${query}`, {
    credentials: 'include',
    cache: 'no-store',
    signal: current.signal,
  });
  const result: unknown = await response.json();
  if (!response.ok) throw new Error('Could not read retained materials.');
  const parsed = courseNotesPageSchema.safeParse(result);
  if (!parsed.success) throw new Error('The retained material list is invalid. Reopen the course.');
  return parsed.data;
}

function statusText(data: NotesResponse, fallback: string): string {
  const added = data.addedVocabulary ?? 0;
  const imported = data.imported ?? 0;
  const failed = data.failed ?? 0;

  if (imported > 0) {
    const failText = failed > 0 ? ` · ${failed} failed` : '';
    return data.vocabularyIndexing === 'queued'
      ? `Imported ${imported} file${imported === 1 ? '' : 's'}. Vocabulary indexing is queued.${failText}`
      : `Imported ${imported} file${imported === 1 ? '' : 's'} · ${added} vocab added${failText}`;
  }

  return added > 0 ? `${fallback} · ${added} vocab added` : fallback;
}

export function CourseNotesPanel(props: CourseNotesPanelProps) {
  return <CourseNotesEditor key={props.courseId} {...props} />;
}

function CourseNotesEditor({
  courseId,
  nativeLang,
  targetLang,
  activeClassId = null,
  profileId,
}: CourseNotesPanelProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const wasOpen = useRef(false);
  const [loaded, setLoaded] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [body, setBody] = useState('');
  const [savedBody, setSavedBody] = useState('');
  const [materials, setMaterials] = useState<NotesPage['materials']>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [materialBusy, setMaterialBusy] = useState(false);
  const [materialError, setMaterialError] = useState('');
  const [studyBusy, setStudyBusy] = useState(false);
  const [studyStatus, setStudyStatus] = useState('');
  const [studyError, setStudyError] = useState('');
  const inventory = useRef<AbortController | null>(null);
  const studyController = useRef<AbortController | null>(null);
  const seenCursors = useRef(new Set<string>());
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) heading.current?.focus();
    else if (wasOpen.current) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);

  useEffect(
    () => () => {
      inventory.current?.abort();
      studyController.current?.abort();
    },
    []
  );

  useEffect(() => {
    if (!open || loaded) return;

    const current = new AbortController();
    inventory.current?.abort();
    inventory.current = current;

    void (async () => {
      try {
        const data = await readInventory(courseId, current);
        if (current.signal.aborted || inventory.current !== current) return;
        setBody(data.body);
        setSavedBody(data.body);
        setMaterials(data.materials);
        setNextCursor(data.nextCursor);
        seenCursors.current = new Set(data.nextCursor ? [data.nextCursor] : []);
        setLoaded(true);
      } catch (cause) {
        if (!current.signal.aborted)
          setError(cause instanceof Error ? cause.message : 'Could not load course notes.');
      } finally {
        if (!current.signal.aborted) setPhase('idle');
      }
    })();

    return () => {
      current.abort();
    };
  }, [courseId, loaded, open]);

  async function saveNotes() {
    setPhase('saving');
    setError('');
    setMessage('');

    try {
      const res = await fetch(`/api/v1/courses/${courseId}/notes`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      const data = (await res.json().catch(() => ({}))) as NotesResponse;
      if (!res.ok) {
        setError(data.error ?? 'Could not save course notes.');
        return;
      }
      const nextBody = data.body ?? '';
      setBody(nextBody);
      setSavedBody(nextBody);
      setMessage(statusText(data, 'Saved'));
    } catch {
      setError('Could not save course notes.');
    } finally {
      setPhase('idle');
    }
  }

  async function reloadMaterials() {
    inventory.current?.abort();
    const current = new AbortController();
    inventory.current = current;
    setMaterialBusy(true);
    setMaterialError('');
    try {
      const result = await readInventory(courseId, current);
      if (current.signal.aborted || inventory.current !== current) return;
      setMaterials(result.materials);
      setNextCursor(result.nextCursor);
      seenCursors.current = new Set(result.nextCursor ? [result.nextCursor] : []);
    } finally {
      if (!current.signal.aborted) setMaterialBusy(false);
    }
  }

  async function moreMaterials() {
    if (materialBusy || !nextCursor) return;
    const after = nextCursor;
    const current = new AbortController();
    inventory.current?.abort();
    inventory.current = current;
    setMaterialBusy(true);
    setMaterialError('');
    try {
      const result = await readInventory(courseId, current, after);
      if (current.signal.aborted || inventory.current !== current) return;
      if (result.nextCursor && seenCursors.current.has(result.nextCursor))
        throw new Error(
          'The material cursor did not advance. Refresh the course before continuing.'
        );
      setMaterials((existing) => {
        const ids = new Set(existing.map((material) => material.id));
        return [...existing, ...result.materials.filter((material) => !ids.has(material.id))];
      });
      setNextCursor(result.nextCursor);
      if (result.nextCursor) seenCursors.current.add(result.nextCursor);
    } catch (cause) {
      if (!current.signal.aborted)
        setMaterialError(cause instanceof Error ? cause.message : 'Could not read more materials.');
    } finally {
      if (!current.signal.aborted) setMaterialBusy(false);
    }
  }

  async function pollRefresherClass(signal: AbortSignal) {
    const endpoint = `/api/v1/courses/${encodeURIComponent(courseId)}/generation`;
    const headers: Record<string, string> = profileId
      ? { 'x-sotto-expected-profile-id': profileId }
      : {};
    while (!signal.aborted) {
      try {
        const res = await fetch(endpoint, {
          cache: 'no-store',
          credentials: 'include',
          headers,
          signal,
        });
        if (!res.ok) throw new Error('Could not read class preparation status.');
        const progress = (await res.json()) as GenerationProgress;
        if (signal.aborted) return;
        if (['FAILED', 'UNRESOLVED', 'CANCELLED'].includes(progress.status)) {
          setStudyError(
            progress.status === 'CANCELLED'
              ? 'Refresher class preparation was cancelled.'
              : (progress.detail ?? 'Could not prepare the refresher class.')
          );
          setStudyStatus('');
          setStudyBusy(false);
          return;
        }
        if (
          progress.classId &&
          !['GENERATING', 'CANCELLING', 'FAILED', 'UNRESOLVED', 'CANCELLED'].includes(
            progress.status
          )
        ) {
          setStudyStatus('');
          setStudyBusy(false);
          router.push(`/learn/class/${progress.classId}`);
          return;
        }
        setStudyStatus(progress.detail || 'Preparing your course-notes refresher class...');
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        if (signal.aborted) return;
        setStudyError('Could not read refresher class progress. Refresh the page to check status.');
        setStudyStatus('');
        setStudyBusy(false);
        return;
      }
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        }, 1500);
        const onAbort = () => {
          window.clearTimeout(timer);
          resolve();
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
  }

  async function startRefresherClass() {
    setStudyError('');
    setStudyStatus('');
    if (activeClassId) {
      router.push(`/learn/class/${activeClassId}`);
      return;
    }
    studyController.current?.abort();
    const current = new AbortController();
    studyController.current = current;
    setStudyBusy(true);
    let polling = false;
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Prefer: 'respond-async',
        ...(profileId ? { 'x-sotto-expected-profile-id': profileId } : {}),
      };
      const res = await fetch(`/api/v1/courses/${encodeURIComponent(courseId)}/next-class`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ courseNotesOnly: true }),
        signal: current.signal,
      });
      if (current.signal.aborted) return;
      if (res.status === 201) {
        const data = (await res.json()) as { classId: string };
        router.push(`/learn/class/${data.classId}`);
        return;
      }
      if (res.status === 202) {
        polling = true;
        setStudyStatus('Preparing your course-notes refresher class...');
        void pollRefresherClass(current.signal);
        return;
      }
      if (res.status === 409) {
        const data = (await res.json().catch(() => ({}))) as {
          activeClassId?: string;
          status?: string;
          error?: string;
        };
        if (data.activeClassId) {
          router.push(`/learn/class/${data.activeClassId}`);
          return;
        }
        if (data.status === 'GENERATING') {
          polling = true;
          setStudyStatus('Preparing your course-notes refresher class...');
          void pollRefresherClass(current.signal);
          return;
        }
        setStudyError(data.error ?? 'Finish the current class before starting a new one.');
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setStudyError(data.error ?? 'Could not start a course-notes refresher class.');
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setStudyError('Could not reach Sotto to start a refresher class.');
    } finally {
      if (!polling && !current.signal.aborted) setStudyBusy(false);
    }
  }

  const busy = phase !== 'idle';
  const hasSavedContent = savedBody.trim().length > 0 || materials.length > 0;
  const hasUnsavedChanges = body !== savedBody;
  const remaining = Math.max(0, MAX_NOTE_LENGTH - body.length);

  if (!open) {
    return (
      <button
        ref={opener}
        type="button"
        className={styles.opener}
        onClick={() => {
          if (!loaded) {
            setPhase('loading');
            setError('');
          }
          setOpen(true);
        }}
        aria-expanded={false}
      >
        <span>
          Course notes
          <span className={styles.openerHint}>Add notes or upload course materials</span>
        </span>
        <ChevronRight size={18} aria-hidden="true" />
      </button>
    );
  }

  return (
    <section className={styles.root} aria-labelledby={`notes-title-${courseId}`}>
      <div className={styles.head}>
        <h3 className={styles.title} id={`notes-title-${courseId}`} ref={heading} tabIndex={-1}>
          Course notes
        </h3>
        <button
          type="button"
          className={styles.close}
          aria-label="Close course notes"
          onClick={() => setOpen(false)}
          disabled={busy}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      {materials.length > 0 && (
        <div>
          <Link className={styles.materialLink} href={`/learn/vocabulary?course=${courseId}`}>
            View vocabulary and import progress
          </Link>
          <ul className={styles.materials} aria-label="Uploaded materials">
            {materials.map((material) => (
              <li key={material.id}>
                <a
                  className={styles.materialLink}
                  href={`/api/v1/materials/${encodeURIComponent(material.id)}/file`}
                >
                  {material.name}
                </a>
                {material.legacyTextUrl && (
                  <LegacyMaterialText materialId={material.id} url={material.legacyTextUrl} />
                )}
                <MaterialProcessingPanel
                  materialId={material.id}
                  name={material.name}
                  mimeType={material.mimeType}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
      {nextCursor && (
        <button
          type="button"
          className={styles.secondary}
          disabled={materialBusy}
          onClick={() => void moreMaterials()}
        >
          {materialBusy ? 'Reading more materials...' : 'Load more materials'}
        </button>
      )}
      {materialError && (
        <p className={styles.error} role="alert">
          {materialError}
        </p>
      )}
      <p className={styles.hint}>
        These notes guide future preparation. Your practice results determine mastery. Clearing and
        saving the notes does not remove vocabulary already imported or change your scores. Uploaded
        documents are kept separately from these editable notes.
      </p>
      <label className={styles.fieldLabel} htmlFor={`course-notes-${courseId}`}>
        Paste notes from an official course
      </label>
      <textarea
        id={`course-notes-${courseId}`}
        className={styles.textarea}
        value={body}
        maxLength={MAX_NOTE_LENGTH}
        disabled={busy}
        onChange={(event) => setBody(event.currentTarget.value)}
        placeholder="Grammar points, vocabulary lists, textbook chapter notes..."
      />
      <div className={styles.metaRow}>
        <span>{remaining.toLocaleString()} chars left</span>
        {phase === 'loading' ? <span>Loading...</span> : null}
      </div>

      <div className={styles.actions}>
        {message && !hasUnsavedChanges ? (
          <p className={styles.status} role="status">
            {message}
          </p>
        ) : null}
        <button
          type="button"
          className={styles.primary}
          onClick={() => void saveNotes()}
          disabled={busy}
        >
          {phase === 'saving' ? 'Saving...' : 'Save notes'}
        </button>
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {loaded && hasSavedContent && (
        <section className={styles.studySection} aria-label="Study from course notes">
          <div className={styles.studyCopy}>
            <h4 className={styles.studyTitle}>Study from course notes</h4>
            <p className={styles.hint}>
              Refresh only your saved notes and uploaded materials. Refresher classes stay separate
              from curriculum progress.
            </p>
            {hasUnsavedChanges && (
              <p className={styles.studyNote}>Save your edits first to include them.</p>
            )}
            {activeClassId && (
              <p className={styles.studyNote}>
                An active class is waiting. Opening it before starting a new refresher.
              </p>
            )}
          </div>
          <div className={styles.studyActions}>
            <button
              type="button"
              className={styles.primary}
              onClick={() => void startRefresherClass()}
              disabled={busy || studyBusy}
            >
              {studyBusy
                ? 'Preparing refresher...'
                : activeClassId
                  ? 'Open active class'
                  : 'Take refresher class'}
            </button>
            <Link
              className={styles.secondary}
              href={`/learn/practice?course=${encodeURIComponent(courseId)}&scope=notes`}
            >
              Practice from notes
            </Link>
            <Link
              className={styles.secondary}
              href={`/learn/vocabulary?course=${encodeURIComponent(courseId)}&scope=notes`}
            >
              Vocabulary from notes
            </Link>
          </div>
          {studyStatus ? (
            <p className={styles.status} role="status">
              {studyStatus}
            </p>
          ) : null}
          {studyError ? (
            <p className={styles.error} role="alert">
              {studyError}
            </p>
          ) : null}
        </section>
      )}
      {loaded && <MaterialUploader courseId={courseId} onComplete={reloadMaterials} />}
      <CourseAnalysisPanel
        courseId={courseId}
        nativeLang={nativeLang}
        targetLang={targetLang}
        materials={materials}
      />
    </section>
  );
}
