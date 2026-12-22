import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import {
  changeSubscriptionRecord,
  readSubscriptionRecord,
  SUBSCRIPTION_KIND,
  writeSubscriptionRecord,
} from '../calendar/subscription-records';
import { loadSodium } from '../crypto/sodium';
import type { AccountDevice } from '../devices/devices';
import { VaultLockedError } from '../pairing/errors';
import { RemoteUnavailableError } from '../remotes/errors';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import type { RecordStore } from '../storage/record-store';
import { randomKey } from '../vault/vault-crypto';
import {
  ItemNotInTrashError,
  SyncEngine,
  type ContentKeyRing,
  type DeletionRefusal,
  type RemoteChange,
} from './sync-engine';
import { RecordStoreSyncItems } from './sync-items';

// Deleting permanently (UC-52): an item in the Trash leaves the remote and every device for good.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const TEXT = new TextEncoder();
const T = new Date('2026-12-05T11:00:00.000Z');

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Vault {
  remote: MemoryRemote;
  ring: ContentKeyRing;
  clock: FakeClock;
}

async function vault(): Promise<Vault> {
  return {
    remote: new MemoryRemote(),
    ring: { keys: new Map([[PERSONAL, await randomKey()]]), personalKeyId: PERSONAL },
    clock: new FakeClock(new Date('2026-12-05T10:00:00.000Z')),
  };
}

interface Device {
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  vault: MemoryVaultStore;
  trash: MemoryVaultStore;
  store: RecordStore;
  /** The same device started again over the same records and folders: what a restart reads. */
  restart: () => Device;
}

async function device({ remote, ring, clock }: Vault, name: string): Promise<Device> {
  const sodium = await loadSodium();
  const keys = sodium.crypto_sign_keypair();
  const listed: AccountDevice = {
    id: crypto.randomUUID(),
    name,
    platform: 'Linux',
    client: 'App',
    kind: 'Full',
    projects: null,
    signedInAt: clock.now(),
    lastActiveAt: clock.now(),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey: keys.publicKey,
  };
  remote.addDevice(listed);
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const vaultStore = new MemoryVaultStore(clock);
  const trash = new MemoryVaultStore(clock);
  const make = (): Device => {
    const items = new RecordStoreSyncItems(store, { vault: vaultStore, trash, clock });
    const engine = new SyncEngine({
      remote: () => remote,
      items: () => Promise.resolve(items),
      keys: () => Promise.resolve(ring),
      device: () => Promise.resolve({ id: listed.id, signingPrivateKey: keys.privateKey }),
      clock,
      retryMs: 60_000,
      pushDelayMs: 0,
    });
    return { engine, items, vault: vaultStore, trash, store, restart: make };
  };
  return make();
}

const note = (name: string, text: string) => ({ kind: 'note', name, body: TEXT.encode(text) });

/** A note both devices hold in the Trash, synced. */
async function trashedOnBoth() {
  const shared = await vault();
  const laptop = await device(shared, 'Laptop');
  const phone = await device(shared, 'Phone');
  const { itemId } = await laptop.engine.save(note('Projects/Idea.md', '# Idea\n'));
  await laptop.engine.setTrashed(itemId, T);
  await laptop.engine.sync();
  await phone.engine.sync();
  return { shared, laptop, phone, itemId };
}

