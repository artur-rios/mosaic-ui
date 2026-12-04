import { describe, expect, it } from 'vitest';

import { RemoteUnavailableError } from '../remotes/errors';
import type { Remote, VaultEnvelopes, WrappedContentKey } from '../remotes/remote';
import { MemoryRemote } from '../testing/memory-remote';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { VaultCreation, type DeviceProjects, type VaultSyncHandOff } from './create-vault';
import {
  PassphraseEmptyError,
  PersonalKeyUnknownError,
  VaultNotFoundError,
  VaultSecretWrongError,
  WrappedKeyUnreadableError,
} from './errors';
import { VaultUnlock } from './unlock-vault';
import { passphraseBytes, randomKey, wrapContentKey, wrapVaultKey, type Argon2idLimits } from './vault-crypto';
import { VAULT_KEYS_SECRET, VaultKeyStore, type VaultKeys } from './vault-keys';

const LIGHT: Argon2idLimits = { opsLimit: 1, memLimit: 8192 };
const PASSPHRASE = 'a long and quiet river';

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

/** A vault created on another device through UC-09, on `remote`: the keys that device keeps. */
async function createdElsewhere(
  remote: MemoryRemote,
  options: { passphrase?: string; projects?: DeviceProjects; limits?: Argon2idLimits } = {},
): Promise<VaultKeys> {
  const keyStore = new VaultKeyStore(new MemorySecureStorage());
  const creation = new VaultCreation({
    remote: () => remote,
    keys: () => Promise.resolve(keyStore),
    projects: options.projects,
    limits: options.limits ?? LIGHT,
  });
  const passphrase = options.passphrase ?? PASSPHRASE;
  await (await creation.prepare(passphrase, passphrase)).store();
  const keys = await keyStore.load();
  if (keys === null) {
    throw new Error('The other device holds no keys.');
  }
  remote.calls.length = 0;
  return keys;
}

function setUp(options: { storage?: MemorySecureStorage; remote?: MemoryRemote } = {}) {
  const remote = options.remote ?? new MemoryRemote();
  const storage = options.storage ?? new MemorySecureStorage();
  const keyStore = new VaultKeyStore(storage);
  const sync = new RecordingSync();
  const unlock = new VaultUnlock({
    remote: (): Remote => remote,
    keys: () => Promise.resolve(keyStore),
    sync,
  });
  return { remote, storage, keyStore, sync, unlock };
}

/** The remote's envelopes, changed by `change`, put back in place of the vault's own. */
async function tamper(remote: MemoryRemote, change: (envelopes: VaultEnvelopes) => void): Promise<void> {
  const envelopes = await remote.getEnvelopes();
  if (envelopes === null) {
    throw new Error('The remote holds no vault.');
  }
  change(envelopes);
  await remote.putEnvelopes(envelopes);
  remote.calls.length = 0;
}

