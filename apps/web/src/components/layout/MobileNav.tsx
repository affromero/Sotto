'use client';

import Link from 'next/link';
import { GraduationCap, Layers, Network, Settings, Gamepad2 } from 'lucide-react';
import styles from './MobileNav.module.css';

interface MobileNavProps {
  currentPath: string;
  hasActivePlayer?: boolean;
}

export const dashboardLinks = [
  { href: '/learn', label: 'Learn', icon: GraduationCap },
  { href: '/learn/vocabulary', label: 'Words', icon: Layers },
  { href: '/memory', label: 'Memory', icon: Network },
  { href: '/play', label: 'Play', icon: Gamepad2 },
  { href: '/settings', label: 'Settings', icon: Settings },
];

export function dashboardDestination(currentPath: string) {
  return dashboardLinks
    .filter(({ href }) => currentPath === href || currentPath.startsWith(`${href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
}

export function MobileNav({ currentPath, hasActivePlayer = false }: MobileNavProps) {
  const active = dashboardDestination(currentPath);
  return (
    <nav
      className={`${styles.mobileNav} ${hasActivePlayer ? styles.mobileNavWithPlayer : ''}`}
      aria-label="Mobile navigation"
    >
      {dashboardLinks.map(({ href, label, icon: Icon }) => {
        const isActive = href === active;
        return (
          <Link
            key={href}
            href={href}
            className={styles.tab}
            aria-current={isActive ? 'page' : undefined}
          >
            <Icon size={21} aria-hidden="true" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
