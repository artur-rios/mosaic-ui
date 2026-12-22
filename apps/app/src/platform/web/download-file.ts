import type { VaultStore } from '@mosaic/core';

import type { FileToSave } from '../services';

/** How long the download's address lives: long enough for the browser to start saving it. */
const ADDRESS_LIFETIME_MS = 60_000;

/**
 * Has the browser download `bytes` under `name`, from an address of them in this page. They are given as bytes of no
 * particular type, so the browser saves them rather than showing them in the app's own origin.
 */
function download(name: string, bytes: Uint8Array): void {
  const address = URL.createObjectURL(new Blob([bytes.slice()], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = address;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => {
      URL.revokeObjectURL(address);
    }, ADDRESS_LIFETIME_MS);
  }
}

/**
 * Opens a file of the vault the only way a web page can (UC-23 AF-03): the browser downloads it, under its name.
 */
export async function downloadVaultFile(vault: Pick<VaultStore, 'read'>, path: string): Promise<void> {
  const bytes = await vault.read(path);
  download(path.slice(path.lastIndexOf('/') + 1), bytes);
}

/**
 * Saves a file the app made, an exported image (UC-27 step 2): in the browser, it downloads, where the browser's own
 * settings say. A page never learns whether the User kept it, so it answers that it was saved.
 */
export function downloadFile(file: FileToSave): Promise<boolean> {
  download(file.name, file.bytes);
  return Promise.resolve(true);
}
