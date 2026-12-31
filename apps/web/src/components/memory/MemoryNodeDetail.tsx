'use client';

import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { MemoryNode } from './MemoryGraph';
import styles from './MemoryNodeDetail.module.css';

interface MemoryNodeDetailProps {
  node: MemoryNode;
  courseId?: string;
  onClose: () => void;
  formatDate?: (value: string | null | undefined) => string;
}

const defaultFormatDate = (value: string | null | undefined): string => {
  if (!value) return 'Never';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return 'Never';
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date(ms));
};

export function MemoryNodeDetail({
  node,
  courseId,
  onClose,
  formatDate = defaultFormatDate,
}: MemoryNodeDetailProps) {
  const router = useRouter();
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const isWord = node.kind === 'vocab';
  const unreviewed = isWord && !node.lastReviewed;
  const strength = Math.round(node.strength * 100);

  useEffect(() => {
    const current = document.activeElement;
    if (current instanceof HTMLElement && !panel.current?.contains(current)) {
      opener.current = current;
    }
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [node.id]);

  function close() {
    onClose();
    opener.current?.focus();
  }

  function practiceGrammar() {
    const courseParam = courseId ? `course=${encodeURIComponent(courseId)}&` : '';
    router.push(`/learn/practice?${courseParam}kind=GRAMMAR`);
  }

  return (
    <aside
      ref={panel}
      className={styles.root}
      aria-label={`Details for ${node.label}`}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape') close();
      }}
    >
      <header>
        <div className={styles.titleRow}>
          <span>{isWord ? 'Vocabulary' : 'Grammar'}</span>
          {!unreviewed && node.due && <span className={styles.due}>Review due</span>}
          <button
            type="button"
            className={styles.closeButton}
            onClick={close}
            aria-label="Close node detail"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <h2 className={styles.label} dir="auto">
          {node.label}
        </h2>
        {node.translation && (
          <p className={styles.translation} dir="auto">
            {node.translation}
          </p>
        )}
        {(node.partOfSpeech || node.pronunciation) && (
          <p className={styles.note} dir="auto">
            {[node.partOfSpeech, node.pronunciation].filter(Boolean).join(' · ')}
          </p>
        )}
      </header>

      {unreviewed ? (
        <p className={styles.note}>Not reviewed yet</p>
      ) : (
        <div>
          <div className={styles.strengthRow}>
            <span>Estimated strength</span>
            <strong>{strength}%</strong>
          </div>
          <meter
            className={styles.meter}
            min={0}
            max={100}
            value={strength}
            aria-label="Estimated strength"
          />
        </div>
      )}

      <dl className={styles.facts}>
        <div>
          <dt>Last reviewed</dt>
          <dd>{formatDate(node.lastReviewed)}</dd>
        </div>
        <div>
          <dt>Due</dt>
          <dd>{unreviewed || !node.dueAt ? 'Unscheduled' : formatDate(node.dueAt)}</dd>
        </div>
        <div>
          <dt>Review streak</dt>
          <dd>{node.reviewCount ?? 0}</dd>
        </div>
        <div>
          <dt>Lapses</dt>
          <dd>{node.lapseCount ?? 0}</dd>
        </div>
        <div>
          <dt>Level</dt>
          <dd>{node.cefrLevel ?? 'Open'}</dd>
        </div>
        <div>
          <dt>Added</dt>
          <dd>{formatDate(node.createdAt)}</dd>
        </div>
      </dl>

      {isWord ? (
        <Link
          className={styles.practiceButton}
          href={
            courseId
              ? `/learn/vocabulary?${new URLSearchParams({ course: courseId, word: node.id })}`
              : '/learn/vocabulary'
          }
          prefetch={false}
        >
          {courseId ? 'Practice this word' : 'Open Words'}
        </Link>
      ) : (
        <button
          type="button"
          className={styles.practiceButton}
          onClick={practiceGrammar}
          aria-label={`Practice ${node.label} now`}
        >
          Practice grammar
        </button>
      )}
    </aside>
  );
}
