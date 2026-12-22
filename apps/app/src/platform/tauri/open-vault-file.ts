import { mediaTypeOf, toBase64, type VaultStore } from '@mosaic/core';

import type { Invoke } from './invoke';

/**
 * Opens a file of the vault with the system (UC-23 AF-03), in the app the system has for it. On Windows and Linux the
 * shell finds the file in the vault folder itself from its vault path, refuses programs and scripts, and hands it to
 * the system (src-tauri/src/open.rs): the page never names a path outside the vault. On Android, where an app can only
 * be handed a file it may read, the bytes go to the vault plugin, which shares a copy with the app the user picks.
 */
export async function openVaultFile(
  kind: 'desktop' | 'android',
  invoke: Invoke,
  vault: Pick<VaultStore, 'read'>,
  path: string,
): Promise<void> {
  if (kind === 'desktop') {
    await invoke('open_vault_file', { path });
    return;
  }
  const content = await vault.read(path);
  await invoke('plugin:mosaic-vault|open_file', {
    name: path.slice(path.lastIndexOf('/') + 1),
    mediaType: mediaTypeOf(path),
    content: toBase64(content),
  });
}