describe('SyncEngine deleting permanently (UC-52)', () => {
  it('given a note in the Trash on both devices, when deleted permanently on one and both sync, then the remote, both records and both Trash areas hold nothing of it', async () => {
    // Arrange
    const { shared, laptop, phone, itemId } = await trashedOnBoth();
    const heard: RemoteChange[] = [];
    phone.engine.onRemoteChange((change) => heard.push(change));

    // Act
    const deleting = await laptop.engine.deletePermanently(itemId);
    const report = await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(deleting).toEqual({ itemId, kind: 'note', name: 'Projects/Idea.md', removed: false });
    expect(report).toMatchObject({ pending: 0, state: { status: 'synced', pending: 0 } });
    expect(shared.remote.calls.filter((call) => call.method === 'deleteItem')).toEqual([
      { method: 'deleteItem', args: [itemId] },
    ]);
    expect(await shared.remote.getItem(itemId)).toBeNull();
    for (const each of [laptop, phone]) {
      expect(await each.items.get(itemId)).toBeNull();
      expect(await each.trash.list()).toEqual([]);
      expect(await each.vault.list()).toEqual([]);
    }
    expect(heard).toEqual([
      {
        itemId,
        kind: 'note',
        name: 'Projects/Idea.md',
        by: 'another device',
        trashed: true,
        cameBack: false,
        deleted: true,
      },
    ]);
  });

  it('given a deletion asked for, when it has not run yet, then the item leaves the Trash at once and counts as a change waiting', async () => {
    // Arrange
    const { laptop, itemId } = await trashedOnBoth();

    // Act
    await laptop.engine.deletePermanently(itemId);

    // Assert
    expect(await laptop.items.trashed()).toEqual([]);
    expect(laptop.engine.state.pending).toBe(1);
    expect(await laptop.items.get(itemId)).toMatchObject({ deleting: true, pending: true });
  });

  it('given a note never uploaded, when deleted permanently, then it is removed at once and nothing is sent', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('Draft.md', 'x'));
    await laptop.engine.setTrashed(itemId, T);

    // Act
    const deleted = await laptop.engine.deletePermanently(itemId);
    await laptop.engine.sync();

    // Assert
    expect(deleted).toEqual({ itemId, kind: 'note', name: 'Draft.md', removed: true });
    expect(await laptop.items.get(itemId)).toBeNull();
    expect(await laptop.trash.list()).toEqual([]);
    expect(shared.remote.calls.some((call) => call.method === 'putItem' || call.method === 'deleteItem')).toBe(false);
  });

  it.each([
    ['in the Trash', true],
    ['before it went to the Trash', false],
  ])(
    'given a note never uploaded, when deleted permanently while its first upload (%s) is in flight, then the remote ends without it and it does not come back',
    async (_, trashedFirst) => {
      // Arrange
      const shared = await vault();
      const laptop = await device(shared, 'Laptop');
      const { itemId } = await laptop.engine.save(note('Draft.md', 'x'));
      if (trashedFirst) {
        await laptop.engine.setTrashed(itemId, T);
      }
      const putItem = shared.remote.putItem.bind(shared.remote);
      let deleted: unknown = null;
      vi.spyOn(shared.remote, 'putItem').mockImplementationOnce(async (upload) => {
        if (!trashedFirst) {
          await laptop.engine.setTrashed(itemId, T);
        }
        deleted = await laptop.engine.deletePermanently(itemId);
        return putItem(upload);
      });

      // Act
      await laptop.engine.sync();
      const settled = await laptop.engine.sync();

      // Assert
      expect(deleted).toMatchObject({ itemId, removed: false });
      expect(settled).toMatchObject({ pending: 0, state: { status: 'synced' } });
      expect(await shared.remote.getItem(itemId)).toBeNull();
      expect(await laptop.items.get(itemId)).toBeNull();
      expect(await laptop.items.trashed()).toEqual([]);
      expect(await laptop.trash.list()).toEqual([]);
    },
  );

  it('given a note never uploaded, when deleted permanently after the push read it and before its upload left, then the remote ends without it and it does not come back', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('Draft.md', 'x'));
    await laptop.engine.setTrashed(itemId, T);
    const pending = laptop.items.pending.bind(laptop.items);
    let deleted: unknown = null;
    vi.spyOn(laptop.items, 'pending').mockImplementationOnce(async () => {
      const read = await pending();
      deleted = await laptop.engine.deletePermanently(itemId);
      return read;
    });

    // Act
    await laptop.engine.sync();
    const settled = await laptop.engine.sync();

    // Assert
    expect(deleted).toMatchObject({ itemId });
    expect(settled).toMatchObject({ pending: 0, state: { status: 'synced' } });
    expect(await shared.remote.getItem(itemId)).toBeNull();
    expect(await laptop.items.get(itemId)).toBeNull();
    expect(await laptop.items.trashed()).toEqual([]);
  });

  it('given the device offline, when deleted permanently, then the deletion waits, outlives a restart, and runs once the connection returns (AF-01)', async () => {
    // Arrange
    const { shared, laptop, phone, itemId } = await trashedOnBoth();
    shared.remote.failNext('listChanges', new RemoteUnavailableError());

    // Act
    await laptop.engine.deletePermanently(itemId);
    const offline = await laptop.engine.sync();
    const restarted = laptop.restart();
    const online = await restarted.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(offline).toMatchObject({ pending: 1, state: { status: 'offline' } });
    expect(online).toMatchObject({ pending: 0, state: { status: 'synced' } });
    expect(await shared.remote.getItem(itemId)).toBeNull();
    expect(await restarted.items.get(itemId)).toBeNull();
    expect(await phone.items.get(itemId)).toBeNull();
    expect(await restarted.trash.list()).toEqual([]);
  });

  it('given a note put in the Trash and deleted permanently while offline, when the connection returns, then its Trash change uploads first, then the deletion', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('Idea.md', 'x'));
    await laptop.engine.sync();

    // Act
    await laptop.engine.setTrashed(itemId, T);
    await laptop.engine.deletePermanently(itemId);
    await laptop.engine.sync();

    // Assert
    expect(shared.remote.calls.map((call) => call.method).filter((method) => method.endsWith('Item'))).toEqual([
      'putItem',
      'putItem',
      'deleteItem',
    ]);
    expect(await shared.remote.getItem(itemId)).toBeNull();
    expect(await laptop.items.get(itemId)).toBeNull();
  });

  it('given the note restored on another device after this one last pulled, when the deletion is sent, then it is refused, the note comes back here, and the device hears it was restored', async () => {
    // Arrange
    const { laptop, phone, itemId } = await trashedOnBoth();
    const refused: DeletionRefusal[] = [];
    phone.engine.onDeletionRefused((refusal) => refused.push(refusal));
    await phone.engine.deletePermanently(itemId);
    await laptop.engine.setTrashed(itemId, null);
    await laptop.engine.sync();

    // Act: the push meets the restore the pull did not see.
    await phone.engine.push();
    await phone.engine.sync();

    // Assert
    expect(refused).toEqual([{ itemId, kind: 'note', name: 'Projects/Idea.md' }]);
    expect(await phone.items.get(itemId)).toMatchObject({ trashedAt: null, pending: false });
    expect(await phone.items.get(itemId)).not.toHaveProperty('deleting');
    expect(new TextDecoder().decode(await phone.vault.read('Projects/Idea.md'))).toBe('# Idea\n');
  });

  it('given the note restored on another device, when the deleting device pulls the restore before it pushes, then the deletion is dropped and the device hears it was restored', async () => {
    // Arrange
    const { shared, laptop, phone, itemId } = await trashedOnBoth();
    const refused: DeletionRefusal[] = [];
    phone.engine.onDeletionRefused((refusal) => refused.push(refusal));
    await phone.engine.deletePermanently(itemId);
    await laptop.engine.setTrashed(itemId, null);
    await laptop.engine.sync();

    // Act
    await phone.engine.sync();

    // Assert
    expect(shared.remote.calls.some((call) => call.method === 'deleteItem')).toBe(false);
    expect(refused).toEqual([{ itemId, kind: 'note', name: 'Projects/Idea.md' }]);
    expect(await phone.items.get(itemId)).toMatchObject({ trashedAt: null, pending: false });
    expect(await phone.items.trashed()).toEqual([]);
  });

  it('given a note restored here while offline and deleted permanently on another device, when this one uploads, then the deletion wins and it is gone here too', async () => {
    // Arrange
    const { laptop, phone, itemId } = await trashedOnBoth();
    await phone.engine.setTrashed(itemId, null);
    await laptop.engine.deletePermanently(itemId);
    await laptop.engine.sync();

    // Act: the upload, before any pull, finds the item gone.
    await phone.engine.push();

    // Assert
    expect(await phone.items.get(itemId)).toBeNull();
    expect(await phone.vault.list()).toEqual([]);
    expect(phone.engine.state.pending).toBe(0);
  });

  it('given a note out of the Trash here when its deletion arrives, when the device pulls, then it leaves the vault folder too', async () => {
    // Arrange
    const { laptop, phone, itemId } = await trashedOnBoth();
    await phone.engine.setTrashed(itemId, null);
    await laptop.engine.deletePermanently(itemId);
    await laptop.engine.sync();

    // Act
    await phone.engine.sync();

    // Assert
    expect(await phone.items.get(itemId)).toBeNull();
    expect(await phone.vault.list()).toEqual([]);
    expect(phone.engine.state).toMatchObject({ status: 'synced', pending: 0 });
  });

  it('given an agent device, when its deletion is sent, then it is refused and waits, failing (AF-03)', async () => {
    // Arrange
    const { shared, laptop, itemId } = await trashedOnBoth();
    await laptop.engine.deletePermanently(itemId);
    shared.remote.failNext('deleteItem', new AgentDeviceRefusedError());

    // Act
    const report = await laptop.engine.sync();

    // Assert
    expect(report.state).toMatchObject({ status: 'failing', pending: 1, failure: { reason: 'agent-refused' } });
    expect(await shared.remote.getItem(itemId)).not.toBeNull();
  });

  it('given no such item, an item out of the Trash, or a locked vault, when deleted permanently, then nothing is', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('Live.md', 'x'));
    const locked = new SyncEngine({
      remote: () => shared.remote,
      items: () => Promise.resolve(laptop.items),
      keys: () => Promise.resolve(null),
      device: () => Promise.resolve(null),
    });

    // Act
    const missing = await laptop.engine.deletePermanently('d4444444-0000-4000-8000-000000000000');

    // Assert
    expect(missing).toBeNull();
    await expect(laptop.engine.deletePermanently(itemId)).rejects.toBeInstanceOf(ItemNotInTrashError);
    await laptop.engine.setTrashed(itemId, T);
    await expect(locked.deletePermanently(itemId)).rejects.toBeInstanceOf(VaultLockedError);
    expect(await laptop.items.get(itemId)).toMatchObject({ trashedAt: T });
    expect(await laptop.items.get(itemId)).not.toHaveProperty('deleting');
  });
});

