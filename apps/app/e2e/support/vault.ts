import { toBase64 } from '../../../../packages/core/src/encoding';
import { ServerClient } from '../../../../packages/core/src/remotes/server/server-client';
import { ServerRemote } from '../../../../packages/core/src/remotes/server/server-remote';
import { MemorySecureStorage } from '../../../../packages/core/src/testing/memory-secure-storage';
import { VaultCreation } from '../../../../packages/core/src/vault/create-vault';
import { VaultKeyStore } from '../../../../packages/core/src/vault/vault-keys';
import { signInDevice } from './device-session';
import { WEB_ORIGIN } from './web-origin';

// A vault created outside the app's screens, for the journeys that join one (UC-10): another device of the account
// signs in and creates it through the core, as the app does (UC-09), against the suite's server.

/** The vault key the creating device keeps, in base64, to compare with what a joining device holds. */
export interface CreatedVault {
  vaultKey: string;
}

/** Creates `email`'s account's vault with `passphrase`, from a device of its own, with libsodium's moderate limits. */
export async function createVaultFor(email: string, passphrase: string): Promise<CreatedVault> {
  const session = await signInDevice(email);
  const remote = new ServerRemote(
    new ServerClient({ baseUrl: WEB_ORIGIN, accessToken: () => Promise.resolve(session.accessToken) }),
  );
  const keys = new VaultKeyStore(new MemorySecureStorage());
  const creation = new VaultCreation({ remote: () => remote, keys: () => Promise.resolve(keys) });
  await (await creation.prepare(passphrase, passphrase)).store();
  const held = await keys.load();
  if (held === null) {
    throw new Error('The creating device holds no keys.');
  }
  return { vaultKey: toBase64(held.vaultKey) };
}
