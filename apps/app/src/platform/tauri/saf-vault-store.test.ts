import { FakeClock, MemoryVaultStore, describeVaultStoreContract } from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { pickSafFolder, SafVaultStore, SafVaultStoreError } from './saf-vault-store';
import { fakeSafPlugin } from './testing/fake-tauri';

const FOLDER = 'content://com.android.externalstorage.documents/tree/primary%3AVault';

describeVaultStoreContract('SafVaultStore', () => Promise.resolve(new SafVaultStore(fakeSafPlugin(FOLDER), FOLDER)), {
  keepsFolders: true,
});

describe('SafVaultStore', () => {
  it('given a folder the app has no permission for, when read, then fails with the plugin message', async () => {
    // Arrange
    const store = new SafVaultStore(fakeSafPlugin(FOLDER), 'content://elsewhere');

    // Act
    const act = store.read('note.md');

    // Assert
    await expect(act).rejects.toThrow(SafVaultStoreError);
    await expect(act).rejects.toThrow('No permission for this folder.');
    await expect(act).rejects.toMatchObject({ code: 'no-permission' });
  });

  it('given a file over one piece, when read in pieces, then the plugin is asked piece by piece and they join into its bytes (UC-17)', async () => {
    // Arrange
    const files = new MemoryVaultStore(new FakeClock(new Date('2027-01-14T09:00:00Z')));
    const bytes = new Uint8Array(1024 * 1024 + 5).map((_, i) => i % 13);
    await files.write('big.bin', bytes);
    const plugin = fakeSafPlugin(FOLDER, FOLDER, files);
    const store = new SafVaultStore(plugin, FOLDER);

    // Act
    const pieces: Uint8Array[] = [];
    for await (const piece of store.chunks('big.bin')) {
      pieces.push(piece);
    }

    // Assert
    expect(pieces.map((piece) => piece.length)).toEqual([1024 * 1024, 5]);
    expect(pieces.flatMap((piece) => [...piece])).toEqual([...bytes]);
    expect(
      plugin.calls.filter((call) => call.command === 'plugin:mosaic-vault|read_chunk').map((call) => call.args.offset),
    ).toEqual([0, 1024 * 1024]);
  });

  it('given a folder whose permission was taken back, gone, or there, when its state is asked, then it says so (UC-17 AF-03)', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const plugin = fakeSafPlugin(FOLDER, FOLDER, files);

    // Act
    const revoked = await new SafVaultStore(plugin, 'content://elsewhere').folderState();
    const ready = await new SafVaultStore(plugin, FOLDER).folderState();
    files.setFolderState('missing');
    const gone = await new SafVaultStore(plugin, FOLDER).folderState();
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- as a plugin may answer
    const failing = await new SafVaultStore(() => Promise.reject('plugin failed'), FOLDER).folderState();

    // Assert
    expect([revoked, ready, gone, failing]).toEqual(['no-permission', 'ready', 'missing', 'unreadable']);
  });

  it('given folders, empty and not, when listed, then the plugin answers them (UC-17)', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    await files.write('Trips/Lisbon.md', new Uint8Array([1]));
    await files.makeFolder('Trips/Empty');

    // Act
    const folders = await new SafVaultStore(fakeSafPlugin(FOLDER, FOLDER, files), FOLDER).folders();

    // Assert
    expect(folders).toEqual(['Trips', 'Trips/Empty']);
  });
});

describe('SafVaultStore failures', () => {
  it('given a plugin that rejects with a bare message, when read, then fails with that message', async () => {
    // Arrange
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- as a plugin may answer
    const store = new SafVaultStore(() => Promise.reject('plugin mosaic-vault not initialized'), FOLDER);

    // Act
    const act = store.stat('note.md');

    // Assert
    await expect(act).rejects.toThrow('plugin mosaic-vault not initialized');
  });
});

describe('pickSafFolder', () => {
  it('given the user picks a folder, when asked, then answers its tree address', async () => {
    // Act
    const folder = await pickSafFolder(fakeSafPlugin(FOLDER));

    // Assert
    expect(folder).toBe(FOLDER);
  });

  it('given the user cancels, when asked, then answers null', async () => {
    // Act
    const folder = await pickSafFolder(fakeSafPlugin(FOLDER, null));

    // Assert
    expect(folder).toBeNull();
  });
});
