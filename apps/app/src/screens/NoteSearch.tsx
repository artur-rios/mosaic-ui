import type { MarkedText, NoteSearchResult } from '@mosaic/core';
import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { SearchState } from '../stores/search-store';

/** AF-02, FR-NO-15: the web version searches what it holds, which is what it downloaded at its last sync. */
export const DOWNLOADED_ONLY =
  'These results cover only the notes this browser has downloaded: notes changed on other devices since it last synced are not in them yet.';

/** Text with the search's matches marked. */
function Marked({ text }: { text: MarkedText }) {
  const parts = [];
  let at = 0;
  for (const match of text.matches) {
    parts.push(text.text.slice(at, match.start));
    parts.push(<mark key={match.start}>{text.text.slice(match.start, match.end)}</mark>);
    at = match.end;
  }
  parts.push(text.text.slice(at));
  return <>{parts}</>;
}

/** How many notes matched (UC-22 step 2), or that none did (AF-01). */
export function describeFound(total: number, shown: number): string {
  if (total === 0) {
    return 'No notes match.';
  }
  if (total === 1) {
    return '1 note matches.';
  }
  return shown < total
    ? `${String(total)} notes match: the first ${String(shown)} show.`
    : `${String(total)} notes match.`;
}

/** Moves the focus from a result to the one before or after it, or back to the search box above the first. */
function moveFocus(event: KeyboardEvent<HTMLElement>, input: RefObject<HTMLInputElement | null>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
    return;
  }
  event.preventDefault();
  const item = event.currentTarget.closest('li');
  const next = event.key === 'ArrowDown' ? item?.nextElementSibling : item?.previousElementSibling;
  const target = next?.querySelector('button') ?? (event.key === 'ArrowUp' ? input.current : null);
  target?.focus();
}

function Result({
  result,
  input,
  onOpen,
}: {
  result: NoteSearchResult;
  input: RefObject<HTMLInputElement | null>;
  onOpen: (path: string, line: number | null) => void;
}) {
  return (
    <li>
      <button
        type="button"
        className="search-result"
        onClick={() => {
          onOpen(result.path, result.line);
        }}
        onKeyDown={(event) => {
          moveFocus(event, input);
        }}
      >
        <span className="search-result-title">
          <Marked text={result.title} />
        </span>
        {result.path.includes('/') ? <span className="notes-path"> {result.path}</span> : null}
        {result.context.text === '' ? null : (
          <span className="search-result-context">
            <Marked text={result.context} />
          </span>
        )}
      </button>
    </li>
  );
}

/**
 * The search of the vault (UC-22): a box for words and a tag to pick, each narrowing the other, and the notes found, best
 * first, with their name and context marked where they match. The arrow keys go from the box through the results, and a
 * result opens its note at the line of its match. The web version says its results cover only what it downloaded.
 */
export function NoteSearch({
  store,
  onOpen,
}: {
  store: StoreApi<SearchState>;
  onOpen: (path: string, line: number | null) => void;
}) {
  const query = useStore(store, (state) => state.query);
  const tag = useStore(store, (state) => state.tag);
  const tags = useStore(store, (state) => state.tags);
  const results = useStore(store, (state) => state.results);
  const total = useStore(store, (state) => state.total);
  const searching = useStore(store, (state) => state.searching);
  const problem = useStore(store, (state) => state.problem);
  const downloadedOnly = useStore(store, (state) => state.downloadedOnly);
  const open = useStore(store, (state) => state.open);
  const setQuery = useStore(store, (state) => state.setQuery);
  const pickTag = useStore(store, (state) => state.pickTag);
  const clear = useStore(store, (state) => state.clear);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const active = query.trim() !== '' || tag !== null;

  useEffect(() => {
    void open();
  }, [open]);

  let found;
  if (problem !== null && results === null) {
    found = <p role="alert">The search cannot read the vault right now.</p>;
  } else if (results === null) {
    found = searching ? (
      <p role="status" className="state-note">
        Searching…
      </p>
    ) : null;
  } else {
    found = <p role="status">{describeFound(total, results.length)}</p>;
  }

  return (
    <div role="search" aria-label="Notes" className="notes-search">
      <div className="notes-search-fields">
        <input
          ref={input}
          type="search"
          aria-label="Search notes"
          placeholder="Search notes"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              clear();
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              list.current?.querySelector('button')?.focus();
            }
          }}
        />
        <label>
          Tag
          <select
            value={tag ?? ''}
            onChange={(event) => {
              pickTag(event.target.value === '' ? null : event.target.value);
            }}
          >
            <option value="">Any tag</option>
            {(tags ?? []).map((each) => (
              <option key={each.tag} value={each.tag}>
                #{each.tag} ({each.notes})
              </option>
            ))}
          </select>
        </label>
        {active ? (
          <button type="button" className="button-quiet button-small" onClick={clear}>
            Clear search
          </button>
        ) : null}
      </div>
      {active ? (
        <>
          {downloadedOnly ? <p className="notes-search-notice">{DOWNLOADED_ONLY}</p> : null}
          {found}
          <ol ref={list} aria-label="Search results" className="search-results">
            {(results ?? []).map((result) => (
              <Result key={result.path} result={result} input={input} onOpen={onOpen} />
            ))}
          </ol>
        </>
      ) : null}
    </div>
  );
}
