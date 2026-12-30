'use client';

import { useState, useRef, useEffect, useTransition } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { InterestGrid } from '@/components/discovery/InterestGrid';
import type { CustomTag } from '@/components/discovery/InterestGrid';
import { LANGUAGE_DISPLAY } from '@sotto/shared';
import { AppearanceControls } from '@/components/settings/AppearanceControls';
import { ANIMAL_AVATARS } from '@/lib/avatars';
import { usePushSubscription } from '@/lib/hooks/usePushSubscription';
import styles from './page.module.css';

interface SubTag {
  id: string;
  name: string;
  slug: string;
}

interface CategoryTag {
  id: string;
  name: string;
  slug: string;
  children: SubTag[];
}

interface SpeechProviderModel {
  id: string;
  displayName: string;
  tier: string;
  supportedLanguages: string[];
}

interface SttProviderClientMeta {
  id: string;
  displayName: string;
  defaultModel: string;
  models: SpeechProviderModel[];
}

interface SpeechTtsProviderClientMeta {
  id: string;
  selectable?: boolean;
  displayName: string;
  models: SpeechProviderModel[];
}

interface SettingsFormProps {
  initialName: string;
  email: string;
  image: string | null;
  role: string;
  preferredLanguage: string | null;
  speechLanguage: string | null;
  selectedTtsProvider: string | null;
  selectedSttProvider: string;
  ttsProviderAvailable: boolean;
  sttProviderAvailable: boolean;
  interestCategories: CategoryTag[];
  selectedInterestTagIds: string[];
  speechTtsProviderMeta: SpeechTtsProviderClientMeta[];
  sttProviderMeta: SttProviderClientMeta[];
  initialPreferredTtsModel: string | null;
  initialPreferredSttModel: string | null;
  initialPreferredAiModel: string | null;
  initialEmailNotifications: boolean;
  initialPushNotifications: boolean;
  initialShowAgentUsageStatus: boolean;
}

function languageName(code: string | null): string {
  if (!code) return 'your course language';
  return LANGUAGE_DISPLAY[code as keyof typeof LANGUAGE_DISPLAY] ?? code.toUpperCase();
}

function compatibleModels(
  models: SpeechProviderModel[],
  language: string | null
): SpeechProviderModel[] {
  if (!language) return models;
  return models.filter((model) => model.supportedLanguages.includes(language));
}

function speechModelLabel(model: SpeechProviderModel, choices: SpeechProviderModel[]) {
  return choices.some((choice) => choice.tier !== model.tier)
    ? `${model.displayName} (${model.tier})`
    : model.displayName;
}

function providerLabel(
  providerId: string | null,
  providers: Array<{ id: string; displayName: string }>
): string {
  return (
    providers.find((provider) => provider.id === providerId)?.displayName ??
    providerId ??
    'No speech provider selected'
  );
}

