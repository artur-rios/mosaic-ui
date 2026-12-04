import { fromBase64, toBase64 } from '../../encoding';
import { RemoteBadResponseError } from '../errors';
import {
  isContentKeyKind,
  type ItemRevision,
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

interface ItemHeader {
  format: number;
  itemId: string;
  baseRevision: string | null;
  contentKeyId: string;
  deviceId: string;
  trashedAt: string | null;
  signature: string;
}

export function encodeItemFile(item: ItemFile): Uint8Array {
  const header: ItemHeader = {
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

/** The revision a file holds; RemoteBadResponseError when it is not an item file this build can read. */
export function decodeItemFile(bytes: Uint8Array): ItemFile {
  if (bytes.length < 4) {
    throw new RemoteBadResponseError();
  }
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  if (4 + length > bytes.length) {
    throw new RemoteBadResponseError();
  }
  const header = parseJson(bytes.subarray(4, 4 + length));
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
    content: bytes.slice(4 + length),
  };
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
