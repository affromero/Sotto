'use client';

import Link from 'next/link';
import { BookOpen, GalleryVerticalEnd, Network, Settings, Gamepad2 } from 'lucide-react';
import styles from './MobileNav.module.css';

interface MobileNavProps {
  currentPath: string;
  hasActivePlayer?: boolean;
}

const dashboardLinks = [
  { href: '/learn', label: 'Learn', icon: BookOpen },
  { href: '/learn/vocabulary', label: 'Words', icon: GalleryVerticalEnd },
  { href: '/memory', label: 'Memory', icon: Network },
  { href: '/play', label: 'Play', icon: Gamepad2 },
  { href: '/settings', label: 'Settings', icon: Settings },
];

export function DashboardLinks({
  currentPath,
  linkClass,
}: {
  currentPath: string;
  linkClass: string;
}) {
  const active = dashboardLinks
    .filter(({ href }) => currentPath === href || currentPath.startsWith(`${href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return dashboardLinks.map(({ href, label, icon: Icon }) => (
    <Link
      key={href}
      href={href}
      className={linkClass}
      aria-current={href === active ? 'page' : undefined}
    >
      <span className={styles.symbol} aria-hidden="true" data-icon={label}>
        <Icon size={20} strokeWidth={2.3} />
      </span>
      {label}
    </Link>
  ));
}

export function MobileNav({ currentPath, hasActivePlayer = false }: MobileNavProps) {
  return (
    <nav
      className={`${styles.mobileNav} ${hasActivePlayer ? styles.mobileNavWithPlayer : ''}`}
      aria-label="Mobile navigation"
    >
      <DashboardLinks currentPath={currentPath} linkClass={styles.tab} />
    </nav>
  );
}
