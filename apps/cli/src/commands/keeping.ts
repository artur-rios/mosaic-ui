import { MosaicError } from '@mosaic/core';

import type { Services } from '../services';
import { KeptInDropboxError } from './dropbox';
import { KeptInFolderError } from './folder';

// How this CLI keeps the vault (UC-54), as the commands that need a vault or a server check it.

/** There is no vault on this computer, and no answer to where it is kept (UC-54): `mosaic init` comes first. */
export class NoVaultError extends MosaicError {
  constructor() {
    super('no-vault', 'There is no vault on this computer yet: run `mosaic init` to choose where to keep the data.');
  }
}

/** The vault is kept on this computer only: what reaches a server does not apply (UC-54); moving it is `mosaic move` (UC-55). */
export class KeptOnThisComputerError extends MosaicError {
  constructor(what: string) {
    super(
      'kept-on-device',
      `This CLI keeps its vault on this computer only: ${what}. Move it to a server with \`mosaic move --keep server\`.`,
    );
  }
}

/** Refuses what needs a server when the vault is kept on this computer only (UC-54), or synced through a folder (UC-56). */
export function requireServerKeeping(services: Services, what: string): void {
  if (services.keeping?.kind === 'device') {
    throw new KeptOnThisComputerError(what);
  }
  if (services.keeping?.kind === 'folder') {
    throw new KeptInFolderError(what);
  }
  if (services.keeping?.kind === 'dropbox') {
    throw new KeptInDropboxError(what);
  }
}

/** Refuses what syncs when the vault is kept on this computer only (UC-54): a folder (UC-56) and a server sync. */
export function requireSyncing(services: Services, what: string): void {
  if (services.keeping?.kind === 'device') {
    throw new KeptOnThisComputerError(what);
  }
}
