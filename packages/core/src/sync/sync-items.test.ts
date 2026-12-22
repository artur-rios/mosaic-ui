import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { eq } from 'drizzle-orm';

import { toBase64 } from '../encoding';
import type { RecordStore } from '../storage/record-store';
import { syncItem, vaultFile } from '../storage/schema';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySyncItems } from '../testing/memory-sync-items';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { RecordStoreSyncItems, type LocalItem, type SyncItems } from './sync-items';

const ITEM: LocalItem = {
  itemId: '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90',
  kind: 'note',
  contentKeyId: 'a1111111-0000-4000-8000-000000000000',
  name: 'Groceries',
  body: new Uint8Array([1, 2, 3]),
  trashedAt: null,
  revision: null,
  base: null,
  pending: true,
  changedAt: new Date('2026-12-05T10:00:00.000Z'),
  rejection: null,
  failure: null,
};

describe.each<[string, (store: RecordStore) => SyncItems]>([
  ['RecordStoreSyncItems', (store) => new RecordStoreSyncItems(store, { vault: new MemoryVaultStore() })],
  ['MemorySyncItems', () => new MemorySyncItems()],
])('%s', (_name, make) => {
  let store: RecordStore;
  let close: () => void;

  beforeEach(async () => {
    ({ store, close } = await createMemoryRecordStore());
  });

  afterEach(() => {
    close();
  });

  it('given an item, when put and read back, then every field comes back', async () => {
    const items = make(store);
    const synced: LocalItem = {
      ...ITEM,
      trashedAt: new Date('2026-12-05T11:00:00.000Z'),
      revision: '7',
      base: { name: 'Old', body: new Uint8Array([9]) },
      pending: false,
      rejection: 'bad-signature',
      failure: 'item-too-large',
    };

    await items.put(synced);

    expect(await items.get(ITEM.itemId)).toEqual(synced);
    expect(await items.get('another')).toBeNull();
  });

  it('given an item with a change time from its revision (UC-38), when put and read back, then it keeps it, and one without has none', async () => {
    // Arrange
    const items = make(store);
    const revisedAt = new Date('2026-12-04T08:30:00.000Z');

    // Act
    await items.put({ ...ITEM, revisedAt });
    const kept = await items.get(ITEM.itemId);
    await items.put(ITEM);
    const none = await items.get(ITEM.itemId);

    // Assert
    expect(kept?.revisedAt).toEqual(revisedAt);
    expect(none).toEqual(ITEM);
    expect(none !== null && 'revisedAt' in none).toBe(false);
  });

  it('given an item whose merge base was in the Trash, when put and read back, then the base keeps its Trash time (UC-50)', async () => {
    // Arrange
    const items = make(store);
    const synced: LocalItem = {
      ...ITEM,
      revision: '4',
      base: { name: 'Groceries', body: new Uint8Array([1]), trashedAt: new Date('2026-12-05T11:00:00.000Z') },
      pending: false,
    };

    // Act
    await items.put(synced);

    // Assert
    expect((await items.get(ITEM.itemId))?.base).toEqual(synced.base);
  });

  it('given a waiting change that overruled a deletion, when put and read back, then it still says so until it is put without (FR-SY-27)', async () => {
    // Arrange
    const items = make(store);
    const waiting: LocalItem = { ...ITEM, revision: '4', pending: true, overruledDeletion: true };

    // Act
    await items.put(waiting);
    const kept = await items.get(ITEM.itemId);
    await items.put({ ...waiting, overruledDeletion: false, pending: false });

    // Assert
    expect(kept?.overruledDeletion).toBe(true);
    expect((await items.get(ITEM.itemId))?.overruledDeletion ?? false).toBe(false);
  });

  it('given an item whose permanent deletion waits, when put and read back, then it still says so (UC-52 AF-01)', async () => {
    // Arrange
    const items = make(store);
    const waiting: LocalItem = {
      ...ITEM,
      trashedAt: new Date('2026-12-05T11:00:00.000Z'),
      revision: '4',
      pending: true,
      deleting: true,
    };

    // Act
    await items.put(waiting);

    // Assert
    expect(await items.get(ITEM.itemId)).toEqual(waiting);
    expect((await items.states())[0]?.pending).toBe(true);
  });

  it('given items, when one is removed, then it is gone and the others stay (UC-52)', async () => {
    // Arrange
    const items = make(store);
    const other = { ...ITEM, itemId: 'b2222222-0000-4000-8000-000000000000', name: 'Bread' };
    await items.put(ITEM);
    await items.put(other);

    // Act
    await items.remove(ITEM.itemId);
    await items.remove('c3333333-0000-4000-8000-000000000000');

    // Assert
    expect(await items.get(ITEM.itemId)).toBeNull();
    expect((await items.all()).map((item) => item.itemId)).toEqual([other.itemId]);
  });

  it('given items, when one is put again, then it replaces the first and the list holds each once by change', async () => {
    const items = make(store);
    const later = {
      ...ITEM,
      itemId: 'b2222222-0000-4000-8000-000000000000',
      name: 'Bread',
      changedAt: new Date('2026-12-05T12:00:00Z'),
    };
    await items.put(later);
    await items.put(ITEM);
    await items.put({ ...ITEM, name: 'Renamed', pending: false });

    expect((await items.all()).map((item) => [item.itemId, item.name])).toEqual([
      [ITEM.itemId, 'Renamed'],
      [later.itemId, 'Bread'],
    ]);
    expect((await items.pending()).map((item) => item.itemId)).toEqual([later.itemId]);
    expect(await items.countPending()).toBe(1);
  });

  it('given items, when their states are asked for, then answers each without its body, with its revision, by change', async () => {
    // Arrange
    const items = make(store);
    await items.put({ ...ITEM, pending: false, rejection: 'bad-signature' });
    await items.put({
      ...ITEM,
      itemId: 'b2222222-0000-4000-8000-000000000000',
      kind: 'record',
      name: 'Settings',
      changedAt: new Date('2026-12-05T12:00:00Z'),
      failure: 'quota-exceeded',
    });

    // Act
    const states = await items.states();

    // Assert
    expect(states).toEqual([
      {
        itemId: ITEM.itemId,
        kind: 'note',
        name: 'Groceries',
        revision: ITEM.revision,
        pending: false,
        rejection: 'bad-signature',
        failure: null,
      },
      {
        itemId: 'b2222222-0000-4000-8000-000000000000',
        kind: 'record',
        name: 'Settings',
        revision: ITEM.revision,
        pending: true,
        rejection: null,
        failure: 'quota-exceeded',
      },
    ]);
  });

  it('given a cursor, when kept and read, then it comes back; and clearing forgets items and cursor', async () => {
    const items = make(store);
    expect(await items.cursor()).toBeNull();

    await items.saveCursor('42');
    await items.put(ITEM);

    expect(await items.cursor()).toBe('42');
    await items.clear();
    expect(await items.cursor()).toBeNull();
    expect(await items.all()).toEqual([]);
  });
});

