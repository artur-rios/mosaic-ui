import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { VaultFileNotFoundError, VaultFolderGoneError } from '../storage/errors';
import { describeVaultStoreContract } from '../testing/vault-store-contract';
import { NodeVaultStore } from './node-vault-store';

const folders: string[] = [];

async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mosaic-vault-'));
  folders.push(folder);
  return folder;
}

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

describeVaultStoreContract('NodeVaultStore', async () => new NodeVaultStore(await temporaryFolder()));

describe('NodeVaultStore', () => {
  it('given a write, when it completes, then leaves only the file in its folder', async () => {
    // Arrange
    const root = await temporaryFolder();
    const store = new NodeVaultStore(root);

    // Act
    await store.write('notes/note.md', new TextEncoder().encode('text'));
    await store.write('notes/note.md', new TextEncoder().encode('more text'));

    // Assert
    expect(await readdir(join(root, 'notes'))).toEqual(['note.md']);
  });

  it('given a write that fails, when it stops, then leaves no temporary file behind', async () => {
    // Arrange
    const root = await temporaryFolder();
    const store = new NodeVaultStore(root);
    await mkdir(join(root, 'notes', 'note.md'), { recursive: true });
    await writeFile(join(root, 'notes', 'note.md', 'inside.md'), 'x');

    // Act
    const act = store.write('notes/note.md', new TextEncoder().encode('text'));

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'vault-path-taken' });
    expect(await readdir(join(root, 'notes'))).toEqual(['note.md']);
  });

  it('given a left-over temporary file, when listed, then it is not part of the vault', async () => {
    // Arrange
    const root = await temporaryFolder();
    const store = new NodeVaultStore(root);
    await writeFile(join(root, '.mosaic-tmp-0123456789abcdef'), 'partial');
    await store.write('note.md', new Uint8Array([1]));

    // Act
    const entries = await store.list();

    // Assert
    expect(entries.map((entry) => entry.path)).toEqual(['note.md']);
  });

  it('given a file another program named unsafely, when listed, then it is left out', async () => {
    // Arrange
    const root = await temporaryFolder();
    const store = new NodeVaultStore(root);
    await writeFile(join(root, 'what?.md'), 'x');
    await writeFile(join(root, 'fine.md'), 'y');

    // Act
    const entries = await store.list();

    // Assert
    expect(entries.map((entry) => entry.path)).toEqual(['fine.md']);
  });

  it('given a symbolic link to a file outside the vault, when read or listed, then it is not part of the vault', async () => {
    // Arrange
    const root = await temporaryFolder();
    const outside = await temporaryFolder();
    await writeFile(join(outside, 'secret.txt'), 'outside the vault');
    await symlink(join(outside, 'secret.txt'), join(root, 'link.md'));
    const store = new NodeVaultStore(root);

    // Act
    const read = await store.read('link.md').catch((error: unknown) => error);
    const entries = await store.list();
    const entry = await store.stat('link.md');
    const deleted = await store.delete('link.md');

    // Assert
    expect(read).toBeInstanceOf(VaultFileNotFoundError);
    expect(entries).toEqual([]);
    expect(entry).toBeNull();
    expect(deleted).toBe(false);
  });

  it('given a root that does not exist yet, when a file is written, then creates it', async () => {
    // Arrange
    const root = join(await temporaryFolder(), 'vault');
    const store = new NodeVaultStore(root);

    // Act
    await store.write('note.md', new Uint8Array([1]));

    // Assert
    expect(await readdir(root)).toEqual(['note.md']);
  });

  it('given a file larger than one piece, when read in pieces, then they join into its bytes (UC-17)', async () => {
    // Arrange
    const store = new NodeVaultStore(await temporaryFolder());
    const bytes = new Uint8Array(2.5 * 1024 * 1024).map((_, i) => i % 251);
    await store.write('big.bin', bytes);

    // Act
    const pieces: Uint8Array[] = [];
    for await (const piece of store.chunks('big.bin')) {
      pieces.push(piece);
    }

    // Assert
    expect(pieces.map((piece) => piece.length)).toEqual([1024 * 1024, 1024 * 1024, 0.5 * 1024 * 1024]);
    expect(Buffer.concat(pieces).equals(Buffer.from(bytes))).toBe(true);
  });

  it('given no file, when read in pieces, then fails as not found', async () => {
    // Arrange
    const store = new NodeVaultStore(await temporaryFolder());

    // Act
    const act = async () => {
      for await (const piece of store.chunks('none.md')) {
        expect(piece).toBeUndefined();
      }
    };

    // Assert
    await expect(act()).rejects.toBeInstanceOf(VaultFileNotFoundError);
  });

  it('given its folder there, gone, or a file in its place, when its state is asked, then it says ready or missing (UC-17 AF-03)', async () => {
    // Arrange
    const root = await temporaryFolder();
    await writeFile(join(root, 'file'), 'x');

    // Act
    const states = await Promise.all([
      new NodeVaultStore(root).folderState(),
      new NodeVaultStore(join(root, 'gone')).folderState(),
      new NodeVaultStore(join(root, 'file')).folderState(),
    ]);

    // Assert
    expect(states).toEqual(['ready', 'missing', 'missing']);
  });

  it.skipIf(process.getuid?.() === 0)(
    'given a folder it may not read, when its state is asked, then it says so (UC-17 AF-03)',
    async () => {
      // Arrange
      const root = await temporaryFolder();
      const locked = join(root, 'locked');
      await mkdir(locked);
      await chmod(locked, 0o000);

      // Act
      const state = await new NodeVaultStore(locked).folderState();
      await chmod(locked, 0o700);

      // Assert
      expect(state).toBe('no-permission');
    },
  );

  it('given folders, empty and not, and hidden ones, when listed, then answers every folder sorted, temporary ones left out (UC-17)', async () => {
    // Arrange
    const root = await temporaryFolder();
    const store = new NodeVaultStore(root);
    await store.write('Trips/Lisbon.md', new Uint8Array([1]));
    await store.makeFolder('Trips/Empty');
    await mkdir(join(root, '.mosaic-tmp-00'));

    // Act
    const listed = await store.folders();
    const none = await new NodeVaultStore(join(root, 'gone')).folders();

    // Assert
    expect(listed).toEqual(['Trips', 'Trips/Empty']);
    expect(none).toEqual([]);
  });

  it('given a vault folder that went and a store that does not make it, when written, then fails as gone and makes nothing (UC-17 AF-03)', async () => {
    // Arrange
    const root = join(await temporaryFolder(), 'vault');
    const store = new NodeVaultStore(root, { makesRoot: false });

    // Act
    const write = store.write('a/note.md', new Uint8Array([1]));
    const folder = store.makeFolder('a');

    // Assert
    await expect(write).rejects.toBeInstanceOf(VaultFolderGoneError);
    await expect(folder).rejects.toBeInstanceOf(VaultFolderGoneError);
    expect(await new NodeVaultStore(root).folderState()).toBe('missing');
  });

  it('given its vault folder there and a store that does not make it, when written in a new folder, then the folder is made', async () => {
    // Arrange
    const root = await temporaryFolder();
    const store = new NodeVaultStore(root, { makesRoot: false });

    // Act
    await store.write('a/b/note.md', new Uint8Array([1]));

    // Assert
    expect(await store.stat('a/b/note.md')).toMatchObject({ size: 1 });
  });
});
