'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import type { MemoryNode } from './MemoryGraph';
import styles from './MemoryGraphSearch.module.css';

const PAGE_SIZE = 4;

function searchKey(value: string): string {
  // Allow "cafe" to match "café" without erasing vowel marks in other writing systems.
  return value
    .normalize('NFD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .toLowerCase();
}

function findMatches(nodes: MemoryNode[], key: string): MemoryNode[] {
  if (!key) return [];
  const exact: MemoryNode[] = [];
  const partial: MemoryNode[] = [];
  for (const node of nodes) {
    const label = searchKey(node.label);
    const meaning = node.translation && searchKey(node.translation);
    if (label === key || meaning === key) exact.push(node);
    else if (label.includes(key) || meaning?.includes(key)) partial.push(node);
  }
  return [...exact, ...partial];
}

interface MemoryGraphSearchProps {
  nodes: MemoryNode[];
  onSelect: (id: string) => void;
  onSearch: (ids: ReadonlySet<string> | null) => void;
  selectedId?: string;
}

export function MemoryGraphSearch({
  nodes,
  onSelect,
  onSearch,
  selectedId,
}: MemoryGraphSearchProps) {
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState('');
  const [browsing, setBrowsing] = useState(false);
  const [offset, setOffset] = useState(0);
  const key = searchKey(query.trim());
  const matches = useMemo(() => findMatches(nodes, key), [nodes, key]);
  useEffect(() => {
    onSearch(key ? new Set(matches.map((node) => node.id)) : null);
  }, [key, matches, onSearch]);
  const items = browsing ? nodes : matches;
  const start = offset < items.length ? offset : 0;
  const page = items.slice(start, start + PAGE_SIZE);
  const hasNext = start + PAGE_SIZE < items.length;
  const plural = browsing ? 'items' : 'matches';
  const noun = items.length === 1 ? (browsing ? 'item' : 'match') : plural;

  function clear() {
    setQuery('');
    setBrowsing(false);
    setOffset(0);
    input.current?.focus();
  }

  return (
    <form
      role="search"
      aria-label="Find in graph"
      className={styles.root}
      onSubmit={(event) => {
        event.preventDefault();
        if (key && page[0]) onSelect(page[0].id);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (query || browsing)) {
          event.preventDefault();
          clear();
        }
      }}
    >
      <div className={styles.field}>
        <Search aria-hidden="true" size={18} />
        <input
          ref={input}
          type="search"
          aria-label="Find a word, meaning or grammar point"
          placeholder="Word, meaning or grammar"
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setBrowsing(false);
            setOffset(0);
          }}
        />
        {query ? (
          <button type="button" onClick={clear} aria-label="Clear graph search">
            <X aria-hidden="true" size={18} />
          </button>
        ) : (
          <button
            type="button"
            className={styles.browse}
            aria-label="Browse this view"
            aria-controls={listId}
            aria-expanded={browsing}
            onClick={() => {
              setBrowsing(!browsing);
              setOffset(0);
            }}
          >
            Browse
          </button>
        )}
      </div>
      <div className={styles.summary}>
        <span role="status">
          {(key || browsing) &&
            (page.length
              ? items.length > PAGE_SIZE
                ? `${start + 1} to ${start + page.length} of ${items.length} ${noun}`
                : `${items.length} ${noun} in this view`
              : `No ${noun} in this view. Check the filters or timeline.`)}
        </span>
        {items.length > PAGE_SIZE && (
          <>
            {/* Keep focus when a keyboard user reaches the first or last page. */}
            <button
              type="button"
              aria-label={`Previous ${plural}`}
              aria-disabled={!start}
              tabIndex={start ? 0 : -1}
              onClick={start ? () => setOffset(start - PAGE_SIZE) : undefined}
            >
              <ChevronLeft aria-hidden="true" size={18} />
            </button>
            <button
              type="button"
              aria-label={`Next ${plural}`}
              aria-disabled={!hasNext}
              tabIndex={hasNext ? 0 : -1}
              onClick={hasNext ? () => setOffset(start + PAGE_SIZE) : undefined}
            >
              <ChevronRight aria-hidden="true" size={18} />
            </button>
          </>
        )}
      </div>
      <ul
        id={listId}
        className={styles.matches}
        role="list"
        aria-label={browsing ? 'Items in this graph view' : 'Graph matches'}
        hidden={!page.length}
      >
        {page.map((node) => (
          <li key={node.id}>
            <button
              type="button"
              onClick={() => onSelect(node.id)}
              aria-current={node.id === selectedId || undefined}
            >
              <span dir="auto">{node.label}</span>
              <span dir="auto">
                {node.translation || (node.kind === 'grammar' ? 'Grammar' : 'Word')}
              </span>
              <ChevronRight aria-hidden="true" size={16} />
            </button>
          </li>
        ))}
      </ul>
    </form>
  );
}
