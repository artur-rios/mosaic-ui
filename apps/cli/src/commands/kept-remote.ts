import type { FolderPairing, FolderRemote, Keeping, SecureStorage } from '@mosaic/core';

import type { Services } from '../services';
import { openDropbox } from './dropbox';
import { openFolder } from './folder';

// The remotes a vault syncs through as files, with no account (UC-56 a folder on this computer, UC-57 Dropbox): the
// commands that sync, unlock, pair or list the devices reach either the same way.

/** A remote kept as files: a folder's path, or Dropbox. */
export type KeptFiles = { kind: 'folder'; path: string } | { kind: 'dropbox' };

/** The remote this CLI keeps its vault through as files; null when it keeps it on this computer or a server. */
export function keptFiles(keeping: Keeping | null): KeptFiles | null {
  if (keeping?.kind === 'folder') {
    return { kind: 'folder', path: keeping.path };
  }
  return keeping?.kind === 'dropbox' ? { kind: 'dropbox' } : null;
}

/** The remote `kept` names, this CLI its device there, and its pairing. */
export function openKept(
  services: Services,
  storage: SecureStorage,
  kept: KeptFiles,
  options: { joined?: boolean } = {},
): { remote: FolderRemote; pairing: FolderPairing } {
  return kept.kind === 'folder'
    ? openFolder(services, storage, kept.path, options)
    : openDropbox(services, storage, options);
}
