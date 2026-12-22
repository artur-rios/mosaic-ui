import type { DeviceClient, DevicePlatform } from '../../accounts/accounts-client';
import { loadSodium } from '../../crypto/sodium';
import type { DeviceKind, KeysDue } from '../../devices/devices';
import { fromBase64, toBase64, utf8 } from '../../encoding';
import { MosaicError } from '../../errors';
import type { FormerDevice } from '../remote';

// The signed device list of a folder remote (FR-DV-07, BR-49, UC-56 step 5), kept as `vault/devices`. There is no server
// to say which devices belong to the vault, so the list says it, and every device checks it before it believes it:
//
//   { "format": 1, "body": "<the list, as JSON text>", "signer": "<device id>",
//     "signature": "<Ed25519, base64>", "mac": "<BLAKE2b-256, base64>" }
//
// The signature is the signer's Ed25519 signature over "mosaic:device-list:1\n" and the body, and the signer must be a
// full device the body lists. The MAC is a keyed BLAKE2b-256 of the same bytes, keyed by a key derived from the vault
// key, which only full devices hold: a full device accepts a list only when both hold, so a program that can write the
// folder but does not hold the vault key cannot make a list of its own. An agent device, which holds no vault key, checks
// the signature, and that the list's version never goes back. Only full devices write the list: the device that creates
// the vault (its first entry), a device that unlocks it with the passphrase (UC-10 step 5), the device that approves a
// pairing (UC-11 step 6), removes a device (UC-14 step 3) or moves the vault there (UC-55).

const FORMAT = 1;
const CONTEXT = 'mosaic:device-list:1\n';
const MAC_KEY_CONTEXT = 'mosaic:device-list-mac:1';

/** A device of the vault, as the folder lists it. */
export interface FolderDevice {
  /** Made by the device itself: there is no server to give it one. */
  id: string;
  name: string;
  platform: DevicePlatform;
  client: DeviceClient;
  kind: DeviceKind;
  /** An agent device's projects, as their content keys' identifiers, sorted; null for a full device. */
  projects: string[] | null;
  encryptionPublicKey: Uint8Array;
  signingPublicKey: Uint8Array;
  addedAt: Date;
}

/**
 * A device taken off the list (UC-14 step 3): no key is sealed to it any more, and its signature holds only on the
 * revisions it signed that were current when it left, so what it wrote stays readable.
 */
export interface FolderRemovedDevice {
  id: string;
  kind: DeviceKind;
  name: string;
  signingPublicKey: Uint8Array;
  removedAt: Date;
  revisions: string[];
}

export interface FolderDeviceList {
  /** One more at every change, so a device never takes an older list for the current one. */
  version: number;
  devices: FolderDevice[];
  removed: FolderRemovedDevice[];
  /** The devices of the remote the vault was moved from (UC-55). */
  former: FormerDevice[];
  /** The keys the removed devices held, due to be replaced (UC-59). */
  keysDue: KeysDue;
}

/** The list as its file holds it: the body as written, with who signed it. */
export interface SignedDeviceList {
  list: FolderDeviceList;
  signer: string;
}

/** The device list cannot be trusted: it is not one this version reads, or its signature or MAC does not hold. */
export class DeviceListUntrustedError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super(
      'remote-device-list-untrusted',
      "The remote folder's device list is not signed by a device of this vault: nothing of it is used.",
      options,
    );
  }
}

/**
 * The device list's MAC does not hold with the vault key this device holds (UC-59): either another device replaced the
 * vault key, and this one picks up the new one to check it again, or the list was tampered with.
 */
export class DeviceListMacError extends DeviceListUntrustedError {}

const PLATFORMS: readonly string[] = ['Android', 'Linux', 'Windows', 'Web'];
const CLIENTS: readonly string[] = ['App', 'Cli'];
const KINDS: readonly string[] = ['Full', 'Agent'];

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function bytesOf(value: unknown): Uint8Array {
  if (!isString(value)) {
    throw new DeviceListUntrustedError();
  }
  try {
    return fromBase64(value);
  } catch (error) {
    throw new DeviceListUntrustedError({ cause: error });
  }
}

function dateOf(value: unknown): Date {
  const date = new Date(isString(value) ? value : Number.NaN);
  if (Number.isNaN(date.getTime())) {
    throw new DeviceListUntrustedError();
  }
  return date;
}

function stringsOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(isString)) {
    throw new DeviceListUntrustedError();
  }
  return [...value];
}

function recordOf(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new DeviceListUntrustedError();
  }
  return value as Record<string, unknown>;
}

function kindOf(value: unknown): DeviceKind {
  if (!isString(value) || !KINDS.includes(value)) {
    throw new DeviceListUntrustedError();
  }
  return value as DeviceKind;
}

function bodyJson(list: FolderDeviceList): string {
  return JSON.stringify({
    version: list.version,
    devices: list.devices.map((device) => ({
      id: device.id,
      name: device.name,
      platform: device.platform,
      client: device.client,
      kind: device.kind,
      projects: device.projects,
      encryptionPublicKey: toBase64(device.encryptionPublicKey),
      signingPublicKey: toBase64(device.signingPublicKey),
      addedAt: device.addedAt.toISOString(),
    })),
    removed: list.removed.map((device) => ({
      id: device.id,
      kind: device.kind,
      name: device.name,
      signingPublicKey: toBase64(device.signingPublicKey),
      removedAt: device.removedAt.toISOString(),
      revisions: device.revisions,
    })),
    former: list.former.map((device) => ({
      id: device.id,
      kind: device.kind,
      name: device.name,
      signingPublicKey: toBase64(device.signingPublicKey),
    })),
    keysDue: {
      vaultKey: list.keysDue.vaultKey,
      contentKeyIds: list.keysDue.contentKeyIds,
      // The keys a key replacement gave a successor and has not retired yet (UC-59 step 5).
      ...((list.keysDue.retiringKeyIds?.length ?? 0) === 0 ? {} : { retiringKeyIds: list.keysDue.retiringKeyIds }),
    },
  });
}

