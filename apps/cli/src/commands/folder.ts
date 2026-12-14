import {
  folderSelf,
  FolderPairing,
  FolderRemote,
  inspectRemoteFolder,
  MosaicError,
  overlapsVaultFolder,
  RemoteFolderOverlapsVaultError,
  type Keeping,
  type RemoteFolderContents,
  type SecureStorage,
  type VaultStore,
} from '@mosaic/core';

import type { Services } from '../services';

// The CLI's side of a vault synced through a folder on this computer (UC-56): the folder remote over the folder the
// answer to where the data is kept names, this CLI as its device list names it, and the checks of a folder chosen.

/** What the lock and the sync state name this CLI by, to the desktop app sharing the folder (AF-02). */
export const CLI_PROGRAM = 'the Mosaic CLI';

/** The vault is kept in a folder: what reaches a server does not apply (UC-56); moving it is `mosaic move` (UC-55). */
export class KeptInFolderError extends MosaicError {
  constructor(what: string) {
    super(
      'kept-in-folder',
      `This CLI syncs its vault through a folder on this computer: ${what}. Move it to a server with \`mosaic move --keep server\`.`,
    );
  }
}

/** This CLI as a folder vault's device list names it: the same as on a server. */
export function cliFolderDevice(services: Services) {
  return {
    name: `Mosaic CLI on ${services.devicePlatform}`,
    platform: services.devicePlatform,
    client: 'Cli' as const,
  };
}

export interface OpenedFolder {
  path: string;
  files: VaultStore;
  remote: FolderRemote;
  pairing: FolderPairing;
}

/**
 * The folder remote at `path`, this CLI its device under the identifier it keeps (or `identifier`, during a move into
 * it). `joined` says whether it syncs with it already: then a folder found without its vault is unreachable (AF-03).
 */
export function openFolder(
  services: Services,
  storage: SecureStorage,
  path: string,
  options: { joined?: boolean; identifier?: () => Promise<string | null> } = {},
): OpenedFolder {
  const files = services.folderFiles(path);
  const remote = new FolderRemote(files, {
    program: CLI_PROGRAM,
    expectsVault: options.joined ?? true,
    self: folderSelf(
      () => Promise.resolve(storage),
      () => cliFolderDevice(services),
      options.identifier,
    ),
  });
  return { path, files, remote, pairing: new FolderPairing(files, remote) };
}

/** The folder this CLI keeps its vault through; null when it keeps it elsewhere. */
export function keptFolder(keeping: Keeping | null): string | null {
  return keeping?.kind === 'folder' ? keeping.path : null;
}

/**
 * A folder chosen for the remote (UC-56 step 1): its absolute path, links resolved; never the vault folder, inside it or
 * holding it; readable and writable; and what it holds: nothing yet, or a vault, which is joined.
 */
export async function checkFolder(
  services: Services,
  typed: string,
): Promise<{ path: string; files: VaultStore; contents: RemoteFolderContents }> {
  const path = await services.resolveFolder(typed);
  if (overlapsVaultFolder(path, await services.vaultFolderPath(), services.devicePlatform === 'Windows')) {
    throw new RemoteFolderOverlapsVaultError();
  }
  const files = services.folderFiles(path);
  return { path, files, contents: await inspectRemoteFolder(files) };
}
