import { randomBytes } from 'node:crypto';
import { link, lstat, mkdir, open, readdir, readFile, rename, rm, rmdir, unlink } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

import { VaultFileNotFoundError, VaultFolderGoneError, VaultPathTakenError } from '../storage/errors';
import { assertVaultPath, isVaultPath } from '../storage/vault-path';
import type { VaultEntry, VaultFolderState, VaultStore } from '../storage/vault-store';

// A write goes to a temporary file beside its target, then takes its place with one rename, so a reader (another
// program syncing the same folder, Obsidian) never sees half a file. A temporary file left by a crash is not
// part of the vault.
const TEMPORARY_PREFIX = '.mosaic-tmp-';

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

const MISSING = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);
const REFUSED = new Set(['EACCES', 'EPERM']);

/** How many bytes `chunks` reads at a time. */
const CHUNK_BYTES = 1024 * 1024;

/**
 * The vault's files in a folder on disk, for the CLI (its data folder) and the folder remote. Only regular files
 * are the vault's: a symbolic link is not followed, so the vault never reaches outside its folder through one,
 * and a file another program named in a way the vault cannot hold (`what?.md`) is left out of listings.
 */
export interface NodeVaultStoreOptions {
  /**
   * Whether a write makes the folder itself when it is missing (the default). A vault folder other apps write is not
   * made again once it went (UC-17 AF-03): a write then fails with VaultFolderGoneError.
   */
  makesRoot?: boolean;
}

export class NodeVaultStore implements VaultStore {
  constructor(
    private readonly root: string,
    private readonly options: NodeVaultStoreOptions = {},
  ) {}

  async read(path: string): Promise<Uint8Array> {
    const full = this.resolve(path);
    if ((await this.fileStats(full)) === null) {
      throw new VaultFileNotFoundError();
    }
    try {
      return new Uint8Array(await readFile(full));
    } catch (error) {
      if (MISSING.has(errorCode(error) ?? '')) {
        throw new VaultFileNotFoundError({ cause: error });
      }
      throw error;
    }
  }

