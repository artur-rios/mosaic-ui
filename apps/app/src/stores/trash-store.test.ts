import { Notes, RecordStoreSyncItems, SyncEngine, type RecordStore, type SyncState } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTrashStore, type TrashSyncSource } from './trash-store';

// UC-51: the Trash on screen, listed (step 1), and an entry restored (steps 2 and 3), a name taken since numbered
// (AF-01); the list follows what a sync brought.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();

/** A sync whose finished syncs the test announces. */
class FakeSync implements TrashSyncSource {
  private readonly listeners = new Set<(state: SyncState) => void>();

  subscribe(listener: (state: SyncState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  synced(at: Date) {
    for (const listener of this.listeners) {
      listener({ status: 'synced', pending: 0, rejected: 0, lastSyncedAt: at, failure: null });
    }
  }
}

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let items: RecordStoreSyncItems;
let engine: SyncEngine;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
  items = new RecordStoreSyncItems(store, { vault, trash: new MemoryVaultStore() });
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
  });
});

afterEach(() => {
  close();
});

async function note(path: string, text = 'text\n'): Promise<string> {
  return (await engine.save({ kind: 'note', name: path, body: encoder.encode(text) })).itemId;
}

async function paths(): Promise<string[]> {
  return (await vault.list()).map((entry) => entry.path).sort();
}

describe('createTrashStore (UC-51)', () => {
  it('given a note and a folder deleted, when loaded, then lists both, the latest first (step 1)', async () => {
    // Arrange
    await note('Plan.md');
    await note('Work/Idea.md');
    await notes.trash('Plan.md');
    await new Promise((resolve) => setTimeout(resolve, 2));
    await notes.trash('Work');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });

    // Act
    await trashStore.getState().load();

    // Assert
    const { entries, loadProblem, available } = trashStore.getState();
    expect(available).toBe(true);
    expect(loadProblem).toBeNull();
    expect(entries?.map((entry) => [entry.kind, entry.path, entry.files])).toEqual([
      ['folder', 'Work', ['Work/Idea.md']],
      ['note', 'Plan.md', ['Plan.md']],
    ]);
  });

  it('given nothing deleted, when loaded, then the Trash is empty', async () => {
    // Arrange
    await note('Plan.md');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });

    // Act
    await trashStore.getState().load();

    // Assert
    expect(trashStore.getState().entries).toEqual([]);
  });

  it('given a note in the Trash, when restored, then it is back, the list without it, the notes told, and it says what came back (steps 2 and 3)', async () => {
    // Arrange
    const itemId = await note('Projects/Plan.md');
    await notes.trash('Projects/Plan.md');
    const onRestored = vi.fn();
    const trashStore = createTrashStore({ notes: () => notes, sync: null, onRestored });
    await trashStore.getState().load();

    // Act
    const restored = await trashStore.getState().restore(itemId);

    // Assert
    expect(restored).toBe(true);
    expect(await paths()).toEqual(['Projects/Plan.md']);
    expect(trashStore.getState()).toMatchObject({
      entries: [],
      restoring: null,
      restoreProblem: null,
      restored: { kind: 'note', from: 'Projects/Plan.md', path: 'Projects/Plan.md', files: 1, folders: 0, renamed: [] },
    });
    expect(onRestored).toHaveBeenCalledOnce();
  });

  it("given a note made at a deleted one's path since, when the deleted one is restored, then it says the numbered name it took (AF-01)", async () => {
    // Arrange
    const itemId = await note('Plan.md', 'old\n');
    await notes.trash('Plan.md');
    await note('Plan.md', 'new\n');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });
    await trashStore.getState().load();

    // Act
    await trashStore.getState().restore(itemId);

    // Assert
    expect(trashStore.getState().restored).toEqual({
      kind: 'note',
      from: 'Plan.md',
      path: 'Plan 1.md',
      files: 1,
      folders: 0,
      renamed: [{ from: 'Plan.md', to: 'Plan 1.md' }],
    });
    expect(await paths()).toEqual(['Plan 1.md', 'Plan.md']);
  });

  it('given an entry restored meanwhile on another device, when restored here, then it says it is no longer in the Trash and lists the Trash again', async () => {
    // Arrange
    const itemId = await note('Plan.md');
    await notes.trash('Plan.md');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });
    await trashStore.getState().load();
    await notes.restore(itemId);

    // Act
    const restored = await trashStore.getState().restore(itemId);

    // Assert
    expect(restored).toBe(false);
    expect(trashStore.getState()).toMatchObject({ restoreProblem: { kind: 'not-found' }, restored: null, entries: [] });
  });

  it('given the notes failing, when loaded or restored, then each says the Trash cannot be read right now', async () => {
    // Arrange
    const broken = {
      trashEntries: () => Promise.reject(new Error('disk')),
      restore: () => Promise.reject(new Error('disk')),
    };
    const trashStore = createTrashStore({ notes: () => broken as unknown as Notes, sync: null });

    // Act
    await trashStore.getState().load();
    const restored = await trashStore.getState().restore('x');

    // Assert
    expect(restored).toBe(false);
    expect(trashStore.getState()).toMatchObject({
      entries: null,
      loadProblem: { kind: 'unavailable' },
      restoreProblem: { kind: 'unavailable' },
    });
  });

  it('given no vault on this device, when loaded, then the Trash is not available', async () => {
    // Arrange
    const trashStore = createTrashStore({ notes: null, sync: null });

    // Act
    await trashStore.getState().load();
    const restored = await trashStore.getState().restore('x');

    // Assert
    expect(restored).toBe(false);
    expect(trashStore.getState()).toMatchObject({ available: false, entries: null });
  });

  it("given the Trash shown, when a sync brings another device's deletion, then it is listed again with it", async () => {
    // Arrange
    const sync = new FakeSync();
    const trashStore = createTrashStore({ notes: () => notes, sync });
    await trashStore.getState().load();
    await note('Plan.md');
    await notes.trash('Plan.md');

    // Act
    sync.synced(new Date('2027-01-14T09:00:00.000Z'));
    await vi.waitFor(() => {
      expect(trashStore.getState().entries?.length).toBe(1);
    });

    // Assert
    expect(trashStore.getState().entries?.[0]?.path).toBe('Plan.md');
  });

  it('given what was shown, when forgotten, then nothing of the Trash stays', async () => {
    // Arrange
    const itemId = await note('Plan.md');
    await notes.trash('Plan.md');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });
    await trashStore.getState().load();
    await trashStore.getState().restore(itemId);

    // Act
    trashStore.getState().forget();

    // Assert
    expect(trashStore.getState()).toMatchObject({
      entries: null,
      restored: null,
      restoreProblem: null,
      loadProblem: null,
    });
  });
});
