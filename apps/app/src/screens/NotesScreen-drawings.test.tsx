import { emptyDrawing, Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNotesStore } from '../stores/notes-store';
import { NotesScreen } from './NotesScreen';

// Drawings on the notes screen (UC-26): New drawing in a folder (step 1, AF-01), a drawing opened from the tree or from
// its preview in a note (FR-DG-05, step 3).

const renderDrawingSvg = vi.hoisted(() => vi.fn(() => Promise.resolve('<svg></svg>')));
vi.mock('../drawings/excalidraw-export', () => ({ renderDrawingSvg }));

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
  vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:mosaic/1', revokeObjectURL: () => undefined });
});

afterEach(() => {
  close();
  vi.unstubAllGlobals();
});

async function shown(setup: () => Promise<void> = () => Promise.resolve()) {
  await engine.save({ kind: 'note', name: 'Sketches/Ideas.md', body: encoder.encode('ideas') });
  await setup();
  const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 0 });
  const onOpenDrawing = vi.fn();
  render(<NotesScreen store={notesStore} onOpenDrawing={onOpenDrawing} />);
  const user = userEvent.setup();
  await within(files()).findByText('Sketches');
  return { user, notesStore, onOpenDrawing };
}

function files(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Files' });
}

describe('NotesScreen drawings (UC-26)', () => {
  it('given New drawing, when a name is given and created, then the empty drawing is in the vault and it opens (step 1, FR-DG-04)', async () => {
    // Arrange
    const { user, onOpenDrawing } = await shown();

    // Act
    await user.click(within(files()).getByRole('button', { name: 'New drawing' }));
    const form = screen.getByRole('form', { name: 'New drawing' });
    await user.type(within(form).getByLabelText('Name'), 'Plan');
    await user.click(within(form).getByRole('button', { name: 'Create the drawing' }));

    // Assert
    await vi.waitFor(() => {
      expect(onOpenDrawing).toHaveBeenCalledExactlyOnceWith('Plan.excalidraw');
    });
    expect(await vault.read('Plan.excalidraw')).toEqual(emptyDrawing());
    expect(screen.queryByRole('form', { name: 'New drawing' })).toBeNull();
    expect(within(files()).getByRole('button', { name: 'Open the drawing Plan.excalidraw' })).toBeTruthy();
  });

  it('given New drawing here on a folder, when the form opens, then it is for that folder', async () => {
    // Arrange
    const { user } = await shown();

    // Act
    await user.click(within(files()).getByRole('button', { name: 'New drawing in Sketches' }));

    // Assert
    const form = screen.getByRole('form', { name: 'New drawing' });
    expect(within(form).getByLabelText<HTMLInputElement>('Folder').value).toBe('Sketches');
  });

  it('given a name the vault cannot hold, when created, then the form stays and says why, and nothing opens (AF-01)', async () => {
    // Arrange
    const { user, onOpenDrawing } = await shown();
    await user.click(within(files()).getByRole('button', { name: 'New drawing' }));
    const form = screen.getByRole('form', { name: 'New drawing' });

    // Act
    await user.type(within(form).getByLabelText('Name'), 'a:b');
    await user.click(within(form).getByRole('button', { name: 'Create the drawing' }));

    // Assert
    const alert = await within(form).findByRole('alert');
    expect(alert.textContent).toContain(':');
    expect(onOpenDrawing).not.toHaveBeenCalled();
    expect((await vault.list()).filter((entry) => entry.path.endsWith('.excalidraw'))).toEqual([]);
  });

  it('given the drawing form, when cancelled, then it closes', async () => {
    // Arrange
    const { user } = await shown();
    await user.click(within(files()).getByRole('button', { name: 'New drawing' }));

    // Act
    await user.click(within(screen.getByRole('form', { name: 'New drawing' })).getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.queryByRole('form', { name: 'New drawing' })).toBeNull();
  });

  it('given a drawing in the tree, when it is pressed, then it opens in the canvas (FR-DG-05)', async () => {
    // Arrange
    const { user, onOpenDrawing } = await shown(() =>
      engine.save({ kind: 'drawing', name: 'Sketches/Plan.excalidraw', body: emptyDrawing() }).then(() => undefined),
    );

    // Act
    await user.click(await within(files()).findByRole('button', { name: 'Open the drawing Sketches/Plan.excalidraw' }));

    // Assert
    await vi.waitFor(() => {
      expect(onOpenDrawing).toHaveBeenCalledExactlyOnceWith('Sketches/Plan.excalidraw');
    });
  });

  it('given a note embedding a drawing in read mode, when its preview is pressed, then the drawing opens (step 3)', async () => {
    // Arrange
    const { user, notesStore, onOpenDrawing } = await shown(async () => {
      await engine.save({ kind: 'drawing', name: 'Sketches/Plan.excalidraw', body: emptyDrawing() });
      await engine.save({ kind: 'note', name: 'Trip.md', body: encoder.encode('![[Plan.excalidraw]]\n') });
    });
    await act(() => notesStore.getState().openNote('Trip.md'));
    act(() => {
      notesStore.getState().toggleReading();
    });

    // Act
    await user.click(await screen.findByRole('img', { name: 'Drawing Plan.excalidraw: open it to draw' }));

    // Assert
    await vi.waitFor(() => {
      expect(onOpenDrawing).toHaveBeenCalledExactlyOnceWith('Sketches/Plan.excalidraw');
    });
  });

  it('given a drawing changed by another device, when the embeds are shown again, then the preview is read anew (FR-DG-06)', async () => {
    // Arrange
    const { notesStore } = await shown(async () => {
      await engine.save({ kind: 'drawing', name: 'Sketches/Plan.excalidraw', body: emptyDrawing() });
      await engine.save({ kind: 'note', name: 'Trip.md', body: encoder.encode('![[Plan.excalidraw]]\n') });
    });
    await act(() => notesStore.getState().openNote('Trip.md'));
    act(() => {
      notesStore.getState().toggleReading();
    });
    await screen.findByRole('img', { name: 'Drawing Plan.excalidraw: open it to draw' });
    const read = vi.spyOn(notes, 'readFile');

    // Act
    act(() => {
      notesStore.setState((state) => ({ embedsVersion: state.embedsVersion + 1 }));
    });

    // Assert
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledWith('Sketches/Plan.excalidraw');
    });
  });
});
