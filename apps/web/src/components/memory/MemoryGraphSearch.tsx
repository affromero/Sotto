'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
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
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const key = searchKey(query.trim());
  const matches = useMemo(() => findMatches(nodes, key), [nodes, key]);
  useEffect(() => {
    onSearch(key ? new Set(matches.map((node) => node.id)) : null);
  }, [key, matches, onSearch]);
  const start = offset < matches.length ? offset : 0;
  const page = matches.slice(start, start + PAGE_SIZE);

  function clear() {
    setQuery('');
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
        if (page[0]) onSelect(page[0].id);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && query) {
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
          placeholder="Find a word, meaning or grammar"
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOffset(0);
          }}
        />
        {query && (
          <button type="button" onClick={clear} aria-label="Clear graph search">
            <X aria-hidden="true" size={18} />
          </button>
        )}
      </div>
      <div className={styles.summary}>
        <span role="status">
          {key &&
            (page.length
              ? matches.length > PAGE_SIZE
                ? `${start + 1} to ${start + page.length} of ${matches.length} matches`
                : `${matches.length} ${matches.length === 1 ? 'match' : 'matches'} in this view`
              : 'No matches in this view. Check the filters or timeline.')}
        </span>
        {matches.length > PAGE_SIZE && (
          <>
            <button
              type="button"
              aria-label="Previous matches"
              disabled={!start}
              onClick={() => setOffset(start - PAGE_SIZE)}
            >
              <ChevronLeft aria-hidden="true" size={18} />
            </button>
            <button
              type="button"
              aria-label="Next matches"
              disabled={start + PAGE_SIZE >= matches.length}
              onClick={() => setOffset(start + PAGE_SIZE)}
            >
              <ChevronRight aria-hidden="true" size={18} />
            </button>
          </>
        )}
      </div>
      {page.length > 0 && (
        <ul className={styles.matches} aria-label="Graph matches">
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
      )}
    </form>
  );
}
