import { fromBase64, toBase64 } from '../../encoding';
import { RemoteBadResponseError } from '../errors';
import {
  isContentKeyKind,
  VAULT_MOVE_KINDS,
  type ItemRevision,
  type VaultMove,
  type VaultEnvelope,
  type VaultEnvelopes,
  type WrappedContentKey,
} from '../remote';

// The files of a folder remote (System Requirements Document §4.15). An item revision's file holds a header (its
// item, base revision, content key, device and signature: what NFR-07 lets a remote see) and then the ciphertext
// as it is: a 4-byte big-endian header length, the header as UTF-8 JSON, the content. The envelopes are one JSON
// file, and so is each content key: its kind and its wrapped key. Each format has a number, so a later one can be told
// apart.

const FORMAT = 1;

/** An item revision as its file holds it: everything but its revision, which is the file's name. */
export type ItemFile = Omit<ItemRevision, 'revision'>;

interface StoredHeader {
  format: number;
  itemId: string;
  baseRevision: string | null;
  contentKeyId: string;
  deviceId: string;
  trashedAt: string | null;
  signature: string;
}

export function encodeItemFile(item: ItemFile): Uint8Array {
  const header: StoredHeader = {
    format: FORMAT,
    itemId: item.itemId,
    baseRevision: item.baseRevision,
    contentKeyId: item.contentKeyId,
    deviceId: item.deviceId,
    trashedAt: item.trashedAt?.toISOString() ?? null,
    signature: toBase64(item.signature),
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const bytes = new Uint8Array(4 + json.length + item.content.length);
  new DataView(bytes.buffer).setUint32(0, json.length);
  bytes.set(json, 4);
  bytes.set(item.content, 4 + json.length);
  return bytes;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNullableString(value: unknown): value is string | null {
  return value === null || isString(value);
}

function parseJson(bytes: Uint8Array): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof value === 'object' && value !== null) {
      return value as Record<string, unknown>;
    }
  } catch (error) {
    throw new RemoteBadResponseError({ cause: error });
  }
  throw new RemoteBadResponseError();
}

function decodeBase64(text: string): Uint8Array {
  try {
    return fromBase64(text);
  } catch (error) {
    throw new RemoteBadResponseError({ cause: error });
  }
}

function parseDate(value: string | null): Date | null {
  if (value === null) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new RemoteBadResponseError();
  }
  return date;
}

/** An item revision's header, as its file's first bytes hold it: everything but its revision and its content. */
export type ItemHeader = Omit<ItemFile, 'content'>;

/**
 * How many of a file's first bytes hold its header: null while `prefix` is too short to tell, or to hold it whole.
 * RemoteBadResponseError when the header cannot be one.
 */
export function itemHeaderLength(prefix: Uint8Array): number | null {
  if (prefix.length < 4) {
    return null;
  }
  const length = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength).getUint32(0);
  if (length > 1024 * 1024) {
    throw new RemoteBadResponseError();
  }
  return 4 + length;
}

/** The header the first bytes of an item file hold (at least `itemHeaderLength` of them); RemoteBadResponseError otherwise. */
export function decodeItemHeader(prefix: Uint8Array): ItemHeader {
  const end = itemHeaderLength(prefix);
  if (end === null || end > prefix.length) {
    throw new RemoteBadResponseError();
  }
  const header = parseJson(prefix.subarray(4, end));
  const { format, itemId, baseRevision, contentKeyId, deviceId, trashedAt, signature } = header;
  if (
    format !== FORMAT ||
    !isString(itemId) ||
    !isNullableString(baseRevision) ||
    !isString(contentKeyId) ||
    !isString(deviceId) ||
    !isNullableString(trashedAt) ||
    !isString(signature)
  ) {
    throw new RemoteBadResponseError();
  }
  return {
    itemId,
    baseRevision,
    contentKeyId,
    deviceId,
    trashedAt: parseDate(trashedAt),
    signature: decodeBase64(signature),
  };
}

