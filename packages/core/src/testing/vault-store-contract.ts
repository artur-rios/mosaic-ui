import { describe, expect, it } from 'vitest';

import { UnsafePathError, VaultFileNotFoundError, VaultPathTakenError } from '../storage/errors';
import type { VaultStore } from '../storage/vault-store';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * The behavior every VaultStore shares, run against each implementation (the in-memory fake, the Node.js file
 * system), so that the fake used by unit tests behaves like the real ones.
 */
export function describeVaultStoreContract(name: string, create: () => Promise<VaultStore>): void {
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

    it.each([
      ['read', (store: VaultStore) => store.read('../outside.md')],
      ['write', (store: VaultStore) => store.write('../outside.md', new Uint8Array())],
      ['list', (store: VaultStore) => store.list('../outside')],
      ['stat', (store: VaultStore) => store.stat('/etc/passwd')],
      ['delete', (store: VaultStore) => store.delete('../outside.md')],
      ['move from', (store: VaultStore) => store.move('../outside.md', 'inside.md')],
      ['move to', (store: VaultStore) => store.move('inside.md', '../outside.md')],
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
