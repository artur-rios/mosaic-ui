import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { VaultFileNotFoundError } from '../storage/errors';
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
});
