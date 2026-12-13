import { describe, expect, it } from 'vitest';

import { MemoryVaultStore } from '../../testing/memory-vault-store';
import { sampleVault } from '../../testing/sample-vault';
import { FolderUnreachableError } from '../errors';
import { FolderRemote } from './folder-remote';
import { RemoteFolderNotEmptyError, inspectRemoteFolder, overlapsVaultFolder } from './remote-folder-check';

describe('overlapsVaultFolder (UC-56 step 1)', () => {
  it.each([
    ['/home/ada/Vault', '/home/ada/Vault', false, true],
    ['/home/ada/Vault/', '/home/ada/Vault', false, true],
    ['/home/ada/Vault/remote', '/home/ada/Vault', false, true],
    ['/home/ada', '/home/ada/Vault', false, true],
    ['/home/ada/Vault-sync', '/home/ada/Vault', false, false],
    ['/home/ada/Sync', '/home/ada/Vault', false, false],
    ['/home/ada/vault', '/home/ada/Vault', false, false],
    ['C:\\Users\\Ada\\Vault\\Remote', 'c:\\users\\ada\\vault', true, true],
    ['D:\\Mosaic', 'C:\\Users\\Ada\\Vault', true, false],
    ['C:\\', 'C:\\Users\\Ada\\Vault', true, true],
  ])('given %s and the vault folder %s, when compared, then overlapping is %s', (remote, vault, windows, overlaps) => {
    // Act
    const result = overlapsVaultFolder(remote, vault, windows);

    // Assert
    expect(result).toBe(overlaps);
  });
});

describe('inspectRemoteFolder (UC-56 step 1)', () => {
  it('given an empty folder, when inspected, then it is a new remote and the probe left nothing', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    await files.write('.DS_Store', new Uint8Array([1]));

    // Act
    const contents = await inspectRemoteFolder(files);

    // Assert
    expect(contents).toBe('empty');
    expect((await files.list()).map((entry) => entry.path)).toEqual(['.DS_Store']);
  });

  it('given a folder holding a vault, when inspected, then it is joined', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    await new FolderRemote(files).createVault(sampleVault());

    // Act
    const contents = await inspectRemoteFolder(files);

    // Assert
    expect(contents).toBe('vault');
  });

  it.each([['notes/Groceries.md'], ['keys/5d2a9e1c-7b44-4c1a-8f3e-2a6b9c0d1e2f']])(
    'given a folder holding %s and no vault, when inspected, then it is refused',
    async (path) => {
      // Arrange
      const files = new MemoryVaultStore();
      await files.write(path, new Uint8Array([1]));

      // Act
      const act = inspectRemoteFolder(files);

      // Assert
      await expect(act).rejects.toThrow(RemoteFolderNotEmptyError);
    },
  );

  it('given a folder this program cannot write, when inspected, then it is refused as not permitted', async () => {
    // Arrange
    const files = new (class extends MemoryVaultStore {
      override write(): Promise<void> {
        return Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
      }
    })();

    // Act
    const act = inspectRemoteFolder(files);

    // Assert
    await expect(act).rejects.toMatchObject({ reason: 'no-permission' });
    await expect(act).rejects.toThrow(FolderUnreachableError);
  });

  it('given a folder that is gone, when inspected, then it is unreachable as missing', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    files.setFolderState('missing');

    // Act
    const act = inspectRemoteFolder(files);

    // Assert
    await expect(act).rejects.toMatchObject({ reason: 'missing' });
  });
});
