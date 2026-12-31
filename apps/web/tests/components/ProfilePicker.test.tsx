import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import userEvent from '@testing-library/user-event';

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));

vi.mock('next/image', () => ({
  default: ({ src, alt }: { src: string; alt: string }) => React.createElement('img', { src, alt }),
}));

import { ProfilePicker } from '@/components/profiles/ProfilePicker';
import type { HouseholdProfile } from '@/lib/profiles';

const owner: HouseholdProfile = {
  id: 'local-user',
  name: 'Marco',
  avatarUrl: '/avatars/capybara.png',
  isOwner: true,
  role: 'ADMIN',
  courseCount: 1,
  primaryCourse: { targetLang: 'it', level: 'A2' },
};

const member: HouseholdProfile = {
  id: 'lena',
  name: 'Lena',
  avatarUrl: '/avatars/toucan.png',
  isOwner: false,
  role: 'USER',
  courseCount: 0,
  primaryCourse: null,
};

describe('ProfilePicker', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    push.mockClear();
    refresh.mockClear();
  });

  it('renders a waiting status and disables profile actions before hydration', () => {
    const renderedPage = document.createElement('div');
    renderedPage.innerHTML = renderToStaticMarkup(
      <ProfilePicker profiles={[owner, member]} activeId="local-user" canCreateProfiles />
    );
    const initialPicker = within(renderedPage);
    expect(initialPicker.getByRole('status')).toHaveTextContent('Getting profiles ready');
    expect(initialPicker.getByRole('button', { name: 'Switch to Lena' })).toBeDisabled();
    expect(initialPicker.getByRole('button', { name: /Add learner/ })).toBeDisabled();
    expect(initialPicker.getByRole('button', { name: 'Manage profiles' })).toBeDisabled();
  });

  it('lists each learner and identifies the current profile and course', () => {
    render(<ProfilePicker profiles={[owner, member]} activeId="local-user" canCreateProfiles />);

    const profiles = screen.getByRole('list', { name: 'Learner profiles' });
    expect(within(profiles).getAllByRole('listitem')).toHaveLength(2);
    expect(within(profiles).getByText('Marco')).toBeInTheDocument();
    expect(screen.getByText('Italian · A2')).toBeInTheDocument();
    expect(within(profiles).getByText('Lena')).toBeInTheDocument();
    expect(screen.getByText('New learner')).toBeInTheDocument();
    const active = screen.getByRole('button', { name: /switch to marco/i, current: true });
    expect(active).toHaveAccessibleDescription(/Owner.*Italian · A2/);
    expect(screen.getByRole('button', { name: /switch to lena/i })).toHaveAccessibleDescription(
      'New learner'
    );
    expect(screen.getByRole('button', { name: /add learner/i })).toBeInTheDocument();
  });

  it('switches profile and navigates to /learn on pick', async () => {
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const user = userEvent.setup();

    render(<ProfilePicker profiles={[owner, member]} activeId="local-user" canCreateProfiles />);
    await user.click(screen.getByRole('button', { name: /switch to lena/i }));

    await waitFor(() => expect(push).toHaveBeenCalledWith('/learn'));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/profiles/switch',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ profileId: 'lena' }) })
    );
  });

  it('opens the editor for a profile in manage mode instead of switching', async () => {
    const user = userEvent.setup();
    render(<ProfilePicker profiles={[owner, member]} activeId="local-user" canCreateProfiles />);

    await user.click(screen.getByRole('button', { name: /manage profiles/i }));
    await user.click(screen.getByRole('button', { name: /edit lena/i }));

    expect(screen.getByRole('dialog', { name: /edit profile/i })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Lena');
    // A non-owner that isn't the last profile can be deleted.
    expect(screen.getByRole('button', { name: /delete/i })).toBeInTheDocument();
  });

  it('creates a new learner then switches to it', async () => {
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'new-1' }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const user = userEvent.setup();

    render(<ProfilePicker profiles={[owner]} activeId="local-user" canCreateProfiles />);
    await user.click(screen.getByRole('button', { name: /add learner/i }));
    await user.type(screen.getByLabelText('Name'), 'Sofía');
    await user.click(screen.getByRole('button', { name: /create/i }));

    await waitFor(() => expect(push).toHaveBeenCalledWith('/learn'));
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/v1/profiles',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('selects avatars by keyboard and returns to the same learner on Escape', async () => {
    const user = userEvent.setup();
    render(<ProfilePicker profiles={[owner, member]} activeId="local-user" canCreateProfiles />);
    await user.click(screen.getByRole('button', { name: 'Manage profiles' }));
    await user.click(screen.getByRole('button', { name: 'Edit Lena' }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('radio', { name: 'Toucan' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Macaw' })).toBeChecked();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit Lena' })).toHaveFocus();
  });

  it('saves a renamed profile from the keyboard and keeps the chosen avatar', async () => {
    const request = vi
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(null, { status: 204 }));
    const user = userEvent.setup();
    render(<ProfilePicker profiles={[owner, member]} activeId={owner.id} canCreateProfiles />);
    await user.click(screen.getByRole('button', { name: 'Manage profiles' }));
    await user.click(screen.getByRole('button', { name: 'Edit Lena' }));
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.keyboard('  {Enter}');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'Jaguar' }));
    await user.type(name, 'Ana{Enter}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit Lena' })).toHaveFocus());
    expect(request).toHaveBeenCalledWith(
      '/api/v1/profiles/lena',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ name: 'Ana', avatarSlug: 'jaguar' }),
      })
    );
  });

  it('keeps the first owner profile safe and returns to profile selection after editing', async () => {
    const user = userEvent.setup();
    render(<ProfilePicker profiles={[owner]} activeId={null} canCreateProfiles />);
    await user.click(screen.getByRole('button', { name: 'Manage profiles' }));
    await user.click(screen.getByRole('button', { name: 'Edit Marco' }));
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'Switch to Marco' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Add learner' })).toBeEnabled();
  });

  it('leaves the picker usable when a profile switch fails', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 503 }));
    const user = userEvent.setup();
    render(<ProfilePicker profiles={[owner, member]} activeId="local-user" canCreateProfiles />);
    await user.click(screen.getByRole('button', { name: 'Switch to Lena' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not switch profile');
    expect(screen.getByRole('button', { name: 'Switch to Marco', current: true })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Manage profiles' })).toBeEnabled();
  });

  it('shows existing learners and management while hiding creation without owner authority', () => {
    render(<ProfilePicker profiles={[owner, member]} activeId="lena" canCreateProfiles={false} />);
    expect(screen.getByRole('button', { name: /switch to lena/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /manage profiles/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add learner/i })).not.toBeInTheDocument();
  });
});
