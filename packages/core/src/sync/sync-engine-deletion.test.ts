import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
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
