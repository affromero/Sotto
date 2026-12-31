'use client';

import { usePlayer } from '@/components/providers/AudioPlayerProvider';
import { WaveformBars } from '@/components/ui/WaveformBars';
import styles from './MiniPlayer.module.css';

interface MiniPlayerProps {
  episodeTitle?: string;
  onExpand?: () => void;
  onClose?: () => void;
}

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function MiniPlayer({ episodeTitle, onExpand, onClose }: MiniPlayerProps) {
  const player = usePlayer();

  if (!player || !player.episodeId) return null;

  const duration = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : 0;
  const elapsed = formatTime(player.currentTime);
  const total = formatTime(duration);

  return (
    <div className={`${styles.miniPlayer} ${player.isPlaying ? styles.playing : ''}`}>
      <div className={styles.content}>
        <button
          type="button"
          className={styles.artworkButton}
          onClick={onExpand}
          aria-label="Expand player"
        >
          <div className={styles.artwork}>
            {player.isPlaying ? (
              <WaveformBars className={styles.artworkWaveform} />
            ) : (
              <span className={styles.artworkLetter}>
                {episodeTitle?.charAt(0).toUpperCase() || 'P'}
              </span>
            )}
          </div>
        </button>

        <button type="button" className={styles.info} onClick={onExpand} title={episodeTitle}>
          <span className={styles.title}>{episodeTitle || 'Now Playing'}</span>
          <span className={styles.time}>
            {elapsed} / {total}
          </span>
        </button>

        <input
          className={styles.seekBar}
          type="range"
          min={0}
          max={duration}
          step="any"
          value={Math.min(player.currentTime, duration)}
          disabled={!duration}
          onChange={(event) => player.seek(event.currentTarget.valueAsNumber)}
          aria-label="Seek"
          aria-valuetext={`${elapsed} of ${total}`}
        />

        <button
          type="button"
          className={styles.playButton}
          onClick={player.toggle}
          aria-label={player.isPlaying ? 'Pause' : 'Play'}
        >
          {player.isPlaying ? (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <rect x="6" y="4" width="4" height="16" rx="1" />
              <rect x="14" y="4" width="4" height="16" rx="1" />
            </svg>
          ) : (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="6,4 20,12 6,20" />
            </svg>
          )}
        </button>

        {onClose && (
          <button
            type="button"
            className={styles.closeButton}
            onClick={onClose}
            aria-label="Close player"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
