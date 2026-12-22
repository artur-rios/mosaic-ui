import { Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createNotesStore } from '../stores/notes-store';
import { NotesScreen } from './NotesScreen';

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
  const items = new RecordStoreSyncItems(store, { vault });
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
  await within(files()).findByRole('button', { name: /^(Pin|Unpin) Plan\.md$/u });
  return { user, notesStore };
}

function files(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Files' });
}

function pinnedSection(): HTMLElement {
  return screen.getByRole('region', { name: 'Pinned' });
}

describe('NotesScreen pins (UC-24)', () => {
  it('given notes, when one is pinned from the file tree, then the Pinned section lists it and its action says Unpin (main flow)', async () => {
    // Arrange
    const { user } = await shown(['Plan.md', 'Work/Idea.md']);
    expect(screen.queryByRole('region', { name: 'Pinned' })).toBeNull();

    // Act
    await user.click(within(files()).getByRole('button', { name: 'Pin Plan.md' }));

    // Assert
    const section = await screen.findByRole('region', { name: 'Pinned' });
    expect(within(section).getByRole('button', { name: 'Plan' })).toBeTruthy();
    expect(within(files()).getByRole('button', { name: 'Unpin Plan.md' })).toBeTruthy();
    expect(within(files()).getByRole('button', { name: 'Pin Work/Idea.md' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Pinned “Plan”.');
    expect(await notes.isPinned('Plan.md')).toBe(true);
  });

  it('given a pinned note, when its tree action is used again, then it is unpinned and the Pinned section goes (AF-01)', async () => {
    // Arrange
    await vault.write('Plan.md', encoder.encode(''));
    await notes.setPinned('Plan.md', true);
    const { user } = await shown([]);
    await within(files()).findByRole('button', { name: 'Unpin Plan.md' });

    // Act
    await user.click(within(files()).getByRole('button', { name: 'Unpin Plan.md' }));

    // Assert
    expect(await within(files()).findByRole('button', { name: 'Pin Plan.md' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Pinned' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Unpinned “Plan”.');
  });

  it('given the open note, when pinned and unpinned from its header, then its action says Pin then Unpin and the Pinned section follows', async () => {
    // Arrange
    const { user } = await shown(['Plan.md']);
    await user.click(within(files()).getByRole('button', { name: 'Plan' }));
    const header = await screen.findByRole('heading', { name: 'Plan', level: 2 });
    const pin = within(header.parentElement ?? document.body).getByRole('button', { name: 'Pin' });

    // Act
    await user.click(pin);
    const unpin = await within(header.parentElement ?? document.body).findByRole('button', { name: 'Unpin' });
    const listed = within(pinnedSection())
      .getAllByRole('button')
      .map((button) => button.textContent);
    await user.click(unpin);

    // Assert
    expect(listed).toEqual(['Plan']);
    expect(await within(header.parentElement ?? document.body).findByRole('button', { name: 'Pin' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Pinned' })).toBeNull();
  });

  it('given a pinned note, when its name is pressed in the Pinned section, then it opens, its folder shown beside it', async () => {
    // Arrange
    await vault.write('Work/Plan.md', encoder.encode('# Work plan\n'));
    await notes.setPinned('Work/Plan.md', true);
    const { user } = await shown(['Plan.md']);
    const section = await screen.findByRole('region', { name: 'Pinned' });

    // Act
    await user.click(within(section).getByRole('button', { name: 'Plan' }));

    // Assert
    expect(within(section).getByText('Work/Plan.md')).toBeTruthy();
    expect(await screen.findByText('Work/Plan.md', { selector: '.notes-editor .notes-path' })).toBeTruthy();
    expect(within(section).getByRole('button', { name: 'Plan' }).getAttribute('aria-current')).toBe('page');
  });

  it('given the tree, when the pin action is reached by the keyboard and pressed, then the note is pinned', async () => {
    // Arrange
    const { user } = await shown(['Plan.md']);
    within(files()).getByRole('button', { name: 'Pin Plan.md' }).focus();

    // Act
    await user.keyboard('{Enter}');

    // Assert
    expect(await screen.findByRole('region', { name: 'Pinned' })).toBeTruthy();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Unpin Plan.md');
  });

  it('given a file that is not a note, when the tree shows it, then it has no pin action', async () => {
    // Arrange
    await vault.write('photo.png', new Uint8Array([1]));

    // Act
    await shown(['Plan.md']);

    // Assert
    expect(within(files()).queryByRole('button', { name: 'Pin photo.png' })).toBeNull();
    expect(within(files()).getByRole('button', { name: 'Rename photo.png' })).toBeTruthy();
  });

  it('given a note removed by another app meanwhile, when pinned, then the screen says it is gone', async () => {
    // Arrange
    const { user } = await shown(['Plan.md']);
    await vault.delete('Plan.md');

    // Act
    await user.click(within(files()).getByRole('button', { name: 'Pin Plan.md' }));

    // Assert
    expect((await within(files()).findByRole('alert')).textContent).toBe(
      'That file or folder is no longer in the vault folder.',
    );
  });
});
