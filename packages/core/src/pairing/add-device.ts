import type { RemoteKind } from '../remotes/remote';
import { noProjects, type DeviceProjects } from '../vault/create-vault';
import { sealKey } from '../vault/sealed-keys';
import type { VaultKeys, VaultKeyStore } from '../vault/vault-keys';
import { AgentProjectsRequiredError, PairingFinishedError, VaultLockedError } from './errors';
import type { OpenedPairing, PairingDeviceKind, PairingHost, PairingState, SealedKeyUpload } from './pairing-remote';

/**
 * What an agent device paired through a folder or a drive can reach (UC-11 AF-06, FR-RM-06): every file of the vault,
 * though it decrypts only its projects. Shown before the code; null for the server, which hands it its projects alone.
 */
export function agentReachWarning(remoteKind: RemoteKind): string | null {
  switch (remoteKind) {
    case 'server':
      return null;
    case 'dropbox':
      return "This agent device will reach every file of Mosaic's folder in Dropbox, but it can decrypt only its projects.";
    default:
      return "This agent device will reach every file of the vault's folder or drive, but it can decrypt only its projects.";
  }
}

export interface AddDeviceOptions {
  /** The remote's pairing side, signed in as this device. */
  host: () => PairingHost;
  /** This device's vault keys: it must hold them, unlocked, to hand them over. */
  keys: () => Promise<VaultKeyStore>;
  /** The projects on this device, which an agent device is paired with. */
  projects?: DeviceProjects;
}

/** A project an agent device can be paired with: its identifier, and the content key that encrypts it. */
export interface PairableProject {
  projectId: string;
  contentKeyId: string;
}

/**
 * Adding a device from this one (UC-11, the Other device's side), the same in the app and in the CLI: open a pairing for
 * a full device or an agent device and its projects (steps 1–2), read the request (step 4), and approve it by sealing
 * the vault key, or each project's content key, to the requesting device's X25519 public key (step 5, FR-VK-18), or
 * decline it (AF-03). No key leaves this device unsealed, and the personal key is never handed to an agent device.
 */
export class AddDevice {
  private readonly projects: DeviceProjects;

  constructor(private readonly options: AddDeviceOptions) {
    this.projects = options.projects ?? noProjects;
  }

  /**
   * The projects an agent device can be given: each project on this device whose content key this device holds. None
   * until projects exist (M-04), and then an agent device cannot be added (AF-07).
   */
  async pairableProjects(): Promise<PairableProject[]> {
    const keys = await this.unlockedKeys();
    const projectIds = await this.projects.list();
    return projectIds.flatMap((projectId) => {
      const contentKeyId = keys.projectKeys.get(projectId);
      return contentKeyId === undefined || contentKeyId === keys.personalKeyId ? [] : [{ projectId, contentKeyId }];
    });
  }

  /**
   * Opens a pairing (steps 1–2) for a full device, or for an agent device and the content keys `contentKeyIds` of its
   * projects, at least one (AF-07), each a project's key this device holds: never the personal key. VaultLockedError
   * when this device does not hold the vault's keys.
   */
  async open(deviceKind: PairingDeviceKind, contentKeyIds: readonly string[] = []): Promise<OpenedPairing> {
    const keys = await this.unlockedKeys();
    if (deviceKind === 'Agent') {
      if (contentKeyIds.length === 0) {
        throw new AgentProjectsRequiredError();
      }
      if (contentKeyIds.some((id) => id === keys.personalKeyId || !keys.contentKeys.has(id))) {
        throw new TypeError("An agent device is paired only with its projects' keys.");
      }
    }
    return this.options.host().openPairing(deviceKind, deviceKind === 'Agent' ? [...new Set(contentKeyIds)] : []);
  }

  /** The pairing as the remote holds it now: whether a device asked, and which (step 4). */
  read(pairingId: string): Promise<PairingState> {
    return this.options.host().getPairing(pairingId);
  }

  /**
   * Approves the device that asked (step 5): seals to its encryption public key the vault key, for a full device, or each
   * of the pairing's content keys, for an agent device, and sends them. PairingFinishedError when no device asked or the
   * pairing is over.
   */
  async approve(pairing: PairingState): Promise<void> {
    if (pairing.status !== 'Requested' || pairing.requester === null) {
      throw new PairingFinishedError();
    }
    const keys = await this.unlockedKeys();
    const recipient = pairing.requester.encryptionPublicKey;
    let sealedKeys: SealedKeyUpload[];
    if (pairing.deviceKind === 'Full') {
      sealedKeys = [{ contentKeyId: null, sealedKey: await sealKey(keys.vaultKey, { kind: 'VaultKey' }, recipient) }];
    } else {
      sealedKeys = [];
      for (const keyId of pairing.contentKeyIds) {
        const key = keys.contentKeys.get(keyId);
        if (key === undefined || keyId === keys.personalKeyId) {
          throw new TypeError("An agent device is paired only with its projects' keys.");
        }
        const target = { kind: 'ContentKey', keyId, contentKeyKind: 'Project' } as const;
        sealedKeys.push({ contentKeyId: keyId, sealedKey: await sealKey(key, target, recipient) });
      }
    }
    await this.options.host().approvePairing(pairing.pairingId, sealedKeys);
  }

  /** Declines the device that asked, or closes a pairing no device asked for yet (AF-03). */
  decline(pairingId: string): Promise<void> {
    return this.options.host().declinePairing(pairingId);
  }

  private async unlockedKeys(): Promise<VaultKeys> {
    const keys = await (await this.options.keys()).load();
    if (keys === null) {
      throw new VaultLockedError();
    }
    return keys;
  }
}
