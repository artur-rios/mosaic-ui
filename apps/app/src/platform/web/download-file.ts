import type { VaultStore } from '@mosaic/core';

/** How long the download's address lives: long enough for the browser to start saving it. */
const ADDRESS_LIFETIME_MS = 60_000;

/**
 * Opens a file of the vault the only way a web page can (UC-23 AF-03): the browser downloads it, under its name, from an
 * address of its bytes in this page. It is given as bytes of no particular type, so the browser saves it rather than
 * showing it in the app's own origin.
 */
export async function downloadVaultFile(vault: Pick<VaultStore, 'read'>, path: string): Promise<void> {
  const bytes = await vault.read(path);
  const address = URL.createObjectURL(new Blob([bytes.slice()], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = address;
  link.download = path.slice(path.lastIndexOf('/') + 1);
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
