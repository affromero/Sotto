import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AccessScreen } from '@/app/access/AccessScreen';
import { SecurityScreen } from '@/app/access/security/SecurityScreen';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

function serveHousehold(signedIn: boolean) {
  const expiresAt = Date.now() + 60_000;
  vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    switch (url) {
      case '/api/v1/access/session':
        return signedIn
          ? Response.json({ principal: null, sessionId: 'browser', expiresAt })
          : Response.json({ error: 'unauthorized' }, { status: 401 });
      case '/api/v1/access/capabilities':
        return Response.json({ password: true, passkeys: false, householdPasskeys: false });
      case '/api/v1/access/authorize-owner':
        return Response.json({ ok: true });
      case '/api/v1/access/household-passkeys':
        return Response.json({ passkeys: [] });
      case '/api/v1/access/sessions':
        return Response.json({
          sessions: [{ id: 'browser', principalId: null, name: 'This device', expiresAt }],
        });
      default:
        throw new Error('Unexpected access request');
    }
  });
}

describe('Household access', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers a password manager the app name and current password without a visible username field', async () => {
    serveHousehold(false);
    render(<AccessScreen returnToSecurity={false} />);
    const enter = screen.getByRole('button', { name: 'Continue' });
    await waitFor(() => expect(enter).toBeEnabled());
    expect(screen.getByRole('heading', { name: 'Open Sotto' })).toBeVisible();
    const username = screen.getByDisplayValue('Sotto');
    expect(username).toHaveAttribute('autocomplete', 'username');
    expect(username).not.toBeVisible();
    const password = screen.getByLabelText('Password');
    expect(password).toHaveAttribute('type', 'password');
    expect(password).toHaveAttribute('autocomplete', 'current-password');
    const user = userEvent.setup();
    await user.tab();
    expect(password).toHaveFocus();
    await user.tab();
    expect(enter).toHaveFocus();
  });

  it('keeps password changes behind a disclosure and preserves a direct way back to learning', async () => {
    serveHousehold(true);
    const user = userEvent.setup();
    render(<SecurityScreen />);
    expect(
      screen.getByRole('heading', { name: 'Security settings', level: 1 })
    ).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'App access', level: 2 })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Back to learning' })).toHaveAttribute(
      'href',
      '/dashboard'
    );
    const devices = screen.getByRole('region', { name: 'Signed-in browsers' });
    expect(within(devices).getByRole('button', { name: 'Sign out' })).toBeEnabled();
    const change = screen.getByText('Change shared password');
    expect(screen.getByLabelText('New password')).not.toBeVisible();
    await user.click(change);
    expect(screen.getByLabelText('New password')).toBeVisible();
    expect(screen.getByLabelText('New password')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByRole('button', { name: 'Change password' })).toBeEnabled();
  });
});
