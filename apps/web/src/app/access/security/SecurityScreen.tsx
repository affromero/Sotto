'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { AccessSecurity } from 'thesidedoor/react';
import 'thesidedoor/styles.css';
import { EntryScreen } from '@/components/profiles/EntryScreen';
import theme from '../AccessScreen.module.css';
import styles from './SecurityScreen.module.css';

export function SecurityScreen() {
  const router = useRouter();
  return (
    <EntryScreen>
      <div className={styles.content}>
        <h1 className={styles.srOnly}>Security settings</h1>
        <Link className={styles.back} href="/dashboard">
          <ArrowLeft size={18} aria-hidden="true" />
          Back to learning
        </Link>
        <AccessSecurity
          copy={{ passwordManagerName: 'Sotto' }}
          endpoint="/api/v1/access"
          showRecoveryCodes={false}
          classes={{
            root: styles.security,
            form: theme.form,
            label: theme.label,
            input: theme.input,
            button: theme.button,
            secondary: theme.secondary,
            error: theme.error,
            hint: theme.hint,
          }}
          onSignInRequired={() => {
            router.push('/access?returnTo=security');
            router.refresh();
          }}
          onHouseholdEntered={() => {
            router.push('/profiles');
            router.refresh();
          }}
        />
      </div>
    </EntryScreen>
  );
}
