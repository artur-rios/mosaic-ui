import type { DeviceClient, DevicePlatform, DeviceSession } from '../accounts/accounts-client';
import type { DeviceKeys } from '../crypto/device-keys';
import type { Remote } from '../remotes/remote';
import type { AgentKeyStore } from '../vault/agent-keys';
import { noVaultSync, type VaultSyncHandOff } from '../vault/create-vault';
import { PersonalKeyUnknownError, VaultSecretWrongError, WrappedKeyUnreadableError } from '../vault/errors';
import { openSealedKey } from '../vault/sealed-keys';
import { unwrapContentKey, wipe } from '../vault/vault-crypto';
import type { VaultKeyStore } from '../vault/vault-keys';
import { SealedKeyUnreadableError } from './errors';
import { deviceFingerprint } from './fingerprint';
import type { PairingDeviceKind, PairingGuest, PairingSecret, SealedKeyGrant } from './pairing-remote';

/** How often the new device asks whether the User decided: well inside the server's per-pairing claim budget. */
export const DEFAULT_CLAIM_INTERVAL_MS = 3000;

export interface JoinByPairingOptions {
  /** The remote's pairing side, anonymous: the new device has no session yet. */
  guest: () => PairingGuest;
  /** This device's key pairs, made now when it has none (step 3), and kept in secure storage. */
  deviceKeys: () => Promise<DeviceKeys>;
  /** Keeps the device session the claim answers (FR-AC-09), when a server answers one. */
  saveSession: (session: DeviceSession) => Promise<void>;
  /**
   * Keeps the identifier this device made itself, where no server gives a session (a folder or a drive, UC-56): it is
   * what the vault's device list names it by.
   */
  saveDeviceId?: (deviceId: string) => Promise<void>;
  /**
   * The remote as the new device, signed in with `session` (null where there is none), reads it: a full device reads
   * the content keys there.
   */
  remoteFor: (session: DeviceSession | null) => Remote;
  vaultKeys: () => Promise<VaultKeyStore>;
  agentKeys: () => Promise<AgentKeyStore>;
  sync?: VaultSyncHandOff;
  /** Waits between claims; tests pass one that does not wait. */
  wait?: (ms: number) => Promise<void>;
  claimIntervalMs?: number;
}

/** The device joining, as it describes itself; its public keys are its own, added here. */
export interface JoiningDevice {
  name: string;
  platform: DevicePlatform;
  client: DeviceClient;
}

/** A pairing this device asked for, waiting for the User's answer on the device they pair from. */
export interface PendingPairing {
  pairingId: string;
  claimToken: string;
  deviceKind: PairingDeviceKind;
  expiresAt: Date;
  /**
   * This device's fingerprint (deviceFingerprint), which it shows while it waits: the User approves it on the other
   * device only when that one shows the same.
   */
  fingerprint: string;
}

/**
 * A device that joined: its account (null in a folder or a drive, which has none), itself, what it is, and an agent
 * device's projects' content key identifiers.
 */
export interface JoinedDevice {
  accountId: string | null;
  deviceId: string;
  deviceKind: PairingDeviceKind;
  contentKeyIds: string[];
}

