'use client';

import { useEffect, useRef, useState } from 'react';
import { Volume2 } from 'lucide-react';
import { vocabularyAudioResponseSchema } from '@sotto/shared';
import styles from './LocalPronunciation.module.css';

type Subject = { endpoint: string; profileId?: string; forWord?: string };
const labels = {
  idle: 'Hear pronunciation',
  preparing: 'Preparing…',
  ready: 'Hear again',
  blocked: 'Tap to play',
  error: 'Retry audio',
};

class PreparationFailed extends Error {}

async function checkResponse(response: Response, message: string) {
  if (response.ok) return;
  const body: unknown = await response.json().catch(() => null);
  throw new Error(
    body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
      ? body.error
      : message
  );
}

async function requestClip({ endpoint, profileId }: Subject, signal: AbortSignal, retry: boolean) {
  const headers: Record<string, string> = profileId
    ? { 'x-sotto-expected-profile-id': profileId }
    : {};
  for (let attempt = 0; attempt < 60; attempt++) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ retry: attempt === 0 && retry }),
      signal,
    });
    await checkResponse(response, 'Couldn’t prepare local pronunciation.');
    const body: unknown = await response.json().catch(() => null);
    signal.throwIfAborted();
    const result = vocabularyAudioResponseSchema.safeParse(body);
    if (!result.success) throw new Error('Couldn’t verify the pronunciation status.');
    const { status, error } = result.data;
    if (status === 'FAILED' || status === 'UNRESOLVED')
      throw new PreparationFailed(error ?? 'Check local speech in Settings.');
    if (status === 'READY') {
      // Fetch this short clip with the same profile check as preparation. Playing
      // the local blob also avoids WebKit's byte-range probe on the audio route.
      const audio = await fetch(endpoint, { headers, cache: 'no-store', signal });
      await checkResponse(audio, 'Couldn’t load the pronunciation.');
      const clip = await audio.blob();
      if (!clip.size || !clip.type.startsWith('audio/'))
        throw new Error('No playable audio was returned.');
      return clip;
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      }, 1500);
      const abort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      signal.addEventListener('abort', abort, { once: true });
    });
  }
  throw new Error('Local pronunciation is still preparing. Try again to check its saved status.');
}

function release(player: HTMLAudioElement | null) {
  if (!player?.src) return;
  player.pause();
  URL.revokeObjectURL(player.src);
  player.removeAttribute('src');
}

export function LocalPronunciation(props: Subject) {
  return <PronunciationPlayer key={JSON.stringify([props.profileId, props.endpoint])} {...props} />;
}

function PronunciationPlayer(subject: Subject) {
  const [status, setStatus] = useState<keyof typeof labels>('idle');
  const [error, setError] = useState('');
  const audio = useRef<HTMLAudioElement>(null);
  const request = useRef<AbortController | null>(null);
  const retryPreparation = useRef(false);

  useEffect(() => {
    const player = audio.current;
    return () => {
      request.current?.abort();
      release(player);
    };
  }, []);

  async function play() {
    const player = audio.current;
    if (!player || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setError('');
    try {
      if (!player.src) {
        setStatus('preparing');
        const clip = await requestClip(subject, signal, retryPreparation.current);
        if (signal.aborted) return;
        player.src = URL.createObjectURL(clip);
      } else {
        // Keep play() inside the tap when the browser requires a fresh gesture.
        player.pause();
        if (player.currentTime > 0) player.currentTime = 0;
      }
      await player.play();
      if (!signal.aborted) setStatus('ready');
    } catch (cause) {
      if (signal.aborted) return;
      if (player.src && cause instanceof DOMException && cause.name === 'NotAllowedError') {
        setStatus('blocked');
        if (status === 'blocked') setError('Allow audio for this site, then try again.');
        return;
      }
      retryPreparation.current = cause instanceof PreparationFailed;
      setStatus('error');
      setError(
        !player.src && cause instanceof Error
          ? cause.message
          : 'Couldn’t play this pronunciation. Try again.'
      );
      release(player);
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return (
    <div className={styles.root}>
      <audio ref={audio} hidden />
      <button
        type="button"
        aria-label={subject.forWord ? `${labels[status]} · ${subject.forWord}` : undefined}
        title={subject.forWord ? labels[status] : undefined}
        className={subject.forWord ? styles.replay : undefined}
        aria-disabled={status === 'preparing'}
        onClick={() => void play()}
        aria-busy={status === 'preparing'}
      >
        <Volume2 size={18} aria-hidden="true" />
        {!subject.forWord && labels[status]}
      </button>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