// FR-SY-27 extended (UC-52): a device holding an item out of its Trash with a change to its body or name not uploaded
// yet keeps that version as a new item when it learns the item was deleted permanently; without such a change it
// removes the item, as from its Trash.
describe('SyncEngine keeping a change a permanent deletion met (UC-52, FR-SY-27)', () => {
  /** A note both devices hold live; the laptop then deletes it to the Trash and permanently, and syncs. */
  async function deletedOnLaptop(path = 'Projects/Idea.md', id?: string) {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save({
      ...note(path, '# Idea\n'),
      ...(id === undefined ? {} : { itemId: id }),
    });
    await laptop.engine.sync();
    await phone.engine.sync();
    const deleteOnLaptop = async () => {
      await laptop.engine.setTrashed(itemId, T);
      await laptop.engine.sync();
      await laptop.engine.deletePermanently(itemId);
      await laptop.engine.sync();
    };
    return { shared, laptop, phone, itemId, deleteOnLaptop };
  }

  const read = (body: Uint8Array | undefined) => new TextDecoder().decode(body);

  it('given a note edited here and not uploaded, when the feed says it was deleted permanently, then the edit is kept as a new item at the same path, uploaded, and the device hears it came back', async () => {
    // Arrange
    const { shared, laptop, phone, itemId, deleteOnLaptop } = await deletedOnLaptop();
    await phone.engine.save({ ...note('Projects/Idea.md', '# Idea, edited\n'), itemId });
    await deleteOnLaptop();
    const heard: RemoteChange[] = [];
    phone.engine.onRemoteChange((change) => heard.push(change));

    // Act
    const report = await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(report.state).toMatchObject({ status: 'synced', pending: 0 });
    expect(await phone.items.get(itemId)).toBeNull();
    const kept = (await phone.items.all()).find((item) => item.name === 'Projects/Idea.md');
    expect(kept).toMatchObject({ kind: 'note', contentKeyId: PERSONAL, trashedAt: null, pending: false });
    expect(kept?.itemId).not.toBe(itemId);
    expect(read(await phone.vault.read('Projects/Idea.md'))).toBe('# Idea, edited\n');
    expect(await shared.remote.getItem(kept?.itemId ?? '')).not.toBeNull();
    expect(await shared.remote.getItem(itemId)).toBeNull();
    expect(read(await laptop.vault.read('Projects/Idea.md'))).toBe('# Idea, edited\n');
    expect(heard).toEqual([
      {
        itemId: kept?.itemId,
        kind: 'note',
        name: 'Projects/Idea.md',
        by: 'another device',
        trashed: false,
        cameBack: true,
        keptFrom: itemId,
      },
    ]);
  });

  it('given a note edited here, when its upload is refused as deleted permanently (410), then the edit is kept as a new item the same way, in the same push', async () => {
    // Arrange
    const { shared, phone, itemId, deleteOnLaptop } = await deletedOnLaptop();
    await phone.engine.save({ ...note('Projects/Idea.md', '# Idea, edited\n'), itemId });
    await deleteOnLaptop();
    const heard: RemoteChange[] = [];
    phone.engine.onRemoteChange((change) => heard.push(change));

    // Act
    const report = await phone.engine.push();

    // Assert
    expect(report.state).toMatchObject({ pending: 0 });
    expect(await phone.items.get(itemId)).toBeNull();
    const kept = (await phone.items.all()).find((item) => item.name === 'Projects/Idea.md');
    expect(kept).toMatchObject({ pending: false, trashedAt: null });
    expect(await shared.remote.getItem(kept?.itemId ?? '')).not.toBeNull();
    expect(heard.map((change) => [change.keptFrom, change.cameBack, change.name])).toEqual([
      [itemId, true, 'Projects/Idea.md'],
    ]);
  });

  it('given a note renamed here and not uploaded, when it was deleted permanently, then it is kept under its new name', async () => {
    // Arrange
    const { phone, itemId, deleteOnLaptop } = await deletedOnLaptop();
    await phone.engine.rename(itemId, 'Projects/Renamed.md');
    await deleteOnLaptop();

    // Act
    await phone.engine.sync();

    // Assert
    expect(await phone.items.get(itemId)).toBeNull();
    expect((await phone.items.all()).map((item) => item.name)).toEqual(['Projects/Renamed.md']);
  });

  /**
   * The phone edits Idea.md while the laptop deletes it to the Trash, makes another Idea.md, then deletes the first
   * permanently; the two items' identifiers are given, since where two items meet at one path the greater yields.
   */
  async function pathTakenMeanwhile(deletedId: string, newId: string) {
    const { laptop, phone, itemId } = await deletedOnLaptop('Idea.md', deletedId);
    await phone.engine.save({ ...note('Idea.md', 'edited on the phone\n'), itemId });
    await laptop.engine.setTrashed(itemId, T);
    await laptop.engine.sync();
    await laptop.engine.save({ ...note('Idea.md', 'a new idea on the laptop\n'), itemId: newId });
    await laptop.engine.sync();
    await laptop.engine.deletePermanently(itemId);
    await laptop.engine.sync();
    return { laptop, phone, itemId };
  }

  it('given its path taken by another note since, when an edit is kept, then the kept note takes a numbered name and the other keeps its own', async () => {
    // Arrange
    const { laptop, phone, itemId } = await pathTakenMeanwhile(
      'ffffffff-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
    );

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const each of [phone, laptop]) {
      expect(read(await each.vault.read('Idea.md'))).toBe('a new idea on the laptop\n');
      expect(read(await each.vault.read('Idea 1.md'))).toBe('edited on the phone\n');
      const kept = (await each.items.all()).find((item) => item.name === 'Idea 1.md');
      expect(kept?.itemId).not.toBe(itemId);
    }
    expect(phone.engine.state).toMatchObject({ status: 'synced', pending: 0 });
  });

  it('given the other note at its path with the greater identifier, when an edit is kept, then that one yields, and both devices settle on the same names', async () => {
    // Arrange
    const { laptop, phone } = await pathTakenMeanwhile(
      '00000000-0000-4000-8000-000000000001',
      'ffffffff-0000-4000-8000-000000000002',
    );

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const each of [phone, laptop]) {
      expect(read(await each.vault.read('Idea.md'))).toBe('edited on the phone\n');
      expect(read(await each.vault.read('Idea 1.md'))).toBe('a new idea on the laptop\n');
    }
    expect(phone.engine.state).toMatchObject({ status: 'synced', pending: 0 });
  });

  it('given a note in the Trash here under the name an edit is kept at, when it is kept, then it keeps that name: the Trash holds no path', async () => {
    // Arrange
    const { phone, itemId, deleteOnLaptop } = await deletedOnLaptop();
    const draft = await phone.engine.save(note('Projects/Draft.md', 'a draft\n'));
    await phone.engine.setTrashed(draft.itemId, T);
    await phone.engine.save({ ...note('Projects/Draft.md', '# Idea, edited\n'), itemId });
    await deleteOnLaptop();

    // Act
    await phone.engine.sync();

    // Assert
    expect(read(await phone.vault.read('Projects/Draft.md'))).toBe('# Idea, edited\n');
    expect(await phone.items.get(draft.itemId)).toMatchObject({ name: 'Projects/Draft.md' });
  });

  it('given a note removed here as deleted permanently, when its content key is asked, then it is the one the note used, for an edit still open to be kept in', async () => {
    // Arrange
    const { phone, itemId, deleteOnLaptop } = await deletedOnLaptop();
    await deleteOnLaptop();
    const before = phone.engine.contentKeyOfDeleted(itemId);

    // Act
    await phone.engine.sync();

    // Assert
    expect(before).toBeNull();
    expect(phone.engine.contentKeyOfDeleted(itemId)).toBe(PERSONAL);
    expect(phone.engine.contentKeyOfDeleted('00000000-0000-4000-8000-00000000000f')).toBeNull();
  });

  it.each([
    ['a drawing drawn on here', 'drawing', 'Sketch.excalidraw', { restored: false, changed: true }],
    ['a drawing restored and drawn on here', 'drawing', 'Sketch.excalidraw', { restored: true, changed: true }],
    ['a file restored and replaced here', 'attachment', 'scan.png', { restored: true, changed: true }],
    ['a drawing only restored here', 'drawing', 'Sketch.excalidraw', { restored: true, changed: false }],
    ['a file only restored here', 'attachment', 'scan.png', { restored: true, changed: false }],
  ])(
    'given %s and not uploaded, when it was deleted permanently, then it is kept as a new item only when its body changed',
    async (_case, kind, name, { restored, changed }) => {
      // Arrange
      const shared = await vault();
      const laptop = await device(shared, 'Laptop');
      const phone = await device(shared, 'Phone');
      const { itemId } = await laptop.engine.save({ kind, name, body: TEXT.encode('as it was') });
      await laptop.engine.sync();
      await phone.engine.sync();
      await laptop.engine.setTrashed(itemId, T);
      await laptop.engine.sync();
      if (restored) {
        await phone.engine.sync();
        await phone.engine.setTrashed(itemId, null);
      }
      if (changed) {
        await phone.engine.save({ itemId, kind, name, body: TEXT.encode('changed here') });
      }
      await laptop.engine.deletePermanently(itemId);
      await laptop.engine.sync();

      // Act
      await phone.engine.sync();

      // Assert
      expect(await phone.items.get(itemId)).toBeNull();
      expect((await phone.items.all()).map((item) => [item.kind, item.name])).toEqual(changed ? [[kind, name]] : []);
      expect(await phone.vault.list()).toHaveLength(changed ? 1 : 0);
      if (changed) {
        expect(read(await phone.vault.read(name))).toBe('changed here');
      }
    },
  );

  it('given a note held here with no change waiting, when it was deleted permanently, then it is removed as before and nothing comes back', async () => {
    // Arrange
    const { shared, phone, itemId, deleteOnLaptop } = await deletedOnLaptop();
    await deleteOnLaptop();
    const heard: RemoteChange[] = [];
    phone.engine.onRemoteChange((change) => heard.push(change));

    // Act
    await phone.engine.sync();

    // Assert
    expect(await phone.items.all()).toEqual([]);
    expect(await phone.vault.list()).toEqual([]);
    expect((await shared.remote.listChanges(null)).changes.filter((change) => change.deleted !== true)).toEqual([]);
    expect(heard.map((change) => [change.itemId, change.deleted, change.keptFrom])).toEqual([
      [itemId, true, undefined],
    ]);
  });

  it('given a folder deleted with two notes, one edited here, when the deletion arrives, then only the edited note comes back, its folder made again', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const folder = await laptop.engine.save({ kind: 'folder', name: 'Work', body: new Uint8Array() });
    const a = await laptop.engine.save(note('Work/A.md', 'a\n'));
    const b = await laptop.engine.save(note('Work/B.md', 'b\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.engine.save({ ...note('Work/A.md', 'a, edited\n'), itemId: a.itemId });
    for (const each of [folder, a, b]) {
      await laptop.engine.setTrashed(each.itemId, T);
    }
    await laptop.engine.sync();
    for (const each of [folder, a, b]) {
      await laptop.engine.deletePermanently(each.itemId);
    }
    await laptop.engine.sync();

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const each of [phone, laptop]) {
      expect((await each.vault.list()).map((entry) => entry.path)).toEqual(['Work/A.md']);
      expect(read(await each.vault.read('Work/A.md'))).toBe('a, edited\n');
      expect((await each.items.all()).map((item) => [item.kind, item.name])).toEqual([['note', 'Work/A.md']]);
    }
  });

  it('given a record changed here and not uploaded, when it was deleted permanently, then it is removed: no record kind is kept yet', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save({ kind: 'pin', name: 'pin', body: TEXT.encode('{"fields":{}}') });
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.engine.save({ itemId, kind: 'pin', name: 'pin', body: TEXT.encode('{"fields":{"x":{"v":1,"t":1}}}') });
    await laptop.engine.setTrashed(itemId, T);
    await laptop.engine.sync();
    await laptop.engine.deletePermanently(itemId);
    await laptop.engine.sync();

    // Act
    await phone.engine.sync();

    // Assert
    expect(await phone.items.all()).toEqual([]);
  });
});

