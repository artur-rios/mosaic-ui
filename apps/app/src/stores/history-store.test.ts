import {
  HistoryChangedSinceError,
  HistoryItemInTrashError,
  IssueProjectNeededError,
  type HistoryLine,
  type HistoryPage,
  type HistoryReview,
  type Project,
  type ProjectDeletion,
  type Projects,
  type SyncState,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createHistoryStore, summaryOf, timeOf } from './history-store';

// UC-69's panel state: an item's history or a device's changes, 50 at a time with Show more (FR-HI-02, FR-HI-03); an
// undo made (FR-HI-04) and announced, AF-01's question asked and answered, a deletion confirmed first, a project's with
// where its work items go, an issue project picked when its own is gone (UC-51 AF-05), a refusal said with its reason;
// and the panel read again after a sync.

const AT = new Date('2030-03-04T10:00:00Z');

function line(overrides: Partial<HistoryLine> = {}): HistoryLine {
  return {
    id: 'e1',
    item: {
      id: 't1',
      kind: 'task',
      name: 'Paint',
      exists: true,
      inTrash: false,
      projectId: 'p1',
      projectKey: 'home',
      number: null,
      issueId: null,
    },
    device: { id: 'd1', name: 'Laptop', agent: false, removed: false, current: true },
    at: AT,
    action: 'changed',
    undoing: 'changes',
    changes: [{ field: 'title', label: 'Title', old: 'Paint', new: 'Paint the hall' }],
    raw: { title: { old: 'Paint', new: 'Paint the hall' } },
    comment: null,
    undoes: null,
    undoneBy: null,
    ...overrides,
  };
}

function reviewOf(page: HistoryPage) {
  const review = {
    itemHistory: vi.fn<HistoryReview['itemHistory']>(() => Promise.resolve(page)),
    deviceChanges: vi.fn<HistoryReview['deviceChanges']>(() => Promise.resolve(page)),
    undo: vi.fn<HistoryReview['undo']>(() => Promise.resolve({ entry: line() })),
  };
  return { review, history: () => review as unknown as HistoryReview };
}

function syncSource() {
  const listeners: ((state: SyncState) => void)[] = [];
  return {
    source: {
      subscribe(listener: (state: SyncState) => void) {
        listeners.push(listener);
        return () => undefined;
      },
    },
    synced(at: Date) {
      for (const listener of listeners) {
        listener({ status: 'synced', lastSyncedAt: at } as SyncState);
      }
    },
  };
}

