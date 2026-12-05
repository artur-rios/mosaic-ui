import { describe, expect, it } from 'vitest';

import { RemoteEnvelopeChangedError, RemoteUnavailableError } from '../remotes/errors';
import type { Remote, VaultEnvelopes } from '../remotes/remote';
import { MemoryRemote } from '../testing/memory-remote';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { VaultPassphraseChange } from './change-passphrase';
import { VaultCreation, type VaultSyncHandOff } from './create-vault';
import {
  PassphraseEmptyError,
  PassphraseMismatchError,
  RecoveredKeysNotKeptError,
  RecoveryKeyEmptyError,
  RecoveryKeyInvalidError,
  VaultNotFoundError,
  VaultSecretWrongError,
  WrappedKeyUnreadableError,
} from './errors';
import { VaultRecovery } from './recover-vault';
import { formatRecoveryKey, generateRecoveryKey } from './recovery-key';
import { VaultUnlock } from './unlock-vault';
import { passphraseBytes, unwrapVaultKey, type Argon2idLimits } from './vault-crypto';
import { VAULT_KEYS_SECRET, VaultKeyStore, type VaultKeys } from './vault-keys';

const LIGHT: Argon2idLimits = { opsLimit: 1, memLimit: 8192 };
/** The limits the device derives new envelopes with now: not the ones the vault was created with. */
const CURRENT: Argon2idLimits = { opsLimit: 2, memLimit: 16_384 };
const FORGOTTEN = 'a long and quiet river';
const NEW_PASSPHRASE = 'a bright and windy hill at dawn';

class RecordingSync implements VaultSyncHandOff {
  created = 0;
  unlocked = 0;
  vaultCreated(): void {
    this.created += 1;
  }
  vaultUnlocked(): void {
    this.unlocked += 1;
  }
}

class FailingStorage extends MemorySecureStorage {
  override set(): Promise<void> {
    return Promise.reject(new Error('The keyring is locked.'));
  }
}

interface Created {
  remote: MemoryRemote;
  /** The keys the creating device keeps. */
  keys: VaultKeys;
  /** The creating device's own key store, so it can change the passphrase. */
  creatorStore: VaultKeyStore;
  recoveryKey: string;
  envelopes: VaultEnvelopes;
}

/** A vault created on another device through UC-09, whose passphrase the User has since forgotten. */
async function createdElsewhere(): Promise<Created> {
  const remote = new MemoryRemote();
  const creatorStore = new VaultKeyStore(new MemorySecureStorage());
  const creation = new VaultCreation({
    remote: () => remote,
    keys: () => Promise.resolve(creatorStore),
    limits: LIGHT,
  });
  const prepared = await creation.prepare(FORGOTTEN, FORGOTTEN);
  const recoveryKey = prepared.recoveryKey;
  await prepared.store();
  const keys = await creatorStore.load();
  const envelopes = await remote.getEnvelopes();
  if (keys === null || envelopes === null) {
    throw new Error('The vault was not created.');
  }
  remote.calls.length = 0;
  return { remote, keys, creatorStore, recoveryKey, envelopes };
}

function recoveryOn(remote: Remote, options: { storage?: MemorySecureStorage; keyStore?: VaultKeyStore } = {}) {
  const storage = options.storage ?? new MemorySecureStorage();
  const keyStore = options.keyStore ?? new VaultKeyStore(storage);
  const sync = new RecordingSync();
  const recovery = new VaultRecovery({
    remote: () => remote,
    keys: () => Promise.resolve(keyStore),
    sync,
    limits: CURRENT,
  });
  return { storage, keyStore, sync, recovery };
}

async function envelopesOf(remote: MemoryRemote): Promise<VaultEnvelopes> {
  const envelopes = await remote.getEnvelopes();
  if (envelopes === null) {
    throw new Error('The remote holds no vault.');
  }
  return envelopes;
}

