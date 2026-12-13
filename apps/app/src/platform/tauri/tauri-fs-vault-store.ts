import {
  assertVaultPath,
  isVaultPath,
  parentFolders,
  VaultFileNotFoundError,
  VaultFolderGoneError,
  VaultPathTakenError,
  type VaultEntry,
  type VaultFolderState,
  type VaultStore,
} from '@mosaic/core';

/** What the Tauri fs plugin answers about a path (`FileInfo` of @tauri-apps/plugin-fs). */
export interface FsFileInfo {
  isFile: boolean;
  isDirectory: boolean;
  isSymlink: boolean;
  size: number;
  mtime: Date | null;
}

export interface FsDirEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  isSymlink: boolean;
}

/** A file opened for reading (`FileHandle` of @tauri-apps/plugin-fs). */
export interface FsReader {
  /** Reads into `buffer` from where the last read stopped: how many bytes, or null at the end of the file. */
  read: (buffer: Uint8Array) => Promise<number | null>;
  close: () => Promise<void>;
}

/** The Tauri fs plugin's functions the vault store uses, on absolute paths. */
export interface FsApi {
  /** Opens a file to read it in pieces (UC-17: a file is hashed without being held whole). */
  openRead: (path: string) => Promise<FsReader>;
  readFile: (path: string) => Promise<Uint8Array>;
  /** Creates the file; it must not exist yet. */
  writeFile: (path: string, data: Uint8Array) => Promise<void>;
  mkdir: (path: string, options: { recursive: boolean }) => Promise<void>;
  readDir: (path: string) => Promise<FsDirEntry[]>;
  lstat: (path: string) => Promise<FsFileInfo>;
  remove: (path: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  exists: (path: string) => Promise<boolean>;
}

/** The fs plugin's failure: it rejects with the system's message, which this keeps. */
export class TauriFsError extends Error {
  override readonly name = 'TauriFsError';
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new TauriFsError(String(error));
}

// As in the CLI's vault folder: a write goes to a temporary file beside its target, then takes its place with one
// rename, so another program syncing the same folder never sees half a file.
const TEMPORARY_PREFIX = '.mosaic-tmp-';

/** How many bytes `chunks` reads at a time. */
const CHUNK_BYTES = 1024 * 1024;

/** A refusal by the system or by the fs plugin's scope, as their messages say it. */
const REFUSED = /permission denied|access is denied|os error 13|forbidden path|not allowed/i;

function temporaryName(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
  return `${TEMPORARY_PREFIX}${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The vault folder of the installed apps on Windows and Linux (and Android's app-private folder), through the Tauri
 * fs plugin (Technology Stack Document §4). Only regular files are the vault's: links are not followed, and names
 * the vault cannot hold are left out of listings.
 */
export class TauriFsVaultStore implements VaultStore {
  constructor(
    private readonly root: string,
    private readonly fs: FsApi,
    /**
     * Whether a write makes the folder itself when it is missing (the default: the app's own folders). The vault folder
     * of Windows and Linux, which other apps write, is not made again once it went (UC-17 AF-03): a folder holding only
     * what Mosaic wrote since would read as every other file deleted. A write then fails with VaultFolderGoneError.
     */
    private readonly options: { makesRoot?: boolean } = {},
  ) {}

  async read(path: string): Promise<Uint8Array> {
    const full = this.resolve(path);
    if ((await this.fileInfo(full)) === null) {
      throw new VaultFileNotFoundError();
    }
    try {
      return await this.fs.readFile(full);
    } catch (error) {
      throw asError(error);
    }
  }

  async write(path: string, content: Uint8Array): Promise<void> {
    const full = this.resolve(path);
    const folder = await this.makeFolders(path);
    if ((await this.info(full))?.isDirectory === true) {
      throw new VaultPathTakenError();
    }
    const temporary = `${folder}/${temporaryName()}`;
    try {
      await this.fs.writeFile(temporary, content);
      await this.fs.rename(temporary, full);
    } catch (error) {
      if (await this.fs.exists(temporary)) {
        await this.fs.remove(temporary);
      }
      throw asError(error);
    }
  }

  /**
   * Created in place, exclusively (the plugin's `createNew`): a second program creating it at the same moment fails. A
   * reader may see it empty for a moment, which the folder remote's lock reads as held.
   */
  async create(path: string, content: Uint8Array): Promise<boolean> {
    const full = this.resolve(path);
    await this.makeFolders(path);
    const before = await this.info(full);
    if (before?.isDirectory === true) {
      throw new VaultPathTakenError();
    }
    if (before !== null) {
      return false;
    }
    try {
      await this.fs.writeFile(full, content);
      return true;
    } catch (error) {
      if (await this.fs.exists(full)) {
        return false;
      }
      throw asError(error);
    }
  }

  async list(folder?: string): Promise<VaultEntry[]> {
    let base = this.root;
    if (folder !== undefined) {
      base = this.resolve(folder);
    }
    if ((await this.info(base))?.isDirectory !== true) {
      return [];
    }
    const entries: VaultEntry[] = [];
    await this.collect(base, folder ?? '', entries);
    return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  async stat(path: string): Promise<VaultEntry | null> {
    const info = await this.fileInfo(this.resolve(path));
    return info === null ? null : entry(path, info);
  }

  async delete(path: string): Promise<boolean> {
    const full = this.resolve(path);
    if ((await this.fileInfo(full)) === null) {
      return false;
    }
    await this.fs.remove(full).catch((error: unknown) => {
      throw asError(error);
    });
    return true;
  }

  async move(from: string, to: string): Promise<void> {
    const source = this.resolve(from);
    const destination = this.resolve(to);
    if ((await this.fileInfo(source)) === null) {
      throw new VaultFileNotFoundError();
    }
    await this.makeFolders(to);
    if ((await this.info(destination)) !== null) {
      throw new VaultPathTakenError();
    }
    await this.fs.rename(source, destination).catch((error: unknown) => {
      throw asError(error);
    });
  }

  async makeFolder(path: string): Promise<void> {
    const full = this.resolve(path);
    await this.makeFolders(path);
    await this.requireRoot();
    const info = await this.info(full);
    if (info !== null && !info.isDirectory) {
      throw new VaultPathTakenError();
    }
    await this.fs.mkdir(full, { recursive: true }).catch((error: unknown) => {
      throw asError(error);
    });
  }

  async removeFolder(path: string): Promise<boolean> {
    const full = this.resolve(path);
    if ((await this.info(full))?.isDirectory !== true) {
      return false;
    }
    const folders = await this.emptyFolders(full);
    if (folders === null) {
      return false;
    }
    // The deepest first, each only while empty: the plugin refuses a folder a file was written to meanwhile.
    for (const folder of folders.reverse()) {
      try {
        await this.fs.remove(folder);
      } catch {
        return false;
      }
    }
    return true;
  }

  /** `folder` and every folder in it, parents first, when nothing else is in them; null when something is. */
  private async emptyFolders(folder: string): Promise<string[] | null> {
    const folders = [folder];
    for (const child of await this.fs.readDir(folder)) {
      if (!child.isDirectory || child.isSymlink) {
        return null;
      }
      const inner = await this.emptyFolders(`${folder}/${child.name}`);
      if (inner === null) {
        return null;
      }
      folders.push(...inner);
    }
    return folders;
  }

  async *chunks(path: string): AsyncIterable<Uint8Array> {
    const full = this.resolve(path);
    if ((await this.fileInfo(full)) === null) {
      throw new VaultFileNotFoundError();
    }
    const reader = await this.fs.openRead(full).catch((error: unknown) => {
      throw asError(error);
    });
    try {
      const buffer = new Uint8Array(CHUNK_BYTES);
      for (;;) {
        const read = await reader.read(buffer).catch((error: unknown) => {
          throw asError(error);
        });
        if (read === null || read === 0) {
          return;
        }
        yield buffer.slice(0, read);
      }
    } finally {
      await reader.close().catch(() => undefined);
    }
  }

  /**
   * Whether the vault folder is there to be read (UC-17 AF-03): a folder gone, or one the system or the app's scope does
   * not let it read, is never taken as every file deleted.
   */
  async folderState(): Promise<VaultFolderState> {
    try {
      if ((await this.info(this.root))?.isDirectory !== true) {
        return 'missing';
      }
      await this.fs.readDir(this.root);
      return 'ready';
    } catch (error) {
      return REFUSED.test(asError(error).message) ? 'no-permission' : 'unreadable';
    }
  }

  /** Every folder of the vault, empty ones included, sorted; none when the vault folder is gone. */
  async folders(): Promise<string[]> {
    if ((await this.info(this.root))?.isDirectory !== true) {
      return [];
    }
    const found: string[] = [];
    await this.collectFolders(this.root, '', found);
    return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  private async collectFolders(folder: string, prefix: string, found: string[]): Promise<void> {
    for (const child of await this.fs.readDir(folder)) {
      if (!child.isDirectory || child.isSymlink || child.name.startsWith(TEMPORARY_PREFIX)) {
        continue;
      }
      const path = prefix === '' ? child.name : `${prefix}/${child.name}`;
      if (!isVaultPath(path)) {
        continue;
      }
      found.push(path);
      await this.collectFolders(`${folder}/${child.name}`, path, found);
    }
  }

  private resolve(path: string): string {
    assertVaultPath(path);
    return `${this.root}/${path}`;
  }

  /** Creates the folders that hold `path`, failing as taken when a file stands where one of them goes. */
  private async makeFolders(path: string): Promise<string> {
    await this.requireRoot();
    for (const folder of parentFolders(path)) {
      const info = await this.info(`${this.root}/${folder}`);
      if (info !== null && !info.isDirectory) {
        throw new VaultPathTakenError();
      }
    }
    const folder = [this.root, ...parentFolders(path).slice(-1)].join('/');
    await this.fs.mkdir(folder, { recursive: true }).catch((error: unknown) => {
      throw asError(error);
    });
    return folder;
  }

  private async requireRoot(): Promise<void> {
    if (this.options.makesRoot === false && (await this.info(this.root))?.isDirectory !== true) {
      throw new VaultFolderGoneError();
    }
  }

  private async collect(folder: string, prefix: string, entries: VaultEntry[]): Promise<void> {
    for (const child of await this.fs.readDir(folder)) {
      const path = prefix === '' ? child.name : `${prefix}/${child.name}`;
      if (child.isSymlink || child.name.startsWith(TEMPORARY_PREFIX)) {
        continue;
      }
      if (child.isDirectory) {
        await this.collect(`${folder}/${child.name}`, path, entries);
      } else if (child.isFile && isVaultPath(path)) {
        const info = await this.fs.lstat(`${folder}/${child.name}`);
        entries.push(entry(path, info));
      }
    }
  }

  /** What is at `full` (a link itself, not where it leads), or null when nothing is. */
  private async info(full: string): Promise<FsFileInfo | null> {
    if (!(await this.fs.exists(full))) {
      return null;
    }
    return this.fs.lstat(full);
  }

  private async fileInfo(full: string): Promise<FsFileInfo | null> {
    const info = await this.info(full);
    return info?.isFile === true ? info : null;
  }
}

function entry(path: string, info: FsFileInfo): VaultEntry {
  return { path, size: info.size, modifiedAt: info.mtime ?? new Date(0) };
}
