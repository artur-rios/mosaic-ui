import { AccountsClient } from '../../../../packages/core/src/accounts/accounts-client';
import { DeviceSessionStore } from '../../../../packages/core/src/accounts/device-session-store';
import { loadOrCreateDeviceKeys } from '../../../../packages/core/src/crypto/device-keys';
import { ServerClient } from '../../../../packages/core/src/remotes/server/server-client';
import { ServerRemote } from '../../../../packages/core/src/remotes/server/server-remote';
import { SyncEngine } from '../../../../packages/core/src/sync/sync-engine';
import { storedKeyRing, storedSigningDevice } from '../../../../packages/core/src/sync/sync-sources';
import { MemorySecureStorage } from '../../../../packages/core/src/testing/memory-secure-storage';
import { MemorySyncItems } from '../../../../packages/core/src/testing/memory-sync-items';
import { VaultCreation } from '../../../../packages/core/src/vault/create-vault';
import { VaultUnlock } from '../../../../packages/core/src/vault/unlock-vault';
import { VaultKeyStore } from '../../../../packages/core/src/vault/vault-keys';
import { WEB_ORIGIN } from './web-origin';

// A device of the account outside the app's screens, for the sync journeys (UC-15): it signs in with keys of its own,
// as the app and the CLI do, creates or unlocks the vault, and syncs through the core's engine against the suite's
// server, its records in memory (the suite runs outside Vite, which bundles the SQLite migrations).

const PASSWORD = 'correct horse battery';

/** Signs a device of `email`'s account in, creates its vault with `passphrase` or unlocks it, and answers its sync. */
export async function syncingDevice(
  email: string,
  passphrase: string,
  vault: 'create' | 'unlock',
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
  return new SyncEngine({
    remote: () => remote,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    device: () => storedSigningDevice(storage),
  });
}