describe('RecordStoreSyncItems with the vault folder (UC-18)', () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const NOTE: LocalItem = { ...ITEM, name: 'Projects/Groceries.md', body: encoder.encode('milk\n') };
  const LOW_ID = '10000000-0000-4000-8000-000000000000';
  const HIGH_ID = 'f0000000-0000-4000-8000-000000000000';
  let store: RecordStore;
  let close: () => void;
  let vault: MemoryVaultStore;
  let clock: FakeClock;

  beforeEach(async () => {
    ({ store, close } = await createMemoryRecordStore());
    clock = new FakeClock(new Date('2026-12-05T10:00:00.000Z'));
    vault = new MemoryVaultStore(clock);
  });

  afterEach(() => {
    close();
  });

  async function rowOf(itemId: string) {
    return (await store.db.select().from(syncItem).where(eq(syncItem.itemId, itemId)))[0];
  }

  async function indexOf(itemId: string) {
    return (await store.db.select().from(vaultFile).where(eq(vaultFile.itemId, itemId)))[0];
  }

  async function text(path: string): Promise<string> {
    return decoder.decode(await vault.read(path));
  }

  it('given a note, when put, then its body is the file at its path, indexed, and not in the database', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });

    // Act
    await items.put(NOTE);

    // Assert
    expect(await text('Projects/Groceries.md')).toBe('milk\n');
    expect((await rowOf(NOTE.itemId))?.body).toBeNull();
    const index = await indexOf(NOTE.itemId);
    expect(index).toMatchObject({
      path: 'Projects/Groceries.md',
      itemId: NOTE.itemId,
      modifiedAt: clock.now().getTime(),
    });
    expect(index?.hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(await items.get(NOTE.itemId)).toEqual(NOTE);
  });

  it('given a note, when put with a new body, then the file and its hash change', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    await items.put(NOTE);
    const before = await indexOf(NOTE.itemId);
    clock.advance(1000);

    // Act
    await items.put({ ...NOTE, body: encoder.encode('milk\nbread\n') });

    // Assert
    expect(await text('Projects/Groceries.md')).toBe('milk\nbread\n');
    const after = await indexOf(NOTE.itemId);
    expect(after?.hash).not.toBe(before?.hash);
    expect(after?.modifiedAt).toBe(clock.now().getTime());
  });

  it('given a note, when put again with the same body, then its file is not written again', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    await items.put(NOTE);
    clock.advance(1000);

    // Act
    await items.put({ ...NOTE, pending: false, rejection: 'bad-signature' });

    // Assert
    expect((await vault.stat('Projects/Groceries.md'))?.modifiedAt).toEqual(new Date('2026-12-05T10:00:00.000Z'));
    expect((await items.get(NOTE.itemId))?.rejection).toBe('bad-signature');
  });

  it('given a note, when put under another name, then its file moves there', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    await items.put(NOTE);

    // Act
    await items.put({ ...NOTE, name: 'Archive/Groceries.md' });

    // Assert
    expect(await text('Archive/Groceries.md')).toBe('milk\n');
    expect(await vault.stat('Projects/Groceries.md')).toBeNull();
    expect((await indexOf(NOTE.itemId))?.path).toBe('Archive/Groceries.md');
  });

  it('given a note, when put in the Trash and back, then its file leaves the vault folder for the database and returns', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    await items.put(NOTE);
    const trashedAt = new Date('2026-12-05T11:00:00.000Z');

    // Act
    await items.put({ ...NOTE, trashedAt });
    const trashed = await items.get(NOTE.itemId);
    const fileWhileTrashed = await vault.stat('Projects/Groceries.md');
    await items.put({ ...NOTE, trashedAt: null });

    // Assert
    expect(fileWhileTrashed).toBeNull();
    expect(trashed).toEqual({ ...NOTE, trashedAt });
    expect(await text('Projects/Groceries.md')).toBe('milk\n');
    expect((await rowOf(NOTE.itemId))?.body).toBeNull();
  });

  it.each([
    ['a record', { kind: 'record', name: 'Settings' }],
    ['a note whose name the vault folder cannot hold', { name: 'Plans/What?.md' }],
  ])('given %s, when put, then its body stays in the database and no file is written', async (_case, change) => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    const item = { ...NOTE, ...change };

    // Act
    await items.put(item);

    // Assert
    expect(await vault.list()).toEqual([]);
    expect((await rowOf(NOTE.itemId))?.body).toBe(toBase64(NOTE.body));
    expect(await items.get(NOTE.itemId)).toEqual(item);
  });

  it('given a file where the note needs a folder, when the note is put, then its body stays in the database', async () => {
    // Arrange
    await vault.write('Projects', encoder.encode('a file'));
    const items = new RecordStoreSyncItems(store, { vault, clock });

    // Act
    await items.put(NOTE);

    // Assert
    expect((await rowOf(NOTE.itemId))?.body).toBe(toBase64(NOTE.body));
    expect(await items.get(NOTE.itemId)).toEqual(NOTE);
  });

  it('given notes kept in the database by an earlier version, when the items are first used, then their bodies move to files', async () => {
    // Arrange
    await store.db.insert(syncItem).values({
      itemId: NOTE.itemId,
      kind: 'note',
      contentKeyId: NOTE.contentKeyId,
      name: NOTE.name,
      body: toBase64(NOTE.body),
      trashedAt: null,
      revision: '3',
      baseName: NOTE.name,
      baseBody: toBase64(NOTE.body),
      pending: 0,
      changedAt: NOTE.changedAt.getTime(),
      rejection: null,
      failure: null,
    });
    const items = new RecordStoreSyncItems(store, { vault, clock });

    // Act
    const states = await items.states();

    // Assert
    expect(states).toHaveLength(1);
    expect(await text('Projects/Groceries.md')).toBe('milk\n');
    expect((await rowOf(NOTE.itemId))?.body).toBeNull();
    expect((await items.get(NOTE.itemId))?.revision).toBe('3');
  });

  it('given a note whose file was removed outside Mosaic, when read, then answers its merge base until the file is back', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    await items.put({ ...NOTE, base: { name: NOTE.name, body: encoder.encode('base') } });
    await vault.delete('Projects/Groceries.md');

    // Act
    const read = await items.get(NOTE.itemId);

    // Assert
    expect(decoder.decode(read?.body)).toBe('base');
  });

  it('given a note whose file was removed outside Mosaic and no merge base, when read, then answers an empty body', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    await items.put(NOTE);
    await vault.delete('Projects/Groceries.md');

    // Act
    const read = await items.get(NOTE.itemId);

    // Assert
    expect(read?.body).toEqual(new Uint8Array());
  });

  describe('attachments (UC-23)', () => {
    const BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ATTACHMENT: LocalItem = {
      ...ITEM,
      itemId: 'a7777777-0000-4000-8000-000000000000',
      kind: 'attachment',
      name: 'attachments/photo.png',
      body: BYTES,
    };

    it('given an attachment, when put, then its bytes are the file at its path, byte for byte, and not in the database', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });

      // Act
      await items.put(ATTACHMENT);

      // Assert
      expect(await vault.read('attachments/photo.png')).toEqual(BYTES);
      expect((await rowOf(ATTACHMENT.itemId))?.body).toBeNull();
      expect((await indexOf(ATTACHMENT.itemId))?.path).toBe('attachments/photo.png');
      expect((await items.get(ATTACHMENT.itemId))?.body).toEqual(BYTES);
    });

    it("given an attachment synced, when its merge base is kept, then only its name and its bytes' hash are: files merge by keeping both, not by their bytes", async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });

      // Act
      await items.put({ ...ATTACHMENT, revision: '4', pending: false, base: { name: ATTACHMENT.name, body: BYTES } });

      // Assert
      const hash = (await indexOf(ATTACHMENT.itemId))?.hash;
      expect(hash).toMatch(/^[0-9a-f]{64}$/u);
      expect((await rowOf(ATTACHMENT.itemId))?.baseBody).toBe('');
      expect((await rowOf(ATTACHMENT.itemId))?.baseHash).toBe(hash);
      expect((await items.get(ATTACHMENT.itemId))?.base).toEqual({
        name: ATTACHMENT.name,
        body: new Uint8Array(),
        bodyHash: hash,
      });
    });

    it("given an attachment read back and put again, when its merge base is kept, then its hash stays the synced bytes' and is not taken from the empty base read", async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });
      await items.put({ ...ATTACHMENT, revision: '4', pending: false, base: { name: ATTACHMENT.name, body: BYTES } });
      const read = await items.get(ATTACHMENT.itemId);

      // Act
      await items.put({ ...(read ?? ATTACHMENT), body: new Uint8Array([9, 9]), pending: true });

      // Assert
      expect((await rowOf(ATTACHMENT.itemId))?.baseHash).toBe(read?.base?.bodyHash);
      expect((await items.get(ATTACHMENT.itemId))?.base?.bodyHash).toBe(read?.base?.bodyHash);
    });

    it('given an attachment whose merge base was kept before its hash was, when read, then the hash is unknown', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });
      await items.put({ ...ATTACHMENT, revision: '4', pending: false, base: { name: ATTACHMENT.name, body: BYTES } });
      await store.db.update(syncItem).set({ baseHash: null }).where(eq(syncItem.itemId, ATTACHMENT.itemId));

      // Act
      const read = await items.get(ATTACHMENT.itemId);

      // Assert
      expect(read?.base?.bodyHash).toBeNull();
    });

    it('given an attachment waiting to upload whose file was removed outside Mosaic, when the waiting changes are read, then it is not among them, so no empty file uploads', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });
      await items.put({ ...ATTACHMENT, revision: '4', base: { name: ATTACHMENT.name, body: BYTES } });
      await items.put(NOTE);
      await vault.delete('attachments/photo.png');

      // Act
      const pending = await items.pending();

      // Assert
      expect(pending.map((item) => item.itemId)).toEqual([NOTE.itemId]);
      expect(await items.countPending()).toBe(2);
    });
  });

  describe('drawings (UC-26)', () => {
    const DRAWING_BYTES = new TextEncoder().encode('{\n  "type": "excalidraw",\n  "elements": []\n}');
    const DRAWING: LocalItem = {
      ...ITEM,
      itemId: 'a8888888-0000-4000-8000-000000000000',
      kind: 'drawing',
      name: 'Sketches/Plan.excalidraw',
      body: DRAWING_BYTES,
    };

    it('given a drawing, when put, then its bytes are the file at its path, byte for byte, and not in the database', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });

      // Act
      await items.put(DRAWING);

      // Assert
      expect(await vault.read('Sketches/Plan.excalidraw')).toEqual(DRAWING_BYTES);
      expect((await rowOf(DRAWING.itemId))?.body).toBeNull();
      expect((await indexOf(DRAWING.itemId))?.path).toBe('Sketches/Plan.excalidraw');
      expect((await items.get(DRAWING.itemId))?.body).toEqual(DRAWING_BYTES);
    });

    it('given a drawing synced, when its merge base is kept, then only its name is: drawings merge by keeping both versions', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });

      // Act
      await items.put({ ...DRAWING, revision: '4', pending: false, base: { name: DRAWING.name, body: DRAWING_BYTES } });

      // Assert
      expect((await rowOf(DRAWING.itemId))?.baseBody).toBe('');
    });

    it('given a drawing waiting to upload whose file was removed outside Mosaic, when the waiting changes are read, then it is not among them, so no empty file uploads', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });
      await items.put({ ...DRAWING, revision: '4', base: { name: DRAWING.name, body: DRAWING_BYTES } });
      await vault.delete('Sketches/Plan.excalidraw');

      // Act
      const pending = await items.pending();

      // Assert
      expect(pending).toEqual([]);
    });
  });

  it('given a note at a path, when another note arrives there with a greater identifier, then the arriving one takes a numbered name to upload', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    await items.put({ ...NOTE, itemId: LOW_ID, pending: false });
    clock.advance(1000);

    // Act
    await items.put({
      ...NOTE,
      itemId: HIGH_ID,
      name: 'Projects/GROCERIES.md',
      body: encoder.encode('eggs\n'),
      pending: false,
    });

    // Assert
    expect(await text('Projects/Groceries.md')).toBe('milk\n');
    expect(await text('Projects/GROCERIES 1.md')).toBe('eggs\n');
    expect(await items.get(HIGH_ID)).toMatchObject({ name: 'Projects/GROCERIES 1.md', pending: true });
    expect(await items.get(LOW_ID)).toMatchObject({ name: 'Projects/Groceries.md', pending: false });
  });

  it('given a note at a path, when another note arrives there with a smaller identifier, then the one here moves to a numbered name to upload', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    await items.put({ ...NOTE, itemId: HIGH_ID, pending: false });
    await vault.write('Projects/Groceries 1.md', encoder.encode('another file'));
    clock.advance(1000);

    // Act
    await items.put({ ...NOTE, itemId: LOW_ID, body: encoder.encode('eggs\n'), pending: false });

    // Assert
    expect(await text('Projects/Groceries.md')).toBe('eggs\n');
    expect(await text('Projects/Groceries 2.md')).toBe('milk\n');
    expect(await items.get(HIGH_ID)).toMatchObject({
      name: 'Projects/Groceries 2.md',
      pending: true,
      changedAt: clock.now(),
    });
    expect((await indexOf(HIGH_ID))?.path).toBe('Projects/Groceries 2.md');
    expect(await items.get(LOW_ID)).toMatchObject({ name: 'Projects/Groceries.md', pending: false });
  });

  it('given a file no item holds with the same content, when a note arrives at its path, then the note takes the file', async () => {
    // Arrange
    await vault.write('Projects/Groceries.md', NOTE.body);
    const items = new RecordStoreSyncItems(store, { vault, clock });

    // Act
    await items.put(NOTE);

    // Assert
    expect((await vault.list()).map((entry) => entry.path)).toEqual(['Projects/Groceries.md']);
    expect((await indexOf(NOTE.itemId))?.path).toBe('Projects/Groceries.md');
  });

  it('given a file no item holds with other content, when a note arrives at its path, then the file moves aside to a numbered name', async () => {
    // Arrange
    await vault.write('Projects/groceries.md', encoder.encode('my own list'));
    const items = new RecordStoreSyncItems(store, { vault, clock });

    // Act
    await items.put(NOTE);

    // Assert
    expect(await text('Projects/Groceries.md')).toBe('milk\n');
    expect(await text('Projects/groceries 1.md')).toBe('my own list');
    expect(await items.get(NOTE.itemId)).toMatchObject({ name: 'Projects/Groceries.md' });
  });

  it('given notes, when cleared keeping the files, then the files stay and the index is empty', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    await items.put(NOTE);

    // Act
    await items.clear();

    // Assert
    expect(await text('Projects/Groceries.md')).toBe('milk\n');
    expect(await store.db.select().from(vaultFile)).toEqual([]);
    expect(await items.states()).toEqual([]);
  });

  it("given notes, when cleared removing the files (the browser's copy), then their files are deleted too", async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock, onClear: 'delete-files' });
    await items.put(NOTE);
    await vault.write('Other.md', encoder.encode('not an item'));

    // Act
    await items.clear();

    // Assert
    expect((await vault.list()).map((entry) => entry.path)).toEqual(['Other.md']);
  });

  it('given a note and the index, when the note is looked up by its path, then answers its item, ignoring case', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    await items.put(NOTE);

    // Act
    const found = await items.itemAt('projects/groceries.md');
    const missing = await items.itemAt('Projects/Other.md');

    // Assert
    expect(found).toBe(NOTE.itemId);
    expect(missing).toBeNull();
  });

  it('given records of two kinds and a note, when the items of one kind are asked for, then answers those, bodies and all (UC-24)', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    const pin: LocalItem = { ...ITEM, itemId: LOW_ID, kind: 'pin', name: 'pin', body: encoder.encode('{"fields":{}}') };
    const trashed: LocalItem = { ...pin, itemId: HIGH_ID, trashedAt: new Date('2026-12-05T11:00:00.000Z') };
    await items.put(NOTE);
    await items.put(pin);
    await items.put(trashed);
    await items.put({ ...ITEM, itemId: 'c0000000-0000-4000-8000-000000000000', kind: 'record', name: 'Settings' });

    // Act
    const pins = await items.ofKind('pin');

    // Assert
    expect(pins).toEqual([pin, trashed]);
  });

  it('given a note in the Trash and one out of it, when summed up, then answers each kind, name and Trash time without reading the file', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, clock });
    const trashedAt = new Date('2026-12-05T11:00:00.000Z');
    await items.put(NOTE);
    await items.put({ ...NOTE, itemId: HIGH_ID, name: 'Old.md', trashedAt });
    await vault.delete(NOTE.name);

    // Act
    const live = await items.summary(NOTE.itemId);
    const inTrash = await items.summary(HIGH_ID);
    const unknown = await items.summary(LOW_ID);

    // Assert
    expect(live).toEqual({ itemId: NOTE.itemId, kind: 'note', name: NOTE.name, trashedAt: null });
    expect(inTrash).toEqual({ itemId: HIGH_ID, kind: 'note', name: 'Old.md', trashedAt });
    expect(unknown).toBeNull();
  });

  it('given items in the Trash and out of it, when the Trash is asked for, then answers each one in it, by kind, name and Trash time, without reading a file (UC-51)', async () => {
    // Arrange
    const trash = new MemoryVaultStore(clock);
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });
    const trashedAt = new Date('2026-12-05T11:00:00.000Z');
    const later = new Date('2026-12-06T08:00:00.000Z');
    await items.put(NOTE);
    await items.put({ ...NOTE, itemId: HIGH_ID, name: 'Old.md', trashedAt });
    await items.put({
      ...ITEM,
      itemId: LOW_ID,
      kind: 'folder',
      name: 'Archive',
      body: new Uint8Array(),
      trashedAt: later,
    });
    await trash.delete(HIGH_ID);

    // Act
    const trashed = await items.trashed();

    // Assert
    expect(trashed).toEqual([
      { itemId: LOW_ID, kind: 'folder', name: 'Archive', trashedAt: later },
      { itemId: HIGH_ID, kind: 'note', name: 'Old.md', trashedAt },
    ]);
  });

  describe('organizing the vault (UC-20)', () => {
    const FOLDER: LocalItem = {
      ...ITEM,
      itemId: 'f0000000-0000-4000-8000-000000000001',
      kind: 'folder',
      name: 'Projects/Empty',
      body: new Uint8Array(),
    };

    it('given a note, when renamed, then its file is moved, not written again', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });
      await items.put(NOTE);
      clock.advance(1000);

      // Act
      await items.put({ ...NOTE, name: 'Projects/Shopping.md' });

      // Assert
      expect((await vault.stat('Projects/Shopping.md'))?.modifiedAt).toEqual(new Date('2026-12-05T10:00:00.000Z'));
      expect(await vault.stat('Projects/Groceries.md')).toBeNull();
      expect((await indexOf(NOTE.itemId))?.path).toBe('Projects/Shopping.md');
    });

    it('given a note, when renamed with a new body, then the file at the new name holds the new body', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });
      await items.put(NOTE);

      // Act
      await items.put({ ...NOTE, name: 'Shopping.md', body: encoder.encode('eggs\n') });

      // Assert
      expect(await text('Shopping.md')).toBe('eggs\n');
      expect((await vault.list()).map((entry) => entry.path)).toEqual(['Shopping.md']);
      expect(decoder.decode((await items.get(NOTE.itemId))?.body)).toBe('eggs\n');
    });

    it('given a note, when renamed only in case, then one file is left, under the new case', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });
      await items.put(NOTE);

      // Act
      await items.put({ ...NOTE, name: 'Projects/groceries.md' });

      // Assert
      expect((await vault.list()).map((entry) => entry.path)).toEqual(['Projects/groceries.md']);
      expect(await text('Projects/groceries.md')).toBe('milk\n');
    });

    it('given the last note of a folder, when moved out, then the emptied folders are removed', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });
      await items.put({ ...NOTE, name: 'A/B/Note.md' });

      // Act
      await items.put({ ...NOTE, name: 'Note.md' });

      // Assert: no folder stands at A any more.
      await vault.write('A', encoder.encode('a file'));
      expect(await text('A')).toBe('a file');
    });

    it("given a note in a folder item's folder, when moved out, then the folder stays", async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });
      await items.put(FOLDER);
      await items.put({ ...NOTE, name: 'Projects/Empty/Note.md' });

      // Act
      await items.put({ ...NOTE, name: 'Note.md' });

      // Assert
      await expect(vault.write('Projects/Empty', encoder.encode('x'))).rejects.toThrow();
    });

    it('given a folder, when put, then its folder is made in the vault folder, its body in the database', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });

      // Act
      await items.put(FOLDER);

      // Assert
      await expect(vault.write('Projects/Empty', encoder.encode('x'))).rejects.toThrow();
      expect((await rowOf(FOLDER.itemId))?.body).toBe('');
      expect(await items.folders()).toEqual([{ itemId: FOLDER.itemId, path: 'Projects/Empty' }]);
      expect(await items.get(FOLDER.itemId)).toEqual(FOLDER);
    });

    it('given a folder, when renamed, then the new folder is made and the old one, emptied, removed', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });
      await items.put(FOLDER);

      // Act
      await items.put({ ...FOLDER, name: 'Archive/Empty' });

      // Assert
      await expect(vault.write('Archive/Empty', encoder.encode('x'))).rejects.toThrow();
      await vault.write('Projects', encoder.encode('a file'));
      expect(await items.folders()).toEqual([{ itemId: FOLDER.itemId, path: 'Archive/Empty' }]);
    });

    it('given a folder in the Trash or where a file stands, when put, then it is not listed or not made', async () => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, clock });
      await vault.write('Taken', encoder.encode('a file'));

      // Act
      await items.put({ ...FOLDER, name: 'Taken' });
      await items.put({ ...FOLDER, itemId: LOW_ID, trashedAt: new Date('2026-12-05T11:00:00.000Z') });

      // Assert
      expect(await text('Taken')).toBe('a file');
      expect(await items.folders()).toEqual([{ itemId: FOLDER.itemId, path: 'Taken' }]);
    });

    it('given a rename stopped after the file moved and before the index followed, when read and put again, then the file is found and kept', async () => {
      // Arrange: the file is at the new name; the index and the record still say the old one.
      const items = new RecordStoreSyncItems(store, { vault, clock });
      await items.put({ ...NOTE, base: { name: NOTE.name, body: encoder.encode('base') } });
      await vault.move('Projects/Groceries.md', 'Projects/Shopping.md');
      await store.db.update(syncItem).set({ name: 'Projects/Shopping.md' }).where(eq(syncItem.itemId, NOTE.itemId));

      // Act
      const read = await items.get(NOTE.itemId);
      await items.put({ ...NOTE, name: 'Projects/Shopping.md' });

      // Assert
      expect(decoder.decode(read?.body)).toBe('milk\n');
      expect((await vault.list()).map((entry) => entry.path)).toEqual(['Projects/Shopping.md']);
      expect((await indexOf(NOTE.itemId))?.path).toBe('Projects/Shopping.md');
    });
  });
});

