import { VaultPathTakenError } from '@mosaic/core';
import { describeVaultStoreContract } from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { OpfsVaultStore } from './opfs-vault-store';
import { FakeDirectoryHandle, FakeFileHandle } from './testing/fake-opfs';

describeVaultStoreContract('OpfsVaultStore', () => Promise.resolve(new OpfsVaultStore(new FakeDirectoryHandle())));

describe('OpfsVaultStore', () => {
  it('given a write whose writable fails, when written, then the old bytes stay', async () => {
    // Arrange
    const root = new FakeDirectoryHandle();
    const store = new OpfsVaultStore(root);
    await store.write('note.md', new TextEncoder().encode('old'));
    const file = root.children.get('note.md') as FakeFileHandle;
    file.createWritable = () =>
      Promise.resolve({
        write: () => Promise.reject(new DOMException('The disk is full.', 'QuotaExceededError')),
        close: () => Promise.resolve(),
      });

    // Act
    const act = store.write('note.md', new TextEncoder().encode('new'));

    // Assert
    await expect(act).rejects.toThrow('The disk is full.');
    expect(new TextDecoder().decode(await store.read('note.md'))).toBe('old');
  });

  it('given a file another program named in a way the vault cannot hold, when listed, then leaves it out', async () => {
    // Arrange
    const root = new FakeDirectoryHandle();
    const store = new OpfsVaultStore(root);
    await store.write('kept.md', new Uint8Array([1]));
    root.children.set('what?.md', new FakeFileHandle('what?.md'));

    // Act
    const entries = await store.list();

    // Assert
    expect(entries.map((entry) => entry.path)).toEqual(['kept.md']);
  });

  it("given a file being written, when listed, then the browser's swap file for it is left out", async () => {
    // Arrange
    const root = new FakeDirectoryHandle();
    const store = new OpfsVaultStore(root);
    await store.write('note.md', new TextEncoder().encode('old'));
    const writing = await (root.children.get('note.md') as FakeFileHandle).createWritable();
    await writing.write(new TextEncoder().encode('new'));

    // Act
    const entries = await store.list();

    // Assert
    expect(entries.map((entry) => entry.path)).toEqual(['note.md']);
    await writing.close();
  });

  it('given a file removed after its folder listed it, when listed, then the files still there are listed', async () => {
    // Arrange
    const root = new FakeDirectoryHandle();
    const store = new OpfsVaultStore(root);
    await store.write('gone.md', new Uint8Array([1]));
    await store.write('kept.md', new Uint8Array([2]));
    const gone = root.children.get('gone.md') as FakeFileHandle;
    gone.getFile = () => Promise.reject(new DOMException('gone.md was not found.', 'NotFoundError'));

    // Act
    const entries = await store.list();

    // Assert
    expect(entries.map((entry) => entry.path)).toEqual(['kept.md']);
  });

  it('given a folder removed after its parent listed it, when listed, then the files still there are listed', async () => {
    // Arrange
    const root = new FakeDirectoryHandle();
    const store = new OpfsVaultStore(root);
    await store.write('gone/inside.md', new Uint8Array([1]));
    await store.write('kept.md', new Uint8Array([2]));
    const gone = root.children.get('gone') as FakeDirectoryHandle;
    gone.values = async function* () {
      yield* [];
      await Promise.reject(new DOMException('gone was not found.', 'NotFoundError'));
    };

    // Act
    const entries = await store.list();

    // Assert
    expect(entries.map((entry) => entry.path)).toEqual(['kept.md']);
  });

  it('given an error listing a folder that is not about the path, when listed, then passes it on', async () => {
    // Arrange
    const root = new FakeDirectoryHandle();
    const store = new OpfsVaultStore(root);
    await store.write('note.md', new Uint8Array([1]));
    const note = root.children.get('note.md') as FakeFileHandle;
    note.getFile = () => Promise.reject(new DOMException('No permission.', 'NotAllowedError'));

    // Act
    const act = store.list();

    // Assert
    await expect(act).rejects.toThrow('No permission.');
  });

  it('given a folder at the destination, when a file is moved there, then fails as taken', async () => {
    // Arrange
    const store = new OpfsVaultStore(new FakeDirectoryHandle());
    await store.write('one.md', new Uint8Array([1]));
    await store.write('folder/inside.md', new Uint8Array([2]));

    // Act
    const act = store.move('one.md', 'folder');

    // Assert
    await expect(act).rejects.toThrow(VaultPathTakenError);
  });

  it('given an error that is not about the path, when read, then passes it on', async () => {
    // Arrange
    const root = new FakeDirectoryHandle();
    root.getFileHandle = () => Promise.reject(new DOMException('No permission.', 'NotAllowedError'));
    const store = new OpfsVaultStore(root);

    // Act
    const act = store.read('note.md');

    // Assert
    await expect(act).rejects.toThrow('No permission.');
  });
});
