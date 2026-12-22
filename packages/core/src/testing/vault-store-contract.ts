import { describe, expect, it } from 'vitest';

import { UnsafePathError, VaultFileNotFoundError, VaultPathTakenError } from '../storage/errors';
import type { VaultStore } from '../storage/vault-store';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** What a VaultStore cannot do on its platform yet, which the contract then checks it answers safely. */
export interface VaultStoreLimits {
  /**
   * It cannot remove folders: `removeFolder` answers false and leaves everything (the Storage Access Framework store,
   * until its plugin has the command).
   */
  keepsFolders?: boolean;
}

/**
 * The behavior every VaultStore shares, run against each implementation (the in-memory fake, the Node.js file
 * system), so that the fake used by unit tests behaves like the real ones.
 */
export function describeVaultStoreContract(
  name: string,
  create: () => Promise<VaultStore>,
  limits: VaultStoreLimits = {},
): void {
  describe(`${name} (VaultStore contract)`, () => {
    it('given a written file, when read, then answers its bytes', async () => {
      // Arrange
      const store = await create();
      await store.write('Daily/2027-01-14.md', encoder.encode('# Thursday'));

      // Act
      const content = await store.read('Daily/2027-01-14.md');

      // Assert
      expect(decoder.decode(content)).toBe('# Thursday');
    });

    it('given a written file, when written again, then answers the new bytes', async () => {
      // Arrange
      const store = await create();
      await store.write('note.md', encoder.encode('first'));

      // Act
      await store.write('note.md', encoder.encode('second'));

      // Assert
      expect(decoder.decode(await store.read('note.md'))).toBe('second');
    });

    it('given an empty file, when read, then answers no bytes', async () => {
      // Arrange
      const store = await create();
      await store.write('empty.md', new Uint8Array());

      // Act
      const content = await store.read('empty.md');

      // Assert
      expect(content.byteLength).toBe(0);
    });

    it('given no file at a path, when read, then fails as not found', async () => {
      // Arrange
      const store = await create();

      // Act
      const act = store.read('missing.md');

      // Assert
      await expect(act).rejects.toThrow(VaultFileNotFoundError);
    });

    it('given a folder at a path, when read, then fails as not found', async () => {
      // Arrange
      const store = await create();
      await store.write('notes/note.md', encoder.encode('x'));

      // Act
      const act = store.read('notes');

      // Assert
      await expect(act).rejects.toThrow(VaultFileNotFoundError);
    });

    it('given a file, when a file is written under it as a folder, then fails as taken', async () => {
      // Arrange
      const store = await create();
      await store.write('notes', encoder.encode('a file'));

      // Act
      const act = store.write('notes/note.md', encoder.encode('x'));

      // Assert
      await expect(act).rejects.toThrow(VaultPathTakenError);
    });

    it('given a folder, when a file is written at its path, then fails as taken', async () => {
      // Arrange
      const store = await create();
      await store.write('notes/note.md', encoder.encode('x'));

      // Act
      const act = store.write('notes', encoder.encode('a file'));

      // Assert
      await expect(act).rejects.toThrow(VaultPathTakenError);
    });

    it('given files in folders, when listed, then answers every file sorted by path with its size', async () => {
      // Arrange
      const store = await create();
      await store.write('b.md', encoder.encode('bb'));
      await store.write('a/z.md', encoder.encode('zzz'));
      await store.write('a/b/c.md', encoder.encode('c'));

      // Act
      const entries = await store.list();

      // Assert
      expect(entries.map(({ path, size }) => ({ path, size }))).toEqual([
        { path: 'a/b/c.md', size: 1 },
        { path: 'a/z.md', size: 3 },
        { path: 'b.md', size: 2 },
      ]);
      for (const entry of entries) {
        expect(entry.modifiedAt).toBeInstanceOf(Date);
      }
    });

    it('given files in folders, when a folder is listed, then answers only the files under it', async () => {
      // Arrange
      const store = await create();
      await store.write('a/one.md', encoder.encode('1'));
      await store.write('a/b/two.md', encoder.encode('2'));
      await store.write('ab.md', encoder.encode('3'));

      // Act
      const entries = await store.list('a');

      // Assert
      expect(entries.map((entry) => entry.path)).toEqual(['a/b/two.md', 'a/one.md']);
    });

    it('given no folder at a path, when listed, then answers nothing', async () => {
      // Arrange
      const store = await create();

      // Act
      const entries = await store.list('missing');

      // Assert
      expect(entries).toEqual([]);
    });

    it('given an empty vault, when listed, then answers nothing', async () => {
      // Arrange
      const store = await create();

      // Act
      const entries = await store.list();

      // Assert
      expect(entries).toEqual([]);
    });

    it('given a file, when its entry is asked for, then answers its path and size', async () => {
      // Arrange
      const store = await create();
      await store.write('a/note.md', encoder.encode('four'));

      // Act
      const entry = await store.stat('a/note.md');

      // Assert
      expect(entry).toMatchObject({ path: 'a/note.md', size: 4 });
      expect(entry?.modifiedAt).toBeInstanceOf(Date);
    });

    it('given no file or a folder at a path, when its entry is asked for, then answers null', async () => {
      // Arrange
      const store = await create();
      await store.write('a/note.md', encoder.encode('x'));

      // Act
      const missing = await store.stat('missing.md');
      const folder = await store.stat('a');

      // Assert
      expect(missing).toBeNull();
      expect(folder).toBeNull();
    });

    it('given a file, when deleted, then answers true and it is gone', async () => {
      // Arrange
      const store = await create();
      await store.write('a/note.md', encoder.encode('x'));

      // Act
      const deleted = await store.delete('a/note.md');

      // Assert
      expect(deleted).toBe(true);
      expect(await store.stat('a/note.md')).toBeNull();
      expect(await store.list()).toEqual([]);
    });

    it('given no file or a folder at a path, when deleted, then answers false and keeps the folder', async () => {
      // Arrange
      const store = await create();
      await store.write('a/note.md', encoder.encode('x'));

      // Act
      const missing = await store.delete('missing.md');
      const folder = await store.delete('a');

      // Assert
      expect(missing).toBe(false);
      expect(folder).toBe(false);
      expect(await store.stat('a/note.md')).not.toBeNull();
    });

    it('given a file, when moved into a new folder, then it is at the new path only', async () => {
      // Arrange
      const store = await create();
      await store.write('inbox/idea.md', encoder.encode('idea'));

      // Act
      await store.move('inbox/idea.md', 'Projects/App/idea.md');

      // Assert
      expect(decoder.decode(await store.read('Projects/App/idea.md'))).toBe('idea');
      expect(await store.stat('inbox/idea.md')).toBeNull();
    });

    it('given no file at the source, when moved, then fails as not found', async () => {
      // Arrange
      const store = await create();

      // Act
      const act = store.move('missing.md', 'other.md');

      // Assert
      await expect(act).rejects.toThrow(VaultFileNotFoundError);
    });

    it('given a file at the destination, when moved, then fails as taken and changes nothing', async () => {
      // Arrange
      const store = await create();
      await store.write('one.md', encoder.encode('one'));
      await store.write('two.md', encoder.encode('two'));

      // Act
      const act = store.move('one.md', 'two.md');

      // Assert
      await expect(act).rejects.toThrow(VaultPathTakenError);
      expect(decoder.decode(await store.read('one.md'))).toBe('one');
      expect(decoder.decode(await store.read('two.md'))).toBe('two');
    });

    it('given a file at the destination folder path, when moved under it, then fails as taken', async () => {
      // Arrange
      const store = await create();
      await store.write('one.md', encoder.encode('one'));
      await store.write('folder', encoder.encode('a file'));

      // Act
      const act = store.move('one.md', 'folder/one.md');

      // Assert
      await expect(act).rejects.toThrow(VaultPathTakenError);
    });

    it('given a file deleted or moved out of its folder, when a file is written at the folder path, then fails as taken', async () => {
      // Arrange
      const store = await create();
      await store.write('a/one.md', encoder.encode('one'));
      await store.write('b/two.md', encoder.encode('two'));
      await store.delete('a/one.md');
      await store.move('b/two.md', 'two.md');

      // Act
      const writeA = await store.write('a', encoder.encode('x')).catch((error: unknown) => error);
      const writeB = await store.write('b', encoder.encode('x')).catch((error: unknown) => error);

      // Assert: the folders stay, empty, as on a disk.
      expect(writeA).toBeInstanceOf(VaultPathTakenError);
      expect(writeB).toBeInstanceOf(VaultPathTakenError);
    });

    it('given no folder, when made, then it stands at its path, empty, and holds files written in it', async () => {
      // Arrange
      const store = await create();

      // Act
      await store.makeFolder('Projects/App');
      await store.makeFolder('Projects/App');

      // Assert
      expect(await store.list()).toEqual([]);
      await expect(store.write('Projects/App', encoder.encode('x'))).rejects.toThrow(VaultPathTakenError);
      await store.write('Projects/App/idea.md', encoder.encode('idea'));
      expect(decoder.decode(await store.read('Projects/App/idea.md'))).toBe('idea');
    });

    it('given a file where the folder or one of its parents goes, when the folder is made, then fails as taken', async () => {
      // Arrange
      const store = await create();
      await store.write('notes', encoder.encode('a file'));

      // Act
      const atPath = await store.makeFolder('notes').catch((error: unknown) => error);
      const under = await store.makeFolder('notes/inner').catch((error: unknown) => error);

      // Assert
      expect(atPath).toBeInstanceOf(VaultPathTakenError);
      expect(under).toBeInstanceOf(VaultPathTakenError);
      expect(decoder.decode(await store.read('notes'))).toBe('a file');
    });

    it('given a folder holding a file at any depth, when removed, then answers false and keeps everything', async () => {
      // Arrange
      const store = await create();
      await store.write('a/b/c/note.md', encoder.encode('note'));

      // Act
      const removed = await store.removeFolder('a');

      // Assert
      expect(removed).toBe(false);
      expect(decoder.decode(await store.read('a/b/c/note.md'))).toBe('note');
    });

    it('given no folder, or a file, at a path, when removed as a folder, then answers false and keeps the file', async () => {
      // Arrange
      const store = await create();
      await store.write('note.md', encoder.encode('note'));

      // Act
      const missing = await store.removeFolder('missing');
      const file = await store.removeFolder('note.md');

      // Assert
      expect(missing).toBe(false);
      expect(file).toBe(false);
      expect(decoder.decode(await store.read('note.md'))).toBe('note');
    });

    if (limits.keepsFolders === true) {
      it('given an empty folder, when removed, then answers false: the platform keeps folders', async () => {
        // Arrange
        const store = await create();
        await store.makeFolder('a/b');

        // Act
        const removed = await store.removeFolder('a');

        // Assert
        expect(removed).toBe(false);
      });
    } else {
      it('given a folder holding only empty folders, when removed, then answers true and it is gone with them', async () => {
        // Arrange
        const store = await create();
        await store.makeFolder('a/b/c');
        await store.write('a/x/note.md', encoder.encode('note'));
        await store.delete('a/x/note.md');
        await store.write('keep/note.md', encoder.encode('kept'));

        // Act
        const removed = await store.removeFolder('a');

        // Assert
        expect(removed).toBe(true);
        await store.write('a', encoder.encode('a file now'));
        expect(decoder.decode(await store.read('a'))).toBe('a file now');
        expect(decoder.decode(await store.read('keep/note.md'))).toBe('kept');
      });

      it('given an empty folder inside another, when removed, then its parent stays', async () => {
        // Arrange
        const store = await create();
        await store.makeFolder('a/b');

        // Act
        const removed = await store.removeFolder('a/b');

        // Assert
        expect(removed).toBe(true);
        await expect(store.write('a', encoder.encode('x'))).rejects.toThrow(VaultPathTakenError);
        await store.write('a/b', encoder.encode('a file now'));
      });
    }

    it('given no file at a path, when created, then answers true and holds its bytes, its folders made', async () => {
      // Arrange
      const store = await create();
      if (store.create === undefined) {
        return;
      }

      // Act
      const created = await store.create('vault/lock', encoder.encode('mine'));

      // Assert
      expect(created).toBe(true);
      expect(decoder.decode(await store.read('vault/lock'))).toBe('mine');
    });

    it('given a file at a path, when created, then answers false and keeps the file (UC-56: the folder lock)', async () => {
      // Arrange
      const store = await create();
      if (store.create === undefined) {
        return;
      }
      await store.write('vault/lock', encoder.encode('theirs'));

      // Act
      const created = await store.create('vault/lock', encoder.encode('mine'));

      // Assert
      expect(created).toBe(false);
      expect(decoder.decode(await store.read('vault/lock'))).toBe('theirs');
    });

    it('given a file created and deleted, when created again, then answers true', async () => {
      // Arrange
      const store = await create();
      if (store.create === undefined) {
        return;
      }
      await store.create('vault/lock', encoder.encode('first'));
      await store.delete('vault/lock');

      // Act
      const created = await store.create('vault/lock', encoder.encode('second'));

      // Assert
      expect(created).toBe(true);
      expect(decoder.decode(await store.read('vault/lock'))).toBe('second');
    });

    it.each([
      ['read', (store: VaultStore) => store.read('../outside.md')],
      ['write', (store: VaultStore) => store.write('../outside.md', new Uint8Array())],
      ['list', (store: VaultStore) => store.list('../outside')],
      ['stat', (store: VaultStore) => store.stat('/etc/passwd')],
      ['delete', (store: VaultStore) => store.delete('../outside.md')],
      ['move from', (store: VaultStore) => store.move('../outside.md', 'inside.md')],
      ['move to', (store: VaultStore) => store.move('inside.md', '../outside.md')],
      ['makeFolder', (store: VaultStore) => store.makeFolder('../outside')],
      ['removeFolder', (store: VaultStore) => store.removeFolder('..')],
    ])('given an unsafe path, when calling %s, then refuses it', async (_operation, call) => {
      // Arrange
      const store = await create();

      // Act
      const act = call(store);

      // Assert
      await expect(act).rejects.toThrow(UnsafePathError);
    });
  });
}
