import { toBase64 } from '../../../../packages/core/src/encoding';
import { AddDevice } from '../../../../packages/core/src/pairing/add-device';
import { deviceFingerprint } from '../../../../packages/core/src/pairing/fingerprint';
import { ServerPairing } from '../../../../packages/core/src/pairing/server-pairing';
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
  /** The recovery key the creation showed, as the User wrote it down (UC-13). */
  recoveryKey: string;
}

/** The device that created the vault, unlocked: it adds devices (UC-11) as a full device of the app does. */
export interface UnlockedDevice extends CreatedVault {
  adding: AddDevice;
}

/** Creates `email`'s account's vault with `passphrase`, from a device of its own, with libsodium's moderate limits. */
export async function createVaultFor(email: string, passphrase: string): Promise<CreatedVault> {
  const { vaultKey, recoveryKey } = await unlockedDeviceFor(email, passphrase);
  return { vaultKey, recoveryKey };
}

/** Creates `email`'s account's vault as createVaultFor does, and answers the device that created it, unlocked. */
export async function unlockedDeviceFor(email: string, passphrase: string): Promise<UnlockedDevice> {
  const session = await signInDevice(email);
  const client = new ServerClient({ baseUrl: WEB_ORIGIN, accessToken: () => Promise.resolve(session.accessToken) });
  const remote = new ServerRemote(client);
  const keys = new VaultKeyStore(new MemorySecureStorage());
  const creation = new VaultCreation({ remote: () => remote, keys: () => Promise.resolve(keys) });
  const prepared = await creation.prepare(passphrase, passphrase);
  const recoveryKey = prepared.recoveryKey;
  await prepared.store();
  const held = await keys.load();
  if (held === null) {
    throw new Error('The creating device holds no keys.');
  }
  const adding = new AddDevice({ host: () => new ServerPairing(client), keys: () => Promise.resolve(keys) });
  return { vaultKey: toBase64(held.vaultKey), recoveryKey, adding };
}

/**
 * Approves the first device that asks to join `pairingId` from `adding`, reading the pairing every half second until
 * one asks or `timeoutMs` passes; answers its name and the fingerprint of the keys it sent.
 */
export async function approveWhenRequested(
  adding: AddDevice,
  pairingId: string,
  timeoutMs = 15_000,
): Promise<{ name: string; fingerprint: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await adding.read(pairingId);
    if (state.status === 'Requested' && state.requester !== null) {
      // The fingerprint of the keys this side received, which the new device shows of its own.
      const fingerprint = await deviceFingerprint(
        state.requester.encryptionPublicKey,
        state.requester.signingPublicKey,
      );
      await adding.approve(state);
      return { name: state.requester.name, fingerprint };
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('No device asked to pair in time.');
}
