import { readFieldRecord, writeFieldRecord, type FieldValue } from '../sync/field-merge';
import type { LocalItem } from '../sync/sync-items';
import { ISSUE_COUNTER_KIND, readIssueCounterRecord, readRecordProject, WORK_ITEM_KIND } from './project-records';
import { readWorkItemRecord } from './work-item-records';

// An issue's number (UC-61, FR-IS-01, FR-IS-03, FR-SY-23, BR-52): an issue is made a draft, without a number, and is
// not uploaded until it has one. On its first sync, the device reads its project's issue counter from the remote, takes
// its next number, and uploads the counter with the number after it, on condition that the counter is still the
// revision it read (FR-SY-01, FR-SY-02); when another device took the number first, the upload is refused, and it reads
// the counter again and takes the next (AF-03). Then it writes the number in the issue and uploads it. A number is never
// given twice and only grows: one taken by a device that stops before its issue is uploaded is skipped, never reused.

/**
 * Whether the item `item` is an issue's draft (FR-IS-01): an issue without its number, which is numbered before it is
 * uploaded, in the Trash or out of it, so the remote never holds an issue without one. One waiting to be deleted
 * permanently is not: it is never uploaded again.
 */
export function isDraftIssue(item: Pick<LocalItem, 'kind' | 'body' | 'deleting'>): boolean {
  if (item.kind !== WORK_ITEM_KIND || item.deleting === true) {
    return false;
  }
  const record = readWorkItemRecord(item.body);
  return record?.kind === 'Issue' && record.number === null;
}

/** The issue counter of the project `projectId` among `counters` (§4.10 IssueCounter); null when there is none. */
export function issueCounterOf(counters: readonly LocalItem[], projectId: string): LocalItem | null {
  const held = counters
    .filter((item) => item.kind === ISSUE_COUNTER_KIND && item.deleting !== true)
    .filter((item) => readRecordProject(item.body) === projectId && readIssueCounterRecord(item.body) !== null)
    .sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
  return held[0] ?? null;
}

/** A number taken from an issue counter: the number, and the counter's body and field holding the one after it. */
export interface TakenNumber {
  number: number;
  body: Uint8Array;
  field: FieldValue;
}

/**
 * Takes the next number of the issue counter whose body is `body`, at `now`: the number it holds, and its body holding
 * the one after it. The field is written later than the one it replaces even on a device whose clock is behind, so a
 * merge of the counter with another device's change to another of its fields (a project's deletion, UC-31) keeps the
 * higher number. Null when `body` is no counter.
 */
export function takeIssueNumber(body: Uint8Array, now: number): TakenNumber | null {
  const record = readFieldRecord(body);
  const counter = readIssueCounterRecord(body);
  if (record === null || counter === null) {
    return null;
  }
  const field: FieldValue = { v: counter.nextNumber + 1, t: Math.max(now, (record.fields.nextNumber?.t ?? 0) + 1) };
  return {
    number: counter.nextNumber,
    body: writeFieldRecord({ ...record, fields: { ...record.fields, nextNumber: field } }),
    field,
  };
}

/** `body`, an issue counter's, with its next number `field`, its other fields as they are. */
export function withNextNumber(body: Uint8Array, field: FieldValue): Uint8Array {
  const record = readFieldRecord(body);
  return record === null ? body : writeFieldRecord({ ...record, fields: { ...record.fields, nextNumber: field } });
}

/** How an issue is addressed across projects (FR-IS-03, FR-CL-05): its project's key and its number, `app#12`. */
export function issueReference(projectKey: string, number: number): string {
  return `${projectKey}#${String(number)}`;
}
