import { AccountsClient } from '../../../../packages/core/src/accounts/accounts-client';
import { DeviceSessionStore } from '../../../../packages/core/src/accounts/device-session-store';
import { loadOrCreateDeviceKeys } from '../../../../packages/core/src/crypto/device-keys';
import { VaultInbox } from '../../../../packages/core/src/projects/inbox';
import { ServerClient } from '../../../../packages/core/src/remotes/server/server-client';
import type { WrappedContentKey } from '../../../../packages/core/src/remotes/remote';
import { ServerRemote } from '../../../../packages/core/src/remotes/server/server-remote';
import { SyncEngine } from '../../../../packages/core/src/sync/sync-engine';
import { storedKeyRing, storedSigningDevice } from '../../../../packages/core/src/sync/sync-sources';
import { MemorySecureStorage } from '../../../../packages/core/src/testing/memory-secure-storage';
import { MemorySyncItems } from '../../../../packages/core/src/testing/memory-sync-items';
import { VaultCreation } from '../../../../packages/core/src/vault/create-vault';
import { ProjectContentKeys, type ContentKeyUploads } from '../../../../packages/core/src/vault/project-content-keys';
import { VaultUnlock } from '../../../../packages/core/src/vault/unlock-vault';
import { VaultKeyStore } from '../../../../packages/core/src/vault/vault-keys';
import { WEB_ORIGIN } from './web-origin';

// A device of the account outside the app's screens, for the sync journeys (UC-15): it signs in with keys of its own,
// as the app and the CLI do, creates or unlocks the vault, and syncs through the core's engine against the suite's
// server, its records in memory (the suite runs outside Vite, which bundles the SQLite migrations). A vault it creates
// has its Inbox, synced up before it answers, as the app's does (FR-PJ-03); it reads the projects' keys other devices
// made from the server, as a full device does.

const PASSWORD = 'correct horse battery';

/** The projects' keys made here and not yet on the server, in memory with the rest of this device's records. */
class MemoryContentKeyUploads implements ContentKeyUploads {
  private readonly waiting = new Map<string, WrappedContentKey>();

  add(key: WrappedContentKey): Promise<void> {
    if (!this.waiting.has(key.keyId)) {
      this.waiting.set(key.keyId, key);
    }
    return Promise.resolve();
  }

  list(): Promise<WrappedContentKey[]> {
    return Promise.resolve([...this.waiting.values()]);
  }

  remove(keyId: string): Promise<void> {
    this.waiting.delete(keyId);
    return Promise.resolve();
  }

  clear(): Promise<void> {
    this.waiting.clear();
    return Promise.resolve();
  }
}

/**
 * Signs a device of `email`'s account in, creates its vault with `passphrase` or unlocks it, and answers its sync. With
 * `inbox: false`, a vault it creates has no Inbox, as one made before the Inbox existed.
 */
export async function syncingDevice(
  email: string,
  passphrase: string,
  vault: 'create' | 'unlock',
  options: { inbox?: boolean } = {},
): Promise<SyncEngine> {
  const storage = new MemorySecureStorage();
  const keys = await loadOrCreateDeviceKeys(storage);
  const result = await new AccountsClient(new ServerClient({ baseUrl: WEB_ORIGIN })).signIn({
    email,
    password: PASSWORD,
    device: {
      name: 'End-to-end syncing device',
      platform: 'Linux',
      client: 'Cli',
      encryptionPublicKey: keys.encryptionPublicKey,
      signingPublicKey: keys.signingPublicKey,
    },
  });
  if (result.kind !== 'signed-in') {
    throw new Error(`The sign-in did not complete: ${result.kind}`);
  }
  const { session } = result;
  await new DeviceSessionStore(storage).save(session);
  const remote = new ServerRemote(
    new ServerClient({ baseUrl: WEB_ORIGIN, accessToken: () => Promise.resolve(session.accessToken) }),
  );
  const vaultKeys = () => Promise.resolve(new VaultKeyStore(storage));
  if (vault === 'create') {
    const prepared = await new VaultCreation({ remote: () => remote, keys: vaultKeys }).prepare(passphrase, passphrase);
    await prepared.store();
  } else {
    await new VaultUnlock({ remote: () => remote, keys: vaultKeys }).unlock(passphrase);
  }
  const items = new MemorySyncItems();
  const uploads = new MemoryContentKeyUploads();
  const contentKeys = new ProjectContentKeys({
    storage: () => Promise.resolve(storage),
    uploads: () => Promise.resolve(uploads),
  });
  const engine = new SyncEngine({
    remote: () => remote,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys,
    device: () => storedSigningDevice(storage),
  });
  if (vault === 'create' && options.inbox !== false) {
    await new VaultInbox({ keys: contentKeys, items: () => Promise.resolve(items), sync: engine }).ensure();
    const synced = await engine.sync();
    if (synced.state.status !== 'synced') {
      throw new Error(`The vault's Inbox did not sync: ${synced.state.status}`);
    }
  }
  return engine;
}
