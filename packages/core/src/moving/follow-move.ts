import { DeviceSessionStore } from '../accounts/device-session-store';
import { LocalDeviceStore } from '../keeping/device-vault';
import type { Keeping } from '../keeping/keeping';
import type { SecureStorage } from '../platform/secure-storage';
import type { Remote } from '../remotes/remote';
import type { SyncEngine } from '../sync/sync-engine';
import { openVaultKeys } from '../vault/unlock-vault';
import { wipe } from '../vault/vault-crypto';
import { VaultKeyStore } from '../vault/vault-keys';
import type { MovedVaultRecord } from './move-records';

// The vault's other devices once it was moved (UC-55 step 5, AF-05): each stops syncing with the remote it left, keeps
// its data, and either joins the vault on the new remote or, when it was moved to another device, keeps a copy of its
// own or removes it.

/**
 * Whether this device, signed in to the new server under a new identifier, joins the vault there without its passphrase
 * (step 5, the owner's Q3): it was a device of the remote the vault left, `formerId`, which the new remote lists among
 * its former devices, and the vault key it holds opens the new remote's content keys. A device removed earlier, whose
 * key was replaced (UC-59), holds a key that opens none: it unlocks with the passphrase (UC-10), the recovery key
 * (UC-13) or a pairing (UC-11), as a new device does.
 */
export async function joinsWithHeldKeys(remote: Remote, storage: SecureStorage, formerId: string): Promise<boolean> {
  const held = await new VaultKeyStore(storage).load();
  if (held === null) {
    return false;
  }
  try {
    const list = await remote.listDevices();
    const wanted = formerId.toLowerCase();
    if (!list.removedSigners.some((signer) => signer.former === true && signer.id.toLowerCase() === wanted)) {
      return false;
    }
    const opened = await openVaultKeys(remote, held.vaultKey).catch(() => null);
    if (opened === null) {
      return false;
    }
    const same = opened.personalKeyId === held.personalKeyId;
    wipe(...opened.contentKeys.values());
    return same;
  } finally {
    wipe(held.vaultKey, ...held.contentKeys.values());
  }
}

/**
 * Takes this device's items into the vault on the new remote (step 5), once it signed in there and holds the keys:
 * every item forgets its revision on the remote left, and the first sync there merges what changed here meanwhile.
 */
export async function joinMovedVault(engine: SyncEngine, moved: MovedVaultRecord): Promise<void> {
  await engine.exclusive(() => engine.rebase(null));
  await moved.clear();
}

/**
 * AF-05, keep a copy: the vault becomes this device's own, kept on it alone (UC-54), its keys where they are, under the
 * identifier the server gave the device, which its history names; the session on the server left is forgotten. Answers
 * how the device keeps the vault now.
 */
export async function keepMovedVaultCopy(
  engine: SyncEngine,
  storage: SecureStorage,
  moved: MovedVaultRecord,
): Promise<Keeping> {
  const sessions = new DeviceSessionStore(storage);
  const id = (await sessions.load())?.deviceId ?? null;
  await engine.exclusive(() => engine.rebase(null));
  if (id !== null) {
    await new LocalDeviceStore(storage).keep(id);
  }
  await sessions.clear();
  await moved.clear();
  return { kind: 'device' };
}
