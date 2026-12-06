import type { OpfsDirectoryHandle, OpfsFile, OpfsFileHandle, OpfsWritable } from '../opfs-vault-store';

// An Origin Private File System in memory, for tests: the part of FileSystemDirectoryHandle and
// FileSystemFileHandle the OPFS vault store uses, failing with the DOMException names browsers use. A writable
// keeps what is written aside until it is closed, as the browser's swap file does; and, as Chromium's does, that swap
// file (`<name>.crswap`) is listed in the file's folder while the writable is open, and gone once it is closed.

function notFound(name: string): DOMException {
  return new DOMException(`${name} was not found.`, 'NotFoundError');
}

function typeMismatch(name: string): DOMException {
  return new DOMException(`${name} is not of the expected kind.`, 'TypeMismatchError');
}

export class FakeFileHandle implements OpfsFileHandle {
  readonly kind = 'file';
  content = new Uint8Array();
  lastModified = Date.now();
  /** Removed from its folder: the browser then says it is not found. */
  removed = false;

  constructor(
    readonly name: string,
    private readonly parent: FakeDirectoryHandle | null = null,
  ) {}

  getFile(): Promise<OpfsFile> {
    if (this.removed) {
      return Promise.reject(notFound(this.name));
    }
    const bytes = this.content.slice();
    return Promise.resolve({
      size: bytes.byteLength,
      lastModified: this.lastModified,
      arrayBuffer: () => Promise.resolve(bytes.buffer),
    });
  }

  createWritable(): Promise<OpfsWritable> {
    const chunks: Uint8Array[] = [];
    const swapName = `${this.name}.crswap`;
    const swap = new FakeFileHandle(swapName, this.parent);
    this.parent?.children.set(swapName, swap);
    const closeSwap = () => {
      swap.removed = true;
      if (this.parent?.children.get(swapName) === swap) {
        this.parent.children.delete(swapName);
      }
    };
    return Promise.resolve({
      write: (data: Uint8Array) => {
        chunks.push(data.slice());
        return Promise.resolve();
      },
      close: () => {
        const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
        const content = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          content.set(chunk, offset);
          offset += chunk.byteLength;
        }
        this.content = content;
        this.lastModified = Date.now();
        closeSwap();
        return Promise.resolve();
      },
    });
  }
}

export class FakeDirectoryHandle implements OpfsDirectoryHandle {
  readonly kind = 'directory';
  readonly children = new Map<string, FakeDirectoryHandle | FakeFileHandle>();

  constructor(readonly name = '') {}

  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandle> {
    const child = this.children.get(name);
    if (child === undefined) {
      if (options?.create !== true) {
        return Promise.reject(notFound(name));
      }
      const created = new FakeDirectoryHandle(name);
      this.children.set(name, created);
      return Promise.resolve(created);
    }
    return child.kind === 'directory' ? Promise.resolve(child) : Promise.reject(typeMismatch(name));
  }

  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandle> {
    const child = this.children.get(name);
    if (child === undefined) {
      if (options?.create !== true) {
        return Promise.reject(notFound(name));
      }
      const created = new FakeFileHandle(name, this);
      this.children.set(name, created);
      return Promise.resolve(created);
    }
    return child.kind === 'file' ? Promise.resolve(child) : Promise.reject(typeMismatch(name));
  }

  removeEntry(name: string): Promise<void> {
    const child = this.children.get(name);
    if (child === undefined) {
      return Promise.reject(notFound(name));
    }
    if (child.kind === 'directory' && child.children.size > 0) {
      return Promise.reject(new DOMException(`${name} is not empty.`, 'InvalidModificationError'));
    }
    this.children.delete(name);
    if (child.kind === 'file') {
      child.removed = true;
    }
    return Promise.resolve();
  }

  async *values(): AsyncIterableIterator<OpfsDirectoryHandle | OpfsFileHandle> {
    for (const child of [...this.children.values()]) {
      await Promise.resolve();
      yield child;
    }
  }
}
