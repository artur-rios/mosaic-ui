import { systemClock, type Clock } from '../platform/clock';
import { VaultFileNotFoundError, VaultPathTakenError } from '../storage/errors';
import { assertVaultPath, parentFolders } from '../storage/vault-path';
import type { VaultEntry, VaultStore } from '../storage/vault-store';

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
  private readonly folders = new Set<string>();

  constructor(private readonly clock: Clock = systemClock) {}

  read(path: string): Promise<Uint8Array> {
    return settle(() => this.file(path).content.slice());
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
      if (this.folders.has(path)) {
        return;
      }
      if (this.files.has(path) || !this.canHoldFile(path)) {
        throw new VaultPathTakenError();
      }
      for (const folder of [...parentFolders(path), path]) {
        this.folders.add(folder);
      }
    });
  }

  removeFolder(path: string): Promise<boolean> {
    return settle(() => {
      assertVaultPath(path);
      const prefix = `${path}/`;
      if (!this.folders.has(path) || [...this.files.keys()].some((file) => file.startsWith(prefix))) {
        return false;
      }
      for (const folder of [...this.folders]) {
        if (folder === path || folder.startsWith(prefix)) {
          this.folders.delete(folder);
        }
      }
      return true;
    });
  }

  /** Makes the folders that hold `path`. */
  private addFolders(path: string): void {
    for (const folder of parentFolders(path)) {
      this.folders.add(folder);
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
    const isFolder = this.folders.has(path);
    return !isFolder && parentFolders(path).every((folder) => !this.files.has(folder));
  }

  private entry(path: string, file: StoredFile): VaultEntry {
    return { path, size: file.content.byteLength, modifiedAt: new Date(file.modifiedAt) };
  }
}
