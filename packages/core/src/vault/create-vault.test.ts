import { describe, expect, it } from 'vitest';

import { RemoteUnavailableError, RemoteVaultExistsError } from '../remotes/errors';
import type { NewVault, Remote } from '../remotes/remote';
import { MemoryRemote } from '../testing/memory-remote';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { sampleVault } from '../testing/sample-vault';
import { VaultCreation, type DeviceProjects, type VaultSyncHandOff } from './create-vault';
import {
  PassphraseEmptyError,
  PassphraseMismatchError,
  VaultKeysNotKeptError,
  VaultPreparationSpentError,
  VaultSecretWrongError,
} from './errors';
import { parseRecoveryKey } from './recovery-key';
import { passphraseBytes, unwrapContentKey, unwrapVaultKey, type Argon2idLimits } from './vault-crypto';
import { VAULT_KEYS_SECRET, VaultKeyStore } from './vault-keys';

const LIGHT: Argon2idLimits = { opsLimit: 1, memLimit: 8192 };
const PASSPHRASE = 'a long and quiet river';

class RecordingSync implements VaultSyncHandOff {
  told = 0;
  vaultCreated(): void {
    this.told += 1;
  }
  vaultUnlocked(): void {
    throw new Error('Creating a vault does not unlock one.');
  }
}

class FailingStorage extends MemorySecureStorage {
  override set(): Promise<void> {
    return Promise.reject(new Error('The keyring is locked.'));
  }
}

function setUp(options: { projects?: DeviceProjects; storage?: MemorySecureStorage } = {}) {
  const remote = new MemoryRemote();
  const storage = options.storage ?? new MemorySecureStorage();
  const keyStore = new VaultKeyStore(storage);
  const sync = new RecordingSync();
  const creation = new VaultCreation({
    remote: (): Remote => remote,
    keys: () => Promise.resolve(keyStore),
    projects: options.projects,
    sync,
    limits: LIGHT,
  });
  return { remote, storage, keyStore, sync, creation };
}

function sentVault(remote: MemoryRemote): NewVault {
  const call = remote.calls.find((each) => each.method === 'createVault');
  return call?.args[0] as NewVault;
}

