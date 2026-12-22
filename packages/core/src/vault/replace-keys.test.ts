import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import {
  HISTORY_ENTRY_KIND,
  readHistoryEntry,
  signHistoryEntry,
  verifyHistoryEntry,
  writeHistoryEntry,
} from '../history/history-records';
import { RemoteUnavailableError } from '../remotes/errors';
import { DeviceListUntrustedError } from '../remotes/folder/folder-devices';
import type { Remote } from '../remotes/remote';
import { decryptItem } from '../sync/item-envelope';
import type { SyncReport } from '../sync/sync-engine';
import {
  keyReplacementWorld,
  PASSPHRASE,
  PERSONAL,
  PROJECT_A,
  PROJECT_B,
  type Backend,
  type World,
  type WorldDevice,
} from '../testing/key-replacement-world';
import { KeyReplacementStore } from './key-replacement-state';
import { parseRecoveryKey } from './recovery-key';
import { KeyReplacementPausedError, KeyReplacer, type KeyReplacementProgress } from './replace-keys';
import { openContentKey } from './unlock-vault';
import { passphraseBytes, unwrapVaultKey } from './vault-crypto';
import { VaultSecretWrongError } from './errors';

// UC-59, replacing the keys a removed device held, on the three kinds of remote: the in-memory remote answering as a
// Mosaic server does, a folder (UC-56) and Dropbox through the fake (UC-57). Real keys, envelopes, seals, signatures
// and sync throughout.

const TEXT = new TextEncoder();
const OLD_KEYS = [PERSONAL, PROJECT_A, PROJECT_B];
let world: World | null = null;

/** `value`, which the test expects there. */
function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected a value.');
  }
  return value;
}

afterEach(() => {
  world?.close();
  world = null;
});

async function setUp(backend: Backend): Promise<World> {
  world = await keyReplacementWorld(backend);
  return world;
}

async function synced(device: WorldDevice): Promise<SyncReport> {
  const report = await device.engine.sync();
  expect(report.state.status).toBe('synced');
  return report;
}

function note(device: WorldDevice, keyId: string, text: string) {
  return device.engine.save({ kind: 'note', name: text, body: TEXT.encode(text), contentKeyId: keyId });
}

/** A history entry `author` signs for `itemId`, under `keyId`: who changed it, and when. */
async function historyEntry(author: WorldDevice, itemId: string, keyId: string, at: number) {
  const unsigned = {
    id: crypto.randomUUID(),
    item: itemId,
    device: author.id,
    at,
    changes: { name: { old: null, new: 'x' } },
  };
  const signature = await signHistoryEntry(author.deviceKeys.signingPrivateKey, unsigned);
  return author.engine.save({
    itemId: unsigned.id,
    kind: HISTORY_ENTRY_KIND,
    name: HISTORY_ENTRY_KIND,
    body: writeHistoryEntry({ ...unsigned, signature }),
    contentKeyId: keyId,
  });
}

/** The vault's devices before the removal: two full devices, a third about to be removed, and an agent device. */
async function vaultWithDevices(backend: Backend) {
  const w = await setUp(backend);
  const laptop = await w.device('Laptop');
  const phone = await w.device('Phone');
  const tablet = await w.device('Tablet');
  const agent = await w.device('Agent', { agentOf: [PROJECT_A] });
  return { w, laptop, phone, tablet, agent };
}

/** `remote` counting the calls of each method, and failing them once as `failOnce` says. */
function counting(remote: Remote, failOnce: Partial<Record<keyof Remote, 'before' | 'after'>> = {}) {
  const counts = new Map<string, number>();
  const failing = new Map(Object.entries(failOnce));
  const proxy = new Proxy(remote, {
    get: (target, property, receiver) => {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') {
        return value;
      }
      return async (...args: unknown[]) => {
        const name = String(property);
        counts.set(name, (counts.get(name) ?? 0) + 1);
        const fail = failing.get(name);
        if (fail === 'before') {
          failing.delete(name);
          throw new RemoteUnavailableError();
        }
        const answer: unknown = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        if (fail === 'after') {
          failing.delete(name);
          throw new RemoteUnavailableError();
        }
        return answer;
      };
    },
  });
  return { remote: proxy, count: (name: keyof Remote) => counts.get(name) ?? 0 };
}

