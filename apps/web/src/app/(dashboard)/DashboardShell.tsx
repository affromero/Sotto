'use client';

import { usePathname } from 'next/navigation';
import { useCallback, useState } from 'react';
import { DashboardLogo, Sidebar } from '@/components/layout/Sidebar';
import { MobileNav } from '@/components/layout/MobileNav';
import { usePlayer } from '@/components/providers/AudioPlayerProvider';
import { NotificationDropdown } from '@/components/notifications/NotificationDropdown';
import { NotificationProvider } from '@/components/providers/NotificationProvider';
import { AvatarMenu } from '@/components/layout/AvatarMenu';
import { PushPrompt } from '@/components/notifications/PushPrompt';
import { usePushSubscription } from '@/lib/hooks/usePushSubscription';
import { Menu } from 'lucide-react';
import styles from './DashboardShell.module.css';

interface DashboardShellProps {
  user: {
    id: string;
    name: string | null;
    email: string | null;
    image: string | null;
    role: 'USER' | 'ADMIN';
  };
  hasEpisodes?: boolean;
  showAgentUsageStatus?: boolean;
  children: React.ReactNode;
}

export function DashboardShell({
  user,
  hasEpisodes = false,
  showAgentUsageStatus = true,
  children,
}: DashboardShellProps) {
  const pathname = usePathname();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);
  const [pushDismissed, setPushDismissed] = useState(() => {
    if (typeof window === 'undefined') return true;
    try {
      return localStorage.getItem('sotto:push-prompt-dismissed') === 'true';
    } catch {
      return false;
    }
  });
  const player = usePlayer();
  const hasActivePlayer = !!player.episodeId;
  const { pushState, subscribe } = usePushSubscription();

  return (
    <NotificationProvider key={user.id}>
      <div className={styles.layout}>
        <Sidebar
          currentPath={pathname}
          isOpen={sidebarOpen}
          onClose={closeSidebar}
          hasEpisodes={hasEpisodes}
          hasActivePlayer={hasActivePlayer}
          showAgentUsageStatus={showAgentUsageStatus}
          user={user}
        />

        <div className={styles.main}>
          <header className={styles.topBar}>
            <button
              className={styles.menuButton}
              onClick={(event) => {
                event.currentTarget.focus();
                setSidebarOpen(true);
              }}
              aria-label="Open navigation menu"
              aria-haspopup="dialog"
              aria-expanded={sidebarOpen}
              aria-controls="dashboard-navigation"
              type="button"
            >
              <Menu size={22} aria-hidden="true" />
            </button>
            <DashboardLogo />
            <div className={styles.headerRight}>
              <NotificationDropdown />
              <AvatarMenu user={user} />
            </div>
          </header>

          <div
            key={pathname}
            className={`${styles.content} ${hasActivePlayer ? styles.contentWithPlayer : ''}`}
          >
            {children}
            {pushState === 'prompt' && !pushDismissed && (
              <PushPrompt
                onEnable={async () => {
                  const ok = await subscribe();
                  if (ok) {
                    try {
                      localStorage.setItem('sotto:push-prompt-dismissed', 'true');
                    } catch {
                      // ignore storage failures (private mode or restricted WebView)
                    }
                    setPushDismissed(true);
                  }
                }}
                onDismiss={() => {
                  try {
                    localStorage.setItem('sotto:push-prompt-dismissed', 'true');
                  } catch {
                    // ignore storage failures (private mode or restricted WebView)
                  }
                  setPushDismissed(true);
                }}
              />
            )}
          </div>
        </div>

        <MobileNav currentPath={pathname} hasActivePlayer={hasActivePlayer} />
      </div>
    </NotificationProvider>
  );
}
