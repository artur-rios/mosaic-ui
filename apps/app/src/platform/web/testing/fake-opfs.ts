import type { OpfsDirectoryHandle, OpfsFile, OpfsFileHandle, OpfsWritable } from '../opfs-vault-store';

// An Origin Private File System in memory, for tests: the part of FileSystemDirectoryHandle and
// FileSystemFileHandle the OPFS vault store uses, failing with the DOMException names browsers use. A writable
// keeps what is written aside until it is closed, as the browser's swap file does.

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

  constructor(readonly name: string) {}

  getFile(): Promise<OpfsFile> {
    const bytes = this.content.slice();
    return Promise.resolve({
      size: bytes.byteLength,
      lastModified: this.lastModified,
      arrayBuffer: () => Promise.resolve(bytes.buffer),
    });
  }

  createWritable(): Promise<OpfsWritable> {
    const chunks: Uint8Array[] = [];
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
      const created = new FakeFileHandle(name);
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
    return Promise.resolve();
  }

  async *values(): AsyncIterableIterator<OpfsDirectoryHandle | OpfsFileHandle> {
    for (const child of [...this.children.values()]) {
      await Promise.resolve();
      yield child;
    }
  }
}
