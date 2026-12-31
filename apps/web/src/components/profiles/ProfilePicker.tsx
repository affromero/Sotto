'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { Plus, Check, X, Trash2, ChevronRight, Pencil } from 'lucide-react';
import { EntryScreen } from './EntryScreen';
import { ANIMAL_AVATARS } from '@/lib/avatars';
import { langLabel } from '@/lib/languages';
import type { HouseholdProfile } from '@/lib/profiles';
import styles from './ProfilePicker.module.css';

interface ProfilePickerProps {
  profiles: HouseholdProfile[];
  activeId: string | null;
  canCreateProfiles: boolean;
}

type Editor = { mode: 'create' } | { mode: 'edit'; profile: HouseholdProfile } | null;

const subscribeHydration = () => () => {};

function slugFromAvatarUrl(url: string): string {
  return url.match(/\/avatars\/(.+)\.png$/)?.[1] ?? ANIMAL_AVATARS[0].slug;
}

function metaLine(p: HouseholdProfile): string {
  if (!p.primaryCourse) return 'New learner';
  const extra = p.courseCount > 1 ? ` · +${p.courseCount - 1}` : '';
  return `${langLabel(p.primaryCourse.targetLang)} · ${p.primaryCourse.level}${extra}`;
}

export function ProfilePicker({ profiles, activeId, canCreateProfiles }: ProfilePickerProps) {
  const router = useRouter();
  const hydrated = useSyncExternalStore(
    subscribeHydration,
    () => true,
    () => false
  );
  const [managing, setManaging] = useState(false);
  const [editor, setEditor] = useState<Editor>(null);
  const [name, setName] = useState('');
  const [avatarSlug, setAvatarSlug] = useState(ANIMAL_AVATARS[0].slug);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const returnFocus = useRef<string | null>(null);

  useEffect(() => {
    if (editor || busy || !returnFocus.current) return;
    const previous = document.getElementById(returnFocus.current);
    (previous ?? document.getElementById('manage-profiles'))?.focus();
    returnFocus.current = null;
  }, [editor, busy]);

  async function switchTo(profileId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/profiles/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ profileId }),
      });
      if (!res.ok) throw new Error('Could not switch profile');
      router.push('/learn');
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not switch profile');
      setBusy(false);
    }
  }

  function pick(p: HouseholdProfile) {
    if (busy) return;
    if (managing) {
      openEdit(p);
      return;
    }
    void switchTo(p.id);
  }

  function openCreate() {
    returnFocus.current = 'add-learner';
    setName('');
    setAvatarSlug(ANIMAL_AVATARS[0].slug);
    setError(null);
    setEditor({ mode: 'create' });
  }

  function openEdit(profile: HouseholdProfile) {
    returnFocus.current = 'profile-' + profile.id;
    setName(profile.name);
    setAvatarSlug(slugFromAvatarUrl(profile.avatarUrl));
    setError(null);
    setEditor({ mode: 'edit', profile });
  }

  function closeEditor() {
    setEditor(null);
    setError(null);
  }

  async function saveCreate() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ name: name.trim(), avatarSlug }),
      });
      if (!res.ok) throw new Error('Could not create the profile');
      const created = (await res.json()) as { id: string };
      await switchTo(created.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the profile');
      setBusy(false);
    }
  }

  async function saveEdit(profile: HouseholdProfile) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/profiles/${profile.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ name: name.trim(), avatarSlug }),
      });
      if (!res.ok) throw new Error('Could not save the profile');
      closeEditor();
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the profile');
    } finally {
      setBusy(false);
    }
  }

  async function deleteProfile(profile: HouseholdProfile) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/profiles/${profile.id}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? 'Could not delete the profile');
      }
      closeEditor();
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete the profile');
    } finally {
      setBusy(false);
    }
  }

  if (editor) {
    const isEdit = editor.mode === 'edit';
    const canDelete = isEdit && !editor.profile.isOwner && profiles.length > 1;
    return (
      <EntryScreen>
        <div
          className={styles.panel}
          role="dialog"
          aria-modal="true"
          aria-labelledby="profile-title"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing && !busy) closeEditor();
          }}
        >
          <h1 id="profile-title">{isEdit ? 'Edit profile' : 'Add a learner'}</h1>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (busy || !name.trim()) return;
              if (isEdit) void saveEdit(editor.profile);
              else void saveCreate();
            }}
          >
            <label className={styles.fieldLabel} htmlFor="profile-name">
              Name
            </label>
            <input
              id="profile-name"
              className={styles.nameInput}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
              autoComplete="off"
              enterKeyHint="done"
              disabled={busy}
              autoFocus
            />

            <span className={styles.fieldLabel}>Avatar</span>
            <div className={styles.animalGrid} role="radiogroup" aria-label="Choose an avatar">
              {ANIMAL_AVATARS.map((a) => (
                <label key={a.slug} className={styles.animalTile}>
                  <input
                    type="radio"
                    name="avatar"
                    value={a.slug}
                    checked={a.slug === avatarSlug}
                    aria-label={a.name}
                    onChange={() => setAvatarSlug(a.slug)}
                    disabled={busy}
                  />
                  <Image src={`/avatars/${a.slug}.png`} alt="" width={64} height={64} />
                  {a.slug === avatarSlug && (
                    <span className={styles.selected}>
                      <Check size={13} strokeWidth={3} aria-hidden="true" />
                    </span>
                  )}
                </label>
              ))}
            </div>

            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}

            <div className={styles.panelActions}>
              <button
                type="button"
                className={styles.ghostBtn}
                onClick={closeEditor}
                disabled={busy}
              >
                <X size={16} aria-hidden="true" /> Cancel
              </button>
              <button
                type="submit"
                className={styles.primaryBtn}
                disabled={busy || name.trim().length === 0}
              >
                <Check size={16} aria-hidden="true" /> {isEdit ? 'Save' : 'Create'}
              </button>
              {canDelete && (
                <button
                  type="button"
                  className={styles.dangerBtn}
                  onClick={() => isEdit && deleteProfile(editor.profile)}
                  disabled={busy}
                >
                  <Trash2 size={16} aria-hidden="true" /> Delete
                </button>
              )}
            </div>
          </form>
        </div>
      </EntryScreen>
    );
  }

  return (
    <EntryScreen>
      <div className={styles.panel}>
        <h1>{managing ? 'Manage profiles' : 'Who’s learning?'}</h1>
        {!hydrated && <p role="status">Getting profiles ready…</p>}

        <ul className={styles.row} aria-label="Learner profiles">
          {profiles.map((p) => (
            <li key={p.id}>
              <button
                id={`profile-${p.id}`}
                type="button"
                className={styles.profile}
                onClick={() => pick(p)}
                disabled={!hydrated || busy}
                aria-label={managing ? `Edit ${p.name}` : `Switch to ${p.name}`}
                aria-describedby={`profile-summary-${p.id}`}
                aria-current={p.id === activeId ? 'true' : undefined}
              >
                <span className={styles.avatar}>
                  <Image src={p.avatarUrl} alt="" width={60} height={60} />
                  {!managing && p.id === activeId && (
                    <span className={styles.selected}>
                      <Check size={13} strokeWidth={3} aria-hidden="true" />
                    </span>
                  )}
                </span>
                <span className={styles.identity}>
                  <bdi className={styles.name}>{p.name}</bdi>
                  <span className={styles.meta} id={`profile-summary-${p.id}`}>
                    {p.isOwner && <span>Owner · </span>}
                    <span>{metaLine(p)}</span>
                  </span>
                </span>
                {managing ? (
                  <Pencil size={18} aria-hidden="true" />
                ) : (
                  <ChevronRight size={20} aria-hidden="true" />
                )}
              </button>
            </li>
          ))}
        </ul>

        {!managing && canCreateProfiles && (
          <button
            id="add-learner"
            type="button"
            className={styles.add}
            onClick={openCreate}
            disabled={!hydrated || busy}
          >
            <Plus size={20} aria-hidden="true" /> Add learner
          </button>
        )}

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        <button
          id="manage-profiles"
          type="button"
          className={managing ? styles.primaryBtn : styles.manageBtn}
          disabled={!hydrated || busy}
          onClick={() => setManaging((m) => !m)}
        >
          {managing ? (
            <>
              <Check size={18} aria-hidden="true" /> Done
            </>
          ) : (
            <>
              <Pencil size={16} aria-hidden="true" /> Manage profiles
            </>
          )}
        </button>
      </div>
    </EntryScreen>
  );
}
