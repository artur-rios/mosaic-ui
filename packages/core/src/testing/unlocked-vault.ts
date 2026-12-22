// An unlocked full device's vault keys, with real keys, the remote that holds them wrapped, and a new device's key
// pairs: what the pairing flows' tests and the screens' tests start from. Imported by tests only.
import { loadOrCreateDeviceKeys, type DeviceKeys } from '../crypto/device-keys';
import type { WrappedContentKey } from '../remotes/remote';
import { MemoryRemote } from './memory-remote';
import { MemorySecureStorage } from './memory-secure-storage';
import { sampleEnvelopes } from './sample-vault';
import { randomKey, wrapContentKey } from '../vault/vault-crypto';
import { VaultKeyStore, type VaultKeys } from '../vault/vault-keys';

export const PERSONAL_KEY_ID = 'c3333333-0000-4000-8000-000000000000';
export const PROJECT_A_KEY_ID = 'a1111111-0000-4000-8000-000000000000';
export const PROJECT_B_KEY_ID = 'b2222222-0000-4000-8000-000000000000';

export interface UnlockedVault {
  keys: VaultKeys;
  store: VaultKeyStore;
  remote: MemoryRemote;
}

/** A vault with its personal key and two projects' keys, unlocked on a device, and held wrapped by a remote. */
export async function unlockedVault(): Promise<UnlockedVault> {
  const vaultKey = await randomKey();
  const contentKeys = new Map<string, Uint8Array>([
    [PERSONAL_KEY_ID, await randomKey()],
    [PROJECT_A_KEY_ID, await randomKey()],
    [PROJECT_B_KEY_ID, await randomKey()],
  ]);
  const keys: VaultKeys = {
    vaultKey,
    personalKeyId: PERSONAL_KEY_ID,
    contentKeys,
    projectKeys: new Map([
      ['project-a', PROJECT_A_KEY_ID],
      ['project-b', PROJECT_B_KEY_ID],
    ]),
  };
  const wrapped: WrappedContentKey[] = [];
  for (const [keyId, key] of contentKeys) {
    const kind = keyId === PERSONAL_KEY_ID ? 'Personal' : 'Project';
    wrapped.push({ keyId, kind, wrappedKey: await wrapContentKey(vaultKey, keyId, kind, key) });
  }
  const remote = new MemoryRemote();
  await remote.createVault({ envelopes: sampleEnvelopes(), contentKeys: wrapped });
  const store = new VaultKeyStore(new MemorySecureStorage());
  await store.save(keys);
  return { keys, store, remote };
}

/** A new device's key pairs. */
export function newDeviceKeys(): Promise<DeviceKeys> {
  return loadOrCreateDeviceKeys(new MemorySecureStorage());
}
