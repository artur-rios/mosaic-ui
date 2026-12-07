import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import { RemoteUnavailableError } from '../remotes/errors';
import type { Remote, WrappedContentKey } from '../remotes/remote';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { randomKey } from '../vault/vault-crypto';
import { SyncEngine, type ContentKeyRing, type ContentKeySync } from './sync-engine';
import { RecordStoreSyncItems } from './sync-items';

// A project's content key travels ahead of its items (UC-28 step 3, FR-VK-15): the device that made it stores it on the
// remote before any item it encrypts, and a device that meets an item under a key it lacks reads the keys first.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const NEW_PROJECT = 'f6666666-0000-4000-8000-000000000000';
const TEXT = new TextEncoder();

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

/** A device's keys and those it made, waiting: what ProjectContentKeys keeps, in memory. */
class FakeContentKeys implements ContentKeySync {
  readonly waiting: WrappedContentKey[] = [];
  pulls = 0;

  constructor(
    readonly ring: { keys: Map<string, Uint8Array>; personalKeyId: string },
    private readonly vaultKeys: Map<string, Uint8Array>,
  ) {}

  make(keyId: string): void {
    const key = this.vaultKeys.get(keyId);
    if (key === undefined) {
      throw new Error('No such key in the vault.');
    }
    this.ring.keys.set(keyId, key);
    this.waiting.push({ keyId, kind: 'Project', wrappedKey: key });
  }

  async push(remote: Remote): Promise<void> {
    for (const key of [...this.waiting]) {
      await remote.putContentKey(key);
      this.waiting.shift();
    }
  }

  async pull(remote: Remote): Promise<ContentKeyRing | null> {
    this.pulls += 1;
    for (const key of await remote.listContentKeys()) {
      this.ring.keys.set(key.keyId, key.wrappedKey);
    }
    return Promise.resolve({ keys: new Map(this.ring.keys), personalKeyId: this.ring.personalKeyId });
  }

  clear(): Promise<void> {
    this.waiting.length = 0;
    return Promise.resolve();
  }
}

interface Shared {
  remote: MemoryRemote;
  clock: FakeClock;
  vaultKeys: Map<string, Uint8Array>;
}

async function shared(): Promise<Shared> {
  return {
    remote: new MemoryRemote(),
    clock: new FakeClock(new Date('2026-12-07T10:00:00.000Z')),
    vaultKeys: new Map([
      [PERSONAL, await randomKey()],
      [NEW_PROJECT, await randomKey()],
    ]),
  };
}

interface DeviceOptions {
  keysOf?: (ring: ContentKeyRing) => ContentKeyRing;
  agentOf?: string[];
}

async function device({ remote, clock, vaultKeys }: Shared, { keysOf, agentOf }: DeviceOptions = {}) {
  const sodium = await loadSodium();
  const pair = sodium.crypto_sign_keypair();
  const id = crypto.randomUUID();
  remote.addDevice({
    id,
    name: 'Device',
    platform: 'Linux',
    client: agentOf === undefined ? 'App' : 'Cli',
    kind: agentOf === undefined ? 'Full' : 'Agent',
    projects: agentOf ?? null,
    signedInAt: clock.now(),
    lastActiveAt: clock.now(),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey: pair.publicKey,
  });
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const items = new RecordStoreSyncItems(store, {
    vault: new MemoryVaultStore(clock),
    trash: new MemoryVaultStore(clock),
    clock,
  });
  const contentKeys = new FakeContentKeys(
    { keys: new Map([[PERSONAL, vaultKeys.get(PERSONAL) ?? new Uint8Array()]]), personalKeyId: PERSONAL },
    vaultKeys,
  );
  const keys = vi.fn(() => {
    const ring = { keys: new Map(contentKeys.ring.keys), personalKeyId: PERSONAL };
    return Promise.resolve(keysOf === undefined ? ring : keysOf(ring));
  });
  const engine = new SyncEngine({
    remote: () => remote,
    items: () => Promise.resolve(items),
    keys,
    contentKeys,
    device: () => Promise.resolve({ id, signingPrivateKey: pair.privateKey }),
    clock,
    retryMs: 60_000,
    pushDelayMs: 0,
  });
  return { engine, items, contentKeys, keys };
}

const project = { kind: 'project', name: 'project', body: TEXT.encode('{"format":1,"fields":{}}') };