describe('VaultUnlock', () => {
  it('given a vault created on another device, when this device unlocks it with the passphrase, then it holds the same vault key and content keys and sync is told (main flow)', async () => {
    // Arrange
    const { remote, keyStore, sync, unlock } = setUp();
    const other = await createdElsewhere(remote);

    // Act
    await unlock.unlock(PASSPHRASE);

    // Assert
    const held = await keyStore.load();
    expect(held).not.toBeNull();
    expect(held?.vaultKey).toEqual(other.vaultKey);
    expect(held?.personalKeyId).toBe(other.personalKeyId);
    expect(held?.contentKeys).toEqual(other.contentKeys);
    expect(held?.projectKeys).toEqual(new Map());
    expect(sync.unlocked).toBe(1);
    expect(sync.created).toBe(0);
    expect(await unlock.holdsKeys()).toBe(true);
    expect(remote.calls.map((call) => call.method)).toEqual(['getEnvelopes', 'listContentKeys']);
  });

  it('given no keys on the device, when asked, then holds none', async () => {
    // Arrange
    const { unlock } = setUp();

    // Act
    const holds = await unlock.holdsKeys();

    // Assert
    expect(holds).toBe(false);
  });

  it('given a wrong passphrase, when unlocking, then fails as a wrong secret, reads no content key and keeps nothing (AF-01)', async () => {
    // Arrange
    const { remote, storage, sync, unlock } = setUp();
    await createdElsewhere(remote);

    // Act
    const act = unlock.unlock('a long and quiet rivers');

    // Assert
    await expect(act).rejects.toThrow(VaultSecretWrongError);
    expect(remote.calls.map((call) => call.method)).toEqual(['getEnvelopes']);
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    expect(sync.unlocked).toBe(0);
  });

  it.each<[string, (envelopes: VaultEnvelopes) => void]>([
    [
      'its wrapped key changed',
      (envelopes) => {
        const last = envelopes.passphrase.wrappedKey.length - 1;
        envelopes.passphrase.wrappedKey[last] = (envelopes.passphrase.wrappedKey[last] ?? 0) ^ 1;
      },
    ],
    [
      'its salt changed',
      (envelopes) => {
        envelopes.passphrase.salt[0] = (envelopes.passphrase.salt[0] ?? 0) ^ 1;
      },
    ],
    [
      'the recovery envelope in its place',
      (envelopes) => {
        envelopes.passphrase = envelopes.recovery;
      },
    ],
  ])(
    'given a passphrase envelope with %s, when unlocking, then fails as a wrong secret and keeps nothing',
    async (_, change) => {
      // Arrange
      const { remote, storage, unlock } = setUp();
      await createdElsewhere(remote);
      await tamper(remote, change);

      // Act
      const act = unlock.unlock(PASSPHRASE);

      // Assert
      await expect(act).rejects.toThrow(VaultSecretWrongError);
      expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    },
  );

  it('given a passphrase envelope of an unknown format, when unlocking, then fails as unreadable', async () => {
    // Arrange
    const { remote, unlock } = setUp();
    await createdElsewhere(remote);
    await tamper(remote, (envelopes) => {
      envelopes.passphrase.wrappedKey[0] = 2;
    });

    // Act
    const act = unlock.unlock(PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(WrappedKeyUnreadableError);
  });

  it("given an envelope made with limits other than the defaults, when unlocking, then derives with the envelope's own limits", async () => {
    // Arrange
    const { remote, keyStore, unlock } = setUp();
    const other = await createdElsewhere(remote, { limits: { opsLimit: 2, memLimit: 16384 } });

    // Act
    await unlock.unlock(PASSPHRASE);

    // Assert
    expect((await keyStore.load())?.vaultKey).toEqual(other.vaultKey);
  });

  it('given an envelope whose stored limits were changed, when unlocking, then fails as a wrong secret: the limits come from the envelope', async () => {
    // Arrange
    const { remote, unlock } = setUp();
    await createdElsewhere(remote, { limits: { opsLimit: 2, memLimit: 16384 } });
    await tamper(remote, (envelopes) => {
      envelopes.passphrase.opsLimit = 1;
    });

    // Act
    const act = unlock.unlock(PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(VaultSecretWrongError);
  });

  it.each<[string, Partial<Argon2idLimits>]>([
    ['a memory limit past 1 GiB', { memLimit: 2 * 1024 * 1024 * 1024 }],
    ['a memory limit under 8 KiB', { memLimit: 4096 }],
    ['an operations limit past 16', { opsLimit: 17 }],
    ['an operations limit of 0', { opsLimit: 0 }],
  ])(
    'given an envelope asking for %s, when unlocking, then fails as unreadable without deriving',
    async (_, limits) => {
      // Arrange
      const { remote, unlock } = setUp();
      await createdElsewhere(remote);
      await tamper(remote, (envelopes) => {
        Object.assign(envelopes.passphrase, limits);
      });

      // Act
      const act = unlock.unlock(PASSPHRASE);

      // Assert
      await expect(act).rejects.toThrow(WrappedKeyUnreadableError);
    },
  );

  it('given a content key changed on the remote, when unlocking, then fails as unreadable and keeps nothing', async () => {
    // Arrange
    const { remote, storage, unlock } = setUp();
    const other = await createdElsewhere(remote);
    const [stored] = await remote.listContentKeys();
    if (stored === undefined) return;
    const last = stored.wrappedKey.length - 1;
    stored.wrappedKey[last] = (stored.wrappedKey[last] ?? 0) ^ 1;
    await remote.putContentKey(stored);
    remote.calls.length = 0;

    // Act
    const act = unlock.unlock(PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(WrappedKeyUnreadableError);
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    expect(other.contentKeys.size).toBe(1);
  });

  it('given a content key wrapped under another identifier, when unlocking, then fails as unreadable', async () => {
    // Arrange
    const { remote, unlock } = setUp();
    const other = await createdElsewhere(remote);
    const [stored] = await remote.listContentKeys();
    if (stored === undefined) return;
    await remote.deleteContentKey(stored.keyId);
    await remote.putContentKey({ ...stored, keyId: 'e5555555-0000-4000-8000-000000000000' });
    remote.calls.length = 0;

    // Act
    const act = unlock.unlock(PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(WrappedKeyUnreadableError);
    expect(other.personalKeyId).not.toBe('e5555555-0000-4000-8000-000000000000');
  });

  it('given the remote holds no vault, when unlocking, then fails as no vault and keeps nothing', async () => {
    // Arrange
    const { storage, unlock } = setUp();

    // Act
    const act = unlock.unlock(PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(VaultNotFoundError);
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
  });

  it.each(['', '   '])(
    'given the passphrase %j, when unlocking, then fails as empty without reaching the remote',
    async (typed) => {
      // Arrange
      const { remote, unlock } = setUp();

      // Act
      const act = unlock.unlock(typed);

      // Assert
      await expect(act).rejects.toThrow(PassphraseEmptyError);
      expect(remote.calls).toEqual([]);
    },
  );

  it('given the remote cannot be reached, when unlocking, then fails as unavailable and keeps nothing (AF-04)', async () => {
    // Arrange
    const { remote, storage, unlock } = setUp();
    await createdElsewhere(remote);
    remote.failNext('getEnvelopes', new RemoteUnavailableError());

    // Act
    const act = unlock.unlock(PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
  });

  it('given the content keys cannot be read, when unlocking, then fails as unavailable and keeps nothing (AF-04)', async () => {
    // Arrange
    const { remote, storage, unlock } = setUp();
    await createdElsewhere(remote);
    remote.failNext('listContentKeys', new RemoteUnavailableError());

    // Act
    const act = unlock.unlock(PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
  });

  it('given secure storage refuses the keys, when unlocking, then fails and sync is not told', async () => {
    // Arrange
    const { remote, sync, unlock } = setUp({ storage: new FailingStorage() });
    await createdElsewhere(remote);

    // Act
    const act = unlock.unlock(PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow('The keyring is locked.');
    expect(sync.unlocked).toBe(0);
  });

  it('given a passphrase typed in another Unicode form, when unlocking, then it opens the vault as the same passphrase', async () => {
    // Arrange
    const { remote, keyStore, unlock } = setUp();
    const other = await createdElsewhere(remote, { passphrase: 'café au lait' });

    // Act
    await unlock.unlock('café au lait');

    // Assert
    expect((await keyStore.load())?.vaultKey).toEqual(other.vaultKey);
  });

  it("given projects' keys beside the personal one, when unlocking, then the key of kind Personal is the personal one and every key is kept", async () => {
    // Arrange
    const remote = new MemoryRemote();
    const other = await createdElsewhere(remote, {
      projects: { list: () => Promise.resolve(['project-1', 'project-2']) },
    });
    const { keyStore, unlock } = setUp({ remote });

    // Act
    await unlock.unlock(PASSPHRASE);

    // Assert
    const held = await keyStore.load();
    expect(held?.personalKeyId).toBe(other.personalKeyId);
    expect(held?.contentKeys).toEqual(other.contentKeys);
    // Which project uses which key, the projects' own records say once they sync (UC-15): not the remote's keys.
    expect(held?.projectKeys).toEqual(new Map());
  });

  it.each<[string, (keys: WrappedContentKey[]) => WrappedContentKey[]]>([
    ['no key of kind Personal', (keys) => keys.map((key) => ({ ...key, kind: 'Project' }))],
    ['two keys of kind Personal', (keys) => keys.map((key) => ({ ...key, kind: 'Personal' }))],
  ])(
    'given %s, when unlocking, then fails rather than guess the personal key, and keeps nothing',
    async (_name, relabel) => {
      // Arrange
      const remote = new MemoryRemote();
      await createdElsewhere(remote, { projects: { list: () => Promise.resolve(['project-1']) } });
      for (const key of relabel(await remote.listContentKeys())) {
        await remote.putContentKey(key);
      }
      remote.calls.length = 0;
      const { storage, sync, unlock } = setUp({ remote });

      // Act
      const act = unlock.unlock(PASSPHRASE);

      // Assert
      await expect(act).rejects.toThrow(PersonalKeyUnknownError);
      expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
      expect(sync.unlocked).toBe(0);
    },
  );

  it("given the server swaps the kinds of the personal key and a project's key, when unlocking, then neither opens as relabelled and nothing is kept", async () => {
    // Arrange
    const remote = new MemoryRemote();
    await createdElsewhere(remote, { projects: { list: () => Promise.resolve(['project-1']) } });
    for (const key of await remote.listContentKeys()) {
      await remote.putContentKey({ ...key, kind: key.kind === 'Personal' ? 'Project' : 'Personal' });
    }
    remote.calls.length = 0;
    const { storage, sync, unlock } = setUp({ remote });

    // Act
    const act = unlock.unlock(PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(WrappedKeyUnreadableError);
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    expect(sync.unlocked).toBe(0);
  });

  it('given a vault with no content key, when unlocking, then fails rather than guess the personal key', async () => {
    // Arrange
    const { remote, unlock } = setUp();
    const vaultKey = await randomKey();
    const keyId = 'c3333333-0000-4000-8000-000000000000';
    await remote.createVault({
      envelopes: {
        passphrase: await wrapVaultKey(vaultKey, passphraseBytes(PASSPHRASE), 'passphrase', LIGHT),
        recovery: await wrapVaultKey(vaultKey, new Uint8Array(20), 'recovery', LIGHT),
      },
      contentKeys: [
        { keyId, kind: 'Personal', wrappedKey: await wrapContentKey(vaultKey, keyId, 'Personal', await randomKey()) },
      ],
    });
    await remote.deleteContentKey(keyId);

    // Act
    const act = unlock.unlock(PASSPHRASE);

    // Assert
    await expect(act).rejects.toThrow(PersonalKeyUnknownError);
  });
});
