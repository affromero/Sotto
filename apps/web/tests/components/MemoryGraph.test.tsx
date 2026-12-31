import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryGraph } from '@/components/memory/MemoryGraph';
import type { MemoryGraphData } from '@/components/memory/MemoryGraph';

// ---------------------------------------------------------------------------
// Mock cytoscape + cytoscape-fcose so jsdom doesn't need a real <canvas>.
// vi.hoisted() is required because vi.mock factories are hoisted to the top of
// the file — variables declared with const/let are NOT yet initialised at that
// point.  vi.hoisted() runs before the hoist boundary, so the references are
// safe to use inside the factory callbacks.
// ---------------------------------------------------------------------------

const { cytoscapeMock } = vi.hoisted(() => {
  const mockCy = {
    on: vi.fn().mockReturnThis(),
    layout: vi.fn().mockReturnValue({ run: vi.fn() }),
    destroy: vi.fn(),
    batch: (update: () => void) => update(),
    nodes: vi.fn().mockReturnValue([]),
    add: vi.fn().mockReturnThis(),
    style: vi.fn().mockReturnThis(),
    fit: vi.fn().mockReturnThis(),
    getElementById: () => ({ length: 1, select: vi.fn() }),
    elements: () => ({ unselect: vi.fn() }),
    zoom: vi.fn().mockReturnThis(),
    center: vi.fn().mockReturnThis(),
  };
  const cytoscapeMock = vi.fn(() => mockCy);
  // Attach the `use` static method that MemoryGraph calls at module scope.
  (cytoscapeMock as unknown as { use: ReturnType<typeof vi.fn> }).use = vi.fn();
  return { cytoscapeMock };
});

vi.mock('cytoscape', () => ({
  default: cytoscapeMock,
}));

