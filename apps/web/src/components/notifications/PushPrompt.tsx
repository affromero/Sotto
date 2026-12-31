'use client';

import { Bell, X } from 'lucide-react';
import styles from './PushPrompt.module.css';

interface PushPromptProps {
  onEnable: () => void;
  onDismiss: () => void;
}

export function PushPrompt({ onEnable, onDismiss }: PushPromptProps) {
  return (
    <div className={styles.banner} role="group" aria-label="Lesson notifications">
      <div className={styles.content}>
        <Bell size={18} aria-hidden="true" />
        <p>Get notified when your lesson is ready.</p>
      </div>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.enableButton}
          onClick={onEnable}
          aria-label="Enable push notifications"
        >
          Enable
        </button>
        <button
          type="button"
          className={styles.dismissButton}
          onClick={onDismiss}
          aria-label="Dismiss push notification prompt"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
