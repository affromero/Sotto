import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MemoryNode } from '@/components/memory/MemoryGraph';
import { MemoryNodeDetail } from '@/components/memory/MemoryNodeDetail';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

const word: MemoryNode = {
  id: 'word/1?',
  label: 'mercado',
  translation: 'market',
  kind: 'vocab',
  strength: 0.74,
  due: true,
  lastReviewed: '2026-02-24T12:00:00Z',
  dueAt: '2026-03-02T12:00:00Z',
  reviewCount: 3,
  lapseCount: 1,
};

describe('MemoryNodeDetail', () => {
  it('opens Words with the exact course and word for practice', () => {
    render(<MemoryNodeDetail node={word} courseId="course&2" onClose={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'mercado' })).toBeVisible();
    expect(screen.getByText('market')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Practice this word' })).toHaveAttribute(
      'href',
      '/learn/vocabulary?course=course%262&word=word%2F1%3F'
    );
    expect(screen.getByRole('meter', { name: 'Estimated strength' })).toHaveAttribute(
      'value',
      '74'
    );
    expect(screen.getByText('Review streak').nextElementSibling).toHaveTextContent('3');
    expect(screen.getByText('Due').nextElementSibling).toHaveTextContent('Mar 2');
    expect(screen.getByText('Review due')).toBeVisible();
  });

  it('offers the Words home when there is no course to scope the selection', () => {
    render(<MemoryNodeDetail node={word} onClose={vi.fn()} />);

    expect(screen.getByRole('link', { name: 'Open Words' })).toHaveAttribute(
      'href',
      '/learn/vocabulary'
    );
  });

  it('keeps unreviewed words unscheduled even when the graph includes a default due date', () => {
    render(
      <MemoryNodeDetail
        node={{ ...word, lastReviewed: null, reviewCount: 0, lapseCount: 0 }}
        courseId="course"
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('Due').nextElementSibling).toHaveTextContent('Unscheduled');
    expect(screen.getByText('Last reviewed').nextElementSibling).toHaveTextContent('Never');
    expect(screen.getByText('Not reviewed yet')).toBeVisible();
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
    expect(screen.queryByText('Review due')).not.toBeInTheDocument();
  });

  it.each([
    ['course&2', '/learn/practice?course=course%262&kind=GRAMMAR'],
    [undefined, '/learn/practice?kind=GRAMMAR'],
  ])('keeps grammar practice scoped to %s', (courseId, path) => {
    render(
      <MemoryNodeDetail
        node={{ ...word, kind: 'grammar', label: 'Articles' }}
        courseId={courseId}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Practice Articles now' }));
    expect(push).toHaveBeenLastCalledWith(path);
  });

  it('moves focus to the selected detail and returns it when the learner closes it', () => {
    function GraphSelection() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            mercado
          </button>
          {open && <MemoryNodeDetail node={word} onClose={() => setOpen(false)} />}
        </>
      );
    }
    render(<GraphSelection />);
    const trigger = screen.getByRole('button', { name: 'mercado' });
    trigger.focus();
    fireEvent.click(trigger);
    const panel = screen.getByRole('complementary', { name: 'Details for mercado' });
    expect(panel).toHaveFocus();
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(panel).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Close node detail' }));
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
