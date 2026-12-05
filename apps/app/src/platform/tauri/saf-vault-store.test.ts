import { describeVaultStoreContract } from '@mosaic/core/testing';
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
