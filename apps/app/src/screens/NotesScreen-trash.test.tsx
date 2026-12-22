import { Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createNotesStore } from '../stores/notes-store';
import { describeOrganized, NotesScreen } from './NotesScreen';

// UC-50: Delete in the file tree and on the open note, without a confirmation, the Trash being the undo.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let engine: SyncEngine;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
  const items = new RecordStoreSyncItems(store, { vault, trash: new MemoryVaultStore() });
  engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve({ keys: new Map([[PERSONAL, new Uint8Array(32)]]), personalKeyId: PERSONAL }),
    device: () => Promise.resolve(null),
  });
  notes = new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
  });
  await notes.setWritingSettings({ mode: 'edit', toolbar: false });
});

afterEach(() => {
  close();
});

async function shown(paths: readonly string[]) {
  for (const path of paths) {
    await engine.save({ kind: 'note', name: path, body: encoder.encode(`# ${path}\n`) });
  }
  const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 0 });
  render(<NotesScreen store={notesStore} />);
  const user = userEvent.setup();
  await within(files()).findByRole('button', { name: 'Delete Plan.md' });
  return { user, notesStore };
}

function files(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Files' });
}

describe('NotesScreen deleting to the Trash (UC-50)', () => {
  it('given notes, when Delete is pressed on one in the tree, then it leaves the tree at once, with no confirmation, and the tree says it went to the Trash', async () => {
    // Arrange
    const { user } = await shown(['Plan.md', 'Other.md']);

    // Act
    await user.click(within(files()).getByRole('button', { name: 'Delete Plan.md' }));

    // Assert
    expect(await within(files()).findByText('Moved “Plan.md” to the Trash.')).toBeTruthy();
    expect(within(files()).queryByRole('button', { name: 'Plan' })).toBeNull();
    expect(within(files()).getByRole('button', { name: 'Other' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect((await vault.list()).map((entry) => entry.path)).toEqual(['Other.md']);
  });

  it('given a folder with notes, when its Delete is pressed, then the folder and everything in it leave the tree (AF-01)', async () => {
    // Arrange
    const { user } = await shown(['Plan.md', 'Work/Idea.md', 'Work/Later/Next.md']);

    // Act
    await user.click(within(files()).getByRole('button', { name: 'Delete Work' }));

    // Assert
    expect(await within(files()).findByText('Moved the folder “Work” to the Trash with 2 files in it.')).toBeTruthy();
    expect(within(files()).queryByRole('button', { name: 'Delete Work/Idea.md' })).toBeNull();
    expect(within(files()).queryByRole('button', { name: 'Delete Work' })).toBeNull();
    expect((await vault.list()).map((entry) => entry.path)).toEqual(['Plan.md']);
  });

  it('given the open note, when Delete is pressed in its header, then it closes and leaves the tree', async () => {
    // Arrange
    const { user } = await shown(['Plan.md', 'Other.md']);
    await user.click(within(files()).getByRole('button', { name: 'Plan' }));
    const header = await screen.findByRole('heading', { name: 'Plan', level: 2 });

    // Act
    await user.click(within(header.parentElement ?? document.body).getByRole('button', { name: 'Delete' }));

    // Assert
    expect(await within(files()).findByText('Moved “Plan.md” to the Trash.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Plan', level: 2 })).toBeNull();
    expect(within(files()).queryByRole('button', { name: 'Plan' })).toBeNull();
  });

  it('given the open note put in the Trash on another device, when that arrives, then the note closes and the pane says who did', async () => {
    // Arrange
    const { user, notesStore } = await shown(['Plan.md']);
    await user.click(within(files()).getByRole('button', { name: 'Plan' }));
    await screen.findByRole('heading', { name: 'Plan', level: 2 });
    const itemId = notesStore.getState().open?.itemId ?? '';

    // Act
    act(() => {
      notesStore
        .getState()
        .receive({ itemId, kind: 'note', name: 'Plan.md', by: 'Phone', trashed: true, cameBack: false });
    });

    // Assert
    expect(await screen.findByText('Phone moved “Plan.md” to the Trash.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Plan', level: 2 })).toBeNull();
  });

  it('given a note deleted here, when it comes back because another device edited it, then the tree says so, naming that device and the note, not its text', async () => {
    // Arrange
    const { notesStore } = await shown(['Plan.md', 'Work/Idea.md']);

    // Act
    act(() => {
      notesStore.setState({ trashNotice: { kind: 'came-back', path: 'Work/Idea.md', by: 'Phone' } });
    });

    // Assert
    expect(
      within(files()).getByText('“Idea” came back from the Trash: Phone edited it after it was deleted.'),
    ).toBeTruthy();
  });

  it.each([
    ['Laptop', '“Idea” came back: you changed it after it was deleted on Laptop.'],
    [null, '“Idea” came back: you changed it after it was deleted.'],
  ])(
    'given a note changed here and deleted permanently on another device (%s), when it is kept as a new note, then the tree says it came back, naming the device when it is known',
    async (by, text) => {
      // Arrange
      const { notesStore } = await shown(['Plan.md', 'Work/Idea.md']);

      // Act
      act(() => {
        notesStore.setState({ trashNotice: { kind: 'kept', path: 'Work/Idea.md', by } });
      });

      // Assert
      expect(within(files()).getByText(text)).toBeTruthy();
    },
  );

  it.each([
    [{ action: 'trashed', kind: 'note', path: 'Plan.md', files: 1, folders: 0 }, 'Moved “Plan.md” to the Trash.'],
    [{ action: 'trashed', kind: 'file', path: 'scan.png', files: 1, folders: 0 }, 'Moved “scan.png” to the Trash.'],
    [
      { action: 'trashed', kind: 'folder', path: 'Empty', files: 0, folders: 1 },
      'Moved the folder “Empty” to the Trash.',
    ],
    [
      { action: 'trashed', kind: 'folder', path: 'Work', files: 1, folders: 3 },
      'Moved the folder “Work” to the Trash with 1 file and 2 folders in it.',
    ],
  ] as const)('given %j, when said, then it is %j', (organized, said) => {
    expect(describeOrganized(organized)).toBe(said);
  });
});