export function SettingsForm({
  initialName,
  email,
  image,
  role,
  preferredLanguage: initialPreferredLanguage,
  speechLanguage,
  selectedTtsProvider: initialTtsProvider,
  selectedSttProvider,
  ttsProviderAvailable: initialTtsAvailable,
  sttProviderAvailable,
  interestCategories,
  selectedInterestTagIds,
  speechTtsProviderMeta,
  sttProviderMeta,
  initialPreferredTtsModel,
  initialPreferredSttModel,
  initialPreferredAiModel,
  initialEmailNotifications,
  initialPushNotifications,
  initialShowAgentUsageStatus,
}: SettingsFormProps) {
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState('');
  const [emailNotifications, setEmailNotifications] = useState(initialEmailNotifications);
  const [pushNotifications, setPushNotifications] = useState(initialPushNotifications);
  const [savingPush, setSavingPush] = useState(false);
  const [pushError, setPushError] = useState('');
  const [showAgentUsageStatus, setShowAgentUsageStatus] = useState(initialShowAgentUsageStatus);
  const {
    pushState,
    subscribe: pushSubscribe,
    unsubscribe: pushUnsubscribe,
  } = usePushSubscription();

  const [avatarUrl, setAvatarUrl] = useState(image);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Language preference state
  const [preferredLanguage, setPreferredLanguage] = useState<string | null>(
    initialPreferredLanguage
  );
  const [languageSaving, setLanguageSaving] = useState(false);
  const [languageSaved, setLanguageSaved] = useState(false);

  const isAdmin = role === 'ADMIN';
  const activeSpeechLanguage = speechLanguage ?? preferredLanguage;
  const activeSpeechLanguageName = languageName(activeSpeechLanguage);
  const [selectedTtsProvider, setSelectedTtsProvider] = useState(initialTtsProvider);
  const providerChanged = selectedTtsProvider !== initialTtsProvider;
  const providerOptions = speechTtsProviderMeta.filter(
    (provider) =>
      provider.selectable && compatibleModels(provider.models, activeSpeechLanguage).length > 0
  );
  const canSwitchProvider =
    initialTtsProvider !== 'disabled' &&
    providerOptions.some((provider) => provider.id !== initialTtsProvider);
  const ttsProviderAvailable = providerChanged
    ? providerOptions.some((provider) => provider.id === selectedTtsProvider)
    : initialTtsAvailable;
  const selectedTtsProviderMeta = speechTtsProviderMeta.find(
    (provider) => provider.id === selectedTtsProvider
  );
  const selectedSttProviderMeta = sttProviderMeta.find(
    (provider) => provider.id === selectedSttProvider
  );
  const ttsModels = compatibleModels(selectedTtsProviderMeta?.models ?? [], activeSpeechLanguage);
  const sttModels = compatibleModels(selectedSttProviderMeta?.models ?? [], activeSpeechLanguage);
  const [preferredTtsModel, setPreferredTtsModel] = useState(initialPreferredTtsModel ?? '');
  const [preferredSttModel, setPreferredSttModel] = useState(initialPreferredSttModel ?? '');
  const savedSttModel = useRef(initialPreferredSttModel ?? '');
  const [savingModels, setSpeechSaving] = useState(false);
  const [refreshingSpeech, refreshSpeech] = useTransition();
  const speechSaving = savingModels || refreshingSpeech;
  const [speechSaved, setSpeechSaved] = useState(false);
  const [speechError, setSpeechError] = useState('');

  // AI model preference state
  const [preferredAiModel, setPreferredAiModel] = useState(initialPreferredAiModel ?? '');
  const [aiPrefSaving, setAiPrefSaving] = useState(false);
  const [aiPrefSaved, setAiPrefSaved] = useState(false);
  const [aiModelOptions, setAiModelOptions] = useState<
    Array<{ id: string; displayName: string; tier: string; group?: string }>
  >([]);

  useEffect(() => {
    fetch('/api/v1/ai-models')
      .then((r) => (r.ok ? r.json() : null))
      .then((aiData) => {
        if (aiData?.models) setAiModelOptions(aiData.models);
      })
      .catch(() => {});
  }, []);

  // Interests state
  const [interestIds, setInterestIds] = useState<string[]>(selectedInterestTagIds);
  const [customTags, setCustomTags] = useState<CustomTag[]>([]);
  const [interestsSaving, setInterestsSaving] = useState(false);
  const [interestsSaved, setInterestsSaved] = useState(false);
  const [interestsResetting, setInterestsResetting] = useState(false);

  const handleInterestsChange = (tagIds: string[], custom: CustomTag[]) => {
    setInterestIds(tagIds);
    setCustomTags(custom);
  };

  const handleSaveInterests = async () => {
    setInterestsSaving(true);
    setInterestsSaved(false);
    try {
      const response = await fetch('/api/v1/users/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interests: interestIds, customTags }),
      });
      if (response.ok) {
        setInterestsSaved(true);
        setCustomTags([]);
        setTimeout(() => setInterestsSaved(false), 3000);
      }
    } finally {
      setInterestsSaving(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    try {
      const payload: Record<string, string> = { name };
      const response = await fetch('/api/v1/users/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (response.ok) {
        setSaved(true);
        setTimeout(() => setSaved(false), 3000);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSpeechModels = async () => {
    setSpeechSaving(true);
    setSpeechSaved(false);
    setSpeechError('');
    try {
      const response = await fetch('/api/v1/users/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(providerChanged && {
            ttsProviderChange: {
              provider: selectedTtsProvider,
              expectedProvider: initialTtsProvider,
            },
          }),
          preferredTtsModel: ttsModels.some((model) => model.id === preferredTtsModel)
            ? preferredTtsModel
            : null,
          ...(sttProviderAvailable &&
            preferredSttModel !== savedSttModel.current &&
            sttModels.length > 0 && {
              preferredSttModel: sttModels.some((model) => model.id === preferredSttModel)
                ? preferredSttModel
                : null,
            }),
        }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(
          typeof result?.error === 'string' ? result.error : 'Could not save speech models.'
        );
      }
      savedSttModel.current = preferredSttModel;
      setSpeechSaved(true);
      if (providerChanged) refreshSpeech(() => router.refresh());
      setTimeout(() => setSpeechSaved(false), 3000);
    } catch (error) {
      setSpeechError(error instanceof Error ? error.message : 'Could not save speech models.');
    } finally {
      setSpeechSaving(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (deletingAccount) return;
    setDeletingAccount(true);
    setDeleteAccountError('');
    try {
      const response = await fetch('/api/v1/users/me', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: 'DELETE' }),
      });
      if (!response.ok) {
        const result = (await response.json().catch(() => null)) as { error?: unknown } | null;
        throw new Error(
          typeof result?.error === 'string' ? result.error : 'Could not delete your account.'
        );
      }
      window.location.replace('/');
    } catch (error) {
      setDeleteAccountError(
        error instanceof Error ? error.message : 'Could not delete your account.'
      );
      setDeletingAccount(false);
    }
  };

  const handleAvatarClick = () => {
    fileInputRef.current?.click();
  };

  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const maxSize = 2 * 1024 * 1024;
    if (file.size > maxSize) {
      alert('File too large. Maximum size is 2MB.');
      return;
    }

    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (!allowedTypes.includes(file.type)) {
      alert('Invalid file type. Only JPEG, PNG, WebP, and GIF are allowed.');
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('avatar', file);

      const response = await fetch('/api/v1/users/me/avatar', {
        method: 'POST',
        body: formData,
      });

      if (response.ok) {
        const data = await response.json();
        setAvatarUrl(data.url);
      } else {
        const errorData = await response.json();
        alert(errorData.error || 'Failed to upload avatar');
      }
    } catch {
      alert('Failed to upload avatar');
    } finally {
      setUploading(false);
    }
  };

  const chooseAnimal = async (slug: string) => {
    setUploading(true);
    try {
      const response = await fetch('/api/v1/users/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: `/avatars/${slug}.png` }),
      });
      if (response.ok) {
        const data = await response.json();
        setAvatarUrl(data.image);
      } else {
        const errorData = await response.json().catch(() => ({}));
        alert(errorData.error || 'Failed to set avatar');
      }
    } catch {
      alert('Failed to set avatar');
    } finally {
      setUploading(false);
    }
  };

  const initials = (name || email || 'U').charAt(0).toUpperCase();

  return (
    <div className={styles.sections}>
      {/* Appearance Section */}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Appearance</h2>
        <p className={styles.sectionDesc}>Choose your mode, light palette, and accent color</p>
        <AppearanceControls />
      </section>

      {/* Connect a device — available to every learner */}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Devices</h2>
        <p className={styles.sectionDesc}>
          Link the app on your phone or tablet by scanning a one-time code — no password to type.
        </p>
        <Link href="/settings/devices" className={styles.householdLink}>
          <span className={styles.householdLinkText}>Connect a device</span>
          <span aria-hidden="true">&rarr;</span>
        </Link>
      </section>

      {/* Profile Section */}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Profile</h2>
        <form onSubmit={handleSaveProfile} className={styles.form}>
          <div className={styles.avatarSection}>
            <div className={styles.avatar}>
              {avatarUrl ? (
                <Image
                  src={avatarUrl}
                  alt="Your avatar"
                  width={80}
                  height={80}
                  className={styles.avatarImage}
                />
              ) : (
                <span className={styles.avatarFallback}>{initials}</span>
              )}
            </div>
            <div className={styles.avatarInfo}>
              <p className={styles.avatarEmail}>{email}</p>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                onChange={handleAvatarChange}
                style={{ display: 'none' }}
                aria-label="Upload avatar"
              />
              <button
                type="button"
                onClick={handleAvatarClick}
                disabled={uploading}
                className={`${styles.avatarUploadBtn} ${uploading ? styles.avatarUploading : ''}`}
              >
                {uploading ? 'Uploading...' : 'Change Avatar'}
              </button>
            </div>
          </div>

          <div
            className={styles.animalPicker}
            role="radiogroup"
            aria-label="Choose a preset avatar"
          >
            {ANIMAL_AVATARS.map((a) => {
              const src = `/avatars/${a.slug}.png`;
              const selected = avatarUrl === src;
              return (
                <button
                  key={a.slug}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={a.name}
                  title={a.name}
                  className={`${styles.animalTile} ${selected ? styles.animalTileSelected : ''}`}
                  onClick={() => chooseAnimal(a.slug)}
                  disabled={uploading}
                >
                  <Image src={src} alt="" width={48} height={48} />
                </button>
              );
            })}
          </div>

          <Input
            label="Display Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your name"
            maxLength={100}
          />

          <div className={styles.formActions}>
            <Button type="submit" loading={saving} disabled={saving}>
              {saved ? 'Saved' : 'Save Changes'}
            </Button>
          </div>
        </form>
      </section>

      {/* Language Preference Section */}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Language</h2>
        <p className={styles.sectionDesc}>
          Choose your preferred language for Q&amp;A interactions. If not set, responses will match
          the lesson&apos;s language.
        </p>
        <div className={styles.form}>
          <div className={styles.fieldGroup}>
            <label htmlFor="preferredLanguage" className={styles.fieldLabel}>
              Preferred Language
            </label>
            <select
              id="preferredLanguage"
              className={styles.selectField}
              value={preferredLanguage ?? ''}
              onChange={(e) => setPreferredLanguage(e.target.value || null)}
              aria-label="Preferred interaction language"
            >
              <option value="">Not set (use lesson language)</option>
              {Object.entries(LANGUAGE_DISPLAY).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className={styles.formActions}>
            <Button
              onClick={async () => {
                setLanguageSaving(true);
                setLanguageSaved(false);
                try {
                  const response = await fetch('/api/v1/users/me', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ preferredLanguage }),
                  });
                  if (response.ok) {
                    setLanguageSaved(true);
                    setTimeout(() => setLanguageSaved(false), 3000);
                  }
                } finally {
                  setLanguageSaving(false);
                }
              }}
              loading={languageSaving}
              disabled={languageSaving}
            >
              {languageSaved ? 'Saved' : 'Save Language'}
            </Button>
          </div>
        </div>
      </section>

      {/* Speech Model Preference Section */}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Speech models</h2>
        <p className={styles.sectionDesc}>
          Choose speech models for {activeSpeechLanguageName}. Changes apply to new audio on your
          profile.
        </p>

        {!ttsProviderAvailable && !isAdmin && selectedTtsProvider !== 'disabled' ? (
          <div className={styles.accessBanner} role="alert">
            <strong>Text-to-speech provider unavailable.</strong>
            <span>
              {providerLabel(selectedTtsProvider, speechTtsProviderMeta)} is selected for this
              install, but your profile cannot use it yet. Tell an admin to enable learner access or
              switch the install to another provider.
            </span>
          </div>
        ) : null}

        {!sttProviderAvailable && !isAdmin && selectedTtsProvider !== 'disabled' ? (
          <div className={styles.accessBanner} role="alert">
            <strong>Speech-to-text provider unavailable.</strong>
            <span>
              {providerLabel(selectedSttProvider, sttProviderMeta)} is selected for this install,
              but your profile cannot use it yet. Tell an admin to enable learner access or switch
              the install to another provider.
            </span>
          </div>
        ) : null}

        <div className={styles.speechModelGrid}>
          <div className={styles.speechModelPanel}>
            <div className={styles.speechModelTopline}>Text to speech</div>
            {canSwitchProvider ? (
              <>
                <select
                  id="preferredTtsProvider"
                  aria-label="Text-to-speech provider"
                  className={styles.modelSelect}
                  value={selectedTtsProvider ?? ''}
                  disabled={speechSaving}
                  onChange={(event) => {
                    const provider = event.target.value || null;
                    setSelectedTtsProvider(provider);
                    setPreferredTtsModel(
                      provider === initialTtsProvider ? (initialPreferredTtsModel ?? '') : ''
                    );
                    setSpeechSaved(false);
                    setSpeechError('');
                  }}
                >
                  {!providerOptions.some((provider) => provider.id === initialTtsProvider) && (
                    <option value={initialTtsProvider ?? ''}>
                      {providerLabel(initialTtsProvider, speechTtsProviderMeta)}
                    </option>
                  )}
                  {providerOptions.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.displayName}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <div className={styles.speechModelProvider}>
                {selectedTtsProvider === 'disabled'
                  ? 'Audio disabled'
                  : providerLabel(selectedTtsProvider, speechTtsProviderMeta)}
              </div>
            )}
            <label htmlFor="preferredTtsModel" className={styles.fieldLabel}>
              Model
            </label>
            <select
              id="preferredTtsModel"
              className={styles.modelSelect}
              value={
                ttsModels.some((model) => model.id === preferredTtsModel) ? preferredTtsModel : ''
              }
              onChange={(event) => {
                setPreferredTtsModel(event.target.value);
                setSpeechSaved(false);
              }}
              disabled={speechSaving || !ttsProviderAvailable || ttsModels.length === 0}
              aria-label="Preferred text-to-speech model"
            >
              <option value="">
                {selectedTtsProvider === 'disabled' ? 'Audio disabled' : 'Best compatible default'}
              </option>
              {ttsModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {speechModelLabel(model, ttsModels)}
                </option>
              ))}
            </select>
            <p className={styles.speechModelHint}>
              {selectedTtsProvider === 'qwen'
                ? 'Choose 0.85× for slower speech, 1× for regular speed or 1.15× for faster speech.'
                : selectedTtsProvider === 'disabled'
                  ? 'Text learning continues; listening and speaking are skipped until you turn audio on.'
                  : ttsModels.length > 0
                    ? `${ttsModels.length} model${ttsModels.length === 1 ? '' : 's'} available for ${activeSpeechLanguageName}.`
                    : `No ${activeSpeechLanguageName} TTS model is available on this provider.`}
            </p>
          </div>

          <div className={styles.speechModelPanel}>
            <div className={styles.speechModelTopline}>Speech to text</div>
            <div className={styles.speechModelProvider}>
              {providerLabel(selectedSttProvider, sttProviderMeta)}
            </div>
            <label htmlFor="preferredSttModel" className={styles.fieldLabel}>
              Model
            </label>
            <select
              id="preferredSttModel"
              className={styles.modelSelect}
              value={
                sttModels.some((model) => model.id === preferredSttModel) ? preferredSttModel : ''
              }
              onChange={(event) => {
                setPreferredSttModel(event.target.value);
                setSpeechSaved(false);
              }}
              disabled={
                speechSaving ||
                selectedTtsProvider === 'disabled' ||
                !sttProviderAvailable ||
                sttModels.length === 0
              }
              aria-label="Preferred speech-to-text model"
            >
              <option value="">Best compatible default</option>
              {sttModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {speechModelLabel(model, sttModels)}
                </option>
              ))}
            </select>
            <p className={styles.speechModelHint}>
              {sttModels.length > 0
                ? `${sttModels.length} model${sttModels.length === 1 ? '' : 's'} available for ${activeSpeechLanguageName}.`
                : `No ${activeSpeechLanguageName} STT model is available on this provider.`}
            </p>
          </div>
        </div>

        {speechError && (
          <p role="alert" className={styles.errorText}>
            {speechError}
          </p>
        )}
        <div className={styles.formActions}>
          <Button
            onClick={handleSaveSpeechModels}
            loading={speechSaving}
            disabled={speechSaving || !ttsProviderAvailable || ttsModels.length === 0}
          >
            {speechSaved ? 'Saved' : 'Save Speech Models'}
          </Button>
        </div>
      </section>

      {/* Interests Section */}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Interests</h2>
        <p className={styles.interestsDescription}>
          Select topics you want to study. Sotto uses these to suggest sourced-class topics on
          things that interest you.
        </p>
        <InterestGrid
          categories={interestCategories}
          selectedTagIds={interestIds}
          customTags={customTags}
          onChange={handleInterestsChange}
        />
        <div className={styles.formActions}>
          <Button
            onClick={handleSaveInterests}
            loading={interestsSaving}
            disabled={interestsSaving}
          >
            {interestsSaved ? 'Saved' : 'Save Interests'}
          </Button>
          {interestIds.length > 0 && (
            <Button
              variant="ghost"
              onClick={async () => {
                if (
                  !confirm(
                    'Clear all grid selections? This only removes manually picked interests — quiz answers are kept.'
                  )
                )
                  return;
                setInterestsResetting(true);
                try {
                  const res = await fetch('/api/v1/users/me', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ interests: [], customTags: [] }),
                  });
                  if (res.ok) {
                    setInterestIds([]);
                    setCustomTags([]);
                  }
                } finally {
                  setInterestsResetting(false);
                }
              }}
              loading={interestsResetting}
              disabled={interestsResetting}
            >
              Clear Grid Selections
            </Button>
          )}
        </div>
      </section>

      {/* Notifications Section */}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Notifications</h2>
        <div className={styles.toggleList}>
          <label className={styles.toggleRow}>
            <div className={styles.toggleInfo}>
              <span className={styles.toggleLabel}>Email Notifications</span>
              <span className={styles.toggleDescription}>
                Receive updates about your lessons via email
              </span>
            </div>
            <input
              type="checkbox"
              className={styles.toggle}
              checked={emailNotifications}
              onChange={async (e) => {
                const checked = e.target.checked;
                setEmailNotifications(checked);
                await fetch('/api/v1/users/me', {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ emailNotifications: checked }),
                });
              }}
              aria-label="Toggle email notifications"
            />
          </label>
          <label className={styles.toggleRow}>
            <div className={styles.toggleInfo}>
              <span className={styles.toggleLabel}>Push Notifications</span>
              <span className={styles.toggleDescription}>
                {pushState === 'denied'
                  ? 'Push notifications are blocked in your browser settings'
                  : pushState === 'unsupported'
                    ? 'Push notifications are not supported in this browser'
                    : pushState === 'unavailable'
                      ? 'Could not check this device. Turn on notifications to try again.'
                      : 'Get notified when your lesson is ready'}
              </span>
            </div>
            <input
              type="checkbox"
              className={styles.toggle}
              checked={pushNotifications && pushState === 'granted'}
              disabled={
                savingPush ||
                pushState === 'loading' ||
                pushState === 'denied' ||
                pushState === 'unsupported'
              }
              onChange={async (e) => {
                const checked = e.target.checked;
                setSavingPush(true);
                setPushError('');
                try {
                  if (checked && pushState !== 'granted' && !(await pushSubscribe())) {
                    setPushError('Could not enable push notifications on this device.');
                    return;
                  }
                  if (checked === pushNotifications) return;
                  const response = await fetch('/api/v1/users/me', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ pushNotifications: checked }),
                  });
                  if (!response.ok) throw new Error('Push preference was not saved');
                  setPushNotifications(checked);
                  if (!checked) {
                    try {
                      await pushUnsubscribe();
                    } catch {
                      setPushError(
                        'Push notifications are off for this profile, but this device could not be removed.'
                      );
                    }
                  }
                } catch {
                  setPushError('Could not save your push notification preference. Try again.');
                } finally {
                  setSavingPush(false);
                }
              }}
              aria-label="Toggle push notifications"
            />
          </label>
          {pushError && (
            <p className={styles.errorText} role="alert">
              {pushError}
            </p>
          )}
          <label className={styles.toggleRow}>
            <div className={styles.toggleInfo}>
              <span className={styles.toggleLabel}>Agent Usage Status</span>
              <span className={styles.toggleDescription}>
                Show Claude Code and Codex time windows in the dashboard sidebar
              </span>
            </div>
            <input
              type="checkbox"
              className={styles.toggle}
              checked={showAgentUsageStatus}
              onChange={async (e) => {
                const checked = e.target.checked;
                setShowAgentUsageStatus(checked);
                await fetch('/api/v1/users/me', {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ showAgentUsageStatus: checked }),
                });
                router.refresh();
              }}
              aria-label="Toggle agent usage status"
            />
          </label>
        </div>
      </section>

      {/* AI Preferences Section */}
      {aiModelOptions.length > 0 && (
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>AI Preferences</h2>
          <p className={styles.sectionDesc}>
            Choose your default AI model for new lessons. You can override this per-lesson in the
            creation flow.
          </p>
          <div className={styles.form}>
            <div className={styles.fieldGroup}>
              <label htmlFor="preferredAiModel" className={styles.fieldLabel}>
                Default AI Model
              </label>
              <select
                id="preferredAiModel"
                className={styles.modelSelect}
                value={preferredAiModel}
                onChange={(e) => setPreferredAiModel(e.target.value)}
                aria-label="Preferred AI model for lesson generation"
              >
                <option value="">System default (Auto)</option>
                {aiModelOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                    {m.group ? ` (${m.group})` : ''} &mdash; {m.tier}
                  </option>
                ))}
              </select>
            </div>
            <div className={styles.formActions}>
              <Button
                onClick={async () => {
                  setAiPrefSaving(true);
                  setAiPrefSaved(false);
                  try {
                    const response = await fetch('/api/v1/users/me', {
                      method: 'PATCH',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ preferredAiModel: preferredAiModel || null }),
                    });
                    if (response.ok) {
                      setAiPrefSaved(true);
                      setTimeout(() => setAiPrefSaved(false), 3000);
                    }
                  } finally {
                    setAiPrefSaving(false);
                  }
                }}
                loading={aiPrefSaving}
                disabled={aiPrefSaving}
              >
                {aiPrefSaved ? 'Saved' : 'Save AI Preference'}
              </Button>
            </div>
          </div>
        </section>
      )}

      {/* Danger Zone */}
      <section className={`${styles.section} ${styles.dangerSection}`}>
        <h2 className={styles.sectionTitle}>Danger Zone</h2>
        <p className={styles.dangerText}>
          Permanently delete your account and all associated data. This action cannot be undone.
        </p>
        {!showDeleteConfirm ? (
          <Button variant="danger" onClick={() => setShowDeleteConfirm(true)}>
            Delete Account
          </Button>
        ) : (
          <div className={styles.deleteConfirm}>
            <p className={styles.confirmText}>
              Your courses, lessons, and progress will be deleted.
            </p>
            <div className={styles.confirmActions}>
              <Button variant="danger" onClick={handleDeleteAccount} loading={deletingAccount}>
                Yes, Delete My Account
              </Button>
              <Button
                variant="ghost"
                disabled={deletingAccount}
                onClick={() => {
                  setDeleteAccountError('');
                  setShowDeleteConfirm(false);
                }}
              >
                Cancel
              </Button>
            </div>
            {deleteAccountError && (
              <p className={styles.errorText} role="alert">
                {deleteAccountError}
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
