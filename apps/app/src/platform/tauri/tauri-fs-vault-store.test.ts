// @vitest-environment node
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { VaultFileNotFoundError, VaultFolderGoneError } from '@mosaic/core';
import { describeVaultStoreContract } from '@mosaic/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { TauriFsVaultStore } from './tauri-fs-vault-store';
import { nodeFsApi } from './testing/node-fs-api';

const folders: string[] = [];

async function newFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mosaic-tauri-vault-'));
  folders.push(folder);
  return folder;
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

describeVaultStoreContract('TauriFsVaultStore', async () => new TauriFsVaultStore(await newFolder(), nodeFsApi()));

describe('TauriFsVaultStore', () => {
  it('given a write, when it is done, then leaves no temporary file behind', async () => {
    // Arrange
    const root = await newFolder();
    const store = new TauriFsVaultStore(root, nodeFsApi());

    // Act
    await store.write('a/note.md', new TextEncoder().encode('x'));
    await store.write('a/note.md', new TextEncoder().encode('y'));

    // Assert
    expect(await readdir(join(root, 'a'))).toEqual(['note.md']);
  });

  it('given a temporary file left by a crash and a link, when listed, then neither is part of the vault', async () => {
    // Arrange
    const root = await newFolder();
    const store = new TauriFsVaultStore(root, nodeFsApi());
    await store.write('kept.md', new Uint8Array([1]));
    await writeFile(join(root, '.mosaic-tmp-0123'), 'half');
    await symlink('/etc/hostname', join(root, 'link.md'));

    // Act
    const entries = await store.list();

    // Assert
    expect(entries.map((entry) => entry.path)).toEqual(['kept.md']);
  });

  it('given a vault folder that does not exist yet, when written, then it is created', async () => {
    // Arrange
    const root = join(await newFolder(), 'vault');
    const store = new TauriFsVaultStore(root, nodeFsApi());

    // Act
    await store.write('note.md', new Uint8Array([1]));

    // Assert
    expect(await store.stat('note.md')).toMatchObject({ size: 1 });
  });

  it('given a failing write, when written, then fails and leaves no temporary file', async () => {
    // Arrange
    const root = await newFolder();
    const api = nodeFsApi();
    const store = new TauriFsVaultStore(root, {
      ...api,
      // The fs plugin rejects with the system's message, a string.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      rename: () => Promise.reject('failed to rename: disk full'),
    });

    // Act
    const act = store.write('note.md', new Uint8Array([1]));

    // Assert
    await expect(act).rejects.toThrow('disk full');
    expect(await readdir(root)).toEqual([]);
  });

  it('given a file larger than one piece, when read in pieces, then they join into its bytes and the file is closed (UC-17)', async () => {
    // Arrange
    const root = await newFolder();
    const api = nodeFsApi();
    let closed = 0;
    const store = new TauriFsVaultStore(root, {
      ...api,
      openRead: async (path) => {
        const reader = await api.openRead(path);
        return {
          read: reader.read,
          close: async () => {
            closed += 1;
            await reader.close();
          },
        };
      },
    });
    const bytes = new Uint8Array(1024 * 1024 + 3).map((_, i) => i % 7);
    await store.write('big.bin', bytes);

    // Act
    const pieces: Uint8Array[] = [];
    for await (const piece of store.chunks('big.bin')) {
      pieces.push(piece);
    }

    // Assert
    expect(pieces.map((piece) => piece.length)).toEqual([1024 * 1024, 3]);
    expect(Buffer.concat(pieces).equals(Buffer.from(bytes))).toBe(true);
    expect(closed).toBe(1);
  });

  it('given no file, when read in pieces, then fails as not found', async () => {
    // Arrange
    const store = new TauriFsVaultStore(await newFolder(), nodeFsApi());

    // Act
    const act = async () => {
      for await (const piece of store.chunks('none.md')) {
        expect(piece).toBeUndefined();
      }
    };

    // Assert
    await expect(act()).rejects.toBeInstanceOf(VaultFileNotFoundError);
  });

  it('given the vault folder there, gone, or refused, when its state is asked, then it says ready, missing or no permission (UC-17 AF-03)', async () => {
    // Arrange
    const root = await newFolder();
    const api = nodeFsApi();
    const refusing = new TauriFsVaultStore(root, {
      ...api,
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      readDir: () => Promise.reject('forbidden path: /home/ada/Notes, maybe it is not allowed on the scope'),
    });
    const failing = new TauriFsVaultStore(root, {
      ...api,
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      readDir: () => Promise.reject('Input/output error (os error 5)'),
    });

    // Act
    const states = await Promise.all([
      new TauriFsVaultStore(root, api).folderState(),
      new TauriFsVaultStore(join(root, 'gone'), api).folderState(),
      refusing.folderState(),
      failing.folderState(),
    ]);

    // Assert
    expect(states).toEqual(['ready', 'missing', 'no-permission', 'unreadable']);
  });

  it.skipIf(process.getuid?.() === 0)(
    'given a vault folder the system does not let it read, when its state is asked, then it says no permission (UC-17 AF-03)',
    async () => {
      // Arrange
      const root = join(await newFolder(), 'vault');
      await mkdir(root);
      await chmod(root, 0o000);

      // Act
      const state = await new TauriFsVaultStore(root, nodeFsApi()).folderState();
      await chmod(root, 0o700);

      // Assert
      expect(state).toBe('no-permission');
    },
  );

  it('given folders, empty and not, and a temporary one, when listed, then answers each vault folder sorted (UC-17)', async () => {
    // Arrange
    const root = await newFolder();
    const store = new TauriFsVaultStore(root, nodeFsApi());
    await store.write('Trips/Lisbon.md', new Uint8Array([1]));
    await store.makeFolder('Trips/Empty');
    await mkdir(join(root, '.mosaic-tmp-00'));

    // Act
    const listed = await store.folders();
    const none = await new TauriFsVaultStore(join(root, 'gone'), nodeFsApi()).folders();

    // Assert
    expect(listed).toEqual(['Trips', 'Trips/Empty']);
    expect(none).toEqual([]);
  });

  it('given a vault folder that went and a store that does not make it, when written, then fails as gone and makes nothing (UC-17 AF-03)', async () => {
    // Arrange
    const root = join(await newFolder(), 'vault');
    const store = new TauriFsVaultStore(root, nodeFsApi(), { makesRoot: false });

    // Act: both settle before either is looked at, so the second's rejection is never left unhandled meanwhile.
    const [write, folder] = await Promise.allSettled([
      store.write('a/note.md', new Uint8Array([1])),
      store.makeFolder('a'),
    ]);

    // Assert
    expect(write.status === 'rejected' && write.reason).toBeInstanceOf(VaultFolderGoneError);
    expect(folder.status === 'rejected' && folder.reason).toBeInstanceOf(VaultFolderGoneError);
    expect(await store.folderState()).toBe('missing');
  });
});
