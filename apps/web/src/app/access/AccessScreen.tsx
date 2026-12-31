'use client';

import Image from 'next/image';
import { AccessForm } from 'thesidedoor/react';
import { EntryScreen } from '@/components/profiles/EntryScreen';
import styles from './AccessScreen.module.css';

export function AccessScreen({ returnToSecurity }: { returnToSecurity: boolean }) {
  return (
    <EntryScreen>
      <div className={styles.content}>
        <div className={styles.scene}>
          <Image
            className={styles.illustration}
            src="/illustrations/flight.webp"
            alt=""
            width={1536}
            height={1024}
            loading="eager"
            unoptimized
          />
        </div>
        <div className={styles.signIn}>
          <h1>Open Sotto</h1>
          <AccessForm
            copy={{ householdAccount: 'Sotto' }}
            endpoint="/api/v1/access"
            initialMode="household"
            modes={['household']}
            claimModes={['household']}
            classes={{
              root: styles.access,
              form: styles.form,
              navigation: styles.navigation,
              label: styles.label,
              input: styles.input,
              button: styles.button,
              secondary: styles.secondary,
              error: styles.error,
              hint: styles.hint,
            }}
            onSignedIn={(session) =>
              window.location.assign(
                session.principal
                  ? returnToSecurity
                    ? '/access/security'
                    : '/dashboard'
                  : '/profiles'
              )
            }
          />
        </div>
      </div>
    </EntryScreen>
  );
}