/** Whether `passphrase` opens the remote's passphrase envelope, and to which vault key. */
async function opens(remote: MemoryRemote, passphrase: string): Promise<Uint8Array | null> {
  try {
    return await unwrapVaultKey((await envelopesOf(remote)).passphrase, passphraseBytes(passphrase), 'passphrase');
  } catch (error) {
    if (error instanceof VaultSecretWrongError) {
      return null;
    }
    throw error;
  }
}

/** The recovery key as a person might type it back: lower case, spaces for hyphens, O for 0 and l for 1. */
function typedLoosely(recoveryKey: string): string {
  return ` ${recoveryKey.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'O').replaceAll('1', 'l')} `;
}

describe('VaultRecovery', () => {
  it('given a forgotten passphrase, when the vault is recovered with the recovery key, then this device holds the vault key and content keys, the new passphrase opens the vault and sync is told (main flow)', async () => {
    // Arrange
    const { remote, keys, recoveryKey } = await createdElsewhere();
    const { keyStore, sync, recovery } = recoveryOn(remote);

    // Act
    await recovery.recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    const held = await keyStore.load();
    expect(held?.vaultKey).toEqual(keys.vaultKey);
    expect(held?.personalKeyId).toBe(keys.personalKeyId);
    expect(held?.contentKeys).toEqual(keys.contentKeys);
    expect(await opens(remote, NEW_PASSPHRASE)).toEqual(keys.vaultKey);
    expect(await opens(remote, FORGOTTEN)).toBeNull();
    expect(sync.unlocked).toBe(1);
    expect(sync.created).toBe(0);
    expect(await recovery.holdsKeys()).toBe(true);
  });

  it('given a recovered vault, when another device unlocks it, then the new passphrase unlocks it and the forgotten one does not', async () => {
    // Arrange
    const { remote, recoveryKey } = await createdElsewhere();
    await recoveryOn(remote).recovery.recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);
    const unlockWith = (passphrase: string) =>
      new VaultUnlock({
        remote: () => remote,
        keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
      }).unlock(passphrase);

    // Act
    const forgotten = unlockWith(FORGOTTEN);
    const next = unlockWith(NEW_PASSPHRASE);

    // Assert
    await expect(forgotten).rejects.toThrow(VaultSecretWrongError);
    await expect(next).resolves.toBeUndefined();
  });

  it('given a vault, when it is recovered, then only a new passphrase envelope with a fresh salt and the current limits reaches the remote, naming the one it replaces, and the recovery envelope and content keys stay', async () => {
    // Arrange
    const { remote, recoveryKey, envelopes } = await createdElsewhere();
    const contentKeys = await remote.listContentKeys();
    remote.calls.length = 0;

    // Act
    await recoveryOn(remote).recovery.recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(remote.calls.map((call) => call.method)).toEqual([
      'getEnvelopes',
      'listContentKeys',
      'replacePassphraseEnvelope',
    ]);
    expect(remote.calls[2]?.args[1]).toEqual(envelopes.passphrase);
    const after = await envelopesOf(remote);
    expect(after.passphrase.salt).toHaveLength(16);
    expect(after.passphrase.salt).not.toEqual(envelopes.passphrase.salt);
    expect({ opsLimit: after.passphrase.opsLimit, memLimit: after.passphrase.memLimit }).toEqual(CURRENT);
    expect(after.recovery).toEqual(envelopes.recovery);
    expect(await remote.listContentKeys()).toEqual(contentKeys);
  });

  it('given a vault recovered once, when it is recovered again with the same recovery key, then the recovery key still opens it', async () => {
    // Arrange
    const { remote, keys, recoveryKey } = await createdElsewhere();
    await recoveryOn(remote).recovery.recover(
      recoveryKey,
      'a passphrase forgotten again',
      'a passphrase forgotten again',
    );
    const { keyStore, recovery } = recoveryOn(remote);

    // Act
    await recovery.recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect((await keyStore.load())?.vaultKey).toEqual(keys.vaultKey);
    expect(await opens(remote, NEW_PASSPHRASE)).toEqual(keys.vaultKey);
  });

  it('given the recovery key typed in lower case, with spaces and look-alike letters, when the vault is recovered, then it opens as the same key', async () => {
    // Arrange
    const { remote, keys, recoveryKey } = await createdElsewhere();
    const { keyStore, recovery } = recoveryOn(remote);

    // Act
    await recovery.recover(typedLoosely(recoveryKey), NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect((await keyStore.load())?.vaultKey).toEqual(keys.vaultKey);
  });

  it('given a well-formed recovery key of another vault, when the vault is recovered, then it fails as a wrong secret, and nothing is kept or changed (AF-01)', async () => {
    // Arrange
    const { remote, keys, envelopes } = await createdElsewhere();
    const { storage, sync, recovery } = recoveryOn(remote);
    const another = formatRecoveryKey(await generateRecoveryKey());

    // Act
    const act = recovery.recover(another, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(VaultSecretWrongError);
    expect(remote.calls.map((call) => call.method)).toEqual(['getEnvelopes']);
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    expect(await envelopesOf(remote)).toEqual(envelopes);
    expect(await opens(remote, FORGOTTEN)).toEqual(keys.vaultKey);
    expect(sync.unlocked).toBe(0);
  });

  it.each([
    ['too short', '000G-40R4-0M30-E209-185G-R38E-1W81'],
    ['too long', '000G-40R4-0M30-E209-185G-R38E-1W81-24GK-0'],
    ['a letter outside the alphabet', '000G-40R4-0M30-E209-185G-R38E-1W81-24GU'],
    ['the passphrase typed by mistake', FORGOTTEN],
  ])(
    'given text that is not a recovery key (%s), when the vault is recovered, then it fails as not a recovery key without reaching the remote (AF-01)',
    async (_case, text) => {
      // Arrange
      const { remote } = await createdElsewhere();
      const { storage, recovery } = recoveryOn(remote);

      // Act
      const act = recovery.recover(text, NEW_PASSPHRASE, NEW_PASSPHRASE);

      // Assert
      await expect(act).rejects.toThrow(RecoveryKeyInvalidError);
      expect(remote.calls).toEqual([]);
      expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    },
  );

  it.each(['', '  - '])(
    'given no recovery key (%j), when the vault is recovered, then it asks for it without reaching the remote',
    async (text) => {
      // Arrange
      const { remote } = await createdElsewhere();
      const { recovery } = recoveryOn(remote);

      // Act
      const act = recovery.recover(text, NEW_PASSPHRASE, NEW_PASSPHRASE);

      // Assert
      await expect(act).rejects.toThrow(RecoveryKeyEmptyError);
      expect(remote.calls).toEqual([]);
    },
  );

  it.each<[string, string, string, new () => Error]>([
    ['typed differently', NEW_PASSPHRASE, 'a bright and windy hill at dusk', PassphraseMismatchError],
    ['empty', '', '', PassphraseEmptyError],
    ['only spaces', '   ', '   ', PassphraseEmptyError],
  ])(
    'given a new passphrase %s, when the vault is recovered, then it asks again without reaching the remote (AF-02)',
    async (_case, next, repeated, expected) => {
      // Arrange
      const { remote, recoveryKey } = await createdElsewhere();
      const { storage, recovery } = recoveryOn(remote);

      // Act
      const act = recovery.recover(recoveryKey, next, repeated);

      // Assert
      await expect(act).rejects.toThrow(expected);
      expect(remote.calls).toEqual([]);
      expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    },
  );

  it('given the device offline, when the vault is recovered, then the remote error passes and nothing is kept (AF-03)', async () => {
    // Arrange
    const { remote, recoveryKey } = await createdElsewhere();
    const { storage, sync, recovery } = recoveryOn(remote);
    remote.failNext('getEnvelopes', new RemoteUnavailableError());

    // Act
    const act = recovery.recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    expect(sync.unlocked).toBe(0);
  });

  it('given the connection lost before the new envelope is stored, when the vault is recovered, then it fails, nothing is kept and the forgotten passphrase still opens the vault (AF-03)', async () => {
    // Arrange
    const { remote, keys, recoveryKey } = await createdElsewhere();
    const { storage, sync, recovery } = recoveryOn(remote);
    remote.failNext('replacePassphraseEnvelope', new RemoteUnavailableError());

    // Act
    const act = recovery.recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    expect(await opens(remote, FORGOTTEN)).toEqual(keys.vaultKey);
    expect(sync.unlocked).toBe(0);
  });

  it('given another device changed the passphrase meanwhile, when the vault is recovered, then it fails as changed, keeps nothing and the other change stays', async () => {
    // Arrange
    const { remote, keys, creatorStore, recoveryKey } = await createdElsewhere();
    const other = new VaultPassphraseChange({
      remote: () => remote,
      keys: () => Promise.resolve(creatorStore),
      limits: LIGHT,
    });
    const original = remote.getEnvelopes.bind(remote);
    let raced = false;
    remote.getEnvelopes = async () => {
      const read = await original();
      if (!raced) {
        raced = true;
        await other.change(FORGOTTEN, 'the passphrase the other device chose', 'the passphrase the other device chose');
      }
      return read;
    };
    const { storage, sync, recovery } = recoveryOn(remote);

    // Act
    const act = recovery.recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(RemoteEnvelopeChangedError);
    expect(await opens(remote, 'the passphrase the other device chose')).toEqual(keys.vaultKey);
    expect(await opens(remote, NEW_PASSPHRASE)).toBeNull();
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    expect(sync.unlocked).toBe(0);
  });

  it('given a content key changed on the remote, when the vault is recovered, then it fails as unreadable before the passphrase envelope is replaced', async () => {
    // Arrange
    const { remote, keys, recoveryKey } = await createdElsewhere();
    const [personal] = await remote.listContentKeys();
    if (personal === undefined) {
      throw new Error('The vault has no content key.');
    }
    const last = personal.wrappedKey.length - 1;
    personal.wrappedKey[last] = (personal.wrappedKey[last] ?? 0) ^ 1;
    await remote.putContentKey(personal);
    remote.calls.length = 0;
    const { storage, recovery } = recoveryOn(remote);

    // Act
    const act = recovery.recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(WrappedKeyUnreadableError);
    expect(remote.calls.map((call) => call.method)).not.toContain('replacePassphraseEnvelope');
    expect(await opens(remote, FORGOTTEN)).toEqual(keys.vaultKey);
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
  });

  it('given a remote that holds no vault, when the vault is recovered, then it fails as no vault', async () => {
    // Arrange
    const { recovery } = recoveryOn(new MemoryRemote());

    // Act
    const act = recovery.recover(formatRecoveryKey(await generateRecoveryKey()), NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(VaultNotFoundError);
  });

  it('given secure storage refuses the keys, when the vault is recovered, then it fails as not kept, the new passphrase opens the vault, and sync is not told', async () => {
    // Arrange
    const { remote, keys, recoveryKey } = await createdElsewhere();
    const { sync, recovery } = recoveryOn(remote, { storage: new FailingStorage() });

    // Act
    const act = recovery.recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(RecoveredKeysNotKeptError);
    expect(await opens(remote, NEW_PASSPHRASE)).toEqual(keys.vaultKey);
    expect(sync.unlocked).toBe(0);
  });

  it('given a device that already holds the vault keys, when the vault is recovered, then the passphrase is replaced and the keys it holds stay as they are', async () => {
    // Arrange
    const { remote, keys, creatorStore, recoveryKey } = await createdElsewhere();
    const projectKeys = new Map([['3f8e1a52-8c4b-4f7a-9a51-6c2d0e7b9f10', keys.personalKeyId]]);
    await creatorStore.save({ ...keys, projectKeys });
    const { sync, recovery } = recoveryOn(remote, { keyStore: creatorStore });

    // Act
    await recovery.recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect((await creatorStore.load())?.projectKeys).toEqual(projectKeys);
    expect(await opens(remote, NEW_PASSPHRASE)).toEqual(keys.vaultKey);
    expect(remote.calls.map((call) => call.method)).not.toContain('listContentKeys');
    expect(sync.unlocked).toBe(0);
  });
});
