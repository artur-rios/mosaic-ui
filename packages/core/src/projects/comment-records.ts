import { readFieldRecord, writeFieldRecord, type FieldRecord } from '../sync/field-merge';

// A comment on an issue (UC-64, FR-IS-12, the System Requirements Document §4.12 Comment): a record of its own, an item
// of kind `comment`, encrypted with the content key of its issue's project (FR-VK-15), named by its kind. Its body is a
// FieldRecord of format 1, merged field by field, the later change to each field winning (FR-SY-06):
//
//   workItem   the issue it is on, by its item id: only issues have comments
//   body       its text, Markdown, 1 to 65,536 characters; "" once it is deleted
//   device     the device that wrote it, by its id on the remote: never changed, and checked on download against the
//              device that signed its first revision (revision-check.ts, checkComment)
//   createdAt  when it was written, in milliseconds
//   editedAt   when its text last changed, in milliseconds; null until it is edited
//   deletedAt  when it was deleted, in milliseconds; null while it is in the thread
//
// A comment is deleted by a revision like any other (the owner's decision of 2026-12-12), never on the remote: its body
// emptied and its deletion time set, on a full device as on an agent device, which the server refuses any deletion
// (FR-SY-22). Both fields are written at COMMENT_DELETION_AT, after any time a device's clock gives, so the deletion
// wins the merge over an edit another device had not synced, whenever that edit was made, and a deleted comment is
// never edited: it is gone from the thread on every device. Its text stays in the deletion's history entry, from which
// undoing the deletion writes it back (UC-69 AF-02): a revision of the comment with that text and its deletion time
// cleared, both written at the undo's time, so it is back on every device that takes the revision.

/** The kind of a comment's item (§4.12), merged field by field. */
export const COMMENT_KIND = 'comment';

/** The format of a comment's record this version reads and writes. */
export const COMMENT_RECORD_FORMAT = 1;

/** The longest comment, in characters (FR-IS-12). */
export const MAX_COMMENT_LENGTH = 65_536;

/** When a deletion's fields are written: after every change, so the deletion wins every merge (see above). */
export const COMMENT_DELETION_AT = Number.MAX_SAFE_INTEGER;

/** What a comment's record says (§4.12 Comment). */
export interface CommentRecord {
  /** The issue it is on. */
  workItem: string;
  /** Its Markdown; "" once deleted. */
  body: string;
  /** The device that wrote it. */
  device: string;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
}

/** A new comment's record holding `record`, each field written at `record.createdAt`. */
export function writeCommentRecord(record: Omit<CommentRecord, 'editedAt' | 'deletedAt'>): Uint8Array {
  const values: CommentRecord = { ...record, editedAt: null, deletedAt: null };
  const fields: FieldRecord['fields'] = {};
  for (const [name, v] of Object.entries(values)) {
    fields[name] = { v, t: record.createdAt };
  }
  return writeFieldRecord({ format: COMMENT_RECORD_FORMAT, fields });
}

function changed(previous: Uint8Array, values: Partial<CommentRecord>, at: number): Uint8Array {
  const record = readFieldRecord(previous) ?? { fields: {} };
  const fields: FieldRecord['fields'] = { ...record.fields };
  for (const [name, v] of Object.entries(values)) {
    fields[name] = { v, t: at };
  }
  return writeFieldRecord({ format: record.format ?? COMMENT_RECORD_FORMAT, fields });
}

/** `previous` with the text `body`, edited at `at`; every other field as it was (FR-SY-06). */
export function editCommentRecord(previous: Uint8Array, body: string, at: number): Uint8Array {
  return changed(previous, { body, editedAt: at }, at);
}

/** `previous` deleted at `at`: its body emptied, both written at COMMENT_DELETION_AT so the deletion wins every merge. */
export function deleteCommentRecord(previous: Uint8Array, at: number): Uint8Array {
  return changed(previous, { body: '', deletedAt: at }, COMMENT_DELETION_AT);
}

/** `previous`, a deleted comment, written back with the text `body` at `at` (UC-69 AF-02): its deletion time cleared. */
export function restoreCommentRecord(previous: Uint8Array, body: string, at: number): Uint8Array {
  return changed(previous, { body, deletedAt: null }, at);
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** What a comment's record says; null when it is no comment of a format this version reads. */
export function readCommentRecord(body: Uint8Array): CommentRecord | null {
  const record = readFieldRecord(body);
  if (record?.format !== COMMENT_RECORD_FORMAT) {
    return null;
  }
  const values = Object.fromEntries(Object.entries(record.fields).map(([name, field]) => [name, field.v]));
  const { workItem, body: text, device, createdAt } = values;
  const editedAt = values.editedAt ?? null;
  const deletedAt = values.deletedAt ?? null;
  if (
    !isText(workItem) ||
    typeof text !== 'string' ||
    !isText(device) ||
    !isTime(createdAt) ||
    (editedAt !== null && !isTime(editedAt)) ||
    (deletedAt !== null && !isTime(deletedAt))
  ) {
    return null;
  }
  // A deleted comment says nothing, whatever text a merge left beside its deletion.
  return { workItem, body: deletedAt === null ? text : '', device, createdAt, editedAt, deletedAt };
}

/** The device that wrote the comment whose record is `body`; null when it is no comment this version reads. */
export function commentWriter(body: Uint8Array): string | null {
  return readCommentRecord(body)?.device ?? null;
}
