import type { VaultStore } from '@mosaic/core';

/** A probe file's name: hidden, and left out of the Android plugin's listings as its own temporary files are. */
const PROBE_PREFIX = '.mosaic-tmp-check-';

/**
 * Whether the vault folder `vault` reaches can be read and written (UC-54 AF-02): a probe file is written, read back
 * and removed. Answers false on any failure, the probe removed when it can be.
 */
export async function canReadAndWrite(vault: VaultStore): Promise<boolean> {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
  const probe = `${PROBE_PREFIX}${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  try {
    await vault.write(probe, bytes);
    const read = await vault.read(probe);
    return read.length === bytes.length && read.every((byte, index) => byte === bytes[index]);
  } catch {
    return false;
  } finally {
    await vault.delete(probe).catch(() => false);
  }
}
