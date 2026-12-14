import type { VaultStore } from '../storage/vault-store';

/**
 * The files a folder or a drive remote keeps (UC-56, UC-57; System Requirements Document §4.15): the storage the folder
 * remote's logic is written against, so that one logic, layout 1, holds a vault in a folder on the computer and in
 * Mosaic's app folder on Dropbox. A folder passes the VaultStore rooted at it; Dropbox passes DropboxFiles, over its
 * HTTP API. Paths are relative to the remote's root, `/`-separated.
 *
 * `create` is what every write's lock rests on (FR-SY-24): one step that makes a file only where none is, which no other
 * program can come between: an exclusive create on a disk, an upload in Dropbox's `add` mode without renaming.
 */
export type RemoteFiles = Pick<
  VaultStore,
  'read' | 'write' | 'list' | 'stat' | 'delete' | 'create' | 'chunks' | 'folderState'
> & {
  /**
   * The space the account has where the files are, for a drive (UC-55 AF-03): what it uses in all, and what it is
   * allocated. Absent on a folder, which has no quota of Mosaic's.
   */
  space?(): Promise<{ used: number; allocated: number | null }>;
};