/** The revision a file holds; RemoteBadResponseError when it is not an item file this build can read. */
export function decodeItemFile(bytes: Uint8Array): ItemFile {
  const header = decodeItemHeader(bytes);
  const end = itemHeaderLength(bytes) ?? 0;
  return { ...header, content: bytes.slice(end) };
}

function envelopeJson(envelope: VaultEnvelope) {
  return {
    wrappedKey: toBase64(envelope.wrappedKey),
    salt: toBase64(envelope.salt),
    opsLimit: envelope.opsLimit,
    memLimit: envelope.memLimit,
  };
}

function isLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function parseEnvelope(value: unknown): VaultEnvelope {
  if (typeof value !== 'object' || value === null) {
    throw new RemoteBadResponseError();
  }
  const { wrappedKey, salt, opsLimit, memLimit } = value as Record<string, unknown>;
  if (!isString(wrappedKey) || !isString(salt) || !isLimit(opsLimit) || !isLimit(memLimit)) {
    throw new RemoteBadResponseError();
  }
  return { wrappedKey: decodeBase64(wrappedKey), salt: decodeBase64(salt), opsLimit, memLimit };
}

/** Both envelopes as one JSON file: each its wrapped key and salt in base64, and its Argon2id limits. */
export function encodeEnvelopes(envelopes: VaultEnvelopes): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      format: FORMAT,
      passphrase: envelopeJson(envelopes.passphrase),
      recovery: envelopeJson(envelopes.recovery),
    }),
  );
}

export function decodeEnvelopes(bytes: Uint8Array): VaultEnvelopes {
  const { format, passphrase, recovery } = parseJson(bytes);
  if (format !== FORMAT) {
    throw new RemoteBadResponseError();
  }
  return { passphrase: parseEnvelope(passphrase), recovery: parseEnvelope(recovery) };
}

/** A content key as its file holds it: everything but its identifier, which is the file's name. */
export type ContentKeyFile = Omit<WrappedContentKey, 'keyId'>;

/** A content key as one JSON file: its kind, and its wrapped key in base64. */
export function encodeContentKeyFile(key: ContentKeyFile): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({ format: FORMAT, kind: key.kind, wrappedKey: toBase64(key.wrappedKey) }),
  );
}

/** The content key a file holds; RemoteBadResponseError when it is not a key file this build can read. */
export function decodeContentKeyFile(bytes: Uint8Array): ContentKeyFile {
  const { format, kind, wrappedKey } = parseJson(bytes);
  if (format !== FORMAT || !isContentKeyKind(kind) || !isString(wrappedKey)) {
    throw new RemoteBadResponseError();
  }
  return { kind, wrappedKey: decodeBase64(wrappedKey) };
}

/** The move record (UC-55 step 4) as one JSON file: where the vault went, when, and by which device. */
export function encodeMove(move: VaultMove): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      format: FORMAT,
      kind: move.kind,
      address: move.address,
      movedAt: move.movedAt.toISOString(),
      deviceId: move.deviceId,
      deviceName: move.deviceName,
    }),
  );
}

/** The move a file records; RemoteBadResponseError when it is not one this build can read. */
export function decodeMove(bytes: Uint8Array): VaultMove {
  const { format, kind, address, movedAt, deviceId, deviceName } = parseJson(bytes);
  if (
    format !== FORMAT ||
    !isString(kind) ||
    !(VAULT_MOVE_KINDS as readonly string[]).includes(kind) ||
    !isNullableString(address) ||
    !isString(movedAt) ||
    !isString(deviceId) ||
    !isString(deviceName)
  ) {
    throw new RemoteBadResponseError();
  }
  const date = parseDate(movedAt);
  if (date === null) {
    throw new RemoteBadResponseError();
  }
  return { kind: kind as VaultMove['kind'], address, movedAt: date, deviceId, deviceName };
}
