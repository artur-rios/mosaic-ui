import type { DeviceClient, DevicePlatform } from '../../accounts/accounts-client';
import { loadOrCreateDeviceKeys } from '../../crypto/device-keys';
import { LocalDeviceStore } from '../../keeping/device-vault';
import type { SecureStorage } from '../../platform/secure-storage';
import { AgentKeyStore } from '../../vault/agent-keys';
import { VaultKeyStore } from '../../vault/vault-keys';
import type { FolderSelf } from './folder-remote';

export interface FolderDeviceDescription {
  name: string;
  platform: DevicePlatform;
  client: DeviceClient;
}

/**
 * This device as a folder vault knows it (UC-56), read from secure storage each time: the identifier it made itself
 * (LocalDeviceStore), its key pairs, and the vault key it holds as a full device, or its projects' keys as an agent
 * device. Null before it has an identifier: a device that has not joined the vault yet. `identifier` answers it instead
 * where the device has not kept it yet: a move into the folder (UC-55), which keeps it once done.
 */
export function folderSelf(
  storage: () => Promise<SecureStorage>,
  describe: () => FolderDeviceDescription,
  identifier?: () => Promise<string | null>,
): () => Promise<FolderSelf | null> {
  return async () => {
    const held = await storage();
    const id = (await identifier?.()) ?? (await new LocalDeviceStore(held).load());
    if (id === null) {
      return null;
    }
    const keys = await loadOrCreateDeviceKeys(held);
    const vault = await new VaultKeyStore(held).load();
    const agent = vault === null ? await new AgentKeyStore(held).load() : null;
    return {
      id,
      ...describe(),
      kind: agent === null ? 'Full' : 'Agent',
      projects: agent === null ? null : [...agent.contentKeys.keys()].sort(),
      encryptionPublicKey: keys.encryptionPublicKey,
      signingPublicKey: keys.signingPublicKey,
      signingPrivateKey: keys.signingPrivateKey,
      encryptionPrivateKey: keys.encryptionPrivateKey,
      vaultKey: vault?.vaultKey ?? null,
      vaultKeyVersion: vault?.vaultKeyVersion ?? 1,
    };
  };
}
