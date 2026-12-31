'use client';

import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { Shield, X } from 'lucide-react';
import { AccountSwitcher } from './AccountSwitcher';
import { dashboardDestination, dashboardLinks } from './MobileNav';
import { NotificationDropdown } from '@/components/notifications/NotificationDropdown';
import { AgentUsageStatus } from '@/components/layout/AgentUsageStatus';
import styles from './Sidebar.module.css';

interface SidebarProps {
  currentPath: string;
  isOpen?: boolean;
  onClose?: () => void;
  hasEpisodes?: boolean;
  hasActivePlayer?: boolean;
  showAgentUsageStatus?: boolean;
  user?: {
    name?: string | null;
    image?: string | null;
    email?: string | null;
    role?: string;
  };
}

const mobileLayout = '(max-width: 768px)';

function subscribeLayout(onChange: () => void) {
  const query = window.matchMedia?.(mobileLayout);
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
}

function isMobile() {
  return window.matchMedia?.(mobileLayout).matches ?? false;
}

export function DashboardLogo() {
  return (
    <Link href="/" className={styles.logo}>
      <Image src="/brand/sotto-mark.svg" alt="" width={28} height={28} unoptimized />
      Sotto
    </Link>
  );
}

export function Sidebar({
  currentPath,
  isOpen = false,
  onClose,
  hasActivePlayer = false,
  showAgentUsageStatus = true,
  user,
}: SidebarProps) {
  const mobile = useSyncExternalStore(subscribeLayout, isMobile, () => false);
  const active = dashboardDestination(currentPath);
  const drawer = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const dialog = drawer.current;
    if (!mobile || !dialog) {
      onClose?.();
      return;
    }
    dialog.showModal();
    closeButton.current?.focus();
    return () => dialog.close();
  }, [mobile, isOpen, onClose]);

  const content = (
    <div className={styles.sidebar}>
      <div className={styles.brand}>
        <DashboardLogo />
        {mobile && (
          <button
            ref={closeButton}
            type="button"
            className={styles.close}
            aria-label="Close navigation menu"
            onClick={onClose}
          >
            <X size={22} aria-hidden="true" />
          </button>
        )}
      </div>

      <nav className={styles.nav} aria-label="Dashboard navigation">
        {dashboardLinks.map(({ href, label, icon: Icon }) => {
          const isActive = href === active;
          return (
            <Link
              key={href}
              href={href}
              className={styles.navLink}
              aria-current={isActive ? 'page' : undefined}
            >
              <Icon size={21} aria-hidden="true" />
              {label}
            </Link>
          );
        })}
      </nav>

      <AgentUsageStatus enabled={showAgentUsageStatus} />

      <div className={styles.utilities}>
        <NotificationDropdown />
        {user?.role === 'ADMIN' && (
          <Link href="/admin" className={styles.adminLink}>
            <Shield size={18} aria-hidden="true" />
            Admin Panel
          </Link>
        )}
      </div>

      <AccountSwitcher variant="dashboard" hasActivePlayer={hasActivePlayer} />
    </div>
  );

  if (!mobile) {
    return (
      <aside id="dashboard-navigation" className={styles.rail} aria-label="Main navigation">
        {content}
      </aside>
    );
  }

  return (
    <dialog
      id="dashboard-navigation"
      ref={drawer}
      className={styles.drawer}
      aria-label="Main navigation"
      onCancel={onClose}
      onClick={(event) => {
        const target = event.target as Element;
        if (target === event.currentTarget || target.closest('a')) onClose?.();
      }}
    >
      {content}
    </dialog>
  );
}
