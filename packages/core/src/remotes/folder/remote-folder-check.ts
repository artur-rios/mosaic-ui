import { toHex } from '../../encoding';
import { MosaicError } from '../../errors';
import type { VaultStore } from '../../storage/vault-store';
import { FolderUnreachableError } from '../errors';

// Choosing the folder a vault syncs through (UC-56 step 1): never the vault folder, inside it or holding it, since the
// vault folder holds the User's files in the clear and the remote folder only what is encrypted; a folder this program
// can read and write; and either empty, for a new remote, or holding a Mosaic folder remote, which is joined. A folder
// holding anything else is refused: a remote is never mixed with other files, or with another vault's leftovers.

export class RemoteFolderOverlapsVaultError extends MosaicError {
  constructor() {
    super(
      'remote-folder-overlaps-vault',
      'Choose a folder outside the vault folder for the remote: not the vault folder, nor a folder inside it or holding it.',
    );
  }
}

export class RemoteFolderNotEmptyError extends MosaicError {
  constructor() {
    super(
      'remote-folder-not-empty',
      'This folder holds other files. Choose an empty folder, or the folder where Mosaic already keeps the vault.',
    );
  }
}

/** Files an operating system or a file manager leaves in any folder, which do not make it not empty. */
const SYSTEM_FILES = new Set(['.DS_Store', 'desktop.ini', 'Thumbs.db', '.directory']);

function normalized(path: string, windows: boolean): string {
  let text = windows ? path.replaceAll('\\', '/').toLowerCase() : path;
  while (text.length > 1 && text.endsWith('/') && !/^[a-z]:\/$/u.test(text)) {
    text = text.slice(0, -1);
  }
  return text;
}

/**
 * Whether the remote folder `remote` is the vault folder `vault`, inside it or holding it, both absolute paths with their
 * links resolved: compared by their segments, and without case on Windows.
 */
export function overlapsVaultFolder(remote: string, vault: string, windows: boolean): boolean {
  const a = normalized(remote, windows);
  const b = normalized(vault, windows);
  const within = (inner: string, outer: string) => inner.startsWith(outer.endsWith('/') ? outer : `${outer}/`);
  return a === b || within(a, b) || within(b, a);
}

/** What a remote folder holds: nothing yet, a new remote; or a vault, which is joined. */
export type RemoteFolderContents = 'empty' | 'vault';

/**
 * Checks the folder `files` is rooted at (UC-56 step 1): that this program can write a file there, read it back and
 * remove it (FolderUnreachableError otherwise), and what it holds. RemoteFolderNotEmptyError for a folder holding other
 * files, or a remote whose vault was never finished.
 */
export async function inspectRemoteFolder(files: VaultStore): Promise<RemoteFolderContents> {
  const state = (await files.folderState?.()) ?? 'ready';
  if (state !== 'ready') {
    throw new FolderUnreachableError(state);
  }
  const probe = `.mosaic-probe-${toHex(globalThis.crypto.getRandomValues(new Uint8Array(8)))}`;
  const written = new TextEncoder().encode('mosaic');
  try {
    await files.write(probe, written);
    const read = await files.read(probe);
    if (new TextDecoder().decode(read) !== 'mosaic') {
      throw new FolderUnreachableError('unreadable');
    }
  } catch (error) {
    throw error instanceof FolderUnreachableError
      ? error
      : new FolderUnreachableError('no-permission', { cause: error });
  } finally {
    await files.delete(probe).catch(() => false);
  }
  if ((await files.stat('vault/envelopes')) !== null) {
    return 'vault';
  }
  const others = (await files.list()).filter((entry) => !SYSTEM_FILES.has(entry.path.split('/').pop() ?? ''));
  if (others.length > 0) {
    throw new RemoteFolderNotEmptyError();
  }
  return 'empty';
}
