import {
  NoteIndex,
  Notes,
  RecordStoreSyncItems,
  SyncEngine,
  watchedVault,
  type RecordStore,
  type VaultStore,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSearchStore } from './search-store';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();

let store: RecordStore;
let close: () => void;
let raw: MemoryVaultStore;
let vault: VaultStore;
let index: NoteIndex;
let notes: Notes;
let engine: SyncEngine;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  raw = new MemoryVaultStore();
  index = new NoteIndex({
    vault: raw,
    store,
    schedule: (run) => {
      setTimeout(run, 0);
    },
  });
  vault = watchedVault(raw, (paths) => {
    index.changed(paths);
  });
  const items = new RecordStoreSyncItems(store, { vault });
  engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve({ keys: new Map([[PERSONAL, new Uint8Array(32).fill(7)]]), personalKeyId: PERSONAL }),
    device: () => Promise.resolve(null),
  });
  notes = new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
    index: () => Promise.resolve(index),
  });
});

afterEach(() => {
  close();
  vi.useRealTimers();
});

async function note(path: string, text: string) {
  await engine.save({ kind: 'note', name: path, body: encoder.encode(text) });
}

function searchStore(options: { web?: boolean } = {}) {
  return createSearchStore({ notes: () => notes, web: options.web ?? false, delayMs: 0 });
}

/** The paths the search shows once it has settled. */
async function settledPaths(search: ReturnType<typeof searchStore>): Promise<string[] | null> {
  await vi.waitFor(() => {
    expect(search.getState().searching).toBe(false);
  });
  return search.getState().results?.map((result) => result.path) ?? null;
}

