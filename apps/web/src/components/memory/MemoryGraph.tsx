'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronRight, Download, Focus, Pause, Play, RotateCcw } from 'lucide-react';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { useTheme } from '@/components/providers/ThemeProvider';
import { MemoryGraphSearch } from './MemoryGraphSearch';
import { MemoryNodeDetail } from './MemoryNodeDetail';
import styles from './MemoryGraph.module.css';

// Register fcose once at module scope, guard against double-registration.
let fcoseRegistered = false;
if (!fcoseRegistered) {
  cytoscape.use(fcose);
  fcoseRegistered = true;
}

// Brand color literals. Cytoscape styles its own <canvas> via JS.
// This is an accepted, documented exception to the CSS-Modules-only rule.
const COLOR_EDGE = '#BFC4D6';
const COLOR_EDGE_HOT = '#7E89C7';

const MAX_NODES = 520;
const MAX_FORCE_NODES = 180;
const MAX_AUTO_LABELS = 12;
const GRAPH_PADDING = 18;
const MIN_NODE_SIZE = 24;
const MAX_NODE_SIZE = 68;
const PLAYBACK_MS = 900;

export interface MemoryNode {
  id: string;
  kind: 'vocab' | 'grammar';
  label: string;
  translation?: string;
  strength: number;
  due: boolean;
  createdAt?: string | null;
  updatedAt?: string | null;
  dueAt?: string | null;
  lastReviewed?: string | null;
  cefrLevel?: string | null;
  reviewCount?: number;
  lapseCount?: number;
  partOfSpeech?: string | null;
  pronunciation?: string | null;
  topicKey?: string;
}

interface MemoryEdge {
  source: string;
  target: string;
  type: string;
  weight: number;
  createdAt?: string | null;
}

export interface MemoryGraphData {
  nodes: MemoryNode[];
  edges: MemoryEdge[];
}

interface MemoryGraphProps {
  graph: MemoryGraphData;
  courseId?: string;
  courseTitle?: string;
}

type StrengthFilter = 'all' | ReturnType<typeof masteryTone>;
type KindFilter = 'all' | 'vocab' | 'grammar';
type LayoutMode = 'constellation' | 'levels';

interface TimelinePoint {
  label: string;
  cutoff: number;
  total: number;
  added: number;
}

interface GraphStats {
  total: number;
  vocab: number;
  grammar: number;
  weak: number;
  due: number;
  strong: number;
  average: number;
}

function getNodeTime(node: MemoryNode): number {
  const createdAt = node.createdAt ? Date.parse(node.createdAt) : NaN;
  return Number.isFinite(createdAt) ? createdAt : 0;
}

function dateKey(ms: number): string {
  if (ms <= 0) return 'Unknown';
  return new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(ms));
}

function shortDate(value: string | null | undefined): string {
  if (!value) return 'Never';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return 'Never';
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date(ms));
}

function masteryTone(node: MemoryNode): 'weak' | 'due' | 'building' | 'strong' {
  if (node.due) return 'due';
  if (node.strength < 0.45 || (node.lapseCount ?? 0) >= 2) return 'weak';
  if (node.strength >= 0.78) return 'strong';
  return 'building';
}

function highlightMatches(cy: cytoscape.Core, matches: ReadonlySet<string> | null) {
  cy.batch(() => {
    cy.nodes().forEach((node) => {
      const muted = matches !== null && !matches.has(node.id());
      const matched = matches !== null && matches.size <= MAX_AUTO_LABELS && !muted;
      // Cytoscape redraws even when toggleClass receives the current value.
      if (node.hasClass('matched') !== matched) node.toggleClass('matched', matched);
      if (node.hasClass('muted') !== muted) node.toggleClass('muted', muted);
    });
  });
}

