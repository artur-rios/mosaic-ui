import { AttachmentTooLargeError, Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { EditorView } from '@codemirror/view';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNotesStore, type NotesStoreOptions } from '../stores/notes-store';
import { NotesScreen } from './NotesScreen';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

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
  vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:mosaic/1', revokeObjectURL: () => undefined });
});

afterEach(() => {
  close();
  vi.unstubAllGlobals();
});

async function shown(text: string, options: Partial<NotesStoreOptions> = {}) {
  await engine.save({ kind: 'note', name: 'Trip.md', body: encoder.encode(text) });
  const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 0, ...options });
  render(<NotesScreen store={notesStore} />);
  const user = userEvent.setup();
  await user.click(
    await within(screen.getByRole('navigation', { name: 'Files' })).findByRole('button', { name: 'Trip' }),
  );
  return { user, notesStore };
}

async function editorOf(name: string): Promise<EditorView> {
  const view = EditorView.findFromDOM(await screen.findByRole('textbox', { name: `Text of ${name}` }));
  if (view === null) {
    throw new Error('no editor');
  }
  return view;
}

describe('NotesScreen attachments (UC-23)', () => {
  it('given a file picked, when added, then it is in the vault, its embed in the note, and read mode shows it (main flow)', async () => {
    // Arrange
    const { user } = await shown('# Trip\n');
    const view = await editorOf('Trip');

    // Act
    await user.upload(screen.getByLabelText('Attach a file'), new File([PNG], 'photo.png', { type: 'image/png' }));

    // Assert
    await vi.waitFor(() => {
      expect(view.state.doc.toString()).toContain('![[photo.png]]');
    });
    expect(await vault.read('attachments/photo.png')).toEqual(PNG);
    expect(await within(screen.getByRole('navigation', { name: 'Files' })).findByText('photo.png')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Read' }));
    const image = await within(screen.getByRole('article', { name: 'Trip' })).findByRole('img', { name: 'photo.png' });
    expect(image.getAttribute('src')).toBe('blob:mosaic/1');
  });

  it('given a file larger than the item limit, when added, then it says so with the limit and the note is unchanged (AF-01)', async () => {
    // Arrange
    const { user } = await shown('# Trip\n');
    const view = await editorOf('Trip');
    vi.spyOn(notes, 'addAttachment').mockRejectedValue(new AttachmentTooLargeError(2 * 1024 * 1024));

    // Act
    await user.upload(screen.getByLabelText('Attach a file'), new File([PNG], 'scan.pdf', { type: 'application/pdf' }));

    // Assert
    expect(
      await screen.findByText('“scan.pdf” is larger than the item limit (2.0 MB): it was not added.'),
    ).toBeTruthy();
    expect(view.state.doc.toString()).toBe('# Trip\n');
  });

  it('given a link to a file that is not a note, when followed in read mode, then the system opens it (AF-03)', async () => {
    // Arrange
    await vault.write('attachments/data.zip', new Uint8Array([1]));
    const openFile = vi.fn(() => Promise.resolve());
    const { user } = await shown('![[data.zip]]\n', { openFile });
    await user.click(screen.getByRole('button', { name: 'Read' }));

    // Act
    await user.click(within(screen.getByRole('article', { name: 'Trip' })).getByRole('link', { name: 'data.zip' }));

    // Assert
    expect(openFile).toHaveBeenCalledWith('attachments/data.zip');
  });

  it('given a file the system cannot open, when its link is followed, then it says so', async () => {
    // Arrange
    await vault.write('data.zip', new Uint8Array([1]));
    const { user } = await shown('![[data.zip]]\n', { openFile: () => Promise.reject(new Error('no app')) });
    await user.click(screen.getByRole('button', { name: 'Read' }));

    // Act
    await user.click(within(screen.getByRole('article', { name: 'Trip' })).getByRole('link', { name: 'data.zip' }));

    // Assert
    expect(await screen.findByText('“data.zip” cannot be opened: no app on this device opens it.')).toBeTruthy();
  });
});
