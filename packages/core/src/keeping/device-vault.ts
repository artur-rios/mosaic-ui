import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { MosaicError } from '../errors';
import type { SecureStorage } from '../platform/secure-storage';
import { createContentKey, randomUuid } from '../vault/content-keys';
import { randomKey, wipe } from '../vault/vault-crypto';
import { VaultKeyStore } from '../vault/vault-keys';

/** The name this device's own identifier is kept under in secure storage, once it keeps a vault on itself. */
export const LOCAL_DEVICE_SECRET = 'mosaic.local-device';

/** A vault kept on this device only does not sync (UC-54, FR-VK-23): asked to, it says so. */
export class VaultKeptOnDeviceError extends MosaicError {
  constructor() {
    super('kept-on-device', 'This vault is kept on this device only: it does not sync.');
  }
}

/**
 * This device's identifier where no server gave it one: the device of a vault kept on the device, which signs its
 * history with it (FR-HI-01) and names its Pomodoro sessions. Moving the vault to a remote (UC-55) registers the device
 * there under another identifier; the history signed before names this one.
 */
export class LocalDeviceStore {
  constructor(private readonly storage: SecureStorage) {}

  /** The identifier; null when this device keeps no vault on itself. */
  async load(): Promise<string | null> {
    const stored = await this.storage.get(LOCAL_DEVICE_SECRET);
    if (stored === null) {
      return null;
    }
    try {
      const { format, id } = JSON.parse(stored) as { format?: unknown; id?: unknown };
      return format === 1 && typeof id === 'string' && id !== '' ? id : null;
    } catch {
      return null;
    }
  }

  /**
   * Keeps `id` as this device's own identifier (UC-55 AF-05): a vault moved to another device and kept here as a copy
   * goes on with the identifier the server gave it, which its history names.
   */
  async keep(id: string): Promise<void> {
    await this.storage.set(LOCAL_DEVICE_SECRET, JSON.stringify({ format: 1, id }));
  }

  /** Forgets the identifier: the vault was moved to a server (UC-55), which named the device anew. */
  async forget(): Promise<void> {
    await this.storage.delete(LOCAL_DEVICE_SECRET);
  }

  /** The identifier, made the first time. */
  async ensure(): Promise<string> {
    const existing = await this.load();
    if (existing !== null) {
      return existing;
    }
    const id = randomUuid();
    await this.storage.set(LOCAL_DEVICE_SECRET, JSON.stringify({ format: 1, id }));
    return id;
  }
}

/**
 * Keeps the vault on this device only (UC-54 step 3, step 5, FR-VK-23): the device's encryption and signing key pairs
 * (FR-VK-17), an identifier of its own, and the vault's keys, a random vault key and the personal content key, in secure
 * storage as a full device holds them, with no passphrase and no envelope: nothing is encrypted, since nothing leaves the
 * device, and the keys are there for what is derived from them (the Inbox's identifiers, the projects' keys, the
 * Pomodoro settings' and the repeating tasks' identifiers), so the vault is the same as one that syncs. Moving it to a
 * remote (UC-55) wraps these keys there rather than making new ones. A device that holds the keys already keeps them.
 */
export async function createDeviceVault(storage: SecureStorage): Promise<{ deviceId: string }> {
  await loadOrCreateDeviceKeys(storage);
  const deviceId = await new LocalDeviceStore(storage).ensure();
  const store = new VaultKeyStore(storage);
  if ((await store.load()) === null) {
    const vaultKey = await randomKey();
    const personal = await createContentKey(vaultKey, 'Personal');
    try {
      await store.save({
        vaultKey,
        personalKeyId: personal.keyId,
        contentKeys: new Map([[personal.keyId, personal.key]]),
        projectKeys: new Map(),
      });
    } finally {
      wipe(vaultKey, personal.key);
    }
  }
  return { deviceId };
}