function buildTimeline(nodes: MemoryNode[]): TimelinePoint[] {
  if (nodes.length === 0) return [];

  const times = nodes
    .map(getNodeTime)
    .filter((time) => time > 0)
    .sort((a, b) => a - b);

  if (times.length === 0) {
    return [
      { label: 'Now', cutoff: Number.MAX_SAFE_INTEGER, total: nodes.length, added: nodes.length },
    ];
  }

  const buckets = new Map<string, { cutoff: number; added: number }>();
  for (const time of times) {
    const start = new Date(time);
    start.setHours(0, 0, 0, 0);
    const key = start.toISOString();
    const end = new Date(start);
    end.setHours(23, 59, 59, 999);
    const existing = buckets.get(key);
    buckets.set(key, {
      cutoff: end.getTime(),
      added: (existing?.added ?? 0) + 1,
    });
  }

  const points = [...buckets.entries()]
    .sort(([a], [b]) => Date.parse(a) - Date.parse(b))
    .map(([, bucket], index, all) => ({
      label: dateKey(bucket.cutoff),
      cutoff: bucket.cutoff,
      added: bucket.added,
      total: all.slice(0, index + 1).reduce((sum, [, item]) => sum + item.added, 0),
    }));

  const first = points[0];
  return [{ label: 'Origin', cutoff: first.cutoff - 86_400_000, total: 0, added: 0 }, ...points];
}

function computeStats(nodes: MemoryNode[]): GraphStats {
  const total = nodes.length;
  if (total === 0) {
    return { total: 0, vocab: 0, grammar: 0, weak: 0, due: 0, strong: 0, average: 0 };
  }

  const sum = nodes.reduce((acc, node) => acc + node.strength, 0);
  return {
    total,
    vocab: nodes.filter((node) => node.kind === 'vocab').length,
    grammar: nodes.filter((node) => node.kind === 'grammar').length,
    weak: nodes.filter((node) => masteryTone(node) === 'weak' || masteryTone(node) === 'due')
      .length,
    due: nodes.filter((node) => node.due).length,
    strong: nodes.filter((node) => masteryTone(node) === 'strong').length,
    average: Math.round((sum / total) * 100),
  };
}

function strengthLabel(node: MemoryNode): string {
  const percent = Math.round(node.strength * 100);
  const tone = masteryTone(node);
  return tone === 'building' ? `${percent}%` : `${percent}% / ${tone}`;
}

function safeFilename(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '') || 'memory-graph'
  );
}

