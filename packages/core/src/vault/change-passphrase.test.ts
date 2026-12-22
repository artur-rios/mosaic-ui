import { describe, expect, it } from 'vitest';

import { VaultLockedError } from '../pairing/errors';
import { RemoteEnvelopeChangedError, RemoteUnavailableError } from '../remotes/errors';
import type { Remote, VaultEnvelopes } from '../remotes/remote';
import { MemoryRemote } from '../testing/memory-remote';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { VaultPassphraseChange } from './change-passphrase';
import { VaultCreation } from './create-vault';
import {
  CurrentPassphraseEmptyError,
  PassphraseEmptyError,
  PassphraseMismatchError,
  VaultNotFoundError,
  VaultSecretWrongError,
} from './errors';
import { parseRecoveryKey } from './recovery-key';
import { passphraseBytes, unwrapVaultKey, type Argon2idLimits } from './vault-crypto';
import { VaultKeyStore, type VaultKeys } from './vault-keys';

const LIGHT: Argon2idLimits = { opsLimit: 1, memLimit: 8192 };
/** The limits the device derives new envelopes with now: not the ones the vault was created with. */
const CURRENT: Argon2idLimits = { opsLimit: 2, memLimit: 16_384 };
const PASSPHRASE = 'a long and quiet river';
const NEW_PASSPHRASE = 'a bright and windy hill at dawn';

interface Vault {
  remote: MemoryRemote;
  keyStore: VaultKeyStore;
  /** The keys this device holds since it created the vault. */
  keys: VaultKeys;
  recoveryKey: string;
  /** The envelopes as the vault's creation stored them. */
  envelopes: VaultEnvelopes;
}

/** A vault created on this device through UC-09, so it is an unlocked full device holding its keys. */
async function unlockedDevice(): Promise<Vault> {
  const remote = new MemoryRemote();
  const keyStore = new VaultKeyStore(new MemorySecureStorage());
  const creation = new VaultCreation({ remote: () => remote, keys: () => Promise.resolve(keyStore), limits: LIGHT });
  const prepared = await creation.prepare(PASSPHRASE, PASSPHRASE);
  const recoveryKey = prepared.recoveryKey;
  await prepared.store();
  const keys = await keyStore.load();
  const envelopes = await remote.getEnvelopes();
  if (keys === null || envelopes === null) {
    throw new Error('The vault was not created.');
  }
  remote.calls.length = 0;
  return { remote, keyStore, keys, recoveryKey, envelopes };
}

