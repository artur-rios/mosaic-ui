import { MemoryVaultStore } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { openVaultFile } from './open-vault-file';

describe('openVaultFile (UC-23 AF-03, the installed apps)', () => {
  it('given the desktop apps, when a file is opened, then the shell opens its vault path with the system', async () => {
    // Arrange
    const invoke = vi.fn(() => Promise.resolve(null));
    const vault = new MemoryVaultStore();

    // Act
    await openVaultFile('desktop', invoke, vault, 'attachments/data.zip');

    // Assert
    expect(invoke).toHaveBeenCalledWith('open_vault_file', { path: 'attachments/data.zip' });
  });

  it('given Android, when a file is opened, then its bytes go to the plugin with its name and type, for an app to open', async () => {
    // Arrange
    const invoke = vi.fn(() => Promise.resolve(null));
    const vault = new MemoryVaultStore();
    await vault.write('attachments/paper.pdf', new Uint8Array([0x25, 0x50, 0x44, 0x46]));

    // Act
    await openVaultFile('android', invoke, vault, 'attachments/paper.pdf');

    // Assert
    expect(invoke).toHaveBeenCalledWith('plugin:mosaic-vault|open_file', {
      name: 'paper.pdf',
      mediaType: 'application/pdf',
      content: 'JVBERg==',
    });
  });

  it('given a file no app opens, when opened, then it fails', async () => {
    // Arrange
    const invoke = vi.fn(() => Promise.reject(new Error('no-app')));

    // Act
    const act = openVaultFile('desktop', invoke, new MemoryVaultStore(), 'data.xyz');

    // Assert
    await expect(act).rejects.toThrow('no-app');
  });
});
