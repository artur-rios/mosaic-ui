import { systemClock, type Clock } from '../platform/clock';
import { VaultFileNotFoundError, VaultPathTakenError } from '../storage/errors';
import { assertVaultPath, parentFolders } from '../storage/vault-path';
import type { VaultEntry, VaultFolderState, VaultStore } from '../storage/vault-store';

interface StoredFile {
  content: Uint8Array;
  modifiedAt: Date;
}

/** Runs `work` so that what it throws becomes a rejection, as with a real store's I/O. */
function settle<T>(work: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(work());
  });
}

/** A VaultStore in memory, for tests. A folder stays once made, empty or not, as on a disk. */
export class MemoryVaultStore implements VaultStore {
  private readonly files = new Map<string, StoredFile>();
  private readonly folderSet = new Set<string>();
  private readonly unreadable = new Map<string, Error>();
  private state: VaultFolderState = 'ready';

  constructor(
    private readonly clock: Clock = systemClock,
    /** How many bytes each of `chunks`' pieces holds at most. */
    private readonly chunkSize = 64 * 1024,
  ) {}

  read(path: string): Promise<Uint8Array> {
    return settle(() => {
      this.check(path);
      return this.file(path).content.slice();
    });
  }

  async *chunks(path: string): AsyncIterable<Uint8Array> {
    const content = await settle(() => {
      this.check(path);
      return this.file(path).content.slice();
    });
    for (let start = 0; start < content.byteLength; start += this.chunkSize) {
      yield content.slice(start, start + this.chunkSize);
    }
  }

  folderState(): Promise<VaultFolderState> {
    return Promise.resolve(this.state);
  }

  folders(): Promise<string[]> {
    return settle(() => {
      const all = new Set(this.folderSet);
      for (const path of this.files.keys()) {
        parentFolders(path).forEach((folder) => all.add(folder));
      }
      return [...all].sort();
    });
  }

  /** Tests: the vault folder as a whole is gone, unreadable or no longer permitted, or `ready` again (UC-17 AF-03). */
  setFolderState(state: VaultFolderState): void {
    this.state = state;
  }

  /** Tests: reading the file at `path` fails with `error` until `readable` (UC-17 AF-02). */
  makeUnreadable(path: string, error: Error = Object.assign(new Error('Permission denied'), { code: 'EACCES' })): void {
    this.unreadable.set(path, error);
  }

  readable(path: string): void {
    this.unreadable.delete(path);
  }

  /** Tests: sets the file's change time, as another app's write or a `touch` does. */
  touch(path: string, modifiedAt: Date): void {
    const file = this.file(path);
    this.files.set(path, { ...file, modifiedAt });
  }

  /** Tests: writes the file as another app does, with the change time given or the clock's. */
  writeOutside(path: string, content: Uint8Array, modifiedAt: Date = this.clock.now()): void {
    assertVaultPath(path);
    this.addFolders(path);
    this.files.set(path, { content: content.slice(), modifiedAt });
  }

  private check(path: string): void {
    const error = this.unreadable.get(path);
    if (error !== undefined && this.files.has(path)) {
      throw error;
    }
  }

  write(path: string, content: Uint8Array): Promise<void> {
    return settle(() => {
      assertVaultPath(path);
      if (!this.canHoldFile(path)) {
        throw new VaultPathTakenError();
      }
      this.addFolders(path);
      this.files.set(path, { content: content.slice(), modifiedAt: this.clock.now() });
    });
  }

  create(path: string, content: Uint8Array): Promise<boolean> {
    return settle(() => {
      assertVaultPath(path);
      if (this.files.has(path)) {
        return false;
      }
      if (!this.canHoldFile(path)) {
        throw new VaultPathTakenError();
      }
      this.addFolders(path);
      this.files.set(path, { content: content.slice(), modifiedAt: this.clock.now() });
      return true;
    });
  }

  list(folder?: string): Promise<VaultEntry[]> {
    return settle(() => {
      if (folder !== undefined) {
        assertVaultPath(folder);
      }
      const prefix = folder === undefined ? '' : `${folder}/`;
      return [...this.files.keys()]
        .filter((path) => path.startsWith(prefix))
        .sort()
        .map((path) => this.entry(path, this.file(path)));
    });
  }

  stat(path: string): Promise<VaultEntry | null> {
    return settle(() => {
      assertVaultPath(path);
      const file = this.files.get(path);
      return file === undefined ? null : this.entry(path, file);
    });
  }

  delete(path: string): Promise<boolean> {
    return settle(() => {
      assertVaultPath(path);
      return this.files.delete(path);
    });
  }

  move(from: string, to: string): Promise<void> {
    return settle(() => {
      assertVaultPath(to);
      const file = this.file(from);
      if (this.files.has(to) || !this.canHoldFile(to)) {
        throw new VaultPathTakenError();
      }
      this.addFolders(to);
      this.files.delete(from);
      this.files.set(to, file);
    });
  }

  makeFolder(path: string): Promise<void> {
    return settle(() => {
      assertVaultPath(path);
      if (this.folderSet.has(path)) {
        return;
      }
      if (this.files.has(path) || !this.canHoldFile(path)) {
        throw new VaultPathTakenError();
      }
      for (const folder of [...parentFolders(path), path]) {
        this.folderSet.add(folder);
      }
    });
  }

  removeFolder(path: string): Promise<boolean> {
    return settle(() => {
      assertVaultPath(path);
      const prefix = `${path}/`;
      if (!this.folderSet.has(path) || [...this.files.keys()].some((file) => file.startsWith(prefix))) {
        return false;
      }
      for (const folder of [...this.folderSet]) {
        if (folder === path || folder.startsWith(prefix)) {
          this.folderSet.delete(folder);
        }
      }
      return true;
    });
  }

  /** Makes the folders that hold `path`. */
  private addFolders(path: string): void {
    for (const folder of parentFolders(path)) {
      this.folderSet.add(folder);
    }
  }

  private file(path: string): StoredFile {
    assertVaultPath(path);
    const file = this.files.get(path);
    if (file === undefined) {
      throw new VaultFileNotFoundError();
    }
    return file;
  }

  /** No file stands where one of the path's folders goes, and no folder is at the path itself. */
  private canHoldFile(path: string): boolean {
    const isFolder = this.folderSet.has(path);
    return !isFolder && parentFolders(path).every((folder) => !this.files.has(folder));
  }

  private entry(path: string, file: StoredFile): VaultEntry {
    return { path, size: file.content.byteLength, modifiedAt: new Date(file.modifiedAt) };
  }
}
