import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Sidebar } from '@/components/layout/Sidebar';

vi.mock('@/components/layout/AccountSwitcher', () => ({
  AccountSwitcher: ({ variant }: { variant: string }) => (
    <div data-testid="account-switcher" data-variant={variant} />
  ),
}));

vi.mock('@/components/notifications/NotificationDropdown', () => ({
  NotificationDropdown: () => <div data-testid="notification-dropdown" />,
}));

vi.mock('@/components/layout/AgentUsageStatus', () => ({
  AgentUsageStatus: ({ enabled }: { enabled: boolean }) => (
    <div data-testid="agent-usage-status" data-enabled={String(enabled)} />
  ),
}));

const mockUser = {
  name: 'John Doe',
  email: 'john@example.com',
  image: 'https://example.com/avatar.jpg',
};

describe('Sidebar', () => {
  it('renders Sotto logo', () => {
    render(<Sidebar currentPath="/learn" />);
    expect(screen.getByText('Sotto')).toBeInTheDocument();
  });

  it('renders the language-focused navigation for a default USER', () => {
    render(<Sidebar currentPath="/learn" />);

    expect(screen.getByText('Learn')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Words' })).toHaveAttribute(
      'href',
      '/learn/vocabulary'
    );
    expect(screen.getByText('Memory')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Play' })).toHaveAttribute('href', '/play');
    expect(screen.getByText('Settings')).toBeInTheDocument();
    // Analytics is admin-only; the old episode surfaces are gone.
    expect(screen.queryByText('Analytics')).not.toBeInTheDocument();
    // API key management now lives under Settings → Connect a device, not the sidebar.
    expect(screen.queryByText('API Keys')).not.toBeInTheDocument();
    expect(screen.queryByText('Create')).not.toBeInTheDocument();
    expect(screen.queryByText('Voices')).not.toBeInTheDocument();
    expect(screen.queryByText('Library')).not.toBeInTheDocument();
    expect(screen.queryByText('System Status')).not.toBeInTheDocument();
  });

  it('marks active link with aria-current for exact path match', () => {
    render(<Sidebar currentPath="/learn" />);
    expect(screen.getByText('Learn').closest('a')).toHaveAttribute('aria-current', 'page');
  });

  it('does not mark inactive links with aria-current', () => {
    render(<Sidebar currentPath="/learn" />);
    expect(screen.getByText('Memory').closest('a')).not.toHaveAttribute('aria-current');
  });

  it('has correct href attributes for all links', () => {
    render(<Sidebar currentPath="/learn" />);
    expect(screen.getByText('Learn').closest('a')).toHaveAttribute('href', '/learn');
    expect(screen.getByText('Memory').closest('a')).toHaveAttribute('href', '/memory');
    expect(screen.getByText('Settings').closest('a')).toHaveAttribute('href', '/settings');
  });

  it('shows the admin panel only for ADMIN', () => {
    const adminUser = { ...mockUser, role: 'ADMIN' };
    render(<Sidebar currentPath="/learn" user={adminUser} />);

    expect(screen.getByText('Admin Panel')).toBeInTheDocument();
    expect(screen.queryByText('API Keys')).not.toBeInTheDocument();
    expect(screen.queryByText('Analytics')).not.toBeInTheDocument();
  });

  it('hides the admin panel for a non-admin user', () => {
    render(<Sidebar currentPath="/learn" user={mockUser} />);
    expect(screen.queryByText('Admin Panel')).not.toBeInTheDocument();
  });

  it('renders AccountSwitcher with dashboard variant', () => {
    render(<Sidebar currentPath="/learn" />);
    const switcher = screen.getByTestId('account-switcher');
    expect(switcher).toBeInTheDocument();
    expect(switcher).toHaveAttribute('data-variant', 'dashboard');
  });

  it('renders agent usage status when enabled', () => {
    render(<Sidebar currentPath="/learn" showAgentUsageStatus />);
    expect(screen.getByTestId('agent-usage-status')).toHaveAttribute('data-enabled', 'true');
  });

  it('passes the disabled preference to agent usage status', () => {
    render(<Sidebar currentPath="/learn" showAgentUsageStatus={false} />);
    expect(screen.getByTestId('agent-usage-status')).toHaveAttribute('data-enabled', 'false');
  });

  it('keeps the course section selected on a nested practice route', () => {
    const { rerender } = render(<Sidebar currentPath="/learn/vocabulary" />);
    expect(screen.getByRole('link', { current: 'page' })).toHaveAccessibleName('Words');
    rerender(<Sidebar currentPath="/learn/practice" />);
    expect(screen.getByRole('link', { current: 'page' })).toHaveAccessibleName('Learn');
    expect(screen.queryByRole('button', { name: 'Close navigation menu' })).not.toBeInTheDocument();
  });

  it('has proper ARIA navigation labels', () => {
    render(<Sidebar currentPath="/settings/devices" />);
    expect(screen.getByRole('complementary', { name: 'Main navigation' })).toContainElement(
      screen.getByRole('navigation', { name: 'Dashboard navigation' })
    );
    expect(screen.getByRole('link', { current: 'page' })).toHaveAccessibleName('Settings');
  });

  it('logo links to home page', () => {
    render(<Sidebar currentPath="/learn" />);
    expect(screen.getByText('Sotto').closest('a')).toHaveAttribute('href', '/');
  });
});
