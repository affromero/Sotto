import type { ReactNode } from 'react';
import Image from 'next/image';
import styles from './EntryScreen.module.css';

export function EntryScreen({ children }: { children: ReactNode }) {
  return (
    <main className={styles.root}>
      <p className={styles.brand}>
        <Image src="/brand/sotto-mark.svg" alt="" width={24} height={24} unoptimized />
        Sotto
      </p>
      {children}
    </main>
  );
}