function downloadDataUrl(filename: string, dataUrl: string): void {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function MemoryGraph({ graph, courseId, courseTitle = 'memory graph' }: MemoryGraphProps) {
  const { resolvedTheme, reducedMotion } = useTheme();
  const dark = resolvedTheme === 'dark';
  const canvasColor = dark ? '#1B1D17' : '#F5F4F0';
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);
  const nodeTypeKey = useId();
  const searchMatches = useRef<ReadonlySet<string> | null>(null);
  const onSearch = useCallback((ids: ReadonlySet<string> | null) => {
    if (ids === searchMatches.current) return;
    searchMatches.current = ids;
    if (cyRef.current) highlightMatches(cyRef.current, ids);
  }, []);
  const [selection, setSelection] = useState<{
    id: string;
    zoom: boolean;
    activation: number;
  } | null>(null);
  const [strengthFilter, setStrengthFilter] = useState<StrengthFilter>('all');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('constellation');
  const [labelPreference, setLabelPreference] = useState<boolean | null>(null);
  const [timelineState, setTimelineState] = useState<{ signature: string; index: number | null }>({
    signature: '',
    index: null,
  });
  const [playing, setPlaying] = useState(false);

  const timeline = useMemo(() => buildTimeline(graph.nodes), [graph.nodes]);
  const graphSignature = useMemo(
    () => graph.nodes.map((node) => `${node.id}:${node.createdAt ?? ''}`).join('|'),
    [graph.nodes]
  );

  const timelineIndex = timelineState.signature === graphSignature ? timelineState.index : null;
  const activeTimelineIndex =
    timeline.length === 0
      ? null
      : Math.min(timelineIndex ?? timeline.length - 1, timeline.length - 1);
  const activePoint = activeTimelineIndex == null ? null : timeline[activeTimelineIndex];
  const playbackActive = playing && timelineState.signature === graphSignature;

  const nodesByTimeline = useMemo(() => {
    if (!activePoint) return graph.nodes;
    return graph.nodes.filter((node) => getNodeTime(node) <= activePoint.cutoff);
  }, [activePoint, graph.nodes]);

  const nodesByFilter = useMemo(() => {
    return nodesByTimeline.filter((node) => {
      if (kindFilter !== 'all' && node.kind !== kindFilter) return false;
      if (strengthFilter === 'weak')
        return masteryTone(node) === 'weak' || masteryTone(node) === 'due';
      return strengthFilter === 'all' || masteryTone(node) === strengthFilter;
    });
  }, [kindFilter, nodesByTimeline, strengthFilter]);

  const isTruncated = nodesByFilter.length > MAX_NODES;
  const activeSelectedNode = selection
    ? nodesByFilter.find((node) => node.id === selection.id)
    : null;
  const priorityNodes = useMemo(() => {
    if (!isTruncated) return nodesByFilter;
    return [...nodesByFilter]
      .sort((a, b) => {
        if (a.due !== b.due) return a.due ? -1 : 1;
        return a.strength - b.strength;
      })
      .slice(0, MAX_NODES);
  }, [isTruncated, nodesByFilter]);

  // Search can reach items outside the display limit, but never outside the current filters.
  const visibleNodes = useMemo(() => {
    if (!isTruncated || !activeSelectedNode || priorityNodes.includes(activeSelectedNode))
      return priorityNodes;
    return [...priorityNodes.slice(0, -1), activeSelectedNode];
  }, [activeSelectedNode, isTruncated, priorityNodes]);
  const labelsVisible = labelPreference ?? visibleNodes.length <= MAX_AUTO_LABELS;

  const visibleIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes]);
  const visibleEdges = useMemo(
    () => graph.edges.filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target)),
    [graph.edges, visibleIds]
  );

  const currentStats = useMemo(() => computeStats(nodesByTimeline), [nodesByTimeline]);
  const visibleStats = useMemo(() => computeStats(visibleNodes), [visibleNodes]);

  const weakNodes = useMemo(
    () =>
      [...visibleNodes]
        .filter((node) => masteryTone(node) === 'weak' || masteryTone(node) === 'due')
        .sort((a, b) => {
          if (a.due !== b.due) return a.due ? -1 : 1;
          return a.strength - b.strength;
        })
        .slice(0, 5),
    [visibleNodes]
  );

  const strongNodes = useMemo(
    () =>
      [...visibleNodes]
        .filter((node) => masteryTone(node) === 'strong')
        .sort((a, b) => b.strength - a.strength)
        .slice(0, 5),
    [visibleNodes]
  );

  useEffect(() => {
    if (!playbackActive || timeline.length <= 1) return;
    const timer = window.setInterval(() => {
      setTimelineState((current) => {
        const index = current.signature === graphSignature ? (current.index ?? 0) : 0;
        if (index >= timeline.length - 1) {
          window.clearInterval(timer);
          setPlaying(false);
          return current;
        }
        return { signature: graphSignature, index: index + 1 };
      });
    }, PLAYBACK_MS);
    return () => window.clearInterval(timer);
  }, [graphSignature, playbackActive, timeline.length]);

  const focusNode = useCallback((id: string, zoom = true) => {
    setPlaying(false);
    // A learner can scroll away and open the same word again without closing its detail.
    setSelection((current) => ({ id, zoom, activation: (current?.activation ?? 0) + 1 }));
  }, []);

  useEffect(() => {
    if (!containerRef.current || visibleNodes.length === 0) return;

    const prefersReducedMotion =
      reducedMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const colors = getComputedStyle(containerRef.current);
    const palette = {
      due: colors.getPropertyValue('--graph-due').trim(),
      weak: colors.getPropertyValue('--graph-weak').trim(),
      building: colors.getPropertyValue('--graph-building').trim(),
      strong: colors.getPropertyValue('--graph-strong').trim(),
    };

    const elements: cytoscape.ElementDefinition[] = [
      ...visibleNodes.map((node, index) => {
        const size = MIN_NODE_SIZE + Math.round(node.strength * (MAX_NODE_SIZE - MIN_NODE_SIZE));
        const tone = masteryTone(node);
        // A golden-angle spiral separates isolated words and avoids a costly force pass on large graphs.
        const angle = index * Math.PI * (3 - Math.sqrt(5));
        const radius = MAX_NODE_SIZE * Math.sqrt(index);
        return {
          position: { x: radius * Math.cos(angle), y: radius * Math.sin(angle) },
          data: {
            id: node.id,
            label: node.label,
            strength: node.strength,
            size,
            nodeColor: palette[tone],
          },
          classes: `${tone} ${node.kind}`,
        };
      }),
      ...visibleEdges.map((edge) => ({
        data: {
          id: `${edge.source}-${edge.target}-${edge.type}`,
          source: edge.source,
          target: edge.target,
          weight: edge.weight,
          hot: edge.weight >= 0.85,
        },
      })),
    ];

    const layout =
      layoutMode === 'levels'
        ? ({
            name: 'concentric',
            animate: !prefersReducedMotion,
            animationDuration: prefersReducedMotion ? 0 : 480,
            fit: true,
            padding: GRAPH_PADDING,
            minNodeSpacing: 40,
            concentric: (node: cytoscape.NodeSingular) => node.data('strength') as number,
            levelWidth: () => 0.22,
          } as Parameters<cytoscape.Core['layout']>[0])
        : visibleNodes.length > MAX_FORCE_NODES
          ? ({ name: 'preset', fit: true, padding: GRAPH_PADDING } as const)
          : ({
              name: 'fcose',
              padding: GRAPH_PADDING,
              animate: !prefersReducedMotion,
              animationDuration: prefersReducedMotion ? 0 : 520,
              randomize: false,
              quality: 'proof',
              nodeDimensionsIncludeLabels: labelsVisible,
              tile: true,
              nodeSeparation: 92,
              idealEdgeLength: 100,
              nodeRepulsion: 5600,
              gravity: 0.28,
            } as Parameters<cytoscape.Core['layout']>[0]);

    const cy = cytoscape({
      container: containerRef.current,
      elements,
      style: [
        {
          selector: 'node',
          style: {
            'background-color': 'data(nodeColor)',
            'border-color': 'data(nodeColor)',
            'border-width': 2,
            width: 'data(size)',
            height: 'data(size)',
            label: labelsVisible ? 'data(label)' : '',
            'text-valign': 'bottom' as const,
            'text-halign': 'center' as const,
            'font-family': 'IBM Plex Sans, -apple-system, sans-serif',
            'font-size': 28,
            'font-weight': 600,
            'text-max-width': '160px',
            'text-wrap': 'ellipsis' as const,
            color: dark ? '#E9E3D3' : '#1E2128',
            'text-outline-width': 3,
            'text-outline-color': canvasColor,
            'min-zoomed-font-size': 7,
            'overlay-opacity': 0,
          },
        },
        {
          selector: 'node.grammar',
          style: { shape: 'round-rectangle' },
        },
        {
          selector: 'node.due',
          style: {
            'border-color': canvasColor,
            'border-width': 4,
            'outline-color': palette.due,
            'outline-width': 4,
          },
        },
        {
          selector: 'node.weak',
          style: { 'background-color': canvasColor, 'border-width': 5 },
        },
        {
          selector: 'node.building',
          style: {
            'background-fill': 'linear-gradient',
            'background-gradient-direction': 'to-right',
            'background-gradient-stop-colors': [
              palette.building,
              palette.building,
              canvasColor,
              canvasColor,
            ],
            'background-gradient-stop-positions': ['0%', '50%', '50%', '100%'],
            'border-width': 4,
          },
        },
        {
          selector: 'node.muted',
          style: {
            'background-opacity': 0.23,
            'border-opacity': 0.23,
            'outline-opacity': 0.23,
            color: dark ? '#ADA793' : '#626779',
          },
        },
        { selector: 'node.matched', style: { label: 'data(label)', 'z-index': 10 } },
        {
          selector: 'node:selected',
          style: {
            'outline-width': 5,
            'outline-offset': 4,
            'outline-color': palette.building,
            label: 'data(label)',
            'z-index': 20,
            'text-background-color': canvasColor,
            'text-background-opacity': 0.88,
            'text-background-padding': '4px',
          },
        },
        {
          selector: 'node.hover',
          style: {
            'background-opacity': 1,
            'border-opacity': 1,
            'outline-opacity': 1,
            label: 'data(label)',
            'z-index': 20,
            'text-background-color': canvasColor,
            'text-background-opacity': 0.88,
            'text-background-padding': '4px',
          },
        },
        {
          selector: 'edge',
          style: {
            width: (ele: cytoscape.EdgeSingular) => Math.max(1, (ele.data('weight') as number) * 3),
            'line-color': COLOR_EDGE,
            'target-arrow-color': COLOR_EDGE,
            'target-arrow-shape': 'triangle',
            'curve-style': 'bezier' as const,
            opacity: 0.58,
          },
        },
        {
          selector: 'edge[hot]',
          style: {
            'line-color': COLOR_EDGE_HOT,
            'target-arrow-color': COLOR_EDGE_HOT,
            opacity: 0.86,
          },
        },
      ],
      layout,
      minZoom: 0.02,
      maxZoom: 4.2,
      boxSelectionEnabled: false,
      textureOnViewport: visibleNodes.length > 220,
      pixelRatio: visibleNodes.length > 320 ? 1 : 'auto',
    });

    cy.on('tap', 'node', (event) => {
      focusNode(event.target.id() as string, false);
    });

    cy.on('mouseover', 'node', (event) => {
      event.target.addClass('hover');
    });

    cy.on('mouseout', 'node', (event) => {
      event.target.removeClass('hover');
    });

    cy.on('tap', (event) => {
      if (event.target === cy) {
        setSelection(null);
      }
    });

    cyRef.current = cy;
    if (searchMatches.current) highlightMatches(cy, searchMatches.current);

    return () => {
      cyRef.current?.destroy();
      cyRef.current = null;
    };
  }, [
    canvasColor,
    dark,
    focusNode,
    labelsVisible,
    layoutMode,
    reducedMotion,
    visibleEdges,
    visibleNodes,
  ]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || !activeSelectedNode) return;
    const element = cy.getElementById(activeSelectedNode.id);
    if (!element.length) return;
    cy.elements().unselect();
    element.select();
    if (selection?.zoom) {
      if (visibleNodes.length <= MAX_AUTO_LABELS) cy.fit(undefined, GRAPH_PADDING);
      else cy.zoom(1).center(element);
    }
  }, [
    activeSelectedNode,
    dark,
    labelsVisible,
    layoutMode,
    reducedMotion,
    selection,
    visibleEdges,
    visibleNodes,
  ]);

  function fitGraph() {
    cyRef.current?.fit(undefined, GRAPH_PADDING);
  }

  function exportPng() {
    const cy = cyRef.current;
    if (!cy || visibleNodes.length === 0) return;
    const png = cy.png({ full: true, scale: 2, bg: canvasColor });
    downloadDataUrl(`${safeFilename(courseTitle)}-memory-graph.png`, png);
  }

  function replayTimeline() {
    if (timeline.length <= 1) return;
    setSelection(null);
    setTimelineState({ signature: graphSignature, index: 0 });
    setPlaying(true);
  }

  if (graph.nodes.length === 0) {
    return (
      <div className={styles.empty} role="status" aria-label="Memory graph empty">
        <p className={styles.emptyHeading}>Your memory graph is empty.</p>
        <p className={styles.emptyBody}>Complete a class to start building it.</p>
      </div>
    );
  }

  const maxTimeline = Math.max(0, timeline.length - 1);
  const timelineValue = activeTimelineIndex ?? maxTimeline;
  const visiblePercent =
    currentStats.total === 0 ? 0 : Math.round((visibleNodes.length / currentStats.total) * 100);

  return (
    <section className={styles.root} aria-label="Interactive memory graph">
      <div className={styles.stage}>
        <div className={styles.explorer}>
          <div className={styles.metricRail} role="group" aria-label="Memory graph summary">
            <div className={styles.metric}>
              <span className={styles.metricValue}>{currentStats.total}</span>
              <span className={styles.metricLabel}>Total</span>
            </div>
            <div className={styles.metric}>
              <span className={styles.metricValue}>{currentStats.average}%</span>
              <span className={styles.metricLabel}>Average</span>
            </div>
            <div className={styles.metric}>
              <span className={styles.metricValue}>{currentStats.weak}</span>
              <span className={styles.metricLabel}>To revisit</span>
            </div>
            <div className={styles.metric}>
              <span className={styles.metricValue}>{currentStats.strong}</span>
              <span className={styles.metricLabel}>Strong</span>
            </div>
          </div>
          <div className={styles.filters} role="group" aria-label="Memory graph legend">
            <div className={styles.segmentGroup} role="group" aria-label="Filter by mastery">
              {(['all', 'due', 'weak', 'building', 'strong'] as const).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  className={`${styles.segmentButton} ${strengthFilter === filter ? styles.segmentButtonActive : ''}`}
                  onClick={() => {
                    if (filter === strengthFilter) return;
                    setSelection(null);
                    setStrengthFilter(filter);
                  }}
                  aria-pressed={strengthFilter === filter}
                  aria-description={
                    filter === 'weak' ? 'Includes items due for review.' : undefined
                  }
                >
                  {filter !== 'all' && (
                    <span aria-hidden="true" className={styles.marker} data-tone={filter} />
                  )}
                  {filter === 'all' ? 'All' : filter[0].toUpperCase() + filter.slice(1)}
                </button>
              ))}
            </div>

            <div
              className={styles.segmentGroup}
              role="group"
              aria-label="Filter by node type"
              aria-describedby={nodeTypeKey}
            >
              <span hidden id={nodeTypeKey}>
                Circles represent vocabulary. Squares represent grammar.
              </span>
              {(['all', 'vocab', 'grammar'] as KindFilter[]).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  className={`${styles.segmentButton} ${kindFilter === filter ? styles.segmentButtonActive : ''}`}
                  onClick={() => {
                    if (filter === kindFilter) return;
                    setSelection(null);
                    setKindFilter(filter);
                  }}
                  aria-pressed={kindFilter === filter}
                >
                  {filter !== 'all' && (
                    <span aria-hidden="true" className={styles.marker} data-kind={filter} />
                  )}
                  {filter === 'all' ? 'Both' : filter === 'vocab' ? 'Vocab' : 'Grammar'}
                </button>
              ))}
            </div>
          </div>
          <MemoryGraphSearch
            key={courseId}
            nodes={nodesByFilter}
            onSearch={onSearch}
            onSelect={focusNode}
            selectedId={activeSelectedNode?.id}
          />
          <div className={styles.canvasShell}>
            <div className={styles.canvasAtmosphere} aria-hidden="true" />
            <div
              ref={containerRef}
              className={styles.canvas}
              aria-label="Vocabulary and grammar memory graph"
              role="img"
            />
            {visibleNodes.length === 0 && (
              <div className={styles.filteredEmpty} role="status">
                <p className={styles.emptyHeading}>No nodes in this view.</p>
                <p className={styles.emptyBody}>Move the timeline forward or clear a filter.</p>
              </div>
            )}

            <div className={styles.stageHud} aria-live="polite">
              <span>{visibleNodes.length} visible</span>
              <span>{visiblePercent}% of total</span>
            </div>
          </div>
          <div className={styles.controls} role="group" aria-label="Graph controls">
            <div>
              <div className={styles.timelineTop}>
                <span>Timeline</span>
                <span className={styles.timelineDate}>{activePoint?.label ?? 'Now'}</span>
              </div>
              <div className={styles.timelineControls}>
                <button
                  type="button"
                  className={styles.iconButton}
                  onClick={() => {
                    if (playbackActive) {
                      setPlaying(false);
                      return;
                    }
                    setSelection(null);
                    if (timelineValue >= maxTimeline) {
                      setTimelineState({ signature: graphSignature, index: 0 });
                    } else {
                      setTimelineState({ signature: graphSignature, index: timelineValue });
                    }
                    setPlaying(true);
                  }}
                  disabled={timeline.length <= 1}
                  aria-label={playbackActive ? 'Pause timeline playback' : 'Play timeline growth'}
                  title={playbackActive ? 'Pause' : 'Play'}
                >
                  {playbackActive ? (
                    <Pause size={18} aria-hidden="true" />
                  ) : (
                    <Play size={18} aria-hidden="true" />
                  )}
                </button>
                <input
                  className={styles.timelineRange}
                  type="range"
                  min={0}
                  max={maxTimeline}
                  value={timelineValue}
                  onChange={(event) => {
                    setSelection(null);
                    setTimelineState({
                      signature: graphSignature,
                      index: Number(event.target.value),
                    });
                    setPlaying(false);
                  }}
                  aria-label="Memory graph timeline"
                  aria-valuetext={activePoint?.label ?? 'Now'}
                />
                <button
                  type="button"
                  className={styles.iconButton}
                  onClick={replayTimeline}
                  disabled={timeline.length <= 1}
                  aria-label="Replay graph growth"
                  title="Replay"
                >
                  <RotateCcw size={18} aria-hidden="true" />
                </button>
              </div>
              <p className={styles.timelineMeta}>
                {activePoint?.added ? `+${activePoint.added} new` : 'Start'} · {currentStats.vocab}{' '}
                {currentStats.vocab === 1 ? 'word' : 'words'} · {currentStats.grammar} grammar
              </p>
            </div>
            <div className={styles.controlCluster}>
              <select
                className={styles.layoutSelect}
                value={layoutMode}
                onChange={(event) => setLayoutMode(event.target.value as LayoutMode)}
                aria-label="Graph layout"
              >
                <option value="constellation">Constellation</option>
                <option value="levels">Level rings</option>
              </select>
              <label className={styles.toggleLabel}>
                <input
                  type="checkbox"
                  checked={labelsVisible}
                  onChange={(event) => setLabelPreference(event.target.checked)}
                />
                Labels
              </label>
              <button
                type="button"
                className={styles.iconButton}
                onClick={fitGraph}
                disabled={visibleNodes.length === 0}
                aria-label="Fit graph to view"
                title="Fit"
              >
                <Focus size={18} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={styles.iconButton}
                onClick={exportPng}
                disabled={visibleNodes.length === 0}
                aria-label="Export graph snapshot as PNG"
                title="Export PNG"
              >
                <Download size={18} aria-hidden="true" />
              </button>
            </div>
          </div>
          {isTruncated && (
            <p className={styles.truncationNote} role="note" aria-live="polite">
              Showing {MAX_NODES} priority nodes. {nodesByFilter.length - MAX_NODES} more are
              hidden.
            </p>
          )}
        </div>

        <div className={styles.sidebar}>
          {activeSelectedNode && (
            <MemoryNodeDetail
              key={selection?.activation}
              node={activeSelectedNode}
              courseId={courseId}
              onClose={() => {
                setSelection(null);
                cyRef.current?.elements().unselect();
                if (selection?.zoom) fitGraph();
              }}
              formatDate={shortDate}
            />
          )}
          <aside className={styles.insightPanel} aria-label="Graph insights">
            {[
              {
                heading: 'Review next',
                count: `${visibleStats.due} due`,
                items: weakNodes,
                empty: 'No weak or due items in this view.',
              },
              {
                heading: 'Strengths',
                count: `${visibleStats.strong} strong`,
                items: strongNodes,
                empty: 'No strong items in this view.',
              },
            ].map(({ heading, count, items, empty }) => (
              <div className={styles.insightBlock} key={heading}>
                <div className={styles.insightHeader}>
                  <h2 className={styles.insightTitle}>{heading}</h2>
                  <span className={styles.insightCount}>{count}</span>
                </div>
                {items.length === 0 ? (
                  <p className={styles.insightEmpty}>{empty}</p>
                ) : (
                  <ul className={styles.insightList} aria-label={heading}>
                    {items.map((node) => (
                      <li key={node.id}>
                        <button
                          type="button"
                          className={styles.insightButton}
                          aria-current={activeSelectedNode?.id === node.id || undefined}
                          onClick={() => focusNode(node.id)}
                        >
                          <span className={styles.insightName} dir="auto">
                            {node.label}
                          </span>
                          <span className={styles.insightMeta}>{strengthLabel(node)}</span>
                          <ChevronRight size={16} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
            <div className={styles.insightBlock}>
              <p className={styles.insightEmpty}>Larger shapes show stronger recall.</p>
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}
