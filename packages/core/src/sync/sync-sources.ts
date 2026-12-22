import { DeviceSessionStore } from '../accounts/device-session-store';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { LocalDeviceStore } from '../keeping/device-vault';
import type { SecureStorage } from '../platform/secure-storage';
import { AgentKeyStore } from '../vault/agent-keys';
import type { VaultSyncHandOff } from '../vault/create-vault';
import { VaultKeyStore } from '../vault/vault-keys';
import type { ContentKeyRing, SigningDevice, SyncEngine } from './sync-engine';

/**
 * The content keys in the device's secure storage: a full device's every key and its personal key, or an agent
 * device's projects' keys (FR-VK-16); null while it holds none (locked, or signed out).
 */
export async function storedKeyRing(storage: SecureStorage): Promise<ContentKeyRing | null> {
  const vault = await new VaultKeyStore(storage).load();
  if (vault !== null) {
    return {
      keys: vault.contentKeys,
      personalKeyId: vault.personalKeyId,
      ...(vault.successors === undefined ? {} : { successors: vault.successors }),
    };
  }
  const agent = await new AgentKeyStore(storage).load();
  return agent === null
    ? null
    : {
        keys: agent.contentKeys,
        personalKeyId: null,
        ...(agent.successors === undefined ? {} : { successors: agent.successors }),
      };
}

/**
 * This device's identifier and signing key (FR-SY-20): the signed-in device's, or, keeping its vault on itself (UC-54),
 * its own; null when it is neither.
 */
export async function storedSigningDevice(storage: SecureStorage): Promise<SigningDevice | null> {
  const id = (await new DeviceSessionStore(storage).load())?.deviceId ?? (await new LocalDeviceStore(storage).load());
  if (id === null) {
    return null;
  }
  const keys = await loadOrCreateDeviceKeys(storage);
  return { id, signingPrivateKey: keys.signingPrivateKey };
}

/**
 * Starts a sync once the device holds the vault's keys (UC-09 step 6, UC-10 step 6); its state reports how it went.
 * With `inbox`, the vault's Inbox is made then (FR-PJ-03), on a full device that does not hold it: in a new vault before
 * that sync, which uploads it with the rest; in a vault that exists after a first sync, so the device finds the Inbox
 * when the vault has one, then synced up at once when made. One that cannot be made now is made at the next unlocking.
 */
export function syncHandOff(engine: SyncEngine, inbox?: { ensure(): Promise<boolean> }): VaultSyncHandOff {
  // How a sync went shows in the engine's state.
  const synced = () => engine.sync().catch(() => undefined);
  const made = async () => inbox !== undefined && (await inbox.ensure().catch(() => false));
  return {
    vaultCreated: () => {
      void (async () => {
        await made();
        await synced();
      })();
    },
    vaultUnlocked: () => {
      void (async () => {
        await synced();
        if (await made()) {
          await synced();
        }
      })();
    },
  };
}
