import { loadSodium } from '../crypto/sodium';
import { fromBase64, toBase64, utf8 } from '../encoding';
import { readFieldRecord, writeFieldRecord, type FieldRecord } from '../sync/field-merge';

// An item's history (FR-HI-01, BR-47, the System Requirements Document §4.12 HistoryEntry): every change a device makes
// to a work item, a comment, a project or a view is recorded as an entry of its own, an item of kind `history-entry`,
// encrypted with the content key of the item's project (the personal key for an item of no project), and never changed
// once it is written. Its body is a FieldRecord of format 1, each field written at the entry's time:
//
//   item       the item changed, by its item id
//   device     the device that made the change, by its id on the remote
//   at         when, in milliseconds
//   changes    each field of the item's record that changed, by its name: `{"old": …, "new": …}`, null for a field the
//              record did not have, or no longer has. The fields are the record's own, as it merges them (FR-SY-06): a
//              tag, a subtask's text or a linked note is a field of its own (work-item-records.ts), so an entry says what
//              was added or taken away. An item's first entry, its creation, has every field it was made with
//   workItem   a comment's entry only (UC-64): the issue the comment is on, by its item id, so the issue's history can
//              show its comments' entries (UC-69), each comment's change an entry of the comment's own
//   undoes     an undo's entry only (UC-69, FR-HI-04): the entry it undoes, by its id. An undo is an entry like any
//              other, the opposite change of every field that entry changed, so it can be undone in turn
//   signature  the device's Ed25519 signature, in base64, over the lines below joined by "\n", in UTF-8:
//
//                mosaic:history:1
//                <entry id>
//                <item id>
//                <device id>
//                <at>
//                <changes as canonical JSON: every object's keys sorted>
//                <work item id>, for a comment's entry only
//                undoes:<entry id>, for an undo's entry only
//
// The revision that carries an entry is signed too (FR-SY-20), by whichever device uploads it; the entry's own signature
// stays the device's that made the change, so it still holds once another device has re-encrypted it under a new key
// (FR-VK-19). A device accepts a downloaded entry only when that signature is a device's of the vault allowed to make the
// change (FR-SY-21, BR-46): revision-check.ts.
//
// A change that is no field of the record, an item moved to the Trash or taken out of it, is recorded under the name
// `trashedAt`, its old and new deletion time in milliseconds (null out of the Trash), as a milestone's record holds it.
//
// An entry is kept 1 year (FR-HI-05, BR-47): one older is no longer listed, and the full devices remove it from the
// remote as they sync (historyCutoff); an item deleted permanently takes its entries with it.

/** The kind of a history entry's item. */
export const HISTORY_ENTRY_KIND = 'history-entry';

/** The format of the history entries' fields this version reads and writes. */
export const HISTORY_RECORD_FORMAT = 1;

/** A field's value before a change and after it; null when the record did not have it, or no longer has it. */
export interface FieldChange {
  old: unknown;
  new: unknown;
}

/** What a history entry says, but its signature: who changed what of which item, and when. */
export interface UnsignedHistoryEntry {
  /** The entry's own id: its item's. */
  id: string;
  /** The item changed. */
  item: string;
  /** The device that changed it. */
  device: string;
  /** When, in milliseconds. */
  at: number;
  changes: Record<string, FieldChange>;
  /** A comment's entry only (UC-64): the issue the comment is on, which the entry belongs to as well. */
  workItem?: string;
  /** An undo's entry only (UC-69, FR-HI-04): the entry it undoes. */
  undoes?: string;
}

/** A history entry (§4.12): what it says, and its device's signature over it. */
export interface HistoryEntry extends UnsignedHistoryEntry {
  signature: Uint8Array;
}

/** The name a move to the Trash, or out of it, is recorded under: the deletion time before and after, or null. */
export const TRASHED_AT_CHANGE = 'trashedAt';

/**
 * The oldest time, in milliseconds, of an entry still kept `now` (FR-HI-05, UC-69 AF-03): the same instant a year
 * earlier, by UTC. An entry made before it is no longer listed, and the full devices remove it.
 */
export function historyCutoff(now: Date): number {
  const cutoff = new Date(now.getTime());
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  return cutoff.getTime();
}

const SIGNATURE_BYTES = 64;
const UNDOES_LINE = 'undoes:';
const PUBLIC_KEY_BYTES = 32;

/** `value` as JSON with every object's keys sorted, absent values as null: what a signature covers, on every device alike. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Each field's value in a record's body; none when it is no FieldRecord. */
function valuesOf(body: Uint8Array | null): Record<string, unknown> {
  const record = body === null ? null : readFieldRecord(body);
  return Object.fromEntries(Object.entries(record?.fields ?? {}).map(([name, field]) => [name, field.v ?? null]));
}

