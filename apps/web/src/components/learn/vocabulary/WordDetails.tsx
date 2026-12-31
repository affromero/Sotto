'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { DictionaryWord } from '@sotto/shared';
import { LocalPronunciation } from './LocalPronunciation';
import styles from './VocabularyStudio.module.css';

export function formatReviewDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export type MeaningWord = Pick<DictionaryWord, 'id' | 'lemma' | 'translation' | 'acceptedMeanings'>;

export function canStudy(word: MeaningWord) {
  return Boolean(word.lemma.trim() && word.translation.trim());
}

type MeaningProps = {
  base: string;
  profileId: string;
  onSaved: () => void;
};

export function MeaningEditor({
  word,
  base,
  profileId,
  onSaved,
  onCancel,
}: MeaningProps & { word: MeaningWord; onCancel: () => void }) {
  const [meaning, setMeaning] = useState(word.translation.trim());
  const [aliases, setAliases] = useState(word.acceptedMeanings.join('\n'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const endpoint = `${base}/${encodeURIComponent(word.id)}`;

  async function saveMeaning() {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(endpoint, {
        method: 'PATCH',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'x-sotto-expected-profile-id': profileId },
        body: JSON.stringify({
          translation: meaning.trim(),
          acceptedMeanings: aliases
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
        }),
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.error ?? 'Meaning could not be saved.');
      onSaved();
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : 'Meaning could not be saved.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section className={styles.editor} aria-label={`Edit ${word.lemma}`}>
      <p>
        These meanings apply to future recall checks. Existing sessions keep their original answers.
      </p>
      <label>
        Primary meaning
        <input
          value={meaning}
          onChange={(event) => setMeaning(event.target.value)}
          maxLength={2000}
          disabled={busy}
        />
      </label>
      <label>
        Other accepted meanings, one per line
        <textarea
          value={aliases}
          onChange={(event) => setAliases(event.target.value)}
          rows={3}
          disabled={busy}
        />
      </label>
      <div className={styles.actions}>
        <button
          className={styles.primary}
          onClick={() => void saveMeaning()}
          disabled={busy || !meaning.trim()}
        >
          {busy ? 'Saving…' : 'Save meanings'}
        </button>
        <button className={styles.textButton} onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </section>
  );
}

export function WordDetails({
  word,
  base,
  profileId,
  onSaved,
  editingAbove,
}: MeaningProps & { word: DictionaryWord; editingAbove: boolean }) {
  const [editing, setEditing] = useState(false);
  const editLabel = word.translation.trim() ? 'Edit meanings' : 'Add meaning';
  const endpoint = `${base}/${encodeURIComponent(word.id)}`;
  return (
    <div className={styles.details}>
      {word.partOfSpeech && <p>{word.partOfSpeech}</p>}
      {word.acceptedMeanings.length > 0 && (
        <p>Also accepted · {word.acceptedMeanings.join(', ')}</p>
      )}
      {word.lastReviewed && (
        <p>
          {word.reviews} recorded {word.reviews === 1 ? 'review' : 'reviews'} · Last reviewed{' '}
          {formatReviewDate(word.lastReviewed)}
        </p>
      )}
      {word.dueAt && canStudy(word) && <p>Next review {formatReviewDate(word.dueAt)}</p>}
      {word.lemma.trim() ? (
        <div className={styles.actions}>
          <LocalPronunciation profileId={profileId} endpoint={`${endpoint}/audio`} />
          {editingAbove ? (
            <a className={styles.textButton} href="#add-meaning">
              Add meaning
            </a>
          ) : (
            !editing && (
              <button
                className={styles.textButton}
                aria-label={`${editLabel} for ${word.lemma}`}
                onClick={() => setEditing(true)}
              >
                {editLabel}
              </button>
            )
          )}
        </div>
      ) : (
        <p>This entry has no word to practice.</p>
      )}
      {editing && (
        <MeaningEditor
          word={word}
          base={base}
          profileId={profileId}
          onSaved={() => {
            setEditing(false);
            onSaved();
          }}
          onCancel={() => setEditing(false)}
        />
      )}
      {word.sourceCount > 0 && (
        <details className={styles.sources}>
          <summary>
            {word.sourceCount} source {word.sourceCount === 1 ? 'location' : 'locations'}
            <ChevronDown size={16} aria-hidden="true" />
          </summary>
          {word.sources.map((source, sourceIndex) => (
            <p key={`${source.materialId}-${source.startOffset}-${sourceIndex}`}>
              <a href={`/api/v1/materials/${encodeURIComponent(source.materialId)}/file`}>
                {source.name}
              </a>
              <br />
              <q>{source.quote}</q> · {source.meaning}
            </p>
          ))}
          {word.sourceCount > word.sources.length && (
            <p>Showing the first {word.sources.length} locations.</p>
          )}
        </details>
      )}
    </div>
  );
}
