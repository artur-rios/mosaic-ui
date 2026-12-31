import { Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createNotesStore } from '../stores/notes-store';
import { NotesScreen } from './NotesScreen';

// UC-16 on the notes screen: a note with a conflict copy is marked in the tree and when open (step 2), its copy opens
// beside it, two panes on a wide screen and a toggle between them on a narrow one (step 3, FR-SY-19), and Delete the copy
// sends it to the Trash, the mark going with it (step 4).

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const COPY = 'Plan (conflict copy from Phone, 2026-12-05).md';

let store: RecordStore;
let close: () => void;
let engine: SyncEngine;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  const vault = new MemoryVaultStore();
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

async function shown(files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    await engine.save({ kind: path.endsWith('.md') ? 'note' : 'drawing', name: path, body: encoder.encode(text) });
  }
  const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 0 });
  render(<NotesScreen store={notesStore} />);
  const user = userEvent.setup();
  await within(tree()).findByRole('button', { name: 'Delete Plan.md' });
  return { user, notesStore };
}

function tree(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Files' });
}

describe('NotesScreen with conflict copies (UC-16)', () => {
  it('given a note with a conflict copy, when the tree shows, then the note is marked and the copy is an ordinary file of the tree (step 2, AF-02)', async () => {
    // Arrange and Act
    await shown({ 'Plan.md': 'mine\n', [COPY]: 'theirs\n', 'Other.md': '' });

    // Assert
    expect(within(tree()).getByText('Conflict copy', { selector: '.notes-conflict-mark' })).toBeTruthy();
    expect(within(tree()).getAllByTitle('Has a conflict copy beside it')).toHaveLength(1);
    expect(within(tree()).getByRole('button', { name: 'Plan (conflict copy from Phone, 2026-12-05)' })).toBeTruthy();
  });

  it('given the note open, when its copy is opened side by side, then the copy is readable beside the note, which stays editable, and a toggle switches between them on a narrow screen (step 3, FR-SY-19)', async () => {
    // Arrange
    const { user } = await shown({ 'Plan.md': 'mine\n', [COPY]: 'theirs\n' });
    await user.click(within(tree()).getByRole('button', { name: 'Plan' }));
    const marker = await screen.findByRole('region', { name: 'Conflict copies' });
    expect(within(marker).getByText('Conflict copy from Phone, 2026-12-05')).toBeTruthy();

    // Act
    await user.click(within(marker).getByRole('button', { name: 'Open side by side' }));

    // Assert
    const copy = await screen.findByRole('region', { name: 'Plan (conflict copy from Phone, 2026-12-05)' });
    const text = within(copy).getByRole('textbox', { name: 'Text of Plan (conflict copy from Phone, 2026-12-05)' });
    expect((text as HTMLTextAreaElement).value).toBe('theirs\n');
    expect(text.hasAttribute('readonly')).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Text of Plan' })).toBeTruthy();
    const panes = document.querySelector('.notes-side-by-side');
    const toggle = screen.getByRole('group', { name: 'Show' });
    expect(panes?.getAttribute('data-shown')).toBe('copy');
    await user.click(within(toggle).getByRole('button', { name: 'Note' }));
    expect(panes?.getAttribute('data-shown')).toBe('note');
    expect(within(toggle).getByRole('button', { name: 'Note' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('given the copy side by side, when Delete the copy is pressed, then it goes to the Trash, the pane closes and the note is no longer marked (step 4)', async () => {
    // Arrange
    const { user } = await shown({ 'Plan.md': 'mine\n', [COPY]: 'theirs\n' });
    await user.click(within(tree()).getByRole('button', { name: 'Plan' }));
    await user.click(await screen.findByRole('button', { name: 'Open side by side' }));
    const copy = await screen.findByRole('region', { name: 'Plan (conflict copy from Phone, 2026-12-05)' });

    // Assert: it is destructive, and nothing is asked: it is outlined there (base.css).
    expect([...within(copy).getByRole('button', { name: 'Delete the copy' }).classList]).toContain('button-danger');
    expect(within(copy).getByRole('button', { name: 'Delete the copy' }).matches('.note-header > *')).toBe(true);

    // Act
    await user.click(within(copy).getByRole('button', { name: 'Delete the copy' }));

    // Assert
    expect(await within(tree()).findByText(`Moved “${COPY}” to the Trash.`)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Plan (conflict copy from Phone, 2026-12-05)' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Conflict copies' })).toBeNull();
    expect(within(tree()).queryByText('Conflict copy', { selector: '.notes-conflict-mark' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Plan' })).toBeTruthy();
  });

  it('given the copy side by side, when Close or Open the copy is pressed, then it closes, or opens as an ordinary note to edit (AF-02)', async () => {
    // Arrange
    const { user } = await shown({ 'Plan.md': 'mine\n', [COPY]: 'theirs\n' });
    await user.click(within(tree()).getByRole('button', { name: 'Plan' }));
    await user.click(await screen.findByRole('button', { name: 'Open side by side' }));
    let copy = await screen.findByRole('region', { name: 'Plan (conflict copy from Phone, 2026-12-05)' });

    // Act
    await user.click(within(copy).getByRole('button', { name: 'Close the copy' }));
    const closed = screen.queryByRole('region', { name: 'Plan (conflict copy from Phone, 2026-12-05)' });
    await user.click(screen.getByRole('button', { name: 'Open side by side' }));
    copy = await screen.findByRole('region', { name: 'Plan (conflict copy from Phone, 2026-12-05)' });
    await user.click(within(copy).getByRole('button', { name: 'Open the copy' }));

    // Assert
    expect(closed).toBeNull();
    expect(await screen.findByRole('heading', { name: 'Plan (conflict copy from Phone, 2026-12-05)' })).toBeTruthy();
    expect(
      screen
        .getByRole('textbox', { name: 'Text of Plan (conflict copy from Phone, 2026-12-05)' })
        .hasAttribute('readonly'),
    ).toBe(false);
  });

  it('given a drawing with a conflict copy, when the tree shows, then the drawing is marked too (AF-01)', async () => {
    // Arrange and Act
    await shown({
      'Plan.md': '',
      'Sketch.excalidraw': '{}',
      'Sketch (conflict copy from Phone, 2026-12-05).excalidraw': '{}',
    });

    // Assert
    expect(within(tree()).getAllByTitle('Has a conflict copy beside it')).toHaveLength(1);
  });
});
