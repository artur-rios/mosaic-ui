import { DeviceSessionStore } from '../accounts/device-session-store';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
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
    return { keys: vault.contentKeys, personalKeyId: vault.personalKeyId };
  }
  const agent = await new AgentKeyStore(storage).load();
  return agent === null ? null : { keys: agent.contentKeys, personalKeyId: null };
}

/** The signed-in device's identifier and signing key (FR-SY-20); null when it is signed out. */
export async function storedSigningDevice(storage: SecureStorage): Promise<SigningDevice | null> {
  const session = await new DeviceSessionStore(storage).load();
  if (session === null) {
    return null;
  }
  const keys = await loadOrCreateDeviceKeys(storage);
  return { id: session.deviceId, signingPrivateKey: keys.signingPrivateKey };
}

/**
 * Starts a sync once the device holds the vault's keys (UC-09 step 6, UC-10 step 6); its state reports how it went.
 * With `inbox`, the vault's Inbox is made then (FR-PJ-03), on a full device that does not hold it: after that first
 * sync, so a device unlocking a vault whose Inbox exists finds it, then synced up at once when made.
 */
export function syncHandOff(engine: SyncEngine, inbox?: { ensure(): Promise<boolean> }): VaultSyncHandOff {
  const syncNow = () => {
    void (async () => {
      // How a sync went shows in the engine's state; an Inbox that cannot be made now is made at the next unlocking.
      await engine.sync().catch(() => undefined);
      if (inbox !== undefined && (await inbox.ensure().catch(() => false))) {
        await engine.sync().catch(() => undefined);
      }
    })();
  };
  return { vaultCreated: syncNow, vaultUnlocked: syncNow };
}