  async write(path: string, content: Uint8Array): Promise<void> {
    const full = this.resolve(path);
    const folder = join(full, '..');
    await this.makeFolders(folder);
    if (await this.isFolder(full)) {
      throw new VaultPathTakenError();
    }
    const temporary = join(folder, `${TEMPORARY_PREFIX}${randomBytes(8).toString('hex')}`);
    try {
      const handle = await open(temporary, 'wx');
      try {
        await handle.writeFile(content);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, full);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  async create(path: string, content: Uint8Array): Promise<boolean> {
    const full = this.resolve(path);
    await this.makeFolders(join(full, '..'));
    if (await this.isFolder(full)) {
      throw new VaultPathTakenError();
    }
    // Written beside it first, then linked in place: a link fails when a file is there, so the file appears whole or not
    // at all, and no other program creating it at the same moment can both succeed.
    const temporary = join(full, '..', `${TEMPORARY_PREFIX}${randomBytes(8).toString('hex')}`);
    try {
      const handle = await open(temporary, 'wx');
      try {
        await handle.writeFile(content);
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await link(temporary, full);
        return true;
      } catch (error) {
        if (errorCode(error) === 'EEXIST') {
          return false;
        }
        // A file system without links (FAT, exFAT on a removable drive): created exclusively in place instead, which a
        // reader may see empty for a moment.
        return await this.createInPlace(full, content);
      }
    } finally {
      await rm(temporary, { force: true });
    }
  }

  private async createInPlace(full: string, content: Uint8Array): Promise<boolean> {
    let handle;
    try {
      handle = await open(full, 'wx');
    } catch (error) {
      if (errorCode(error) === 'EEXIST') {
        return false;
      }
      throw error;
    }
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    return true;
  }

  async list(folder?: string): Promise<VaultEntry[]> {
    const base = folder === undefined ? this.root : this.resolve(folder);
    let names: string[];
    try {
      names = await readdir(base, { recursive: true });
    } catch (error) {
      if (MISSING.has(errorCode(error) ?? '')) {
        return [];
      }
      throw error;
    }
    const entries: VaultEntry[] = [];
    for (const name of names) {
      const path = relative(this.root, join(base, name)).split(sep).join('/');
      const isTemporary = path.split('/').some((segment) => segment.startsWith(TEMPORARY_PREFIX));
      if (isTemporary || !isVaultPath(path)) {
        continue;
      }
      const stats = await this.fileStats(join(base, name));
      if (stats !== null) {
        entries.push({ path, size: stats.size, modifiedAt: stats.mtime });
      }
    }
    return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  async stat(path: string): Promise<VaultEntry | null> {
    const stats = await this.fileStats(this.resolve(path));
    return stats === null ? null : { path, size: stats.size, modifiedAt: stats.mtime };
  }

  async delete(path: string): Promise<boolean> {
    const full = this.resolve(path);
    if ((await this.fileStats(full)) === null) {
      return false;
    }
    await unlink(full);
    return true;
  }

  async move(from: string, to: string): Promise<void> {
    const source = this.resolve(from);
    const destination = this.resolve(to);
    if ((await this.fileStats(source)) === null) {
      throw new VaultFileNotFoundError();
    }
    await this.makeFolders(join(destination, '..'));
    if ((await this.lstatOrNull(destination)) !== null) {
      throw new VaultPathTakenError();
    }
    await rename(source, destination);
  }

  async makeFolder(path: string): Promise<void> {
    const full = this.resolve(path);
    await this.makeFolders(full);
    if (!(await this.isFolder(full))) {
      throw new VaultPathTakenError();
    }
  }

  async removeFolder(path: string): Promise<boolean> {
    const full = this.resolve(path);
    if (!(await this.isFolder(full))) {
      return false;
    }
    const folders = await this.emptyFolders(full);
    if (folders === null) {
      return false;
    }
    // The deepest first, each only while empty: a file written meanwhile stops it there.
    for (const folder of folders.reverse()) {
      try {
        await rmdir(folder);
      } catch (error) {
        if (errorCode(error) === 'ENOTEMPTY' || errorCode(error) === 'EEXIST') {
          return false;
        }
        throw error;
      }
    }
    return true;
  }

  /** `folder` and every folder in it, parents first, when nothing else is in them; null when something is. */
  private async emptyFolders(folder: string): Promise<string[] | null> {
    const folders = [folder];
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        return null;
      }
      const inner = await this.emptyFolders(join(folder, entry.name));
      if (inner === null) {
        return null;
      }
      folders.push(...inner);
    }
    return folders;
  }

  async *chunks(path: string): AsyncIterable<Uint8Array> {
    const full = this.resolve(path);
    if ((await this.fileStats(full)) === null) {
      throw new VaultFileNotFoundError();
    }
    const handle = await open(full, 'r');
    try {
      const buffer = new Uint8Array(CHUNK_BYTES);
      for (;;) {
        const { bytesRead } = await handle.read(buffer, 0, CHUNK_BYTES, null);
        if (bytesRead === 0) {
          return;
        }
        yield buffer.slice(0, bytesRead);
      }
    } finally {
      await handle.close();
    }
  }

  async folderState(): Promise<VaultFolderState> {
    const stats = await this.lstatOrNull(this.root).catch(() => null);
    if (stats?.isDirectory() !== true) {
      return 'missing';
    }
    try {
      await readdir(this.root);
      return 'ready';
    } catch (error) {
      return REFUSED.has(errorCode(error) ?? '') ? 'no-permission' : 'unreadable';
    }
  }

  async folders(): Promise<string[]> {
    let entries;
    try {
      entries = await readdir(this.root, { recursive: true, withFileTypes: true });
    } catch (error) {
      if (MISSING.has(errorCode(error) ?? '')) {
        return [];
      }
      throw error;
    }
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => relative(this.root, join(entry.parentPath, entry.name)).split(sep).join('/'))
      .filter((path) => isVaultPath(path) && !path.split('/').some((segment) => segment.startsWith(TEMPORARY_PREFIX)))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /** The absolute path of a vault path, which assertVaultPath keeps inside the root. */
  private resolve(path: string): string {
    assertVaultPath(path);
    return join(this.root, ...path.split('/'));
  }

  private async lstatOrNull(full: string) {
    try {
      return await lstat(full);
    } catch (error) {
      if (MISSING.has(errorCode(error) ?? '')) {
        return null;
      }
      throw error;
    }
  }

  /** The stats of a regular file at `full`, or null for anything else: nothing, a folder, a link. */
  private async fileStats(full: string) {
    const stats = await this.lstatOrNull(full);
    return stats?.isFile() === true ? stats : null;
  }

  private async isFolder(full: string): Promise<boolean> {
    return (await this.lstatOrNull(full))?.isDirectory() === true;
  }

  private async makeFolders(folder: string): Promise<void> {
    if (this.options.makesRoot === false && !(await this.isFolder(this.root))) {
      throw new VaultFolderGoneError();
    }
    try {
      await mkdir(folder, { recursive: true });
    } catch (error) {
      if (errorCode(error) === 'EEXIST' || errorCode(error) === 'ENOTDIR') {
        throw new VaultPathTakenError({ cause: error });
      }
      throw error;
    }
  }
}