describe('SyncEngine after the daily purge (UC-53)', () => {
  const DAY = 86_400_000;
  const read = (body: Uint8Array | undefined) => new TextDecoder().decode(body);

  /** What the server's job does once a day: deletes what has been in the Trash more than 30 days, asked by no device. */
  const purge = ({ remote, clock }: Vault) => remote.purgeTrash(new Date(clock.now().getTime() - 30 * DAY));

  it('given a note in the Trash on both devices for more than 30 days, when the purge deletes it and both sync, then neither holds anything of it and each hears another device deleted it', async () => {
    // Arrange
    const { shared, laptop, phone, itemId } = await trashedOnBoth();
    shared.clock.advance(31 * DAY);
    const heard: [string, RemoteChange][] = [];
    laptop.engine.onRemoteChange((change) => heard.push(['laptop', change]));
    phone.engine.onRemoteChange((change) => heard.push(['phone', change]));

    // Act
    const purged = purge(shared);
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(purged).toEqual([itemId]);
    for (const each of [laptop, phone]) {
      expect(await each.items.get(itemId)).toBeNull();
      expect(await each.trash.list()).toEqual([]);
      expect(await each.vault.list()).toEqual([]);
    }
    const deleted = {
      itemId,
      kind: 'note',
      name: 'Projects/Idea.md',
      by: 'another device',
      trashed: true,
      cameBack: false,
      deleted: true,
    };
    expect(heard).toEqual([
      ['laptop', deleted],
      ['phone', deleted],
    ]);
    expect(shared.remote.calls.filter((call) => call.method === 'deleteItem')).toEqual([]);
  });

  it('given a note in the Trash for less than 30 days, when the purge runs and both sync, then it stays in both Trash areas', async () => {
    // Arrange
    const { shared, laptop, phone, itemId } = await trashedOnBoth();
    shared.clock.advance(29 * DAY);

    // Act
    const purged = purge(shared);
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(purged).toEqual([]);
    for (const each of [laptop, phone]) {
      expect(await each.items.get(itemId)).toMatchObject({ trashedAt: T });
      expect(await each.trash.list()).toHaveLength(1);
    }
  });

  /** A note both devices hold; the laptop puts it in the Trash and syncs while the phone, offline, keeps it. */
  async function trashedWhileThePhoneWasAway() {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('Projects/Idea.md', '# Idea\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.setTrashed(itemId, T);
    await laptop.engine.sync();
    return { shared, laptop, phone, itemId };
  }

  it('given a note edited on a device away for more than 30 days, when the feed says the purge deleted it, then the edit is kept as a new item at its path (FR-SY-28)', async () => {
    // Arrange
    const { shared, laptop, phone, itemId } = await trashedWhileThePhoneWasAway();
    await phone.engine.save({ ...note('Projects/Idea.md', '# Idea, edited away\n'), itemId });
    shared.clock.advance(31 * DAY);
    purge(shared);
    const heard: RemoteChange[] = [];
    phone.engine.onRemoteChange((change) => heard.push(change));

    // Act
    const report = await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(report.state).toMatchObject({ status: 'synced', pending: 0 });
    expect(await phone.items.get(itemId)).toBeNull();
    const kept = (await phone.items.all()).find((item) => item.name === 'Projects/Idea.md');
    expect(kept).toMatchObject({ kind: 'note', trashedAt: null, pending: false });
    expect(kept?.itemId).not.toBe(itemId);
    expect(await shared.remote.getItem(itemId)).toBeNull();
    expect(read(await laptop.vault.read('Projects/Idea.md'))).toBe('# Idea, edited away\n');
    expect(await laptop.trash.list()).toEqual([]);
    expect(heard.map((change) => [change.keptFrom, change.cameBack, change.by, change.name])).toEqual([
      [itemId, true, 'another device', 'Projects/Idea.md'],
    ]);
  });

  it('given a note edited on a device away for more than 30 days, when its upload meets the purge (410), then the edit is kept as a new item the same way (FR-SY-28)', async () => {
    // Arrange
    const { shared, phone, itemId } = await trashedWhileThePhoneWasAway();
    await phone.engine.save({ ...note('Projects/Idea.md', '# Idea, edited away\n'), itemId });
    shared.clock.advance(31 * DAY);
    purge(shared);
    const heard: RemoteChange[] = [];
    phone.engine.onRemoteChange((change) => heard.push(change));

    // Act
    const report = await phone.engine.push();

    // Assert
    expect(report.state).toMatchObject({ pending: 0 });
    expect(await phone.items.get(itemId)).toBeNull();
    const kept = (await phone.items.all()).find((item) => item.name === 'Projects/Idea.md');
    expect(kept).toMatchObject({ pending: false, trashedAt: null });
    expect(await shared.remote.getItem(kept?.itemId ?? '')).not.toBeNull();
    expect(heard.map((change) => [change.keptFrom, change.cameBack])).toEqual([[itemId, true]]);
  });
});

describe('SyncEngine removing a calendar subscription (UC-44, the owner’s decisions of 2026-12-10)', () => {
  // A subscription is deleted at once, through the permanent deletion: never kept in the Trash, and its removal wins over
  // another device's change not synced yet, which FR-SY-27 and FR-SY-28 do not keep. A device that finds it in the Trash,
  // removed elsewhere while the deletion is on its way, takes it as removed.

  const record = (name: string) =>
    writeSubscriptionRecord(
      { name, address: 'https://calendar.example/private/team.ics', color: 'blue', createdAt: 1 },
      1,
    );

  /** A subscription both devices hold, synced. */
  async function subscribedOnBoth() {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save({
      kind: SUBSCRIPTION_KIND,
      name: SUBSCRIPTION_KIND,
      body: record('Team'),
    });
    await laptop.engine.sync();
    await phone.engine.sync();
    const removeOn = async (on: Device) => {
      await on.engine.setTrashed(itemId, T);
      await on.engine.deletePermanently(itemId);
    };
    const renameOn = async (on: Device) => {
      const held = await on.items.get(itemId);
      await on.engine.save({
        itemId,
        kind: SUBSCRIPTION_KIND,
        name: SUBSCRIPTION_KIND,
        body: changeSubscriptionRecord(held?.body ?? new Uint8Array(), { name: 'Work', color: 'red' }, 2),
      });
    };
    return { shared, laptop, phone, itemId, removeOn, renameOn };
  }

  async function goneEverywhere(shared: Vault, itemId: string, ...devices: Device[]) {
    expect(await shared.remote.getItem(itemId)).toBeNull();
    for (const each of devices) {
      expect(await each.items.all()).toEqual([]);
      expect(await each.items.trashed()).toEqual([]);
      expect(each.engine.state.pending).toBe(0);
    }
  }

  it('given a subscription renamed on the phone and not synced, when the laptop’s removal reached the server first, then the phone drops it and its rename: nothing is kept as a new item', async () => {
    // Arrange
    const { shared, laptop, phone, itemId, removeOn, renameOn } = await subscribedOnBoth();
    await renameOn(phone);
    await removeOn(laptop);
    await laptop.engine.sync();
    const heard: RemoteChange[] = [];
    phone.engine.onRemoteChange((change) => heard.push(change));

    // Act
    await phone.engine.sync();

    // Assert
    await goneEverywhere(shared, itemId, laptop, phone);
    expect(heard.map((change) => [change.itemId, change.deleted, change.cameBack])).toEqual([[itemId, true, false]]);
  });

  it('given a subscription renamed on the phone, when its upload meets the removal (410), then the rename is dropped the same way', async () => {
    // Arrange
    const { shared, laptop, phone, itemId, removeOn, renameOn } = await subscribedOnBoth();
    await renameOn(phone);
    await removeOn(laptop);
    await laptop.engine.sync();

    // Act
    await phone.engine.push();

    // Assert
    await goneEverywhere(shared, itemId, laptop, phone);
  });

  it('given the phone’s rename synced before the laptop pulled, when the laptop’s removal syncs, then the removal still wins: its Trash change goes on the rename, then the deletion', async () => {
    // Arrange
    const { shared, laptop, phone, itemId, removeOn, renameOn } = await subscribedOnBoth();
    const refused: DeletionRefusal[] = [];
    laptop.engine.onDeletionRefused((refusal) => refused.push(refusal));
    await removeOn(laptop);
    await renameOn(phone);
    await phone.engine.sync();

    // Act
    const report = await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(report.state).toMatchObject({ status: 'synced', pending: 0 });
    expect(refused).toEqual([]);
    await goneEverywhere(shared, itemId, laptop, phone);
  });

  it('given the phone’s rename synced while the laptop pushed its removal, when the upload meets it (409), then the removal still wins', async () => {
    // Arrange
    const { shared, laptop, phone, itemId, removeOn, renameOn } = await subscribedOnBoth();
    await removeOn(laptop);
    await renameOn(phone);
    await phone.engine.sync();

    // Act: the push, before any pull, finds the rename on the server.
    await laptop.engine.push();
    await phone.engine.sync();

    // Assert
    expect(shared.remote.calls.filter((call) => call.method === 'deleteItem')).toEqual([
      { method: 'deleteItem', args: [itemId] },
    ]);
    await goneEverywhere(shared, itemId, laptop, phone);
  });

  it('given the removal’s Trash change on the server and its deletion not yet, when the phone with a rename finds it in the Trash, then it takes it as removed, its rename dropped', async () => {
    // Arrange
    const { shared, laptop, phone, itemId, removeOn, renameOn } = await subscribedOnBoth();
    await renameOn(phone);
    await removeOn(laptop);
    shared.remote.failNext('deleteItem', new RemoteUnavailableError());
    await laptop.engine.sync();
    expect(await shared.remote.getItem(itemId)).toMatchObject({ trashedAt: T });

    // Act
    const report = await phone.engine.sync();

    // Assert
    expect(report.state).toMatchObject({ status: 'synced', pending: 0 });
    expect(await phone.items.get(itemId)).toMatchObject({ trashedAt: T, pending: false });
    expect(readSubscriptionRecord((await phone.items.get(itemId))?.body ?? new Uint8Array())?.name).toBe('Team');
    await laptop.engine.sync();
    await phone.engine.sync();
    await goneEverywhere(shared, itemId, laptop, phone);
  });
});