function changeOn(remote: Remote, keyStore: VaultKeyStore): VaultPassphraseChange {
  return new VaultPassphraseChange({ remote: () => remote, keys: () => Promise.resolve(keyStore), limits: CURRENT });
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

describe('VaultPassphraseChange', () => {
  it('given an unlocked full device, when the passphrase is changed, then the new passphrase opens the same vault key and the old one no longer does (main flow)', async () => {
    // Arrange
    const { remote, keyStore, keys } = await unlockedDevice();

    // Act
    await changeOn(remote, keyStore).change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(await opens(remote, NEW_PASSPHRASE)).toEqual(keys.vaultKey);
    expect(await opens(remote, PASSPHRASE)).toBeNull();
  });

  it('given a vault, when the passphrase is changed, then the new envelope has a fresh salt and the current limits, and the recovery envelope and content keys are unchanged', async () => {
    // Arrange
    const { remote, keyStore, envelopes } = await unlockedDevice();
    const contentKeys = await remote.listContentKeys();

    // Act
    await changeOn(remote, keyStore).change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    const after = await envelopesOf(remote);
    expect(after.passphrase.salt).toHaveLength(16);
    expect(after.passphrase.salt).not.toEqual(envelopes.passphrase.salt);
    expect(after.passphrase.wrappedKey).not.toEqual(envelopes.passphrase.wrappedKey);
    expect({ opsLimit: after.passphrase.opsLimit, memLimit: after.passphrase.memLimit }).toEqual(CURRENT);
    expect(after.recovery).toEqual(envelopes.recovery);
    expect(await remote.listContentKeys()).toEqual(contentKeys);
  });

  it('given a changed passphrase, when the recovery key opens the recovery envelope, then it still opens the same vault key', async () => {
    // Arrange
    const { remote, keyStore, keys, recoveryKey } = await unlockedDevice();

    // Act
    await changeOn(remote, keyStore).change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    const recovered = await unwrapVaultKey(
      (await envelopesOf(remote)).recovery,
      parseRecoveryKey(recoveryKey),
      'recovery',
    );
    expect(recovered).toEqual(keys.vaultKey);
  });

  it('given a vault, when the passphrase is changed, then it reads the envelopes and replaces the passphrase envelope it read, and nothing else reaches the remote', async () => {
    // Arrange
    const { remote, keyStore, envelopes } = await unlockedDevice();

    // Act
    await changeOn(remote, keyStore).change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(remote.calls.map((call) => call.method)).toEqual(['getEnvelopes', 'replacePassphraseEnvelope']);
    expect(remote.calls[1]?.args[1]).toEqual(envelopes.passphrase);
    const sent = JSON.stringify(remote.calls, (_key, value: unknown) =>
      value instanceof Uint8Array ? new TextDecoder().decode(value) : value,
    );
    expect(sent.includes(PASSPHRASE)).toBe(false);
    expect(sent.includes(NEW_PASSPHRASE)).toBe(false);
  });

  it('given a changed passphrase, when the device reads its keys, then it keeps the vault key and content keys it held (step 5)', async () => {
    // Arrange
    const { remote, keyStore, keys } = await unlockedDevice();

    // Act
    await changeOn(remote, keyStore).change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(await keyStore.load()).toEqual(keys);
  });

  it('given a wrong current passphrase, when the passphrase is changed, then it fails as wrong and nothing changes (AF-01)', async () => {
    // Arrange
    const { remote, keyStore, envelopes } = await unlockedDevice();

    // Act
    const act = changeOn(remote, keyStore).change('a long and quiet river at noon', NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(VaultSecretWrongError);
    expect(remote.calls.map((call) => call.method)).toEqual(['getEnvelopes']);
    expect(await envelopesOf(remote)).toEqual(envelopes);
  });

  it.each([
    ['empty', '', '', PassphraseEmptyError],
    ['only spaces', '   ', '   ', PassphraseEmptyError],
    ['different', NEW_PASSPHRASE, 'a bright and windy hill at dusk', PassphraseMismatchError],
  ])(
    'given new entries that are %s, when the passphrase is changed, then it asks again without reaching the remote (AF-02)',
    async (_case, next, repeated, expected) => {
      // Arrange
      const { remote, keyStore, envelopes } = await unlockedDevice();

      // Act
      const act = changeOn(remote, keyStore).change(PASSPHRASE, next, repeated);

      // Assert
      await expect(act).rejects.toThrow(expected);
      expect(remote.calls).toEqual([]);
      expect(await envelopesOf(remote)).toEqual(envelopes);
    },
  );

  it('given no current passphrase, when the passphrase is changed, then it asks for it without reaching the remote', async () => {
    // Arrange
    const { remote, keyStore } = await unlockedDevice();

    // Act
    const act = changeOn(remote, keyStore).change('', NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(CurrentPassphraseEmptyError);
    expect(remote.calls).toEqual([]);
  });

  it('given the device offline, when the passphrase is changed, then the remote error passes and nothing changes (AF-03)', async () => {
    // Arrange
    const { remote, keyStore, envelopes } = await unlockedDevice();
    remote.failNext('getEnvelopes', new RemoteUnavailableError());

    // Act
    const act = changeOn(remote, keyStore).change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
    expect(await envelopesOf(remote)).toEqual(envelopes);
  });

  it('given the connection lost before the envelope is stored, when the passphrase is changed, then it fails and the old passphrase still opens the vault (AF-03)', async () => {
    // Arrange
    const { remote, keyStore, keys } = await unlockedDevice();
    remote.failNext('replacePassphraseEnvelope', new RemoteUnavailableError());

    // Act
    const act = changeOn(remote, keyStore).change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
    expect(await opens(remote, PASSPHRASE)).toEqual(keys.vaultKey);
  });

  it('given another device changed the passphrase meanwhile, when this device stores its envelope, then it fails as changed and the other change stays', async () => {
    // Arrange
    const { remote, keyStore, keys } = await unlockedDevice();
    const other = changeOn(remote, keyStore);
    const original = remote.getEnvelopes.bind(remote);
    let raced = false;
    remote.getEnvelopes = async () => {
      const read = await original();
      if (!raced) {
        raced = true;
        await other.change(
          PASSPHRASE,
          'the passphrase the other device chose',
          'the passphrase the other device chose',
        );
      }
      return read;
    };

    // Act
    const act = changeOn(remote, keyStore).change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(RemoteEnvelopeChangedError);
    expect(await opens(remote, 'the passphrase the other device chose')).toEqual(keys.vaultKey);
    expect(await opens(remote, NEW_PASSPHRASE)).toBeNull();
  });

  it('given a device that holds no vault key, when the passphrase is changed, then it is refused as locked without reaching the remote', async () => {
    // Arrange
    const { remote } = await unlockedDevice();
    const locked = new VaultKeyStore(new MemorySecureStorage());

    // Act
    const act = changeOn(remote, locked).change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(VaultLockedError);
    expect(remote.calls).toEqual([]);
  });

  it('given a remote that holds no vault, when the passphrase is changed, then it fails as no vault', async () => {
    // Arrange
    const { keyStore } = await unlockedDevice();

    // Act
    const act = changeOn(new MemoryRemote(), keyStore).change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(VaultNotFoundError);
  });

  it('given an unlocked device, when asked whether it holds the keys, then it says so, and a device without them says not', async () => {
    // Arrange
    const { remote, keyStore } = await unlockedDevice();

    // Act
    const holds = await changeOn(remote, keyStore).holdsKeys();
    const lockedHolds = await changeOn(remote, new VaultKeyStore(new MemorySecureStorage())).holdsKeys();

    // Assert
    expect(holds).toBe(true);
    expect(lockedHolds).toBe(false);
  });
});