/** A replacer for `device` over `remote` and `sync`, as the device's own but for those. */
function replacerOf(device: WorldDevice, remote: Remote, sync = device.engine) {
  return new KeyReplacer({
    remote: () => remote,
    storage: () => Promise.resolve(device.storage),
    keys: device.contentKeys,
    sync,
    limits: { opsLimit: 1, memLimit: 8192 },
    renewalMs: 0,
  });
}

describe.each<Backend>(['server', 'folder', 'dropbox'])('KeyReplacer on a %s (UC-59)', (backend) => {
  it('given a full device removed, when the removing device replaces the keys, then every key is replaced, the items re-encrypted and the old keys retired (main flow)', async () => {
    // Arrange
    const { w, laptop, phone, tablet, agent } = await vaultWithDevices(backend);
    const personal = await note(phone, PERSONAL, 'personal');
    const shared = await note(phone, PROJECT_A, 'shared');
    const other = await note(phone, PROJECT_B, 'other');
    await synced(phone);
    for (const device of [laptop, agent, tablet]) {
      await synced(device);
    }
    const revisedBefore = (await laptop.items.get(personal.itemId))?.revisedAt;
    const removed = await laptop.remote.removeDevice(tablet.id);
    const progress: KeyReplacementProgress[] = [];

    // Act
    const outcome = await laptop.replacer.afterRemoval(removed.keysDue);
    const prepared = await laptop.replacer.prepare(PASSPHRASE);
    const recoveryKey = prepared.recoveryKey;
    const result = await prepared.confirm((step) => progress.push(step));

    // Assert
    expect(removed.keysDue).toMatchObject({ vaultKey: true, contentKeyIds: [...OLD_KEYS].sort() });
    expect(outcome).toEqual({ state: 'passphrase-needed', keysDue: removed.keysDue });
    expect(result).toEqual({ state: 'replaced', vaultKey: true, reEncrypted: 3 });
    expect(prepared.recoveryKey).toBe('');
    expect(progress.filter((each) => each.step === 're-encrypting').at(-1)).toEqual({
      step: 're-encrypting',
      done: 3,
      total: 3,
    });
    expect(await laptop.remote.vaultKeyVersion()).toBe(2);
    const list = await laptop.remote.listDevices();
    expect(list.keysDue).toMatchObject({ vaultKey: false, contentKeyIds: [], retiringKeyIds: [] });
    const keys = await laptop.remote.listContentKeys();
    expect(keys).toHaveLength(3);
    expect(keys.map((key) => key.keyId).filter((id) => OLD_KEYS.includes(id))).toEqual([]);
    // The new vault key opens with the passphrase and the new recovery key; the old one opens nothing stored now.
    const envelopes = await laptop.remote.getEnvelopes();
    const newKey = await unwrapVaultKey(defined(envelopes).passphrase, passphraseBytes(PASSPHRASE), 'passphrase');
    expect(await unwrapVaultKey(defined(envelopes).recovery, parseRecoveryKey(recoveryKey), 'recovery')).toEqual(
      newKey,
    );
    expect(newKey).not.toEqual(w.keys.vaultKey);
    for (const key of keys) {
      await expect(openContentKey(w.keys.vaultKey, key)).rejects.toThrow();
      expect(await openContentKey(newKey, key)).toHaveLength(32);
    }
    // Each item is under its key's successor, which none of the removed device's keys opens.
    for (const item of [personal, shared, other]) {
      const stored = await laptop.remote.getItem(item.itemId);
      expect(OLD_KEYS).not.toContain(defined(stored).contentKeyId);
      for (const old of OLD_KEYS) {
        await expect(
          decryptItem(
            defined(w.keys.contentKeys.get(old)),
            item.itemId,
            defined(stored).contentKeyId,
            defined(stored).content,
          ),
        ).rejects.toThrow();
      }
    }
    // The laptop holds the new keys and has forgotten the old ones; the change time stays as it was.
    const held = await laptop.vault();
    expect(held?.vaultKey).toEqual(newKey);
    expect([...defined(held).contentKeys.keys()].filter((id) => OLD_KEYS.includes(id))).toEqual([]);
    expect((await laptop.items.get(personal.itemId))?.revisedAt).toEqual(revisedBefore);
    expect(await new KeyReplacementStore(laptop.storage).load()).toBeNull();
  });

  it('given the keys replaced, when the other devices sync, then they take the new keys and continue (step 6)', async () => {
    // Arrange
    const { laptop, phone, tablet, agent } = await vaultWithDevices(backend);
    const shared = await note(phone, PROJECT_A, 'shared');
    await synced(phone);
    await synced(agent);
    await laptop.remote.removeDevice(tablet.id);
    await (await laptop.replacer.prepare(PASSPHRASE)).confirm();

    // Act
    await synced(phone);
    await synced(agent);
    const fromPhone = await phone.engine.save({ kind: 'note', name: 'after', body: TEXT.encode('after') });
    await synced(phone);
    await agent.engine.save({ itemId: shared.itemId, kind: 'note', name: 'shared', body: TEXT.encode('agent edit') });
    await synced(agent);
    await synced(laptop);

    // Assert
    const phoneKeys = await phone.vault();
    expect(phoneKeys?.vaultKey).toEqual((await laptop.vault())?.vaultKey);
    expect(phoneKeys?.personalKeyId).toBe((await laptop.vault())?.personalKeyId);
    expect((await laptop.items.get(fromPhone.itemId))?.body).toEqual(TEXT.encode('after'));
    expect((await laptop.items.get(shared.itemId))?.body).toEqual(TEXT.encode('agent edit'));
    const stored = await laptop.remote.getItem(shared.itemId);
    expect(stored?.contentKeyId).not.toBe(PROJECT_A);
  });

  it("given a history entry another device wrote, when the keys are replaced, then it stays readable, its author's, its time and its signature as they were", async () => {
    // Arrange
    const { laptop, phone, tablet } = await vaultWithDevices(backend);
    const item = await note(phone, PROJECT_A, 'with history');
    const entry = await historyEntry(phone, item.itemId, PROJECT_A, Date.parse('2026-12-10T09:00:00Z'));
    await synced(phone);
    await synced(laptop);
    await laptop.remote.removeDevice(tablet.id);

    // Act
    await (await laptop.replacer.prepare(PASSPHRASE)).confirm();
    await synced(phone);

    // Assert
    const held = await phone.items.get(entry.itemId);
    const read = readHistoryEntry(entry.itemId, defined(held).body);
    expect(read).toMatchObject({ item: item.itemId, device: phone.id, at: Date.parse('2026-12-10T09:00:00Z') });
    expect(await verifyHistoryEntry(phone.deviceKeys.signingPublicKey, defined(read))).toBe(true);
    expect(held?.contentKeyId).not.toBe(PROJECT_A);
    expect(held?.rejection).toBeNull();
  });

  it('given an agent device removed, when the keys are replaced, then its projects get new keys without a passphrase, and the other agent device keeps working', async () => {
    // Arrange
    const w = await setUp(backend);
    const laptop = await w.device('Laptop');
    const agent = await w.device('Agent', { agentOf: [PROJECT_A] });
    const gone = await w.device('Gone', { agentOf: [PROJECT_A] });
    const task = await note(laptop, PROJECT_A, 'task');
    await synced(laptop);
    await synced(agent);
    const removed = await laptop.remote.removeDevice(gone.id);

    // Act
    const outcome = await laptop.replacer.afterRemoval(removed.keysDue);
    await synced(agent);
    await agent.engine.save({ itemId: task.itemId, kind: 'note', name: 'task', body: TEXT.encode('done') });
    await synced(agent);
    await synced(laptop);

    // Assert
    expect(removed.keysDue).toMatchObject({ vaultKey: false, contentKeyIds: [PROJECT_A] });
    expect(outcome).toEqual({ state: 'replaced' });
    expect(await laptop.remote.vaultKeyVersion()).toBe(1);
    const keys = await laptop.remote.listContentKeys();
    expect(keys.map((key) => key.keyId)).not.toContain(PROJECT_A);
    expect(keys.find((key) => key.replaces === PROJECT_A)).toBeDefined();
    expect((await laptop.items.get(task.itemId))?.body).toEqual(TEXT.encode('done'));
    expect((await laptop.remote.listDevices()).keysDue).toMatchObject({ contentKeyIds: [], retiringKeyIds: [] });
  });

  it('given keys due from an earlier removal, when another full device starts, then it finds them and replaces them', async () => {
    // Arrange
    const { laptop, phone, tablet } = await vaultWithDevices(backend);
    await note(laptop, PERSONAL, 'mine');
    await synced(laptop);
    await synced(phone);
    await laptop.remote.removeDevice(tablet.id);

    // Act
    const status = await phone.replacer.status();
    const result = await (await phone.replacer.prepare(PASSPHRASE)).confirm();

    // Assert
    expect(status).toMatchObject({ pending: true, needsPassphrase: true, resumable: false, claim: null });
    expect(result).toMatchObject({ state: 'replaced', vaultKey: true });
    expect((await phone.replacer.status()).pending).toBe(false);
  });

  it('given the new recovery key, when the User does not confirm saving it, then nothing is kept or sent, and the next start asks again (AF-03)', async () => {
    // Arrange
    const { laptop, tablet } = await vaultWithDevices(backend);
    await laptop.remote.removeDevice(tablet.id);
    const watched = counting(laptop.remote);
    const replacer = replacerOf(laptop, watched.remote);

    // Act
    const prepared = await replacer.prepare(PASSPHRASE);
    await prepared.discard();

    // Assert
    expect(prepared.recoveryKey).toBe('');
    for (const write of [
      'claimKeyReplacement',
      'replaceVaultKey',
      'putContentKey',
      'sealKeys',
      'retireContentKey',
    ] as const) {
      expect(watched.count(write)).toBe(0);
    }
    expect(await new KeyReplacementStore(laptop.storage).load()).toBeNull();
    expect(await laptop.remote.vaultKeyVersion()).toBe(1);
    expect(await laptop.replacer.status()).toMatchObject({ pending: true, needsPassphrase: true });
  });

  it('given a wrong passphrase, when preparing, then fails as a wrong secret and nothing is made', async () => {
    // Arrange
    const { laptop, tablet } = await vaultWithDevices(backend);
    await laptop.remote.removeDevice(tablet.id);

    // Act
    const act = laptop.replacer.prepare('not the passphrase');

    // Assert
    await expect(act).rejects.toThrow(VaultSecretWrongError);
    expect(await new KeyReplacementStore(laptop.storage).load()).toBeNull();
  });

  it('given a replacement interrupted after its keys were stored, when the app starts again, then it resumes and sends nothing twice (AF-01)', async () => {
    // Arrange
    const { laptop, phone, tablet } = await vaultWithDevices(backend);
    const item = await note(phone, PERSONAL, 'kept');
    await synced(phone);
    await synced(laptop);
    await laptop.remote.removeDevice(tablet.id);
    const watched = counting(laptop.remote);
    const quitting = {
      sync: () => Promise.reject(new Error('The app quit.')),
      countUnderKeys: (ids: ReadonlySet<string>) => laptop.engine.countUnderKeys(ids),
      rekeyReplaced: (successors: ReadonlyMap<string, string>, limit: number) =>
        laptop.engine.rekeyReplaced(successors, limit),
      supersedeRejected: (successors: ReadonlyMap<string, string>) => laptop.engine.supersedeRejected(successors),
    } as unknown as WorldDevice['engine'];
    const first = replacerOf(laptop, watched.remote, quitting);
    const prepared = await first.prepare(PASSPHRASE);
    await expect(prepared.confirm()).rejects.toThrow('The app quit.');

    // Act
    const status = await laptop.replacer.status();
    const result = await replacerOf(laptop, watched.remote).run();

    // Assert
    expect(status).toMatchObject({ pending: true, resumable: true, needsPassphrase: false });
    expect(result).toMatchObject({ state: 'replaced', vaultKey: true, reEncrypted: 1 });
    expect(watched.count('replaceVaultKey')).toBe(1);
    expect(await laptop.remote.vaultKeyVersion()).toBe(2);
    await synced(phone);
    expect((await phone.items.get(item.itemId))?.body).toEqual(TEXT.encode('kept'));
  });

  it('given the answer to storing the keys lost, when the replacement runs again, then the remote answers the same and the vault key is replaced once (AF-01)', async () => {
    // Arrange
    const { laptop, phone, tablet } = await vaultWithDevices(backend);
    await note(phone, PERSONAL, 'kept');
    await synced(phone);
    await synced(laptop);
    await laptop.remote.removeDevice(tablet.id);
    const watched = counting(laptop.remote, { replaceVaultKey: 'after' });
    const replacer = replacerOf(laptop, watched.remote);
    await expect((await replacer.prepare(PASSPHRASE)).confirm()).rejects.toThrow(RemoteUnavailableError);

    // Act
    const result = await replacer.run();

    // Assert
    expect(result).toMatchObject({ state: 'replaced', vaultKey: true });
    expect(watched.count('replaceVaultKey')).toBe(2);
    expect(await laptop.remote.vaultKeyVersion()).toBe(2);
    await synced(phone);
    expect((await phone.vault())?.vaultKey).toEqual((await laptop.vault())?.vaultKey);
  });

  it('given the device offline while re-encrypting, when the connection returns, then the replacement pauses and resumes (AF-04)', async () => {
    // Arrange
    const { laptop, phone, tablet } = await vaultWithDevices(backend);
    await note(phone, PROJECT_B, 'kept');
    await synced(phone);
    await synced(laptop);
    await laptop.remote.removeDevice(tablet.id);
    const offline = {
      sync: async () => ({ ...(await laptop.engine.pull()), state: { status: 'offline' } }),
      countUnderKeys: (ids: ReadonlySet<string>) => laptop.engine.countUnderKeys(ids),
      rekeyReplaced: (successors: ReadonlyMap<string, string>, limit: number) =>
        laptop.engine.rekeyReplaced(successors, limit),
      supersedeRejected: (successors: ReadonlyMap<string, string>) => laptop.engine.supersedeRejected(successors),
    } as unknown as WorldDevice['engine'];
    const paused = replacerOf(laptop, laptop.remote, offline);
    await expect((await paused.prepare(PASSPHRASE)).confirm()).rejects.toThrow(KeyReplacementPausedError);

    // Act
    const result = await laptop.replacer.run();

    // Assert
    expect(result).toMatchObject({ state: 'replaced', vaultKey: true, reEncrypted: 1 });
  });

  it("given another device's change under an old key during the replacement, when it is merged, then it is re-encrypted and the key retired (AF-02)", async () => {
    // Arrange
    const { laptop, phone, tablet } = await vaultWithDevices(backend);
    const item = await note(phone, PROJECT_A, 'first');
    await synced(phone);
    await synced(laptop);
    await laptop.remote.removeDevice(tablet.id);
    let edited = false;
    const interleaved = {
      sync: async () => {
        if (!edited) {
          // The phone, which has not read the new keys yet, changes the item under its old key meanwhile.
          edited = true;
          await phone.engine.save({
            itemId: item.itemId,
            kind: 'note',
            name: 'first',
            body: TEXT.encode('phone edit'),
          });
          await phone.engine.sync();
        }
        return laptop.engine.sync();
      },
      countUnderKeys: (ids: ReadonlySet<string>) => laptop.engine.countUnderKeys(ids),
      rekeyReplaced: (successors: ReadonlyMap<string, string>, limit: number) =>
        laptop.engine.rekeyReplaced(successors, limit),
      supersedeRejected: (successors: ReadonlyMap<string, string>) => laptop.engine.supersedeRejected(successors),
    } as unknown as WorldDevice['engine'];

    // Act
    const result = await (await replacerOf(laptop, laptop.remote, interleaved).prepare(PASSPHRASE)).confirm();
    await phone.engine.sync();
    await synced(phone);
    await synced(laptop);

    // Assert
    expect(result).toMatchObject({ state: 'replaced' });
    expect((await laptop.items.get(item.itemId))?.body).toEqual(TEXT.encode('phone edit'));
    expect((await laptop.remote.getItem(item.itemId))?.contentKeyId).not.toBe(PROJECT_A);
    expect((await laptop.remote.listContentKeys()).map((key) => key.keyId)).not.toContain(PROJECT_A);
  });

  it("given a revision under an old key that the devices rejected, when the keys are replaced, then this device's own version is re-encrypted over it and the key retires (AF-08)", async () => {
    // Arrange
    const { laptop, phone, tablet } = await vaultWithDevices(backend);
    const kept = await note(phone, PERSONAL, 'kept');
    await synced(phone);
    await synced(laptop);
    const current = defined(await phone.remote.getItem(kept.itemId));
    // A revision whose signature holds for no device: every device rejects it and keeps its own version.
    await phone.remote.putItem({
      itemId: kept.itemId,
      baseRevision: current.revision,
      contentKeyId: PERSONAL,
      deviceId: phone.id,
      trashedAt: null,
      signature: new Uint8Array(64),
      content: current.content,
    });
    expect((await laptop.engine.sync()).rejected).toBe(1);
    const removed = await laptop.remote.removeDevice(tablet.id);

    // Act
    await laptop.replacer.afterRemoval(removed.keysDue);
    const result = await (await laptop.replacer.prepare(PASSPHRASE)).confirm();

    // Assert
    expect(result).toMatchObject({ state: 'replaced', vaultKey: true });
    expect((await laptop.remote.listContentKeys()).map((key) => key.keyId)).not.toContain(PERSONAL);
    const stored = defined(await laptop.remote.getItem(kept.itemId));
    expect(stored.deviceId).toBe(laptop.id);
    expect(OLD_KEYS).not.toContain(stored.contentKeyId);
    const successor = defined(defined(await laptop.vault()).contentKeys.get(stored.contentKeyId));
    const opened = await decryptItem(successor, kept.itemId, stored.contentKeyId, stored.content);
    expect(new TextDecoder().decode(opened.body)).toBe('kept');
    expect((await laptop.items.get(kept.itemId))?.rejection).toBeNull();
    // The other device takes it as it kept it.
    await synced(phone);
    expect(new TextDecoder().decode((await phone.items.get(kept.itemId))?.body)).toBe('kept');
  });

  it('given an item under an old key that no device ever accepted, when the keys are replaced, then it goes from the remote and the key retires (AF-08)', async () => {
    // Arrange
    const { laptop, phone, tablet } = await vaultWithDevices(backend);
    await note(phone, PERSONAL, 'kept');
    await synced(phone);
    const forged = crypto.randomUUID();
    await phone.remote.putItem({
      itemId: forged,
      baseRevision: null,
      contentKeyId: PERSONAL,
      deviceId: phone.id,
      trashedAt: null,
      signature: new Uint8Array(64),
      content: new Uint8Array(80),
    });
    expect((await laptop.engine.sync()).rejected).toBe(1);
    expect(await laptop.items.get(forged)).toBeNull();
    const removed = await laptop.remote.removeDevice(tablet.id);

    // Act
    await laptop.replacer.afterRemoval(removed.keysDue);
    const result = await (await laptop.replacer.prepare(PASSPHRASE)).confirm();

    // Assert
    expect(result).toMatchObject({ state: 'replaced', vaultKey: true });
    expect(await laptop.remote.getItem(forged)).toBeNull();
    expect((await laptop.remote.listContentKeys()).map((key) => key.keyId)).not.toContain(PERSONAL);
    expect(await laptop.items.get(forged)).toBeNull();
    await synced(phone);
    expect(await phone.items.get(forged)).toBeNull();
  });

  it('given two full devices replacing at once, when the second stores its keys, then it finds the first one did and takes its keys', async () => {
    // Arrange
    const { laptop, phone, tablet } = await vaultWithDevices(backend);
    await laptop.remote.removeDevice(tablet.id);
    const fromLaptop = await laptop.replacer.prepare(PASSPHRASE);
    const fromPhone = await phone.replacer.prepare(PASSPHRASE);

    // Act
    const first = await fromLaptop.confirm();
    const second = await fromPhone.confirm();

    // Assert
    expect(first).toMatchObject({ state: 'replaced' });
    expect(second).toEqual({ state: 'replaced-elsewhere' });
    expect(await laptop.remote.vaultKeyVersion()).toBe(2);
    expect((await phone.vault())?.vaultKey).toEqual((await laptop.vault())?.vaultKey);
    expect(await new KeyReplacementStore(phone.storage).load()).toBeNull();
  });

  it('given another full device holding the claim, when this one runs, then it waits naming that device (FR-VK-21)', async () => {
    // Arrange
    const { w, laptop, phone, tablet } = await vaultWithDevices(backend);
    await laptop.remote.removeDevice(tablet.id);
    await laptop.remote.claimKeyReplacement();
    const prepared = await phone.replacer.prepare(PASSPHRASE);

    // Act
    const held = await prepared.confirm();
    const status = await phone.replacer.status();
    w.clock.advance(3 * 60_000);
    const later = await phone.replacer.run();

    // Assert
    expect(held).toMatchObject({ state: 'held', claim: { deviceId: laptop.id } });
    expect(status).toMatchObject({ resumable: true });
    expect(later).toMatchObject({ state: 'replaced', vaultKey: true });
  });

  it('given a second full device removed after a replacement, when the keys are replaced again, then they are, and the others follow', async () => {
    // Arrange
    const { laptop, phone, tablet, agent } = await vaultWithDevices(backend);
    const shared = await note(laptop, PROJECT_A, 'shared');
    await synced(laptop);
    await laptop.remote.removeDevice(tablet.id);
    await (await laptop.replacer.prepare(PASSPHRASE)).confirm();
    await synced(phone);
    await laptop.remote.removeDevice(phone.id);

    // Act
    const result = await (await laptop.replacer.prepare(PASSPHRASE)).confirm();
    await synced(agent);

    // Assert
    expect(result).toMatchObject({ state: 'replaced', vaultKey: true, reEncrypted: 1 });
    expect(await laptop.remote.vaultKeyVersion()).toBe(3);
    expect((await laptop.remote.listContentKeys()).length).toBe(3);
    expect((await agent.items.get(shared.itemId))?.body).toEqual(TEXT.encode('shared'));
  });

  it("given a project's key due, when it alone is replaced (as UC-60 does), then only that key gets a successor", async () => {
    // Arrange
    const { laptop, agent } = await vaultWithDevices(backend);
    const task = await note(laptop, PROJECT_A, 'task');
    await synced(laptop);
    await laptop.remote.removeDevice(agent.id);

    // Act
    const result = await laptop.replacer.replaceContentKeys([PROJECT_A]);

    // Assert
    expect(result).toEqual({ state: 'replaced', vaultKey: false, reEncrypted: 1 });
    const keys = await laptop.remote.listContentKeys();
    expect(keys.map((key) => key.keyId)).toEqual(expect.arrayContaining([PERSONAL, PROJECT_B]));
    expect(keys.find((key) => key.replaces === PROJECT_A)).toBeDefined();
    expect((await laptop.remote.getItem(task.itemId))?.contentKeyId).not.toBe(PROJECT_A);
    expect(await laptop.remote.vaultKeyVersion()).toBe(1);
  });

  it('given an agent device, when it would replace keys, then it is refused', async () => {
    // Arrange
    const { agent } = await vaultWithDevices(backend);

    // Act
    const act = agent.replacer.run();

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
  });
});

