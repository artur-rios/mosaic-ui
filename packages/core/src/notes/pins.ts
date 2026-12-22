import { MosaicError } from '../errors';
import { readFieldRecord, writeFieldRecord, type FieldRecord } from '../sync/field-merge';

// A pin (UC-24, FR-NO-18) is a record (the System Requirements Document's §1.3): an item of its own, of kind `pin`,
// encrypted with the personal content key like the notes, so the remote sees neither the note nor that it is pinned.
// Its body is a FieldRecord (FR-SY-06) of two fields:
//
//   note    the note's item identifier: a rename or a move keeps it (UC-20), so the pin follows the note
//   pinned  whether the note is pinned, and when that last changed
//
// One record serves a note for good, pinned and unpinned in turn. Two devices pinning the same note before either saw
// the other's make two records: the note's state is then the latest change among them, which every device reads alike.

/** The kind of a pin's item, merged field by field (FR-SY-06). */
export const PIN_KIND = 'pin';

/** The name of a pin's item: encrypted with it, and never a note's path, which the record must outlive. */
export const PIN_ITEM_NAME = 'pin';

/** Only notes are pinned (FR-NO-18): the path given is another file. */
export class NotANoteError extends MosaicError {
  constructor() {
    super('not-a-note', 'Only notes can be pinned: that file is not a note.');
  }
}

/** A pin record as sync keeps it: its item, whether it is in the Trash, and its body. */
export interface PinRecordItem {
  itemId: string;
  trashedAt: Date | null;
  body: Uint8Array;
}

/** What a pin record says: its note, whether it is pinned, and when that last changed, in milliseconds. */
export interface PinRecord {
  note: string;
  pinned: boolean;
  at: number;
}

/** A note's pin state: pinned or not since `at`, by its records out of the Trash, by item. */
export interface PinState {
  pinned: boolean;
  at: number;
  records: string[];
}

/**
 * The body of a pin record of `note`, pinned or not at `at`: `previous`'s, when given, with only its `pinned` field
 * changed, so a merge keeps whatever else it holds.
 */
export function pinRecordBody(note: string, pinned: boolean, at: number, previous?: Uint8Array): Uint8Array {
  const kept: FieldRecord = (previous === undefined ? null : readFieldRecord(previous)) ?? { fields: {} };
  const fields: FieldRecord['fields'] = { note: { v: note, t: at }, ...kept.fields, pinned: { v: pinned, t: at } };
  return writeFieldRecord({ fields });
}

/** What a pin record's body says; null when it is no pin record. */
export function readPinRecord(body: Uint8Array): PinRecord | null {
  const record = readFieldRecord(body);
  const note = record?.fields.note;
  const pinned = record?.fields.pinned;
  if (note === undefined || pinned === undefined || typeof note.v !== 'string' || typeof pinned.v !== 'boolean') {
    return null;
  }
  return { note: note.v, pinned: pinned.v, at: pinned.t };
}

/**
 * Each note's pin state from its records out of the Trash: the latest change among them wins, and at the same time
 * pinned wins, as FR-SY-06 orders two changes to one field, so every device holding the same records reads the same.
 */
export function pinStates(items: readonly PinRecordItem[]): Map<string, PinState> {
  const states = new Map<string, PinState>();
  for (const item of items) {
    const record = item.trashedAt === null ? readPinRecord(item.body) : null;
    if (record === null) {
      continue;
    }
    const state = states.get(record.note);
    if (state === undefined) {
      states.set(record.note, { pinned: record.pinned, at: record.at, records: [item.itemId] });
      continue;
    }
    state.records.push(item.itemId);
    if (record.at > state.at || (record.at === state.at && record.pinned)) {
      state.pinned = record.pinned;
      state.at = record.at;
    }
  }
  return states;
}