vi.mock('cytoscape-fcose', () => ({
  default: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const emptyGraph: MemoryGraphData = { nodes: [], edges: [] };

const smallGraph: MemoryGraphData = {
  nodes: [
    { id: 'n1', kind: 'vocab', label: 'Hund', translation: 'dog', strength: 0.8, due: false },
    { id: 'n2', kind: 'grammar', label: 'Nominativ', strength: 0.4, due: true },
  ],
  edges: [{ source: 'n1', target: 'n2', type: 'related', weight: 0.5 }],
};

// Build a graph that exceeds the MAX_NODES cap (520)
function buildLargeGraph(count: number): MemoryGraphData {
  return {
    nodes: Array.from({ length: count }, (_, i) => ({
      id: `node-${i}`,
      kind: i % 2 === 0 ? 'vocab' : ('grammar' as 'vocab' | 'grammar'),
      label: `Word ${i}`,
      strength: i / count,
      due: i < 5,
    })),
    edges: [],
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('MemoryGraph', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // jsdom does not implement window.matchMedia — stub it for the useEffect guard.
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  it('renders the empty-state placeholder when nodes is empty, without calling cytoscape()', () => {
    render(<MemoryGraph graph={emptyGraph} />);

    expect(screen.getByText(/your memory graph is empty/i)).toBeInTheDocument();

    expect(screen.getByText(/complete a class to start building it/i)).toBeInTheDocument();

    // cytoscape() must NOT be called for an empty graph
    expect(cytoscapeMock).not.toHaveBeenCalled();
  });

  it('keeps the search query while switching between all four mastery states in the legend', () => {
    const graph: MemoryGraphData = {
      ...smallGraph,
      nodes: [
        ...smallGraph.nodes,
        { id: 'n3', kind: 'vocab', label: 'Haus', strength: 0.6, due: false },
        { id: 'n4', kind: 'vocab', label: 'Hut', strength: 0.3, due: false },
      ],
    };
    render(<MemoryGraph graph={graph} />);
    expect(screen.getByRole('img', { name: /memory graph/i })).toBeInTheDocument();
    const legend = within(screen.getByRole('group', { name: 'Memory graph legend' }));
    expect(legend.getByRole('group', { name: 'Filter by node type' })).toHaveAccessibleDescription(
      'Circles represent vocabulary. Squares represent grammar.'
    );
    const mastery = within(legend.getByRole('group', { name: 'Filter by mastery' }));
    const field = screen.getByRole('searchbox');
    fireEvent.change(field, { target: { value: 'h' } });
    expect(screen.getByRole('status')).toHaveTextContent('3 matches');
    fireEvent.click(mastery.getByRole('button', { name: 'Due' }));
    expect(screen.getByText('1 visible')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('No matches');
    const weak = mastery.getByRole('button', { name: 'Weak' });
    expect(weak).toHaveAccessibleDescription('Includes items due for review.');
    fireEvent.click(weak);
    expect(screen.getByText('2 visible')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Hut Word' })).toBeVisible();
    const building = mastery.getByRole('button', { name: 'Building' });
    fireEvent.click(building);
    expect(building).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('1 visible')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Haus Word' })).toBeVisible();
    fireEvent.click(mastery.getByRole('button', { name: 'Strong' }));
    expect(screen.getByRole('button', { name: 'Hund dog' })).toBeVisible();
    expect(field).toHaveValue('h');
  });

  it('does not show the truncation note when nodes are within the cap', () => {
    render(<MemoryGraph graph={smallGraph} />);

    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('announces the timeline date and pauses playback when the learner picks a day', () => {
    const graph = {
      ...smallGraph,
      nodes: smallGraph.nodes.map((node, index) => ({
        ...node,
        createdAt: new Date(2026, 2, index + 1, 12).toISOString(),
      })),
    };
    render(<MemoryGraph graph={graph} />);
    const timeline = screen.getByRole('slider', { name: 'Memory graph timeline' });
    expect(timeline).toHaveAttribute('aria-valuetext', 'Mar 2, 2026');
    expect(screen.getByText('2 visible')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Replay graph growth' }));
    expect(timeline).toHaveAttribute('aria-valuetext', 'Origin');
    expect(screen.getByRole('button', { name: 'Pause timeline playback' })).toBeEnabled();
    fireEvent.change(timeline, { target: { value: '1' } });
    expect(timeline).toHaveAttribute('aria-valuetext', 'Mar 1, 2026');
    expect(screen.getByText('1 visible')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Play timeline growth' })).toBeEnabled();
  });

  it('shows the truncation note and hidden-count when nodes exceed the cap', () => {
    const total = 570;
    const largeGraph = buildLargeGraph(total);
    render(<MemoryGraph graph={largeGraph} />);

    const note = screen.getByRole('note');
    expect(note).toBeInTheDocument();
    // Should mention the hidden count (570 - 520 = 50)
    expect(note.textContent).toMatch(/50 more/i);
  });

  it('finds a meaning beyond the canvas limit and drops the selection when filtered out', () => {
    const graph = buildLargeGraph(570);
    graph.nodes[568].translation = 'café';
    render(<MemoryGraph graph={graph} />);
    const field = screen.getByRole('searchbox');
    const labels = screen.getByRole('checkbox', { name: 'Labels' });
    fireEvent.change(field, { target: { value: 'word' } });
    expect(screen.getByRole('status')).toHaveTextContent('1 to 4 of 570 matches');
    expect(labels).not.toBeChecked();
    fireEvent.change(field, { target: { value: ' CAFE ' } });
    expect(screen.getByRole('status')).toHaveTextContent('1 match in this view');
    fireEvent.click(screen.getByRole('button', { name: 'Word 568 café' }));
    expect(screen.getByRole('complementary', { name: 'Details for Word 568' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Word 568 café' })).toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(screen.getByText('520 visible')).toBeVisible();
    expect(labels).not.toBeChecked();
    expect(screen.getByRole('note')).toHaveTextContent('50 more');
    fireEvent.click(screen.getByRole('button', { name: 'Grammar' }));
    expect(screen.queryByRole('complementary', { name: /Details for/ })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('No matches');
    fireEvent.click(screen.getByRole('button', { name: 'Both' }));
    expect(screen.queryByRole('complementary', { name: /Details for/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear graph search' }));
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
  });

  it('lets a keyboard learner discover building words and return to the list without a query', async () => {
    const user = userEvent.setup();
    const graph = buildLargeGraph(6);
    graph.nodes.forEach((node) => {
      node.strength = 0.6;
      node.due = false;
    });
    render(<MemoryGraph graph={graph} />);
    await user.click(screen.getByRole('button', { name: 'Building' }));
    const field = screen.getByRole('searchbox');
    field.focus();
    await user.tab();
    const browse = screen.getByRole('button', { name: 'Browse this view', expanded: false });
    expect(browse).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(browse).toHaveAttribute('aria-expanded', 'true');
    const list = screen.getByRole('list', { name: 'Items in this graph view' });
    expect(within(list).getAllByRole('button')).toHaveLength(4);
    await user.tab();
    const next = screen.getByRole('button', { name: 'Next items' });
    expect(next).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(next).toHaveFocus();
    expect(next).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('status')).toHaveTextContent('5 to 6 of 6 items');
    await user.tab();
    const result = within(list).getByRole('button', { name: 'Word 4 Word' });
    expect(result).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('complementary', { name: 'Details for Word 4' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(result).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(field).toHaveFocus();
    expect(list).not.toBeVisible();
  });

  it('browses beyond the canvas cap, respects filters and switches to typed search', () => {
    const graph = buildLargeGraph(570);
    graph.nodes.reverse();
    render(<MemoryGraph graph={graph} />);
    fireEvent.click(screen.getByRole('button', { name: 'Browse this view' }));
    expect(screen.getByRole('status')).toHaveTextContent('1 to 4 of 570 items');
    const items = within(screen.getByRole('list', { name: 'Items in this graph view' }));
    fireEvent.click(items.getByRole('button', { name: 'Word 569 Grammar' }));
    expect(screen.getByRole('complementary', { name: 'Details for Word 569' })).toHaveFocus();
    expect(screen.getByText('520 visible')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Vocab' }));
    expect(screen.getByRole('status')).toHaveTextContent('1 to 4 of 285 items');
    expect(items.queryByRole('button', { name: /Grammar/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Word 568' } });
    expect(screen.getByRole('status')).toHaveTextContent('1 match in this view');
    expect(screen.getByRole('button', { name: 'Word 568 Word' })).toBeVisible();
  });

  it('lets a learner reach later grammar matches and clear search with Escape', () => {
    render(<MemoryGraph graph={buildLargeGraph(12)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Grammar' }));
    const field = screen.getByRole('searchbox');
    fireEvent.change(field, { target: { value: 'word' } });
    const results = within(screen.getByRole('list', { name: 'Graph matches' }));
    expect(screen.getByRole('status')).toHaveTextContent('1 to 4 of 6 matches');
    fireEvent.click(screen.getByRole('button', { name: 'Next matches' }));
    expect(screen.getByRole('status')).toHaveTextContent('5 to 6 of 6 matches');
    fireEvent.click(results.getByRole('button', { name: 'Word 11 Grammar' }));
    expect(screen.getByRole('complementary', { name: 'Details for Word 11' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Close node detail' }));
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(field).toHaveValue('');
    expect(screen.queryByRole('list', { name: 'Graph matches' })).not.toBeInTheDocument();
  });

  it('opens an exact match first and preserves marks in other scripts', () => {
    const graph = buildLargeGraph(4);
    graph.nodes[0].label = 'tener';
    graph.nodes[1].label = 'té';
    graph.nodes[2].label = 'は';
    graph.nodes[3].label = 'ば';
    render(<MemoryGraph graph={graph} />);
    const field = screen.getByRole('searchbox');
    fireEvent.change(field, { target: { value: 'te' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(screen.getByRole('complementary', { name: 'Details for té' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Close node detail' }));
    fireEvent.change(field, { target: { value: 'ば' } });
    expect(screen.getByRole('status')).toHaveTextContent('1 match in this view');
    expect(screen.getByRole('button', { name: 'ば Grammar' })).toBeVisible();
    fireEvent.change(field, { target: { value: 'は' } });
    expect(screen.getByRole('status')).toHaveTextContent('1 match in this view');
  });

  it('shows labels by default for a small graph and keeps a learner’s choice after filtering', () => {
    render(<MemoryGraph graph={smallGraph} />);
    const labels = screen.getByRole('checkbox', { name: 'Labels' });
    expect(labels).toBeChecked();
    fireEvent.click(labels);
    fireEvent.click(screen.getByRole('button', { name: 'Vocab' }));
    expect(labels).not.toBeChecked();
  });

  it('only offers review and strength items that can be selected in the current graph', () => {
    render(<MemoryGraph graph={smallGraph} />);
    expect(screen.getByRole('button', { name: /Nominativ/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /Hund/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Vocab' }));
    expect(screen.queryByRole('button', { name: /Nominativ/ })).not.toBeInTheDocument();
    expect(screen.getByText('0 due')).toBeVisible();
    expect(screen.getByRole('button', { name: /Hund/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Grammar' }));
    expect(screen.getByRole('button', { name: /Nominativ/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Hund/ })).not.toBeInTheDocument();
    expect(screen.getByText('1 due')).toBeVisible();
  });

  it('keeps the strength label consistent with the weak filter after repeated lapses', () => {
    const graph: MemoryGraphData = {
      ...smallGraph,
      nodes: smallGraph.nodes.map((node) => ({ ...node, lapseCount: 2 })),
    };
    render(<MemoryGraph graph={graph} />);
    fireEvent.click(screen.getByRole('button', { name: 'Weak' }));
    expect(screen.getByRole('button', { name: /Hund/ })).toHaveTextContent('80% / weak');
  });

  it('returns to the same detail after reselecting a word and back to its opener on Escape', () => {
    render(<MemoryGraph graph={smallGraph} />);
    expect(screen.queryByRole('complementary', { name: /Details for/ })).not.toBeInTheDocument();
    const result = screen.getByRole('button', { name: /Hund/ });
    result.focus();
    fireEvent.click(result);
    expect(screen.getByRole('complementary', { name: 'Details for Hund' })).toHaveFocus();
    result.focus();
    fireEvent.click(result);
    const detail = screen.getByRole('complementary', { name: 'Details for Hund' });
    expect(detail).toHaveFocus();
    fireEvent.keyDown(detail, { key: 'Escape' });
    expect(result).toHaveFocus();
  });

  it('keeps the canvas mounted when filters hide every node', () => {
    const weakOnlyGraph: MemoryGraphData = {
      nodes: [
        { id: 'n1', kind: 'vocab', label: 'Hund', translation: 'dog', strength: 0.1, due: true },
        { id: 'n2', kind: 'grammar', label: 'Nominativ', strength: 0.2, due: true },
      ],
      edges: [],
    };

    render(<MemoryGraph graph={weakOnlyGraph} />);
    fireEvent.click(screen.getByRole('button', { name: 'Strong' }));

    expect(screen.getByRole('img', { name: /memory graph/i })).toBeInTheDocument();
    expect(screen.getByText(/no nodes in this view/i)).toBeInTheDocument();
  });
});