describe('createSearchStore (UC-22)', () => {
  it('given notes, when the search opens, then it lists the tags to pick from and shows no results yet', async () => {
    // Arrange
    await note('a.md', '#Work and #idea\n');
    const search = searchStore();

    // Act
    await search.getState().open();

    // Assert
    expect(search.getState()).toMatchObject({
      available: true,
      tags: [
        { tag: 'idea', notes: 1 },
        { tag: 'work', notes: 1 },
      ],
      results: null,
      problem: null,
    });
  });

  it('given notes, when a search is typed, then the matching notes are listed with their context (steps 1, 2)', async () => {
    // Arrange
    await note('Plan.md', 'The launch plan.\n');
    await note('Other.md', 'Nothing.\n');
    const search = searchStore();
    await search.getState().open();

    // Act
    search.getState().setQuery('launch');

    // Assert
    expect(await settledPaths(search)).toEqual(['Plan.md']);
    expect(search.getState()).toMatchObject({
      query: 'launch',
      total: 1,
      results: [{ context: { text: 'The launch plan.', matches: [{ start: 4, end: 10 }] }, line: 1 }],
    });
  });

  it('given keystrokes in quick succession, when typed, then only the last search runs and shows', async () => {
    // Arrange
    vi.useFakeTimers();
    await note('Plan.md', 'The launch plan.\n');
    const search = createSearchStore({ notes: () => notes, web: false, delayMs: 150 });
    const searched = vi.spyOn(notes, 'search');

    // Act
    search.getState().setQuery('l');
    search.getState().setQuery('la');
    search.getState().setQuery('lau');
    await vi.advanceTimersByTimeAsync(150);
    vi.useRealTimers();

    // Assert
    expect(await settledPaths(search)).toEqual(['Plan.md']);
    expect(searched).toHaveBeenCalledTimes(1);
    expect(searched).toHaveBeenCalledWith('lau', {});
  });

  it('given a search that no note matches, when it runs, then no result is listed (AF-01)', async () => {
    // Arrange
    await note('Plan.md', 'The plan.\n');
    const search = searchStore();

    // Act
    search.getState().setQuery('zebra');

    // Assert
    expect(await settledPaths(search)).toEqual([]);
    expect(search.getState().total).toBe(0);
  });

  it('given notes with a tag, when it is picked, then the notes with it are listed, and with words those with both (FR-NO-13)', async () => {
    // Arrange
    await note('a.md', 'The plan. #work\n');
    await note('b.md', 'Other. #work\n');
    await note('c.md', 'The plan.\n');
    const search = searchStore();

    // Act
    search.getState().pickTag('work');
    const tagged = await settledPaths(search);
    search.getState().setQuery('plan');
    const both = await settledPaths(search);

    // Assert
    expect(tagged).toEqual(['a.md', 'b.md']);
    expect(both).toEqual(['a.md']);
  });

  it('given a search, when it is cleared, then no results show and the tag is unpicked', async () => {
    // Arrange
    await note('a.md', 'The plan. #work\n');
    const search = searchStore();
    search.getState().pickTag('work');
    search.getState().setQuery('plan');
    await settledPaths(search);

    // Act
    search.getState().clear();

    // Assert
    expect(search.getState()).toMatchObject({ query: '', tag: null, results: null, total: 0 });
  });

  it('given a search showing, when another note that matches is indexed (a sync, another tab), then it joins the results', async () => {
    // Arrange
    await note('a.md', 'The plan.\n');
    const search = searchStore();
    await search.getState().open();
    search.getState().setQuery('plan');
    await settledPaths(search);

    // Act
    await note('b.md', 'Another plan. #new\n');

    // Assert
    await vi.waitFor(() => {
      expect(
        search
          .getState()
          .results?.map((result) => result.path)
          .sort(),
      ).toEqual(['a.md', 'b.md']);
      expect(search.getState().tags).toEqual([{ tag: 'new', notes: 1 }]);
    });
  });

  it('given a note another app wrote, when the search opens, then the index takes it in first (UC-17)', async () => {
    // Arrange
    await notes.search('warm');
    await raw.write('Outside.md', encoder.encode('From another app. #outside\n'));
    const search = searchStore();

    // Act
    await search.getState().open();
    search.getState().setQuery('another app');

    // Assert
    expect(await settledPaths(search)).toEqual(['Outside.md']);
    expect(search.getState().tags).toEqual([{ tag: 'outside', notes: 1 }]);
  });

  it('given the web version, when composed, then the results say they cover only the downloaded notes (AF-02, FR-NO-15)', () => {
    // Act
    const web = searchStore({ web: true });
    const installed = searchStore({ web: false });

    // Assert
    expect(web.getState().downloadedOnly).toBe(true);
    expect(installed.getState().downloadedOnly).toBe(false);
  });

  it('given an index that cannot be read, when searched, then it says the search is unavailable', async () => {
    // Arrange
    vi.spyOn(notes, 'search').mockRejectedValue(new Error('broken'));
    vi.spyOn(notes, 'tags').mockRejectedValue(new Error('broken'));
    vi.spyOn(notes, 'refreshIndex').mockRejectedValue(new Error('broken'));
    const search = searchStore();

    // Act
    await search.getState().open();
    search.getState().setQuery('plan');
    await settledPaths(search);

    // Assert
    expect(search.getState()).toMatchObject({ problem: 'unavailable', results: null, tags: [] });
  });

  it('given a search showing, when the device signs out, then nothing of it stays', async () => {
    // Arrange
    await note('a.md', 'The plan. #work\n');
    const search = searchStore();
    await search.getState().open();
    search.getState().setQuery('plan');
    await settledPaths(search);

    // Act
    search.getState().forget();

    // Assert
    expect(search.getState()).toMatchObject({ query: '', tag: null, tags: null, results: null, total: 0 });
  });

  it('given no vault to keep notes in, when composed, then there is no search', async () => {
    // Arrange
    const search = createSearchStore({ notes: null, web: false });

    // Act
    await search.getState().open();
    search.getState().setQuery('plan');

    // Assert
    expect(search.getState()).toMatchObject({ available: false, results: null });
  });
});
