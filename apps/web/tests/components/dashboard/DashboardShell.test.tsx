import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DashboardShell } from '@/app/(dashboard)/DashboardShell';

const playerState = vi.hoisted(() => ({ episodeId: null as string | null }));
const pushState = vi.hoisted(() => ({
  pushState: 'prompt' as 'prompt' | 'granted' | 'unsupported',
  subscribe: vi.fn(async () => true),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/learn',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('@/components/providers/AudioPlayerProvider', () => ({
  usePlayer: () => ({ episodeId: playerState.episodeId }),
}));

vi.mock('@/lib/hooks/usePushSubscription', () => ({
  usePushSubscription: () => pushState,
}));

vi.mock('@/components/providers/NotificationProvider', () => ({
  NotificationProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/notifications/NotificationDropdown', () => ({
  NotificationDropdown: () => <div data-testid="notifications" />,
}));

vi.mock('@/components/layout/Sidebar', () => ({
  Sidebar: () => <nav aria-label="Sidebar" />,
}));

vi.mock('@/components/layout/AvatarMenu', () => ({
  AvatarMenu: () => <div data-testid="avatar" />,
}));

const testUser = {
  id: 'user-1',
  name: 'Ada',
  email: 'ada@example.com',
  image: null,
  role: 'USER' as const,
};

afterEach(() => {
  vi.restoreAllMocks();
  playerState.episodeId = null;
  pushState.pushState = 'prompt';
  pushState.subscribe.mockClear();
});

describe('DashboardShell', () => {
  it('renders and dismisses the push prompt safely when localStorage throws', async () => {
    const user = userEvent.setup();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });

    render(
      <DashboardShell user={testUser}>
        <main>Courses</main>
      </DashboardShell>
    );

    expect(screen.getByText('Courses')).toBeInTheDocument();
    const dismissButton = screen.getByRole('button', { name: /not now|dismiss/i });
    await user.click(dismissButton);
    expect(screen.queryByRole('button', { name: /not now|dismiss/i })).not.toBeInTheDocument();
  });

  it('enables notifications and hides the push prompt safely when localStorage throws', async () => {
    const user = userEvent.setup();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });

    render(
      <DashboardShell user={testUser}>
        <main>Courses</main>
      </DashboardShell>
    );

    const enableButton = screen.getByRole('button', { name: /enable/i });
    await user.click(enableButton);
    expect(pushState.subscribe).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /enable/i })).not.toBeInTheDocument();
  });

  it('toggles mobile safe-area clearance class based on whether an episode is active', () => {
    playerState.episodeId = null;
    const { rerender } = render(
      <DashboardShell user={testUser}>
        <main>Idle content</main>
      </DashboardShell>
    );
    const idleContent = screen.getByText('Idle content').parentElement;
    expect(idleContent?.className).not.toMatch(/contentWithPlayer/);

    playerState.episodeId = 'ep-1';
    rerender(
      <DashboardShell user={testUser}>
        <main>Active episode content</main>
      </DashboardShell>
    );

    const activeContent = screen.getByText('Active episode content').parentElement;
    expect(activeContent?.className).toMatch(/contentWithPlayer/);
  });
});
