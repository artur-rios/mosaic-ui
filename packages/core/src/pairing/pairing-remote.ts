import type { DeviceClient, DeviceDescription, DevicePlatform, DeviceSession } from '../accounts/accounts-client';
import type { ContentKeyKind } from '../remotes/remote';

// Pairing a device (UC-11) as each remote carries it: the server through its pairing endpoints (System Requirements
// Document §5.3), a folder or a drive as files and a signed device list (FR-DV-08, UC-56 to UC-58). The device that
// adds another uses a PairingHost; the device that joins, which has no session yet, a PairingGuest. Neither ever sends
// an unsealed key: the remote carries the pairing without reading what it hands over (FR-VK-10).

/** What the new device becomes: a full device, which receives the vault key, or an agent device, its projects' keys. */
export type PairingDeviceKind = 'Full' | 'Agent';

export type PairingStatus = 'Open' | 'Requested' | 'Approved' | 'Claimed' | 'Declined' | 'Expired';

/** A pairing just opened (UC-11 step 2): what the device that opened it shows, this once. */
export interface OpenedPairing {
  pairingId: string;
  /** The one-time secret the QR code carries beside the identifier. */
  secret: string;
  /** The 8-character code, without its hyphen. */
  code: string;
  deviceKind: PairingDeviceKind;
  /** An agent device's projects' content key identifiers; none for a full device. */
  contentKeyIds: string[];
  expiresAt: Date;
}

/** The device that asked to pair, as it described itself (UC-11 step 4). */
export interface PairingRequester {
  name: string;
  platform: DevicePlatform;
  client: DeviceClient;
  encryptionPublicKey: Uint8Array;
  signingPublicKey: Uint8Array;
}

/** A pairing as the device that opened it reads it. */
export interface PairingState {
  pairingId: string;
  status: PairingStatus;
  deviceKind: PairingDeviceKind;
  contentKeyIds: string[];
  expiresAt: Date;
  /** The device that asked; null before one did. */
  requester: PairingRequester | null;
}

/** A key sealed to the new device, as the approving device sends it: none for the vault key, or a content key's id. */
export interface SealedKeyUpload {
  contentKeyId: string | null;
  sealedKey: Uint8Array;
}

/** What the new device asks with: the typed code, or the QR code's pairing identifier and secret. */
export type PairingSecret = { code: string } | { pairingId: string; secret: string };

/** The answer to the new device's request (UC-11 step 3): the claim token it claims its keys and session with. */
export interface PairingRequest {
  pairingId: string;
  claimToken: string;
  deviceKind: PairingDeviceKind;
  expiresAt: Date;
}

/** A key sealed to this device: the vault key, or a content key of `contentKeyKind`. */
export interface SealedKeyGrant {
  kind: 'VaultKey' | 'ContentKey';
  contentKeyId: string | null;
  /** The content key's kind, when the remote says it; null for the vault key. */
  contentKeyKind: ContentKeyKind | null;
  sealedKey: Uint8Array;
}

/**
 * A claim's answer: still waiting for the User, or claimed, with the new device's identifier, kind and sealed keys, and
 * the session a server gives it; a folder or a drive gives none (null), and the device made its identifier itself.
 */
export type PairingClaim =
  | { status: 'Requested' }
  | {
      status: 'Claimed';
      session: DeviceSession | null;
      deviceId: string;
      deviceKind: PairingDeviceKind;
      sealedKeys: SealedKeyGrant[];
    };

/** The side of the device that adds another (UC-11 steps 1, 2, 4, 5): an unlocked full device, signed in. */
export interface PairingHost {
  readonly remoteKind: string;
  /** Opens a pairing for a full device (no projects) or an agent device and its projects' content keys. */
  openPairing(deviceKind: PairingDeviceKind, contentKeyIds: readonly string[]): Promise<OpenedPairing>;
  getPairing(pairingId: string): Promise<PairingState>;
  /** Approves with exactly the keys the pairing hands over, each sealed to the requesting device. */
  approvePairing(pairingId: string, sealedKeys: readonly SealedKeyUpload[]): Promise<void>;
  /** Declines a requested pairing, or closes one no device asked for yet (AF-03). */
  declinePairing(pairingId: string): Promise<void>;
}

/** The side of the device that joins (UC-11 steps 3, 6): it has no session until its claim succeeds. */
export interface PairingGuest {
  requestPairing(secret: PairingSecret, device: DeviceDescription): Promise<PairingRequest>;
  claimPairing(pairingId: string, claimToken: string): Promise<PairingClaim>;
}