function parseBody(text: string): FolderDeviceList {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new DeviceListUntrustedError({ cause: error });
  }
  const body = recordOf(value);
  const version = body.version;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new DeviceListUntrustedError();
  }
  const list = (key: string) => {
    const each = body[key];
    if (!Array.isArray(each)) {
      throw new DeviceListUntrustedError();
    }
    return each.map(recordOf);
  };
  const devices = list('devices').map((device): FolderDevice => {
    const { id, name, platform, client, projects } = device;
    if (!isString(id) || !isString(name) || !isString(platform) || !PLATFORMS.includes(platform)) {
      throw new DeviceListUntrustedError();
    }
    if (!isString(client) || !CLIENTS.includes(client)) {
      throw new DeviceListUntrustedError();
    }
    const kind = kindOf(device.kind);
    return {
      id,
      name,
      platform: platform as DevicePlatform,
      client: client as DeviceClient,
      kind,
      projects: projects === null ? null : stringsOf(projects),
      encryptionPublicKey: bytesOf(device.encryptionPublicKey),
      signingPublicKey: bytesOf(device.signingPublicKey),
      addedAt: dateOf(device.addedAt),
    };
  });
  const removed = list('removed').map((device): FolderRemovedDevice => {
    if (!isString(device.id) || !isString(device.name)) {
      throw new DeviceListUntrustedError();
    }
    return {
      id: device.id,
      kind: kindOf(device.kind),
      name: device.name,
      signingPublicKey: bytesOf(device.signingPublicKey),
      removedAt: dateOf(device.removedAt),
      revisions: stringsOf(device.revisions),
    };
  });
  const former = list('former').map((device): FormerDevice => {
    if (!isString(device.id) || (device.name !== null && !isString(device.name))) {
      throw new DeviceListUntrustedError();
    }
    return {
      id: device.id,
      kind: kindOf(device.kind),
      name: device.name,
      signingPublicKey: bytesOf(device.signingPublicKey),
    };
  });
  const due = recordOf(body.keysDue);
  if (typeof due.vaultKey !== 'boolean') {
    throw new DeviceListUntrustedError();
  }
  return {
    version,
    devices,
    removed,
    former,
    keysDue: {
      vaultKey: due.vaultKey,
      contentKeyIds: stringsOf(due.contentKeyIds),
      ...(due.retiringKeyIds === undefined ? {} : { retiringKeyIds: stringsOf(due.retiringKeyIds) }),
    },
  };
}

async function macKey(vaultKey: Uint8Array): Promise<Uint8Array> {
  const sodium = await loadSodium();
  return sodium.crypto_generichash(32, utf8(MAC_KEY_CONTEXT), vaultKey);
}

/** The list as its file holds it, signed by `signer`, a full device on it, and MACed with the vault key. */
export async function signDeviceList(
  list: FolderDeviceList,
  signer: { id: string; signingPrivateKey: Uint8Array },
  vaultKey: Uint8Array,
): Promise<Uint8Array> {
  if (!list.devices.some((device) => device.id === signer.id && device.kind === 'Full')) {
    throw new TypeError('Only a full device on the list signs it.');
  }
  const sodium = await loadSodium();
  const body = bodyJson(list);
  const input = utf8(CONTEXT + body);
  const key = await macKey(vaultKey);
  try {
    return utf8(
      JSON.stringify({
        format: FORMAT,
        body,
        signer: signer.id,
        signature: toBase64(sodium.crypto_sign_detached(input, signer.signingPrivateKey)),
        mac: toBase64(sodium.crypto_generichash(32, input, key)),
      }),
    );
  } finally {
    key.fill(0);
  }
}

/**
 * The list a file holds, once checked: signed by a full device it lists and, given the vault key (a full device), with
 * the vault's MAC. DeviceListUntrustedError otherwise.
 */
export async function openDeviceList(bytes: Uint8Array, vaultKey: Uint8Array | null): Promise<SignedDeviceList> {
  let file: Record<string, unknown>;
  try {
    file = recordOf(JSON.parse(new TextDecoder().decode(bytes)));
  } catch (error) {
    throw error instanceof DeviceListUntrustedError ? error : new DeviceListUntrustedError({ cause: error });
  }
  const { format, body, signer } = file;
  if (format !== FORMAT || !isString(body) || !isString(signer)) {
    throw new DeviceListUntrustedError();
  }
  const list = parseBody(body);
  const signing = list.devices.find((device) => device.id === signer && device.kind === 'Full');
  if (signing === undefined) {
    throw new DeviceListUntrustedError();
  }
  const sodium = await loadSodium();
  const input = utf8(CONTEXT + body);
  const signature = bytesOf(file.signature);
  let signed: boolean;
  try {
    signed =
      signature.length === 64 &&
      signing.signingPublicKey.length === 32 &&
      sodium.crypto_sign_verify_detached(signature, input, signing.signingPublicKey);
  } catch {
    signed = false;
  }
  if (!signed) {
    throw new DeviceListUntrustedError();
  }
  if (vaultKey !== null) {
    const key = await macKey(vaultKey);
    try {
      const mac = bytesOf(file.mac);
      const expected = sodium.crypto_generichash(32, input, key);
      if (mac.length !== expected.length || !sodium.memcmp(mac, expected)) {
        throw new DeviceListMacError();
      }
    } finally {
      key.fill(0);
    }
  }
  return { list, signer };
}
