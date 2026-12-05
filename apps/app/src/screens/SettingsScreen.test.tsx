import { Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNotesStore } from '../stores/notes-store';
import { SettingsScreen } from './SettingsScreen';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';

let store: RecordStore;
let close: () => void;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  const vault = new MemoryVaultStore();
  const items = new RecordStoreSyncItems(store, { vault });
  const engine = new SyncEngine({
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
});

afterEach(() => {
  close();
});

describe('SettingsScreen (UC-19 step 4)', () => {
  it("given this device's writing settings, when shown, then the writing mode and the toolbar show as set", async () => {
    // Arrange
    await notes.setWritingSettings({ mode: 'edit', toolbar: false });

    // Act
    render(<SettingsScreen notes={createNotesStore({ notes: () => notes, sync: null })} />);

    // Assert
    expect(
      await screen.findByRole('radio', { name: 'Edit mode, with a switch to read mode', checked: true }),
    ).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Live preview' })).toHaveProperty('checked', false);
    expect(screen.getByRole('checkbox', { name: 'Show the formatting toolbar' })).toHaveProperty('checked', false);
    expect(screen.getByText(/stay on this device/u)).toBeTruthy();
  });

  it('given the settings, when the mode and the toolbar are changed, then this device keeps them (FR-NO-07)', async () => {
    // Arrange
    const user = userEvent.setup();
    render(<SettingsScreen notes={createNotesStore({ notes: () => notes, sync: null })} />);
    await screen.findByRole('radio', { name: 'Live preview', checked: true });

    // Act
    await user.click(screen.getByRole('radio', { name: 'Edit mode, with a switch to read mode' }));
    await user.click(screen.getByRole('checkbox', { name: 'Show the formatting toolbar' }));

    // Assert
    await expect.poll(() => notes.writingSettings()).toEqual({ mode: 'edit', toolbar: false });
    expect(screen.getByRole('checkbox', { name: 'Show the formatting toolbar' })).toHaveProperty('checked', false);
  });

  it('given no vault to keep notes in, when shown, then says the writing settings need one', () => {
    // Act
    render(<SettingsScreen notes={createNotesStore({ notes: null, sync: null })} />);

    // Assert
    expect(screen.getByText(/Writing settings need a vault/u)).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
  });
});

describe('SettingsScreen attachments folder (UC-23)', () => {
  it('given a folder chosen on this device, when shown, then it is the one shown', async () => {
    // Arrange
    await notes.setAttachmentsFolder('Files');

    // Act
    render(<SettingsScreen notes={createNotesStore({ notes: () => notes, sync: null })} />);

    // Assert
    await vi.waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Attachments folder' })).toHaveProperty('value', 'Files');
    });
  });

  it('given another folder typed, when saved, then files added to notes go there from now on', async () => {
    // Arrange
    render(<SettingsScreen notes={createNotesStore({ notes: () => notes, sync: null })} />);
    const user = userEvent.setup();
    const field = await screen.findByRole('textbox', { name: 'Attachments folder' });
    await vi.waitFor(() => {
      expect(field).toHaveProperty('value', 'attachments');
    });

    // Act
    await user.clear(field);
    await user.type(field, 'Media/Images');
    await user.click(screen.getByRole('button', { name: 'Save the folder' }));

    // Assert
    await vi.waitFor(async () => {
      expect(await notes.attachmentsFolder()).toBe('Media/Images');
    });
    expect(await screen.findByText('Files added to notes now go to “Media/Images”.')).toBeTruthy();
  });

  it('given a folder that cannot be one, when saved, then it says why and keeps the folder', async () => {
    // Arrange
    render(<SettingsScreen notes={createNotesStore({ notes: () => notes, sync: null })} />);
    const user = userEvent.setup();
    const field = await screen.findByRole('textbox', { name: 'Attachments folder' });

    // Act
    await user.clear(field);
    await user.type(field, 'a/../b');
    await user.click(screen.getByRole('button', { name: 'Save the folder' }));

    // Assert
    expect((await screen.findByRole('alert')).textContent).toMatch(/^The folder cannot be used\./u);
    expect(await notes.attachmentsFolder()).toBe('attachments');
  });
});
