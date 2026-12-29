import { Notes, RecordStoreSyncItems, SyncEngine, type RecordStore, type ScanReport } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNotesStore } from '../stores/notes-store';
import { createVaultScanStore } from '../stores/vault-scan-store';
import { createWhereKeptStore } from '../stores/where-kept-store';
import { SettingsScreen } from './SettingsScreen';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';

let store: RecordStore;
let close: () => void;
let notes: Notes;

function serverKept() {
  return createWhereKeptStore({
    keeping: { kind: 'server', url: 'https://mosaic-api.example.com' },
    platform: 'web',
    vaultFolder: null,
  });
}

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
    render(<SettingsScreen whereKept={serverKept()} notes={createNotesStore({ notes: () => notes, sync: null })} />);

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
    render(<SettingsScreen whereKept={serverKept()} notes={createNotesStore({ notes: () => notes, sync: null })} />);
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
    render(<SettingsScreen whereKept={serverKept()} notes={createNotesStore({ notes: null, sync: null })} />);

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
    render(<SettingsScreen whereKept={serverKept()} notes={createNotesStore({ notes: () => notes, sync: null })} />);

    // Assert
    await vi.waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Attachments folder' })).toHaveProperty('value', 'Files');
    });
  });

  it('given another folder typed, when saved, then files added to notes go there from now on', async () => {
    // Arrange
    render(<SettingsScreen whereKept={serverKept()} notes={createNotesStore({ notes: () => notes, sync: null })} />);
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
    render(<SettingsScreen whereKept={serverKept()} notes={createNotesStore({ notes: () => notes, sync: null })} />);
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

describe('SettingsScreen: where the data is kept (UC-54 AF-04)', () => {
  it('given the vault kept on an installed device with no vault to move, when shown, then says so with its vault folder, and changing it is not offered', async () => {
    // Arrange
    const whereKept = createWhereKeptStore({
      keeping: { kind: 'device' },
      platform: 'desktop',
      vaultFolder: () => Promise.resolve('/home/ada/Notes'),
    });

    // Act
    render(<SettingsScreen notes={createNotesStore({ notes: () => notes, sync: null })} whereKept={whereKept} />);

    // Assert
    const section = screen.getByRole('region', { name: 'Where the data is kept' });
    expect(section.textContent).toContain('On this device only: it does not sync.');
    expect(await screen.findByText('/home/ada/Notes')).toBeTruthy();
    const change = screen.getByRole('button', { name: 'Change where the data is kept' });
    expect(change).toHaveProperty('disabled', true);
    expect(screen.getByText('There is no vault on this device to move.')).toBeTruthy();
  });

  it("given the web version kept through a server, when shown, then names the server and the browser's storage", () => {
    // Act
    render(<SettingsScreen notes={createNotesStore({ notes: () => notes, sync: null })} whereKept={serverKept()} />);

    // Assert
    const section = screen.getByRole('region', { name: 'Where the data is kept' });
    expect(section.textContent).toContain('Through the Mosaic server at https://mosaic-api.example.com');
    expect(section.textContent).toContain("This browser's storage");
  });

  it('given the vault kept in the browser, when shown, then says it is in this browser', () => {
    // Arrange
    const whereKept = createWhereKeptStore({ keeping: { kind: 'device' }, platform: 'web', vaultFolder: null });

    // Act
    render(<SettingsScreen notes={createNotesStore({ notes: () => notes, sync: null })} whereKept={whereKept} />);

    // Assert
    expect(screen.getByRole('region', { name: 'Where the data is kept' }).textContent).toContain(
      'On this device only, in this browser: it does not sync.',
    );
  });
});

describe('SettingsScreen: rebuilding the index (UC-17 AF-01, FR-NO-19)', () => {
  it('given the installed app, when the index is rebuilt, then its progress is announced, then how many files it read', async () => {
    // Arrange
    let finish: (report: ScanReport) => void = () => undefined;
    let progress: (done: number, total: number) => void = () => undefined;
    const vaultScan = createVaultScanStore({
      scan: {
        scan: () => Promise.reject(new Error('Not expected.')),
        rebuild: (onProgress) =>
          new Promise((resolve) => {
            progress = onProgress ?? progress;
            finish = resolve;
          }),
        onScanned: () => () => undefined,
      },
    });
    render(
      <SettingsScreen
        whereKept={serverKept()}
        notes={createNotesStore({ notes: () => notes, sync: null })}
        vaultScan={vaultScan}
      />,
    );

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Rebuild the index' }));
    progress(3, 12);
    const during = (await screen.findByText('Rebuilding the index… 3 of 12 files')).textContent;
    const disabled = screen.getByRole('button', { name: 'Rebuild the index' }).hasAttribute('disabled');
    finish({
      status: 'done',
      folder: 'ready',
      files: 12,
      added: [],
      changed: [],
      moved: [],
      trashed: [],
      forgotten: [],
      folders: [],
      waiting: [],
      unreadable: [{ path: 'Locked.md', reason: 'permission', since: new Date('2027-01-14T09:00:00Z') }],
    });

    // Assert
    expect(during).toBe('Rebuilding the index… 3 of 12 files');
    expect(disabled).toBe(true);
    expect(
      (
        await screen.findByText('Index rebuilt from 12 files. 1 file could not be read: the sync region lists it.')
      ).getAttribute('role'),
    ).toBe('status');
  });

  it('given the browser, when the index is rebuilt, then the note index is rebuilt and it says so', async () => {
    // Arrange
    const rebuildNoteIndex = vi.fn(() => Promise.resolve());
    render(
      <SettingsScreen
        whereKept={serverKept()}
        notes={createNotesStore({ notes: () => notes, sync: null })}
        vaultScan={createVaultScanStore({ scan: null, rebuildNoteIndex })}
      />,
    );

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Rebuild the index' }));

    // Assert
    expect(await screen.findByText('Index rebuilt.')).toBeTruthy();
    expect(rebuildNoteIndex).toHaveBeenCalledOnce();
  });
});

describe('SettingsScreen, Dropbox (UC-57 AF-04)', () => {
  it('given a vault in Dropbox connected here, when Disconnect Dropbox is pressed, then it says the vault stays unsynced and offers to connect again', async () => {
    // Arrange
    const user = userEvent.setup();
    let connected = true;
    const whereKept = createWhereKeptStore({
      keeping: { kind: 'dropbox' },
      platform: 'web',
      vaultFolder: null,
      dropbox: {
        connected: () => Promise.resolve(connected),
        disconnect: () => {
          connected = false;
          return Promise.resolve(true);
        },
        connect: () => Promise.resolve(),
      },
    });
    render(<SettingsScreen whereKept={whereKept} notes={createNotesStore({ notes: null, sync: null })} />);

    // Act
    await user.click(await screen.findByRole('button', { name: 'Disconnect Dropbox' }));

    // Assert
    expect(await screen.findByRole('button', { name: 'Connect Dropbox again' })).toBeTruthy();
    expect(screen.getByText(/Through Dropbox, not connected on this device/u)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('The vault stays here, unsynced');
  });
});

describe('the look of the settings', () => {
  it('given no vault, when shown, then the screen is a column of steps, its facts a list and the line a state line', () => {
    // Act
    render(<SettingsScreen whereKept={serverKept()} notes={createNotesStore({ notes: null, sync: null })} />);

    // Assert
    const screenOf = screen.getByRole('heading', { name: 'Settings', level: 1 }).closest('section');
    expect(screenOf?.className).toBe('screen-steps settings');
    expect(screen.getByText('Kept').closest('dl')?.className).toBe('account-details');
    expect([...screen.getByText(/^Writing settings need a vault/u).classList]).toContain('state-note');
    expect(document.querySelectorAll('.button-primary')).toHaveLength(0);
  });
});
