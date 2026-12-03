// @vitest-environment node
import { mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
});
