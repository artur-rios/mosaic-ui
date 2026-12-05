/** A file of the vault: its path relative to the vault's root, its size in bytes and when it last changed. */
export interface VaultEntry {
  path: string;
  size: number;
  modifiedAt: Date;
}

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
}
