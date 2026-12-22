import type { Keeping } from '../keeping/keeping';
import type { VaultMoveKind } from './remote';

/**
 * Where a vault lives when it syncs (UC-54, UC-55): a Mosaic server at its address, a folder on this computer at its path
 * (UC-56), or Mosaic's app folder in Dropbox (UC-57), which has no address: each device reaches it through the Dropbox
 * account it connects. A move goes from one to another, or to this device alone.
 */
export type RemoteHome =
  { kind: 'server'; address: string } | { kind: 'folder'; address: string } | { kind: 'dropbox'; address: null };

/** The kind a move record names a home by (UC-55 step 4). */
export function moveKindOf(home: RemoteHome): Exclude<VaultMoveKind, 'Device' | 'OneDrive'> {
  switch (home.kind) {
    case 'server':
      return 'Server';
    case 'folder':
      return 'Folder';
    case 'dropbox':
      return 'Dropbox';
  }
}

/** How a device keeps a vault whose home is `home` (UC-54's answer). */
export function keepingOfHome(home: RemoteHome): Keeping {
  switch (home.kind) {
    case 'server':
      return { kind: 'server', url: home.address };
    case 'folder':
      return { kind: 'folder', path: home.address };
    case 'dropbox':
      return { kind: 'dropbox' };
  }
}

/** The home of a vault kept as `keeping`; null when it is kept on this device alone. */
export function homeOfKeeping(keeping: Keeping): RemoteHome | null {
  switch (keeping.kind) {
    case 'server':
      return { kind: 'server', address: keeping.url };
    case 'folder':
      return { kind: 'folder', address: keeping.path };
    case 'dropbox':
      return { kind: 'dropbox', address: null };
    case 'device':
      return null;
  }
}
