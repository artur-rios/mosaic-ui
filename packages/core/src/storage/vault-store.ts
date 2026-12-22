/** A file of the vault: its path relative to the vault's root, its size in bytes and when it last changed. */
export interface VaultEntry {
  path: string;
  size: number;
  modifiedAt: Date;
}

/**
 * Whether the vault folder itself can be read (UC-17 AF-03): there and readable, gone (deleted, moved, a drive no longer
 * mounted), there but not readable, or no longer permitted (Android's folder permission revoked).
 */
export type VaultFolderState = 'ready' | 'missing' | 'unreadable' | 'no-permission';

/**
 * The vault's plain files (notes, drawings, attachments), wherever the platform keeps them: a folder on Windows
 * and Linux, the Storage Access Framework on Android, the Origin Private File System on the web, the CLI's data
 * folder. Paths are vault paths (`./vault-path.ts`): every method refuses an unsafe one with UnsafePathError
 * before touching anything.
 *
 * The same interface serves a folder remote's files, rooted at the folder the user picked.
 */
export interface VaultStore {
  /** The file's bytes; VaultFileNotFoundError when there is no file at `path`. */
  read(path: string): Promise<Uint8Array>;
  /**
   * Writes the file whole, creating its folders, so that a reader sees either the old bytes or the new ones,
   * never a part. VaultPathTakenError when a file stands where a folder is needed, or a folder at `path`.
   */
  write(path: string, content: Uint8Array): Promise<void>;
  /** Every file under `folder` (the whole vault when omitted), at any depth, sorted by path. */
  list(folder?: string): Promise<VaultEntry[]>;
  /** The file's entry, or null when there is no file at `path`. */
  stat(path: string): Promise<VaultEntry | null>;
  /** Removes the file; answers whether there was one. A folder is not a file: it answers false and stays. */
  delete(path: string): Promise<boolean>;
  /**
   * Creates the file only when nothing is at `path`, in one step no other program can come between (UC-56: a folder
   * remote's lock); answers false, changing nothing, when a file is already there. A store without it holds no lock.
   */
  create?(path: string, content: Uint8Array): Promise<boolean>;
  /**
   * Moves a file, creating the destination's folders. VaultFileNotFoundError when there is no file at `from`,
   * VaultPathTakenError when `to` is taken; neither changes anything.
   */
  move(from: string, to: string): Promise<void>;
  /**
   * Makes the folder at `path` and the folders that hold it, as an empty folder when it is new (UC-20): a folder stays
   * when its last file is deleted or moved out, as on a disk. VaultPathTakenError when a file stands there.
   */
  makeFolder(path: string): Promise<void>;
  /**
   * Removes the folder at `path` when it holds no file at any depth, the empty folders in it going with it; answers
   * whether it did. A folder holding anything else, a file, or nothing at `path` answers false and stays as it is.
   */
  removeFolder(path: string): Promise<boolean>;
  /**
   * The file's bytes in pieces, read one after the other, so a large file is hashed without being held whole (UC-17);
   * VaultFileNotFoundError when there is no file at `path`. A store without it is read whole.
   */
  chunks?(path: string): AsyncIterable<Uint8Array>;
  /**
   * Whether the vault folder itself is there and readable (UC-17 AF-03), so a folder that went as a whole is never read as
   * every file deleted. A store without it is always ready.
   */
  folderState?(): Promise<VaultFolderState>;
  /**
   * Every folder of the vault, at any depth, empty ones included, sorted by path (UC-17: a folder another app made or
   * removed). A store without it is never asked: folders are then only those its files imply.
   */
  folders?(): Promise<string[]>;
}
