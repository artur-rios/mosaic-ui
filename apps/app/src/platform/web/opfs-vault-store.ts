import {
  assertVaultPath,
  isVaultPath,
  VaultFileNotFoundError,
  VaultPathTakenError,
  type VaultEntry,
  type VaultStore,
} from '@mosaic/core';

// The part of the Origin Private File System the vault store uses, as the browser's FileSystemDirectoryHandle and
// FileSystemFileHandle offer it (and the tests' fake does).

export interface OpfsFile {
  readonly size: number;
  readonly lastModified: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface OpfsWritable {
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
}

export interface OpfsFileHandle {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<OpfsFile>;
  createWritable(): Promise<OpfsWritable>;
}

export interface OpfsDirectoryHandle {
  readonly kind: 'directory';
  readonly name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandle>;
  removeEntry(name: string): Promise<void>;
  values(): AsyncIterable<OpfsDirectoryHandle | OpfsFileHandle>;
}

/** The browser's way of saying there is nothing there, or something of the other kind. */
function isMissing(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'NotFoundError' || error.name === 'TypeMismatchError');
}

function isTypeMismatch(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'TypeMismatchError';
}

/**
 * Chromium's swap file for a file being written (`<name>.crswap`), which its folder lists while the writable is open,
 * and which is gone once it is closed: never a file of the vault.
 */
function isSwapFile(name: string): boolean {
  return name.endsWith('.crswap');
}

/**
 * The vault's files in the Origin Private File System, for the web version (FR-SY-18, FR-VK-23). A write goes
 * through a writable stream, which the browser keeps in a swap file until it is closed, so a reader sees the old
 * bytes or the new ones, never a part. A move is a copy and a removal: OPFS has no rename every browser offers.
 */
export class OpfsVaultStore implements VaultStore {
  constructor(private readonly root: OpfsDirectoryHandle) {}

  async read(path: string): Promise<Uint8Array> {
    const handle = await this.fileHandle(path);
    if (handle === null) {
      throw new VaultFileNotFoundError();
    }
    return new Uint8Array(await (await handle.getFile()).arrayBuffer());
  }

  async write(path: string, content: Uint8Array): Promise<void> {
    assertVaultPath(path);
    const segments = path.split('/');
    const name = segments.pop() ?? '';
    let folder = this.root;
    for (const segment of segments) {
      try {
        folder = await folder.getDirectoryHandle(segment, { create: true });
      } catch (error) {
        throw isTypeMismatch(error) ? new VaultPathTakenError({ cause: error }) : error;
      }
    }
    let handle: OpfsFileHandle;
    try {
      handle = await folder.getFileHandle(name, { create: true });
    } catch (error) {
      throw isTypeMismatch(error) ? new VaultPathTakenError({ cause: error }) : error;
    }
    const writable = await handle.createWritable();
    await writable.write(new Uint8Array(content));
    await writable.close();
  }

