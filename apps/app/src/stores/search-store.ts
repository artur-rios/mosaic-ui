import type { Notes, NoteSearchResult, TagCount } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

export interface SearchState {
  /** Whether there are notes to search: not without a vault to keep them in. */
  available: boolean;
  /** The web version, whose results cover only the notes the browser has downloaded (AF-02, FR-NO-15). */
  downloadedOnly: boolean;
  /** What the User typed. */
  query: string;
  /** The tag picked (FR-NO-13), as its key; null for any. */
  tag: string | null;
  /** The vault's tags to pick from, each with its notes counted; null until read. */
  tags: TagCount[] | null;
  /** The notes found, best first; null while nothing is searched for. */
  results: NoteSearchResult[] | null;
  /** How many notes match in all, of which `results` shows the best. */
  total: number;
  /** Whether a search waits for a pause in the typing or for its answer. */
  searching: boolean;
  /** Why the search cannot answer: its index cannot be read. */
  problem: 'unavailable' | null;
  /** The search is shown: the index takes in what other apps changed, and the tags are read. */
  open: () => Promise<void>;
  /** The User typed: the search runs a moment after the typing stops. */
  setQuery: (query: string) => void;
  /** Picks a tag, or none, and searches at once. */
  pickTag: (tag: string | null) => void;
  /** Clears what was typed and the tag picked. */
  clear: () => void;
  /** The device signed out: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface SearchStoreOptions {
  /** The vault's notes; null when the app has no vault to keep them in. */
  notes: (() => Notes) | null;
  /** Whether this is the web version (AF-02). */
  web: boolean;
  /** How long after the last keystroke the search runs. */
  delayMs?: number;
}

const CLEARED = { query: '', tag: null, results: null, total: 0, searching: false } as const;

/**
 * The search of the vault (UC-22): what the User types, searched a moment after the typing stops, and the tag picked,
 * each narrowing the other; the notes found with their context. While a search shows, notes indexed meanwhile (a sync,
 * a save in another tab) are searched again, and the tags read again.
 */
export function createSearchStore({ notes, web, delayMs = 150 }: SearchStoreOptions): StoreApi<SearchState> {
  return createStore<SearchState>()((set, get) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Each search has its number: only the latest one's answer shows. */
    let asked = 0;
    let watching = false;

    const run = async () => {
      clearTimeout(timer);
      timer = undefined;
      const { query, tag } = get();
      const number = ++asked;
      if (notes === null || (query.trim() === '' && tag === null)) {
        set({ results: null, total: 0, searching: false });
        return;
      }
      set({ searching: true });
      try {
        const found = await notes().search(query, tag === null ? {} : { tag });
        if (number === asked) {
          set({ results: found.results, total: found.total, searching: false, problem: null });
        }
      } catch {
        if (number === asked) {
          set({ results: null, total: 0, searching: false, problem: 'unavailable' });
        }
      }
    };

    const loadTags = async (service: Notes) => {
      try {
        set({ tags: await service.tags() });
      } catch {
        set({ tags: [], problem: 'unavailable' });
      }
    };

    /** Follows the notes being indexed: the tags and a search showing are read again. */
    const watch = async (service: Notes) => {
      if (watching) {
        return;
      }
      watching = true;
      try {
        await service.onIndexChanged(() => {
          void loadTags(service);
          if (get().results !== null) {
            void run();
          }
        });
      } catch {
        watching = false;
      }
    };

    return {
      available: notes !== null,
      downloadedOnly: web,
      ...CLEARED,
      tags: null,
      problem: null,
      async open() {
        if (notes === null) {
          return;
        }
        const service = notes();
        // Changes other apps made to the vault folder are taken in before anything is searched (UC-17).
        await service.refreshIndex().catch(() => undefined);
        await Promise.all([loadTags(service), watch(service)]);
      },
      setQuery(query) {
        set({ query, searching: notes !== null });
        clearTimeout(timer);
        timer = setTimeout(() => void run(), delayMs);
      },
      pickTag(tag) {
        set({ tag });
        void run();
      },
      clear() {
        clearTimeout(timer);
        asked++;
        set(CLEARED);
      },
      forget() {
        clearTimeout(timer);
        asked++;
        set({ ...CLEARED, tags: null, problem: null });
      },
    };
  });
}