describe('the history store', () => {
  it('given an item, when its history is opened and more is shown, then its entries come 50 at a time, then 100', async () => {
    // Arrange
    const { review, history } = reviewOf({ entries: [line()], more: true });
    const store = createHistoryStore({ history, projects: null, sync: null });

    // Act
    await store.getState().open({ kind: 'item', id: 't1', title: 'Paint' });
    await store.getState().showMore();

    // Assert
    expect(review.itemHistory.mock.calls).toEqual([
      ['t1', { limit: 50 }],
      ['t1', { limit: 100 }],
    ]);
    expect(store.getState()).toMatchObject({ entries: [line()], more: true });
  });

  it("given a device, when its changes are opened, then the device's changes are read", async () => {
    // Arrange
    const { review, history } = reviewOf({ entries: [], more: false });
    const store = createHistoryStore({ history, projects: null, sync: null });

    // Act
    await store.getState().open({ kind: 'device', id: 'd2', name: 'Agent' });

    // Assert
    expect(review.deviceChanges).toHaveBeenCalledWith('d2', { limit: 50 });
    expect(store.getState().entries).toEqual([]);
  });

  it('given an entry, when it is undone, then the undo is made, announced, the others told, and the list read again', async () => {
    // Arrange
    const { review, history } = reviewOf({ entries: [line()], more: false });
    const onChanged = vi.fn();
    const store = createHistoryStore({ history, projects: null, sync: null, onChanged });
    await store.getState().open({ kind: 'item', id: 't1', title: 'Paint' });

    // Act
    const undone = await store.getState().undo('e1');

    // Assert
    expect(undone).toBe(true);
    expect(review.undo).toHaveBeenCalledWith('e1', {});
    expect(onChanged).toHaveBeenCalledOnce();
    expect(review.itemHistory).toHaveBeenCalledTimes(2);
    expect(store.getState().notice).toEqual({ kind: 'done', message: `Undid “${summaryOf(line())}”.` });
  });

  it('given fields changed since, when undone, then they are asked about, and Restore anyway undoes it anyway, Cancel nothing (AF-01)', async () => {
    // Arrange
    const { review, history } = reviewOf({ entries: [line()], more: false });
    const fields = [{ field: 'title', label: 'Title', current: 'Paint it all', restored: 'Paint' }];
    review.undo.mockRejectedValueOnce(new HistoryChangedSinceError(fields));
    const store = createHistoryStore({ history, projects: null, sync: null });
    await store.getState().open({ kind: 'item', id: 't1', title: 'Paint' });

    // Act
    await store.getState().undo('e1');
    const asked = store.getState().question;
    store.getState().cancel();
    const cancelled = store.getState().question;
    await store.getState().undo('e1');
    review.undo.mockRejectedValueOnce(new HistoryChangedSinceError(fields));
    await store.getState().undo('e1');
    await store.getState().restoreAnyway();

    // Assert
    expect(asked).toEqual({ kind: 'changed-since', entry: line(), fields });
    expect(cancelled).toBeNull();
    expect(review.undo.mock.calls.at(-1)).toEqual(['e1', { anyway: true }]);
    expect(store.getState().question).toBeNull();
  });

  it("given a project's creation, when undone, then its deletion is asked first, with where its work items go", async () => {
    // Arrange
    const created = line({
      action: 'created',
      undoing: 'deletes',
      item: { ...line().item, id: 'p1', kind: 'project', name: 'Home' },
    });
    const { review, history } = reviewOf({ entries: [created], more: false });
    const deletion = {
      project: { id: 'p1', kind: 'Normal' },
      held: { workItems: 2, milestones: 0 },
    } as ProjectDeletion;
    const projects = { deletion: vi.fn(() => Promise.resolve(deletion)) } as unknown as Projects;
    const store = createHistoryStore({ history, projects: () => projects, sync: null });
    await store.getState().open({ kind: 'item', id: 'p1', title: 'Home' });

    // Act
    await store.getState().undo('e1');
    const asked = store.getState().question;
    await store.getState().confirmDelete({ workItems: 'move' });

    // Assert
    expect(asked).toEqual({ kind: 'delete', entry: created, deletion });
    expect(review.undo).toHaveBeenCalledExactlyOnceWith('e1', { workItems: 'move' });
  });

  it('given an issue whose issue project is gone for good, when its deletion is undone, then an issue project is picked to restore it into (UC-51 AF-05)', async () => {
    // Arrange
    const deleted = line({ action: 'deleted', undoing: 'restores' });
    const { review, history } = reviewOf({ entries: [deleted], more: false });
    review.undo.mockRejectedValueOnce(new IssueProjectNeededError());
    const projects = {
      list: () =>
        Promise.resolve([
          { id: 'p2', key: 'web', name: 'Mosaic web', kind: 'Issue' },
          { id: 'p3', key: 'home', name: 'Home', kind: 'Normal' },
        ] as Project[]),
    } as unknown as Projects;
    const store = createHistoryStore({ history, projects: () => projects, sync: null });
    await store.getState().open({ kind: 'item', id: 't1', title: 'Fix the login' });

    // Act
    await store.getState().undo('e1');
    const asked = store.getState().question;
    await store.getState().pickProject('web');

    // Assert
    expect(asked).toEqual({
      kind: 'pick-project',
      entry: deleted,
      choices: [{ id: 'p2', key: 'web', name: 'Mosaic web' }],
    });
    expect(review.undo.mock.calls.at(-1)).toEqual(['e1', { project: 'web' }]);
  });

  it('given an undo refused, when it is tried, then the refusal says why, and nothing is told changed', async () => {
    // Arrange
    const { review, history } = reviewOf({ entries: [line()], more: false });
    review.undo.mockRejectedValueOnce(new HistoryItemInTrashError());
    const onChanged = vi.fn();
    const store = createHistoryStore({ history, projects: null, sync: null, onChanged });
    await store.getState().open({ kind: 'item', id: 't1', title: 'Paint' });

    // Act
    const undone = await store.getState().undo('e1');

    // Assert
    expect(undone).toBe(false);
    expect(onChanged).not.toHaveBeenCalled();
    expect(store.getState().notice).toEqual({
      kind: 'problem',
      message: 'Not undone: The item this change was made to is in the Trash: restore it first.',
    });
  });

  it('given the panel open, when a sync finishes, then it is read again; closed, it is not', async () => {
    // Arrange
    const { review, history } = reviewOf({ entries: [line()], more: false });
    const sync = syncSource();
    const store = createHistoryStore({ history, projects: null, sync: sync.source });
    await store.getState().open({ kind: 'item', id: 't1', title: 'Paint' });

    // Act
    sync.synced(new Date('2030-03-04T10:01:00Z'));
    await vi.waitFor(() => {
      expect(review.itemHistory).toHaveBeenCalledTimes(2);
    });
    store.getState().close();
    sync.synced(new Date('2030-03-04T10:02:00Z'));

    // Assert
    expect(review.itemHistory).toHaveBeenCalledTimes(2);
    expect(store.getState().subject).toBeNull();
  });

  it('given an entry, when summed up, then it says what it did, its fields, by which device and when', () => {
    // Act
    const summary = summaryOf(line());

    // Assert
    expect(summary).toBe(`Changed Title by Laptop at ${timeOf(AT)}`);
  });
});
