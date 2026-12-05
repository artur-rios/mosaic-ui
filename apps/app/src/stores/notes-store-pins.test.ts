import {
  Notes,
  PIN_KIND,
  readPinRecord,
  RecordStoreSyncItems,
  SyncEngine,
  type RecordStore,
  type SyncState,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNotesStore, type NotesSyncSource } from './notes-store';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();

/** A sync that finishes when the test says. */
class FakeSync implements NotesSyncSource {
  private readonly listeners = new Set<(state: SyncState) => void>();

  subscribe(listener: (state: SyncState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onRemoteChange() {
    return () => undefined;
  }

  synced(at: Date) {
    for (const listener of this.listeners) {
      listener({ status: 'synced', pending: 0, rejected: 0, failure: null, lastSyncedAt: at });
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
  items = new RecordStoreSyncItems(store, { vault });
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

async function note(path: string): Promise<string> {
  return (await engine.save({ kind: 'note', name: path, body: encoder.encode('text\n') })).itemId;
}

async function loaded(sync: NotesSyncSource | null = null) {
  const notesStore = createNotesStore({ notes: () => notes, sync });
  await notesStore.getState().load();
  return notesStore;
}

async function pinRecords() {
  return (await items.ofKind(PIN_KIND)).map((item) => ({
    trashed: item.trashedAt !== null,
    ...readPinRecord(item.body),
  }));
}

describe('createNotesStore pins (UC-24)', () => {
  it('given pinned notes, when loaded, then holds them by title', async () => {
    // Arrange
    const plan = await note('Work/Plan.md');
    const idea = await note('Idea.md');
    await note('Other.md');
    await notes.setPinned('Work/Plan.md', true);
    await notes.setPinned('Idea.md', true);

    // Act
    const notesStore = await loaded();

    // Assert
    expect(notesStore.getState().pinned).toEqual([
      { itemId: idea, path: 'Idea.md', title: 'Idea' },
      { itemId: plan, path: 'Work/Plan.md', title: 'Plan' },
    ]);
  });

  it('given a note, when its pin is toggled twice, then it is pinned and then unpinned, each said (main flow, AF-01)', async () => {
    // Arrange
    const itemId = await note('Plan.md');
    const notesStore = await loaded();

    // Act
    const pinned = await notesStore.getState().togglePin('Plan.md');
    const afterPin = notesStore.getState();
    const unpinned = await notesStore.getState().togglePin('Plan.md');

    // Assert
    expect(pinned).toBe(true);
    expect(afterPin.pinned).toEqual([{ itemId, path: 'Plan.md', title: 'Plan' }]);
    expect(afterPin.pinChange).toEqual({ path: 'Plan.md', pinned: true });
    expect(unpinned).toBe(true);
    expect(notesStore.getState().pinned).toEqual([]);
    expect(notesStore.getState().pinChange).toEqual({ path: 'Plan.md', pinned: false });
    expect(await notes.isPinned('Plan.md')).toBe(false);
  });

  it('given a pinned note, when it is renamed, then the pinned notes follow it', async () => {
    // Arrange
    const itemId = await note('Plan.md');
    await notes.setPinned('Plan.md', true);
    const notesStore = await loaded();

    // Act
    await notesStore.getState().rename('Plan.md', 'Roadmap');

    // Assert
    expect(notesStore.getState().pinned).toEqual([{ itemId, path: 'Roadmap.md', title: 'Roadmap' }]);
  });

  it('given a pinned note, when a sync puts it in the Trash, then the refresh drops it and releases its pin (AF-02)', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = await note('Plan.md');
    await notes.setPinned('Plan.md', true);
    const notesStore = await loaded(sync);
    await engine.save({ itemId, kind: 'note', name: 'Plan.md', body: encoder.encode('text\n'), trashedAt: new Date() });

    // Act
    sync.synced(new Date('2026-12-05T10:00:00.000Z'));

    // Assert
    await vi.waitFor(() => {
      expect(notesStore.getState().pinned).toEqual([]);
    });
    await vi.waitFor(async () => {
      expect(await pinRecords()).toEqual([expect.objectContaining({ pinned: false, trashed: true })]);
    });
  });

  it('given a pinned note another app deleted, when loaded, then it is not among the pins and its pin is released (AF-02)', async () => {
    // Arrange
    await note('Plan.md');
    await notes.setPinned('Plan.md', true);
    await vault.delete('Plan.md');

    // Act
    const notesStore = await loaded();

    // Assert
    expect(notesStore.getState().pinned).toEqual([]);
    expect(await pinRecords()).toEqual([expect.objectContaining({ pinned: false, trashed: true })]);
  });

  it('given a note pinned on another device, when a sync brings it, then the refresh lists it', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = await note('Plan.md');
    const notesStore = await loaded(sync);
    await notes.setPinned('Plan.md', true);

    // Act
    sync.synced(new Date('2026-12-05T10:00:00.000Z'));

    // Assert
    await vi.waitFor(() => {
      expect(notesStore.getState().pinned).toEqual([{ itemId, path: 'Plan.md', title: 'Plan' }]);
    });
  });

  it('given a note gone meanwhile, when its pin is toggled, then nothing changes and the problem says it is gone', async () => {
    // Arrange
    await note('Plan.md');
    const notesStore = await loaded();
    await vault.delete('Plan.md');

    // Act
    const toggled = await notesStore.getState().togglePin('Plan.md');

    // Assert
    expect(toggled).toBe(false);
    expect(notesStore.getState().pinProblem).toEqual({ kind: 'not-found' });
    expect(notesStore.getState().pinChange).toBeNull();
    expect(await pinRecords()).toEqual([]);
  });

  it('given no vault, when a pin is toggled, then nothing happens', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: null, sync: null });

    // Act
    const toggled = await notesStore.getState().togglePin('Plan.md');

    // Assert
    expect(toggled).toBe(false);
    expect(notesStore.getState().pinned).toEqual([]);
  });

  it('given pinned notes on screen, when the device signs out, then they are forgotten', async () => {
    // Arrange
    await note('Plan.md');
    await notes.setPinned('Plan.md', true);
    const notesStore = await loaded();
    await notesStore.getState().togglePin('Plan.md');
    await notesStore.getState().togglePin('Plan.md');

    // Act
    notesStore.getState().forget();

    // Assert
    expect(notesStore.getState().pinned).toEqual([]);
    expect(notesStore.getState().pinChange).toBeNull();
    expect(notesStore.getState().pinProblem).toBeNull();
  });
});
