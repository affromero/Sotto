/**
 * PedagogySelector lets a learner switch the course's teaching approach and shows
 * the research each draws on, with copy that it applies to future generation.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PedagogySelector } from '@/components/learn/PedagogySelector';

describe('PedagogySelector', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('makes all five approaches and the current basis available from the keyboard', async () => {
    const user = userEvent.setup();
    render(<PedagogySelector courseId="c1" current="IMMERSION" />);
    const select = screen.getByRole('combobox', { name: 'Teaching approach' });
    await user.tab();
    expect(select).toHaveFocus();
    expect(select).toBeEnabled();
    expect(select).toHaveValue('IMMERSION');
    expect(select).toHaveAccessibleDescription(/Krashen/);
    for (const label of [
      'Balanced',
      'Immersion',
      'Grammar-first',
      'Conversation-first',
      'Intensive review',
    ]) {
      expect(screen.getByRole('option', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByText(/Krashen/)).toBeInTheDocument();
  });

  it('PATCHes the new approach on change and confirms it applies to future content', async () => {
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ pedagogy: 'GRAMMAR' }), { status: 200 }));
    const user = userEvent.setup();
    render(<PedagogySelector courseId="c1" current="BALANCED" />);

    const select = await screen.findByRole('combobox', { name: 'Teaching approach' });
    await user.selectOptions(select, 'GRAMMAR');

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/courses/c1/pedagogy',
      expect.objectContaining({ method: 'PATCH' })
    );
    expect(await screen.findByText(/Applies to your next class/)).toBeInTheDocument();
    expect(select).toBeEnabled();
    expect(select).toHaveValue('GRAMMAR');
  });
});