const defaultWait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Joining a vault from another device (UC-11, the new device's side), the same in the app and in the CLI: ask with the
 * code or the QR code and this device's public keys (step 3), wait for the User's answer (steps 4–5), claim the device
 * session and the keys sealed to this device (step 6), open them, check them, and keep them (UC-10 steps 1 and 6).
 *
 * A full device opens the vault key and, with it, every content key the remote holds, and keeps them as an unlocked
 * device does; an agent device opens each of its projects' content keys, and keeps those alone. Nothing is kept unless
 * every key opened and is the key it says: then the session, the keys, and the hand-off to sync, in that order. The keys
 * are never logged.
 */
export class JoinByPairing {
  private readonly sync: VaultSyncHandOff;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly interval: number;

  constructor(private readonly options: JoinByPairingOptions) {
    this.sync = options.sync ?? noVaultSync;
    this.wait = options.wait ?? defaultWait;
    this.interval = options.claimIntervalMs ?? DEFAULT_CLAIM_INTERVAL_MS;
  }

  /** Asks to pair (step 3) with the typed code or the QR code's secret; the remote's refusals pass through (AF-01, AF-02, AF-04). */
  async request(secret: PairingSecret, device: JoiningDevice): Promise<PendingPairing> {
    const keys = await this.options.deviceKeys();
    const request = await this.options.guest().requestPairing(secret, {
      ...device,
      encryptionPublicKey: keys.encryptionPublicKey,
      signingPublicKey: keys.signingPublicKey,
    });
    const fingerprint = await deviceFingerprint(keys.encryptionPublicKey, keys.signingPublicKey);
    return { ...request, fingerprint };
  }

  /**
   * Waits for the User's answer, asking every few seconds, then finishes joining. PairingDeclinedError when declined
   * (AF-03), PairingExpiredError when the pairing's lifetime ends first (AF-01), SealedKeyUnreadableError when a key does
   * not open; `signal` stops waiting.
   */
  async complete(pending: PendingPairing, signal?: AbortSignal): Promise<JoinedDevice> {
    for (;;) {
      signal?.throwIfAborted();
      const claim = await this.options.guest().claimPairing(pending.pairingId, pending.claimToken);
      if (claim.status === 'Claimed') {
        if (claim.deviceKind !== pending.deviceKind) {
          throw new SealedKeyUnreadableError();
        }
        return this.keep(claim.session, claim.deviceId, claim.deviceKind, claim.sealedKeys);
      }
      await this.wait(this.interval);
    }
  }

  private async keep(
    session: DeviceSession | null,
    deviceId: string,
    deviceKind: PairingDeviceKind,
    grants: readonly SealedKeyGrant[],
  ): Promise<JoinedDevice> {
    const deviceKeys = await this.options.deviceKeys();
    const own = { publicKey: deviceKeys.encryptionPublicKey, privateKey: deviceKeys.encryptionPrivateKey };
    const joined = { accountId: session?.accountId ?? null, deviceId, deviceKind };
    const identify = async () => {
      if (session !== null) {
        await this.options.saveSession(session);
      } else {
        await this.options.saveDeviceId?.(deviceId);
      }
    };
    if (deviceKind === 'Full') {
      const vault = await this.openFull(session, grants, own);
      try {
        await identify();
        await (await this.options.vaultKeys()).save(vault);
      } finally {
        wipe(vault.vaultKey, ...vault.contentKeys.values());
      }
      this.sync.vaultUnlocked();
      return { ...joined, contentKeyIds: [] };
    }
    const contentKeys = await openAgent(grants, own);
    try {
      await identify();
      await (await this.options.agentKeys()).save({ contentKeys });
    } finally {
      wipe(...contentKeys.values());
    }
    this.sync.vaultUnlocked();
    return { ...joined, contentKeyIds: [...contentKeys.keys()] };
  }

  /** The vault key sealed to this device, and every content key it opens, read from the remote as this device. */
  private async openFull(
    session: DeviceSession | null,
    grants: readonly SealedKeyGrant[],
    own: { publicKey: Uint8Array; privateKey: Uint8Array },
  ) {
    const [grant, ...others] = grants;
    if (grant?.kind !== 'VaultKey' || others.length > 0) {
      throw new SealedKeyUnreadableError();
    }
    const vaultKey = await openSealedKey(grant.sealedKey, { kind: 'VaultKey' }, own);
    const contentKeys = new Map<string, Uint8Array>();
    try {
      const wrapped = await this.options.remoteFor(session).listContentKeys();
      const personal = wrapped.filter((key) => key.kind === 'Personal');
      if (personal.length !== 1 || personal[0] === undefined) {
        throw new PersonalKeyUnknownError();
      }
      for (const key of wrapped) {
        try {
          contentKeys.set(key.keyId, await unwrapContentKey(vaultKey, key.keyId, key.kind, key.wrappedKey));
        } catch (error) {
          // A vault key that opens no content key is not this vault's: it was sealed, or changed, by someone else.
          throw error instanceof VaultSecretWrongError || error instanceof WrappedKeyUnreadableError
            ? new SealedKeyUnreadableError()
            : error;
        }
      }
      return { vaultKey, personalKeyId: personal[0].keyId, contentKeys, projectKeys: new Map<string, string>() };
    } catch (error) {
      wipe(vaultKey, ...contentKeys.values());
      throw error;
    }
  }
}

/** Each of an agent device's projects' content keys, opened; never a personal key or the vault key. */
async function openAgent(
  grants: readonly SealedKeyGrant[],
  own: { publicKey: Uint8Array; privateKey: Uint8Array },
): Promise<Map<string, Uint8Array>> {
  if (grants.length === 0) {
    throw new SealedKeyUnreadableError();
  }
  const contentKeys = new Map<string, Uint8Array>();
  try {
    for (const grant of grants) {
      if (grant.kind !== 'ContentKey' || grant.contentKeyId === null || grant.contentKeyKind === 'Personal') {
        throw new SealedKeyUnreadableError();
      }
      const target = { kind: 'ContentKey', keyId: grant.contentKeyId, contentKeyKind: 'Project' } as const;
      contentKeys.set(grant.contentKeyId, await openSealedKey(grant.sealedKey, target, own));
    }
    return contentKeys;
  } catch (error) {
    wipe(...contentKeys.values());
    throw error;
  }
}