describe('RecordStoreSyncItems with a Trash area (UC-50)', () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const NOTE: LocalItem = { ...ITEM, name: 'Projects/Groceries.md', body: encoder.encode('milk\n') };
  const TRASHED_AT = new Date('2026-12-05T11:00:00.000Z');
  let store: RecordStore;
  let close: () => void;
  let vault: MemoryVaultStore;
  let trash: MemoryVaultStore;
  let clock: FakeClock;

  beforeEach(async () => {
    ({ store, close } = await createMemoryRecordStore());
    clock = new FakeClock(new Date('2026-12-05T10:00:00.000Z'));
    vault = new MemoryVaultStore(clock);
    trash = new MemoryVaultStore(clock);
  });

  afterEach(() => {
    close();
  });

  async function rowOf(itemId: string) {
    return (await store.db.select().from(syncItem).where(eq(syncItem.itemId, itemId)))[0];
  }

  async function paths(store: MemoryVaultStore): Promise<string[]> {
    return (await store.list()).map((entry) => entry.path);
  }

  it('given a note in the Trash, when removed, then its record and its file in the Trash area are gone (UC-52 step 2)', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });
    await items.put({ ...NOTE, trashedAt: TRASHED_AT });

    // Act
    await items.remove(NOTE.itemId);

    // Assert
    expect(await rowOf(NOTE.itemId)).toBeUndefined();
    expect(await paths(trash)).toEqual([]);
    expect(await paths(vault)).toEqual([]);
  });

  it('given a note out of the Trash, when removed, then its file leaves the vault folder and the index, and the folder it emptied goes (UC-52: deleted on another device)', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });
    await items.put(NOTE);

    // Act
    await items.remove(NOTE.itemId);

    // Assert
    expect(await rowOf(NOTE.itemId)).toBeUndefined();
    expect(await store.db.select().from(vaultFile)).toEqual([]);
    expect(await paths(vault)).toEqual([]);
  });

  it('given a note whose permanent deletion waits, when the Trash is listed, then it is no longer there, its file kept until the deletion is done (UC-52)', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });
    await items.put({ ...NOTE, trashedAt: TRASHED_AT });
    const other = { ...NOTE, itemId: 'b2222222-0000-4000-8000-000000000000', name: 'Other.md', trashedAt: TRASHED_AT };
    await items.put(other);

    // Act
    await items.put({ ...NOTE, trashedAt: TRASHED_AT, deleting: true });

    // Assert
    expect((await items.trashed()).map((item) => item.itemId)).toEqual([other.itemId]);
    expect(decoder.decode(await trash.read(NOTE.itemId))).toBe('milk\n');
    expect((await items.get(NOTE.itemId))?.deleting).toBe(true);
  });

  it('given a note, when put in the Trash, then its file leaves the vault folder and the index for the Trash area, by its item', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });
    await items.put(NOTE);

    // Act
    await items.put({ ...NOTE, trashedAt: TRASHED_AT });

    // Assert
    expect(await paths(vault)).toEqual([]);
    expect(await store.db.select().from(vaultFile)).toEqual([]);
    expect(decoder.decode(await trash.read(NOTE.itemId))).toBe('milk\n');
    expect((await rowOf(NOTE.itemId))?.body).toBeNull();
    expect(await items.get(NOTE.itemId)).toEqual({ ...NOTE, trashedAt: TRASHED_AT });
    expect(await items.summary(NOTE.itemId)).toEqual({
      itemId: NOTE.itemId,
      kind: 'note',
      name: 'Projects/Groceries.md',
      trashedAt: TRASHED_AT,
    });
  });

  it.each([
    ['an attachment', 'attachment', 'Files/scan.png'],
    ['a drawing', 'drawing', 'Sketch.excalidraw'],
  ])(
    'given %s, when put in the Trash, then its bytes are kept byte for byte in the Trash area',
    async (_case, kind, name) => {
      // Arrange
      const bytes = new Uint8Array([0x89, 0x50, 0x00, 0xff, 0x0d, 0x0a]);
      const items = new RecordStoreSyncItems(store, { vault, trash, clock });
      const file: LocalItem = { ...ITEM, kind, name, body: bytes };
      await items.put(file);

      // Act
      await items.put({ ...file, trashedAt: TRASHED_AT });

      // Assert
      expect(await paths(vault)).toEqual([]);
      expect(await trash.read(ITEM.itemId)).toEqual(bytes);
      expect((await items.get(ITEM.itemId))?.body).toEqual(bytes);
    },
  );

  it('given a note in the Trash, when put back out of it, then its file returns to its path and leaves the Trash area', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });
    await items.put({ ...NOTE, trashedAt: TRASHED_AT });

    // Act
    await items.put({ ...NOTE, trashedAt: null });

    // Assert
    expect(decoder.decode(await vault.read('Projects/Groceries.md'))).toBe('milk\n');
    expect(await paths(trash)).toEqual([]);
    expect(await items.itemAt('Projects/Groceries.md')).toBe(NOTE.itemId);
  });

  it('given the last note of a folder, when put in the Trash, then the emptied folder goes, unless a folder item keeps it', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });
    const kept: LocalItem = { ...NOTE, itemId: 'b2222222-0000-4000-8000-000000000000', name: 'Kept/Note.md' };
    await items.put(NOTE);
    await items.put(kept);
    await items.put({
      ...ITEM,
      itemId: 'c3333333-0000-4000-8000-000000000000',
      kind: 'folder',
      name: 'Kept',
      body: new Uint8Array(),
    });

    // Act
    await items.put({ ...NOTE, trashedAt: TRASHED_AT });
    await items.put({ ...kept, trashedAt: TRASHED_AT });

    // Assert
    expect(await vault.removeFolder('Projects')).toBe(false);
    await expect(vault.write('Kept', encoder.encode('x'))).rejects.toThrow();
  });

  it('given a folder item, when put in the Trash, then it is no longer listed and its folder goes once empty', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });
    const folder: LocalItem = { ...ITEM, kind: 'folder', name: 'Empty', body: new Uint8Array() };
    await items.put(folder);

    // Act
    await items.put({ ...folder, trashedAt: TRASHED_AT });

    // Assert
    expect(await items.folders()).toEqual([]);
    expect(await vault.removeFolder('Empty')).toBe(false);
    expect(await paths(trash)).toEqual([]);
  });

  it('given a note in the Trash arriving from another device, when put, then it goes only to the Trash area', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });

    // Act
    await items.put({ ...NOTE, trashedAt: TRASHED_AT, revision: '9', pending: false });

    // Assert
    expect(await paths(vault)).toEqual([]);
    expect(await paths(trash)).toEqual([NOTE.itemId]);
  });

  it('given notes in the Trash kept in the database by an earlier version, when the items are first used, then their bodies move to the Trash area', async () => {
    // Arrange
    await store.db.insert(syncItem).values({
      itemId: NOTE.itemId,
      kind: 'note',
      contentKeyId: NOTE.contentKeyId,
      name: NOTE.name,
      body: toBase64(NOTE.body),
      trashedAt: TRASHED_AT.getTime(),
      revision: '3',
      baseName: NOTE.name,
      baseBody: toBase64(NOTE.body),
      pending: 0,
      changedAt: NOTE.changedAt.getTime(),
      rejection: null,
      failure: null,
    });
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });

    // Act
    await items.states();

    // Assert
    expect(decoder.decode(await trash.read(NOTE.itemId))).toBe('milk\n');
    expect((await rowOf(NOTE.itemId))?.body).toBeNull();
    expect(await paths(vault)).toEqual([]);
  });

  it('given a trashing stopped after its record and before its file left, when the items are first used, then the file leaves', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });
    await items.put(NOTE);
    await trash.write(NOTE.itemId, NOTE.body);
    await store.db.update(syncItem).set({ trashedAt: TRASHED_AT.getTime() }).where(eq(syncItem.itemId, NOTE.itemId));
    const again = new RecordStoreSyncItems(store, { vault, trash, clock });

    // Act
    await again.states();

    // Assert
    expect(await paths(vault)).toEqual([]);
    expect(await store.db.select().from(vaultFile)).toEqual([]);
    expect(decoder.decode((await again.get(NOTE.itemId))?.body)).toBe('milk\n');
  });

  it('given a file in the Trash area that no item in the Trash holds, when the items are first used, then it is removed', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });
    await items.put(NOTE);
    await trash.write(NOTE.itemId, NOTE.body);
    await trash.write('d4444444-0000-4000-8000-000000000000', encoder.encode('left behind'));
    const again = new RecordStoreSyncItems(store, { vault, trash, clock });

    // Act
    await again.states();

    // Assert
    expect(await paths(trash)).toEqual([]);
    expect(decoder.decode(await vault.read('Projects/Groceries.md'))).toBe('milk\n');
  });

  it('given an attachment in the Trash whose copy there is gone, when the waiting changes are read, then it waits rather than upload nothing', async () => {
    // Arrange
    const items = new RecordStoreSyncItems(store, { vault, trash, clock });
    const file: LocalItem = { ...ITEM, kind: 'attachment', name: 'scan.png', body: new Uint8Array([1, 2]) };
    await items.put({ ...file, trashedAt: TRASHED_AT });
    await trash.delete(ITEM.itemId);

    // Act
    const pending = await items.pending();

    // Assert
    expect(pending).toEqual([]);
    expect((await items.get(ITEM.itemId))?.body).toEqual(new Uint8Array());
  });

  it.each(['keep-files', 'delete-files'] as const)(
    'given items in the Trash, when cleared (%s), then the Trash area is emptied',
    async (onClear) => {
      // Arrange
      const items = new RecordStoreSyncItems(store, { vault, trash, clock, onClear });
      await items.put({ ...NOTE, trashedAt: TRASHED_AT });

      // Act
      await items.clear();

      // Assert
      expect(await paths(trash)).toEqual([]);
      expect(await items.states()).toEqual([]);
    },
  );
});