/**
 * The fields whose value differs between a record's body `before` (null for a new item) and `after`, each with both
 * values: what a history entry records. A field written again with the value it had is no change.
 */
export function fieldChanges(before: Uint8Array | null, after: Uint8Array): Record<string, FieldChange> {
  const old = valuesOf(before);
  const now = valuesOf(after);
  const changes: Record<string, FieldChange> = {};
  for (const name of [...new Set([...Object.keys(old), ...Object.keys(now)])].sort()) {
    const was = old[name] ?? null;
    const is = now[name] ?? null;
    if (canonicalJson(was) !== canonicalJson(is)) {
      changes[name] = { old: was, new: is };
    }
  }
  return changes;
}

/** The bytes a history entry's signature covers. */
export function historySigningInput(entry: UnsignedHistoryEntry): Uint8Array {
  // Canonical JSON holds no line break, so the work item's line, when there is one, is told apart from the changes; the
  // undone entry's line is marked, so it is told apart from a work item's.
  const lines = [
    'mosaic:history:1',
    entry.id,
    entry.item,
    entry.device,
    String(entry.at),
    canonicalJson(entry.changes),
  ];
  if (entry.workItem !== undefined) {
    lines.push(entry.workItem);
  }
  if (entry.undoes !== undefined) {
    lines.push(`${UNDOES_LINE}${entry.undoes}`);
  }
  return utf8(lines.join('\n'));
}

/** Signs `entry` with the device's 64-byte Ed25519 secret key. */
export async function signHistoryEntry(
  signingPrivateKey: Uint8Array,
  entry: UnsignedHistoryEntry,
): Promise<Uint8Array> {
  const sodium = await loadSodium();
  return sodium.crypto_sign_detached(historySigningInput(entry), signingPrivateKey);
}

/** Whether `entry`'s signature is the device with `signingPublicKey`'s; false for a malformed one. */
export async function verifyHistoryEntry(signingPublicKey: Uint8Array, entry: HistoryEntry): Promise<boolean> {
  if (entry.signature.length !== SIGNATURE_BYTES || signingPublicKey.length !== PUBLIC_KEY_BYTES) {
    return false;
  }
  const sodium = await loadSodium();
  try {
    return sodium.crypto_sign_verify_detached(entry.signature, historySigningInput(entry), signingPublicKey);
  } catch {
    return false;
  }
}

/** A history entry's body: its fields, each written at its time. */
export function writeHistoryEntry(entry: HistoryEntry): Uint8Array {
  const values: Record<string, unknown> = {
    item: entry.item,
    device: entry.device,
    at: entry.at,
    changes: entry.changes,
    ...(entry.workItem === undefined ? {} : { workItem: entry.workItem }),
    ...(entry.undoes === undefined ? {} : { undoes: entry.undoes }),
    signature: toBase64(entry.signature),
  };
  const fields: FieldRecord['fields'] = {};
  for (const [name, v] of Object.entries(values)) {
    fields[name] = { v, t: entry.at };
  }
  return writeFieldRecord({ format: HISTORY_RECORD_FORMAT, fields });
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** What the history entry `id`'s body says; null when it is no entry of a format this version reads. */
export function readHistoryEntry(id: string, body: Uint8Array): HistoryEntry | null {
  const record = readFieldRecord(body);
  if (record?.format !== HISTORY_RECORD_FORMAT) {
    return null;
  }
  const { item, device, at, changes, signature, workItem, undoes } = Object.fromEntries(
    Object.entries(record.fields).map(([name, field]) => [name, field.v]),
  );
  if (
    !isText(item) ||
    !isText(device) ||
    typeof at !== 'number' ||
    !Number.isFinite(at) ||
    typeof changes !== 'object' ||
    changes === null ||
    Array.isArray(changes) ||
    !isText(signature) ||
    (workItem !== undefined && !isText(workItem)) ||
    (undoes !== undefined && !isText(undoes))
  ) {
    return null;
  }
  const read: Record<string, FieldChange> = {};
  for (const [name, change] of Object.entries(changes as Record<string, unknown>)) {
    if (typeof change !== 'object' || change === null || !('old' in change) || !('new' in change)) {
      return null;
    }
    read[name] = { old: change.old, new: change.new };
  }
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(signature);
  } catch {
    return null;
  }
  return {
    id,
    item,
    device,
    at,
    changes: read,
    ...(workItem === undefined ? {} : { workItem }),
    ...(undoes === undefined ? {} : { undoes }),
    signature: bytes,
  };
}