describe('KeyReplacer on a folder: the device list and the sealed keys (UC-59)', () => {
  it('given the keys replaced, when a device that has not synced since reads the device list, then its seal holds the new vault key its MAC is checked with', async () => {
    // Arrange
    const { laptop, phone, tablet } = await vaultWithDevices('folder');
    await laptop.remote.removeDevice(tablet.id);
    await (await laptop.replacer.prepare(PASSPHRASE)).confirm();

    // Act
    const list = await phone.remote.listDevices();

    // Assert
    expect(list.devices.map((device) => device.id)).not.toContain(tablet.id);
    expect(list.keysDue).toMatchObject({ vaultKey: false, contentKeyIds: [] });
  });

  it('given the device list changed by hand after a replacement, when read, then it is refused: a MAC that fails is never taken', async () => {
    // Arrange
    const { w, laptop, phone, tablet } = await vaultWithDevices('folder');
    await laptop.remote.removeDevice(tablet.id);
    await (await laptop.replacer.prepare(PASSPHRASE)).confirm();
    const files = defined(w.files);
    const bytes = await files.read('vault/devices');
    const text = new TextDecoder().decode(bytes).replace('Phone', 'Phony');

    // Act
    await files.write('vault/devices', TEXT.encode(text));

    // Assert
    await expect(phone.remote.listDevices()).rejects.toBeInstanceOf(DeviceListUntrustedError);
    await expect(laptop.remote.listDevices()).rejects.toBeInstanceOf(DeviceListUntrustedError);
  });

  it('given a device removed after an earlier replacement, when the keys are replaced again, then its sealed keys are gone and what it held opens nothing written after', async () => {
    // Arrange
    const { w, laptop, phone, tablet, agent } = await vaultWithDevices('folder');
    await laptop.remote.removeDevice(tablet.id);
    await (await laptop.replacer.prepare(PASSPHRASE)).confirm();
    await synced(phone);
    const phoneHeld = defined(await phone.vault());
    const files = defined(w.files);
    expect(await files.stat(`sealed/${phone.id}`)).not.toBeNull();
    await laptop.remote.removeDevice(phone.id);
    const removedSeal = await files.stat(`sealed/${phone.id}`);

    // Act
    await (await laptop.replacer.prepare(PASSPHRASE)).confirm();
    const after = await note(laptop, defined(await laptop.vault()).personalKeyId, 'after the removal');
    await synced(laptop);

    // Assert
    expect(removedSeal).toBeNull();
    expect((await files.list('sealed')).map((entry) => entry.path).sort()).toEqual(
      [`sealed/${laptop.id}`, `sealed/${agent.id}`].sort(),
    );
    const stored = defined(await laptop.remote.getItem(after.itemId));
    expect(phoneHeld.contentKeys.has(stored.contentKeyId)).toBe(false);
    for (const key of phoneHeld.contentKeys.values()) {
      await expect(decryptItem(key, after.itemId, stored.contentKeyId, stored.content)).rejects.toThrow();
    }
    const envelopes = defined(await laptop.remote.getEnvelopes());
    await expect(unwrapVaultKey(envelopes.passphrase, phoneHeld.vaultKey, 'recovery')).rejects.toThrow();
  });
});
