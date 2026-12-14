import type { VaultStore } from '@mosaic/core';

import type { RemoteFolderPicker } from '../stores/keeping-store';

/**
 * The folder the vault syncs through on Windows and Linux (UC-56): picked with the system's dialog and admitted by the
 * shell, opened as the folder remote's files, and watched for the other programs' changes.
 */
export interface RemoteFolders extends RemoteFolderPicker {
  /** The folder at `path` as the folder remote's files: never made, so a folder gone is unreachable (AF-03). */
  readonly open: (path: string) => VaultStore;
  /** Calls `onChange` when something changes in the folder, the changes close together once; answers what stops it. */
  readonly watch: (path: string, onChange: () => void) => Promise<() => void>;
}
