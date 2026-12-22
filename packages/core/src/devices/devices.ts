import type { DeviceClient, DevicePlatform } from '../accounts/accounts-client';
import type { KeyReplacementClaim } from '../remotes/remote';

// The account's devices (UC-14, FR-DV-01, FR-DV-05) as every remote carries them: the server in its tables (System
// Requirements Document §5.4), a folder or a drive as a signed device list (FR-DV-08, UC-56 to UC-58).

/** A full device holds the vault key; an agent device only its projects' content keys (UC-11). */
export type DeviceKind = 'Full' | 'Agent';

/** A device of the account, as the device list shows it (UC-14 step 1). */
export interface AccountDevice {
  id: string;
  name: string;
  platform: DevicePlatform;
  client: DeviceClient;
  kind: DeviceKind;
  /**
   * An agent device's projects, as the identifiers of the content keys sealed to it, sorted; null for a full device,
   * and for another agent device when an agent device asks.
   */
  projects: string[] | null;
  signedInAt: Date;
  /** When it last renewed its session or connected live, to within a few minutes. */
  lastActiveAt: Date;
  /** Whether it is the device asking. */
  current: boolean;
  encryptionPublicKey: Uint8Array;
  signingPublicKey: Uint8Array;
}

/**
 * The keys removed devices held that are due to be replaced (UC-14 step 4, FR-VK-19, FR-VK-20): the vault key, which a
 * full device held and with it every content key, or the content keys of removed agent devices' projects.
 */
export interface KeysDue {
  vaultKey: boolean;
  /**
   * The content keys due without a successor yet, sorted: a removed agent device's projects' keys and, with the vault
   * key, every key the vault kept when the full device was removed (UC-59).
   */
  contentKeyIds: string[];
  /**
   * The keys due that have a successor already, not retired yet (UC-59 step 5): the replacement re-encrypts what they
   * encrypt and retires them. Absent: none.
   */
  retiringKeyIds?: string[];
  /** The device replacing the keys now, while its claim lasts (UC-59); absent or null when none is. */
  claim?: KeyReplacementClaim | null;
}

export const NO_KEYS_DUE: KeysDue = { vaultKey: false, contentKeyIds: [] };

/** Whether any key is due to be replaced. */
export function anyKeyDue(keys: KeysDue): boolean {
  return keys.vaultKey || keys.contentKeyIds.length > 0;
}

/**
 * Whether a key replacement has work left (UC-59): keys due, or keys replaced and not retired yet, which a full device
 * finishes, whichever started it.
 */
export function keyReplacementPending(keys: KeysDue): boolean {
  return anyKeyDue(keys) || (keys.retiringKeyIds?.length ?? 0) > 0;
}

/** The claim on the key replacement held by another device than `deviceId` at `now`; null when none is. */
export function claimedElsewhere(keys: KeysDue, deviceId: string, now: Date): KeyReplacementClaim | null {
  const claim = keys.claim ?? null;
  return claim !== null && claim.deviceId.toLowerCase() !== deviceId.toLowerCase() && claim.expiresAt > now
    ? claim
    : null;
}

/**
 * A device off the list (removed, signed out) that signed revisions still current (UC-15 AF-08): its signature is
 * accepted on revisions numbered up to `removedAtRevision`, the last number the account had taken when it left, and on
 * none after.
 */
export interface RemovedSigner {
  id: string;
  kind: DeviceKind;
  signingPublicKey: Uint8Array;
  removedAtRevision: number;
  /**
   * True for a device of the remote the vault was moved from (UC-55): no item revision here is its own, so its bound is
   * 0, while the history entries and comments it signed there still verify. Absent otherwise.
   */
  former?: true;
  /** A former device's name there; null when that remote no longer listed it. Absent for any other. */
  name?: string | null;
  /**
   * In a folder or drive, whose revisions are not numbered (UC-56): the revisions it signed that were current when it
   * left, on which its signature still holds, whatever `removedAtRevision` says. Absent on a server.
   */
  revisions?: string[];
}

/**
 * A former device as the revisions are checked against it (UC-55): a removed signer whose bound takes no item revision
 * of this remote, so only the history entries and comments it signed before the move verify.
 */
export function formerSigner(device: {
  id: string;
  kind: DeviceKind;
  name: string | null;
  signingPublicKey: Uint8Array;
}): RemovedSigner {
  return { ...device, removedAtRevision: 0, former: true };
}

/** The device list: the account's devices, the earliest signed in first, and the keys due. */
export interface DeviceList {
  devices: AccountDevice[];
  /** The keys due to be replaced; null for an agent device, which replaces none. */
  keysDue: KeysDue | null;
  /**
   * The devices off the list whose signatures still vouch for what they uploaded before they left, and the devices of
   * the remote the vault was moved from (`former`, UC-55).
   */
  removedSigners: RemovedSigner[];
}

/** A device removed (UC-14 step 3), with the keys due now, its own included. */
export interface RemovedDevice {
  deviceId: string;
  keysDue: KeysDue;
}

/**
 * A project taken from an agent device (UC-60 step 3): its key, now due to be replaced, and the keys due; `removed` false
 * when the device no longer held it, nothing changing.
 */
export interface TakenProject {
  deviceId: string;
  keyId: string;
  removed: boolean;
  keysDue: KeysDue;
}

/** The device asking, as the list marks it; null when the list does not hold it (its session just ended). */
export function currentDevice(list: DeviceList): AccountDevice | null {
  return list.devices.find((device) => device.current) ?? null;
}

/**
 * Whether the device asking may remove `device`: it is another device of the account (AF-01), and the device asking is
 * a full device (AF-04).
 */
export function canRemove(list: DeviceList, device: AccountDevice): boolean {
  return !device.current && currentDevice(list)?.kind === 'Full';
}
