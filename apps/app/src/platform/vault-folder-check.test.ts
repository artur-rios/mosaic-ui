import { MemoryVaultStore } from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { canReadAndWrite } from './vault-folder-check';

describe('canReadAndWrite (UC-54 AF-02)', () => {
  it('given a folder that can be read and written, when checked, then answers true and leaves nothing behind', async () => {
    // Arrange
    const vault = new MemoryVaultStore();

    // Act
    const usable = await canReadAndWrite(vault);

    // Assert
    expect(usable).toBe(true);
    expect(await vault.list()).toEqual([]);
  });

  it('given a folder that cannot be written, when checked, then answers false', async () => {
    // Arrange
    const vault = new MemoryVaultStore();
    vault.write = () => Promise.reject(new Error('read-only file system'));

    // Act
    const usable = await canReadAndWrite(vault);

    // Assert
    expect(usable).toBe(false);
  });

  it('given a folder that cannot be read, when checked, then answers false and removes the probe', async () => {
    // Arrange
    const vault = new MemoryVaultStore();
    vault.read = () => Promise.reject(new Error('permission denied'));

    // Act
    const usable = await canReadAndWrite(vault);

    // Assert
    expect(usable).toBe(false);
    expect(await vault.list()).toEqual([]);
  });

  it('given a folder that answers other bytes than written, when checked, then answers false', async () => {
    // Arrange
    const vault = new MemoryVaultStore();
    vault.read = () => Promise.resolve(new Uint8Array([0]));

    // Act
    const usable = await canReadAndWrite(vault);

    // Assert
    expect(usable).toBe(false);
  });
});