  async list(folder?: string): Promise<VaultEntry[]> {
    let start = this.root;
    if (folder !== undefined) {
      assertVaultPath(folder);
      const found = await this.folder(folder.split('/'));
      if (found === null) {
        return [];
      }
      start = found;
    }
    const entries: VaultEntry[] = [];
    await this.collect(start, folder ?? '', entries);
    return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  async stat(path: string): Promise<VaultEntry | null> {
    const handle = await this.fileHandle(path);
    return handle === null ? null : this.entry(path, handle);
  }

  async delete(path: string): Promise<boolean> {
    assertVaultPath(path);
    const segments = path.split('/');
    const name = segments.pop() ?? '';
    const folder = await this.folder(segments);
    if (folder === null || (await this.fileIn(folder, name)) === null) {
      return false;
    }
    await folder.removeEntry(name);
    return true;
  }

  async move(from: string, to: string): Promise<void> {
    assertVaultPath(to);
    const content = await this.read(from);
    if (await this.isTaken(to)) {
      throw new VaultPathTakenError();
    }
    await this.write(to, content);
    await this.delete(from);
  }

  async makeFolder(path: string): Promise<void> {
    assertVaultPath(path);
    let folder = this.root;
    for (const segment of path.split('/')) {
      try {
        folder = await folder.getDirectoryHandle(segment, { create: true });
      } catch (error) {
        throw isTypeMismatch(error) ? new VaultPathTakenError({ cause: error }) : error;
      }
    }
  }

  async removeFolder(path: string): Promise<boolean> {
    assertVaultPath(path);
    const segments = path.split('/');
    const name = segments.pop() ?? '';
    const parent = await this.folder(segments);
    let folder: OpfsDirectoryHandle | null = null;
    try {
      folder = parent === null ? null : await parent.getDirectoryHandle(name);
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
    }
    if (parent === null || folder === null || !(await this.holdsOnlyFolders(folder))) {
      return false;
    }
    await this.removeEmpty(parent, folder);
    return true;
  }

  private async holdsOnlyFolders(folder: OpfsDirectoryHandle): Promise<boolean> {
    for await (const child of folder.values()) {
      if (child.kind !== 'directory' || !(await this.holdsOnlyFolders(child))) {
        return false;
      }
    }
    return true;
  }

  /** Removes `folder` from `parent`, the empty folders in it first, each removal refused unless it is empty. */
  private async removeEmpty(parent: OpfsDirectoryHandle, folder: OpfsDirectoryHandle): Promise<void> {
    const children: OpfsDirectoryHandle[] = [];
    for await (const child of folder.values()) {
      if (child.kind === 'directory') {
        children.push(child);
      }
    }
    for (const child of children) {
      await this.removeEmpty(folder, child);
    }
    await parent.removeEntry(folder.name);
  }

  /** Whether anything stands at `path`, or a file stands where one of its folders would go. */
  private async isTaken(path: string): Promise<boolean> {
    const segments = path.split('/');
    let folder = this.root;
    for (const segment of segments.slice(0, -1)) {
      try {
        folder = await folder.getDirectoryHandle(segment);
      } catch (error) {
        if (isTypeMismatch(error)) {
          return true;
        }
        if (isMissing(error)) {
          return false;
        }
        throw error;
      }
    }
    const name = segments[segments.length - 1] ?? '';
    for await (const child of folder.values()) {
      if (child.name === name) {
        return true;
      }
    }
    return false;
  }

  /**
   * Adds the files under `folder` to `entries`. The folder may change while it is listed, as the app writes, moves and
   * syncs files meanwhile: a write's swap file is left out, and a file or folder removed after it was listed is not
   * there any more.
   */
  private async collect(folder: OpfsDirectoryHandle, prefix: string, entries: VaultEntry[]): Promise<void> {
    for await (const child of folder.values()) {
      const path = prefix === '' ? child.name : `${prefix}/${child.name}`;
      try {
        if (child.kind === 'directory') {
          await this.collect(child, path, entries);
        } else if (isVaultPath(path) && !isSwapFile(child.name)) {
          entries.push(await this.entry(path, child));
        }
      } catch (error) {
        if (!isMissing(error)) {
          throw error;
        }
      }
    }
  }

  private async entry(path: string, handle: OpfsFileHandle): Promise<VaultEntry> {
    const file = await handle.getFile();
    return { path, size: file.size, modifiedAt: new Date(file.lastModified) };
  }

  /** The file at a vault path, or null when there is none (or a folder stands there). */
  private async fileHandle(path: string): Promise<OpfsFileHandle | null> {
    assertVaultPath(path);
    const segments = path.split('/');
    const name = segments.pop() ?? '';
    const folder = await this.folder(segments);
    return folder === null ? null : this.fileIn(folder, name);
  }

  private async fileIn(folder: OpfsDirectoryHandle, name: string): Promise<OpfsFileHandle | null> {
    try {
      return await folder.getFileHandle(name);
    } catch (error) {
      if (isMissing(error)) {
        return null;
      }
      throw error;
    }
  }

  /** The folder at `segments` under the root, or null when one of them is missing or a file. */
  private async folder(segments: readonly string[]): Promise<OpfsDirectoryHandle | null> {
    let folder = this.root;
    for (const segment of segments) {
      try {
        folder = await folder.getDirectoryHandle(segment);
      } catch (error) {
        if (isMissing(error)) {
          return null;
        }
        throw error;
      }
    }
    return folder;
  }
}