describe('VaultCreation', () => {
  it('given a passphrase typed twice, when the vault is prepared and stored, then the remote and the device hold the same keys and sync is told (main flow)', async () => {
    // Arrange
    const { remote, keyStore, sync, creation } = setUp();

    // Act
    const prepared = await creation.prepare(PASSPHRASE, PASSPHRASE);
    const recoveryKey = prepared.recoveryKey;
    await prepared.store();

    // Assert
    const held = await keyStore.load();
    expect(held).not.toBeNull();
    const envelopes = await remote.getEnvelopes();
    expect(envelopes).not.toBeNull();
    if (held === null || envelopes === null) return;
    expect(await unwrapVaultKey(envelopes.passphrase, passphraseBytes(PASSPHRASE), 'passphrase')).toEqual(
      held.vaultKey,
    );
    expect(await unwrapVaultKey(envelopes.recovery, parseRecoveryKey(recoveryKey), 'recovery')).toEqual(held.vaultKey);
    const stored = await remote.listContentKeys();
    expect(stored.map((key) => [key.keyId, key.kind])).toEqual([[held.personalKeyId, 'Personal']]);
    const personal = stored[0];
    if (personal === undefined) return;
    expect(await unwrapContentKey(held.vaultKey, personal.keyId, 'Personal', personal.wrappedKey)).toEqual(
      held.contentKeys.get(held.personalKeyId),
    );
    expect(envelopes.passphrase).toMatchObject(LIGHT);
    expect(sync.told).toBe(1);
    expect(await creation.holdsKeys()).toBe(true);
  });

  it('given projects on the device, when the vault is created, then each gets its own content key', async () => {
    // Arrange
    const projects: DeviceProjects = { list: () => Promise.resolve(['project-1', 'project-2']) };
    const { remote, keyStore, creation } = setUp({ projects });

    // Act
    await (await creation.prepare(PASSPHRASE, PASSPHRASE)).store();

    // Assert
    const held = await keyStore.load();
    expect(held?.projectKeys.size).toBe(2);
    expect(held?.contentKeys.size).toBe(3);
    const ids = new Set([held?.personalKeyId, held?.projectKeys.get('project-1'), held?.projectKeys.get('project-2')]);
    expect(ids.size).toBe(3);
    const stored = await remote.listContentKeys();
    expect(stored.map((key) => key.keyId).sort()).toEqual([...ids].sort());
    expect(stored.filter((key) => key.kind === 'Personal').map((key) => key.keyId)).toEqual([held?.personalKeyId]);
    expect(stored.filter((key) => key.kind === 'Project')).toHaveLength(2);
  });

  it('given a vault stored, when what reached the remote is read, then it holds no passphrase, recovery key or unwrapped key', async () => {
    // Arrange
    const { remote, keyStore, creation } = setUp();
    const prepared = await creation.prepare(PASSPHRASE, PASSPHRASE);
    const recoveryKey = parseRecoveryKey(prepared.recoveryKey);

    // Act
    await prepared.store();

    // Assert
    const held = await keyStore.load();
    const sent = JSON.stringify(sentVault(remote), (_key, value: unknown) =>
      value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value,
    );
    const hex = (bytes: Uint8Array | undefined) => Buffer.from(bytes ?? new Uint8Array()).toString('hex');
    const secrets = [
      hex(passphraseBytes(PASSPHRASE)),
      hex(recoveryKey),
      hex(held?.vaultKey),
      hex(held?.contentKeys.get(held.personalKeyId)),
    ];
    expect(secrets.filter((secret) => sent.includes(secret))).toEqual([]);
  });

  it.each([
    ['empty', '', ''],
    ['only spaces', '   ', '   '],
  ])(
    'given a passphrase %s, when prepared, then fails as empty and sends nothing (AF-01)',
    async (_case, first, second) => {
      // Arrange
      const { remote, creation } = setUp();

      // Act
      const act = creation.prepare(first, second);

      // Assert
      await expect(act).rejects.toThrow(PassphraseEmptyError);
      expect(remote.calls).toEqual([]);
    },
  );

  it('given two passphrases that differ, when prepared, then fails as a mismatch and sends nothing (AF-01)', async () => {
    // Arrange
    const { remote, creation } = setUp();

    // Act
    const act = creation.prepare(PASSPHRASE, `${PASSPHRASE} `);

    // Assert
    await expect(act).rejects.toThrow(PassphraseMismatchError);
    expect(remote.calls).toEqual([]);
  });

  it('given a passphrase with spaces around it, when stored, then those spaces are part of it', async () => {
    // Arrange
    const { remote, creation } = setUp();

    // Act
    await (await creation.prepare(` ${PASSPHRASE} `, ` ${PASSPHRASE} `)).store();

    // Assert
    const envelopes = await remote.getEnvelopes();
    if (envelopes === null) throw new Error('No envelopes.');
    await expect(unwrapVaultKey(envelopes.passphrase, passphraseBytes(PASSPHRASE), 'passphrase')).rejects.toThrow(
      VaultSecretWrongError,
    );
  });

  it('given a prepared vault, when the User does not confirm, then nothing is sent or kept and the recovery key is forgotten (AF-02)', async () => {
    // Arrange
    const { remote, storage, sync, creation } = setUp();
    const prepared = await creation.prepare(PASSPHRASE, PASSPHRASE);

    // Act
    await prepared.discard();

    // Assert
    expect(prepared.recoveryKey).toBe('');
    expect(remote.calls).toEqual([]);
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    expect(sync.told).toBe(0);
    await expect(prepared.store()).rejects.toThrow(VaultPreparationSpentError);
  });

  it('given another device created the vault meanwhile, when stored, then fails as existing, keeps nothing and keeps the other vault (AF-03)', async () => {
    // Arrange
    const { remote, storage, sync, creation } = setUp();
    await remote.createVault(sampleVault());
    const prepared = await creation.prepare(PASSPHRASE, PASSPHRASE);

    // Act
    const act = prepared.store();

    // Assert
    await expect(act).rejects.toThrow(RemoteVaultExistsError);
    expect(await remote.getEnvelopes()).toEqual(sampleVault().envelopes);
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    expect(prepared.recoveryKey).toBe('');
    expect(sync.told).toBe(0);
  });

  it('given the remote cannot be reached, when stored, then fails as unavailable and stays prepared to try again (AF-05)', async () => {
    // Arrange
    const { remote, keyStore, creation } = setUp();
    remote.failNext('createVault', new RemoteUnavailableError());
    const prepared = await creation.prepare(PASSPHRASE, PASSPHRASE);
    const recoveryKey = prepared.recoveryKey;

    // Act
    const act = prepared.store();

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
    expect(await keyStore.load()).toBeNull();
    expect(prepared.recoveryKey).toBe(recoveryKey);
    await prepared.store();
    expect(await keyStore.load()).not.toBeNull();
  });

  it('given secure storage refuses the keys, when stored, then fails as not kept after the remote stored them', async () => {
    // Arrange
    const { remote, sync, creation } = setUp({ storage: new FailingStorage() });
    const prepared = await creation.prepare(PASSPHRASE, PASSPHRASE);

    // Act
    const act = prepared.store();

    // Assert
    await expect(act).rejects.toThrow(VaultKeysNotKeptError);
    expect(await remote.getEnvelopes()).not.toBeNull();
    expect(sync.told).toBe(0);
    expect(prepared.recoveryKey).toBe('');
  });

  it('given the projects cannot be listed, when prepared, then fails and sends nothing', async () => {
    // Arrange
    const projects: DeviceProjects = { list: () => Promise.reject(new Error('The database is closed.')) };
    const { remote, creation } = setUp({ projects });

    // Act
    const act = creation.prepare(PASSPHRASE, PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow('The database is closed.');
    expect(remote.calls).toEqual([]);
  });

  it('given no keys on the device, when asked, then holds none', async () => {
    // Act
    const holds = await setUp().creation.holdsKeys();

    // Assert
    expect(holds).toBe(false);
  });
});