describe("SyncEngine and a project's content key (UC-28)", () => {
  it('given a key made here and an item under it, when synced, then the remote stores the key before the item', async () => {
    // Arrange
    const vault = await shared();
    const laptop = await device(vault);
    laptop.contentKeys.make(NEW_PROJECT);
    await laptop.engine.save({ ...project, contentKeyId: NEW_PROJECT });

    // Act
    const report = await laptop.engine.sync();

    // Assert
    expect(report).toMatchObject({ pushed: 1, pending: 0, state: { status: 'synced' } });
    const methods = vault.remote.calls.map((call) => call.method);
    expect(methods.indexOf('putContentKey')).toBeGreaterThanOrEqual(0);
    expect(methods.indexOf('putContentKey')).toBeLessThan(methods.indexOf('putItem'));
    expect(laptop.contentKeys.waiting).toEqual([]);
  });

  it('given the key cannot be stored now, when synced, then the device is offline and the item waits for the next sync (NFR-14)', async () => {
    // Arrange
    const vault = await shared();
    const laptop = await device(vault);
    laptop.contentKeys.make(NEW_PROJECT);
    const saved = await laptop.engine.save({ ...project, contentKeyId: NEW_PROJECT });
    vault.remote.failNext('putContentKey', new RemoteUnavailableError());

    // Act
    const offline = await laptop.engine.sync();
    const back = await laptop.engine.sync();

    // Assert
    expect(offline).toMatchObject({ pushed: 0, pending: 1, state: { status: 'offline' } });
    expect(back).toMatchObject({ pushed: 1, pending: 0, state: { status: 'synced' } });
    expect(await vault.remote.getItem(saved.itemId)).not.toBeNull();
  });

  it('given an item under a key made on another device, when this device syncs, then it reads the keys once and opens the item', async () => {
    // Arrange
    const vault = await shared();
    const laptop = await device(vault);
    const phone = await device(vault);
    laptop.contentKeys.make(NEW_PROJECT);
    const saved = await laptop.engine.save({ ...project, contentKeyId: NEW_PROJECT });
    await laptop.engine.save({ ...project, contentKeyId: NEW_PROJECT });
    await laptop.engine.sync();

    // Act
    const report = await phone.engine.sync();

    // Assert
    expect(report).toMatchObject({ pulled: 2, rejected: 0, state: { status: 'synced' } });
    expect(phone.contentKeys.pulls).toBe(1);
    expect(await phone.items.get(saved.itemId)).toMatchObject({ kind: 'project', contentKeyId: NEW_PROJECT });
  });

  it('given an item under a key the remote does not hold, when synced, then it is rejected and the keys are read once', async () => {
    // Arrange
    const vault = await shared();
    const laptop = await device(vault);
    const phone = await device(vault);
    laptop.contentKeys.make(NEW_PROJECT);
    await laptop.engine.save({ ...project, contentKeyId: NEW_PROJECT });
    await laptop.engine.save({ ...project, contentKeyId: NEW_PROJECT });
    await laptop.engine.sync();
    await vault.remote.deleteContentKey(NEW_PROJECT);

    // Act
    const report = await phone.engine.sync();

    // Assert
    expect(report).toMatchObject({ pulled: 0, rejected: 2 });
    expect(phone.contentKeys.pulls).toBe(1);
  });

  it('given a key made after the sync read the keys, when its item uploads, then the key is read again and stored first', async () => {
    // Arrange
    const vault = await shared();
    let stale = false;
    const laptop = await device(vault, {
      keysOf: (ring) => {
        if (!stale) {
          return ring;
        }
        stale = false;
        return { ...ring, keys: new Map([...ring.keys].filter(([keyId]) => keyId !== NEW_PROJECT)) };
      },
    });
    laptop.contentKeys.make(NEW_PROJECT);
    const saved = await laptop.engine.save({ ...project, contentKeyId: NEW_PROJECT });
    stale = true;

    // Act
    const report = await laptop.engine.sync();

    // Assert
    expect(report).toMatchObject({ pushed: 1, pending: 0, state: { status: 'synced' } });
    expect(await vault.remote.getItem(saved.itemId)).not.toBeNull();
    expect((await vault.remote.listContentKeys()).map((key) => key.keyId)).toContain(NEW_PROJECT);
  });

  it('given keys waiting, when the engine is cleared (signing out), then they are forgotten', async () => {
    // Arrange
    const vault = await shared();
    const laptop = await device(vault);
    laptop.contentKeys.make(NEW_PROJECT);

    // Act
    await laptop.engine.clear();

    // Assert
    expect(laptop.contentKeys.waiting).toEqual([]);
  });
});

describe('SyncEngine and a project an agent device created (UC-28 AF-04)', () => {
  it("given a project's first revision an agent device signed, when a full device syncs, then it is rejected", async () => {
    // Arrange
    const vault = await shared();
    const agent = await device(vault, { agentOf: [NEW_PROJECT] });
    const laptop = await device(vault);
    agent.contentKeys.make(NEW_PROJECT);
    const forged = await agent.engine.save({ ...project, contentKeyId: NEW_PROJECT });
    await agent.engine.sync();

    // Act
    const report = await laptop.engine.sync();

    // Assert
    expect(report).toMatchObject({ pulled: 0, rejected: 1 });
    expect(await laptop.items.get(forged.itemId)).toBeNull();
  });
});

describe('SyncEngine and a project an agent device renamed (UC-29, the System Requirements Document §7)', () => {
  it('given a project a full device created, when an agent device given it changes its record and a full device syncs, then the change is rejected and the full device keeps its own', async () => {
    // Arrange
    const vault = await shared();
    const laptop = await device(vault);
    const agent = await device(vault, { agentOf: [NEW_PROJECT] });
    laptop.contentKeys.make(NEW_PROJECT);
    agent.contentKeys.make(NEW_PROJECT);
    const created = await laptop.engine.save({ ...project, contentKeyId: NEW_PROJECT });
    await laptop.engine.sync();
    await agent.engine.sync();
    const held = await agent.items.get(created.itemId);
    expect(held).not.toBeNull();
    await agent.engine.save({
      ...project,
      itemId: created.itemId,
      contentKeyId: NEW_PROJECT,
      body: TEXT.encode('{"format":1,"fields":{"name":{"v":"Renamed","t":1}}}'),
    });
    await agent.engine.sync();

    // Act
    const report = await laptop.engine.sync();

    // Assert
    expect(report).toMatchObject({ pulled: 0, rejected: 1 });
    expect((await laptop.items.get(created.itemId))?.body).toEqual(project.body);
  });
});
