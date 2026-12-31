import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

beforeEach(() => {
  vi.spyOn(global, 'fetch').mockImplementation(async (input) =>
    Response.json(String(input).includes('agent-usage') ? { providers: [] } : testUser)
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  playerState.episodeId = null;
  pushState.pushState = 'prompt';
  pushState.subscribe.mockClear();
});

describe('DashboardShell', () => {
  it('offers notification opt-in after the learner content without interrupting it', async () => {
    render(
      <DashboardShell user={testUser}>
        <main>Courses</main>
      </DashboardShell>
    );
    await screen.findByRole('button', { name: 'Open profile menu' });
    const prompt = screen.getByRole('group', { name: 'Lesson notifications' });
    expect(screen.getByRole('main').compareDocumentPosition(prompt)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(within(prompt).getByRole('button', { name: /enable push/i })).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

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

  it('lets the learner leave the profile menu with Escape and keep keyboard focus', async () => {
    const user = userEvent.setup();
    render(
      <DashboardShell user={testUser}>
        <main>Courses</main>
      </DashboardShell>
    );
    const trigger = await screen.findByRole('button', { name: 'Open profile menu' });
    await user.click(trigger);
    await user.tab();
    expect(screen.getByRole('menuitem', { name: /switch profiles/i })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('toggles mobile safe-area clearance class based on whether an episode is active', async () => {
    playerState.episodeId = null;
    const { rerender } = render(
      <DashboardShell user={testUser}>
        <main>Idle content</main>
      </DashboardShell>
    );
    await screen.findByRole('button', { name: 'Open profile menu' });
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

describe('Mobile navigation drawer', () => {
  let frame: HTMLIFrameElement;

  beforeEach(() => {
    frame = document.createElement('iframe');
    frame.width = '375';
    document.body.append(frame);
    const viewport = frame.contentWindow!;
    const mobile = viewport.document;
    document.head
      .querySelectorAll('style')
      .forEach((style) => mobile.head.append(style.cloneNode(true)));
    vi.stubGlobal('matchMedia', viewport.matchMedia.bind(viewport));
    // jsdom leaves these native methods unimplemented. Only stub this frame.
    Object.assign(Object.getPrototypeOf(mobile.createElement('dialog')), {
      showModal(this: HTMLDialogElement) {
        this.open = true;
      },
      close(this: HTMLDialogElement) {
        this.open = false;
      },
    });
  });

  afterEach(() => {
    frame.remove();
  });

  async function openNavigation() {
    const mobile = frame.contentDocument!;
    const user = userEvent.setup({ document: mobile });
    const shell = render(
      <DashboardShell user={testUser}>
        <main>Courses</main>
      </DashboardShell>,
      { baseElement: mobile.body }
    );
    const trigger = shell.getByRole('button', { name: 'Open navigation menu' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(shell.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(trigger);
    const dialog = shell.getByRole('dialog', { name: 'Main navigation' });
    expect(trigger).toHaveAttribute('aria-controls', dialog.id);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const close = within(dialog).getByRole('button', { name: 'Close navigation menu' });
    expect(close).toHaveFocus();
    return { user, shell, trigger, dialog, close };
  }

  it.each(['close', 'cancel', 'backdrop', 'link'])('closes on %s', async (action) => {
    const { user, shell, trigger, dialog, close } = await openNavigation();
    if (action === 'close') await user.click(close);
    if (action === 'cancel') fireEvent(dialog, new Event('cancel', { cancelable: true }));
    if (action === 'backdrop') await user.click(dialog);
    if (action === 'link') {
      const learn = within(dialog).getByRole('link', { name: 'Learn' });
      learn.addEventListener('click', (event) => event.preventDefault());
      await user.click(learn);
    }
    expect(shell.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('returns to desktop navigation without reopening the drawer on resize back', async () => {
    const { shell, trigger } = await openNavigation();
    frame.width = '1024';
    expect(await shell.findByRole('complementary', { name: 'Main navigation' })).toBeVisible();
    frame.width = '375';
    await waitFor(() => expect(shell.queryByRole('complementary')).not.toBeInTheDocument());
    expect(shell.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
});
