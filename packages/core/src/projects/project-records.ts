import { readFieldRecord, writeFieldRecord, type FieldRecord } from '../sync/field-merge';

// A project's records (UC-28, the System Requirements Document §1.3 and §4.10): the project, its board's columns, its
// views and, for an issue project, its issue counter. Each is an item of its own, of the kinds below, encrypted with the
// project's content key (FR-VK-15), so a remote sees neither a project nor how many columns or views it has, and an
// agent device given the project receives them with its work items (FR-SY-22). The item's name, encrypted with it, is
// the kind: never the project's name, which can change.
//
// A record's body is a FieldRecord of format 1 (`{"format":1,"fields":{…}}`), merged field by field, the later change
// to each field winning (FR-SY-06): a project renamed on one device and given another key on another keeps both. A
// device that reads a record of a newer format, or one that is not a record of its kind, leaves it as it is and shows
// nothing of it.
//
//   project        kind ('Normal' | 'Issue', never changed: FR-PJ-12), name, key, contentKeyId, inbox, createdAt (ms)
//   board-column   project (its project's item id, written once: its time is when the column was made), name,
//                  position (a real number, the first lowest; the last holds what is done; ties by item id), and
//                  removedInto (UC-30: the column its work items went to when it was removed; absent or null while it is
//                  on the board, its time when it was removed). A removed column is not trashed (§8): its record stays,
//                  so a work item another device moved into it offline still finds where to go.
//   view           project (written once: its time is when the view was made), name, type ('List' | 'Table' | 'Board' |
//                  'Roadmap'), position (a real number, the first lowest; ties by item id), filters, sorting, grouping,
//                  columns (a table's fields, in order; null until a view has them), and removedAt (UC-66: when it was
//                  deleted, in ms; absent or null while it is one of the project's views). A deleted view is not trashed:
//                  its record stays, so a project left with none by two devices' deletions gets back the one deleted last
//                  (views.ts).
//   issue-counter  project, nextNumber (from 1; changed only by conditional upload, FR-SY-23, UC-61)
//   work-item      a task (UC-32) or an issue (UC-61) of the project it names: work-item-records.ts
//   milestone      a milestone of the issue project it names (UC-65): milestone-records.ts
//
// Deleting a project (UC-31) puts every one of its records in the Trash at one time, and writes that time in each, as
// the field `deletedAt` (ms): the deletion mark. A record's trashed time and its mark travel in one revision, so a
// device that sees a record out of the Trash with its project's mark knows another device's change brought it back
// (FR-SY-27), and one without it, that the deletion has not reached it yet (projects.ts, settling the Trash).

/** The format of the project records' fields this version reads and writes. */
export const PROJECT_RECORD_FORMAT = 1;

/** A project (FR-PJ-01): a normal project of tasks or an issue project of issues and milestones. */
export const PROJECT_KIND = 'project';

/** A column of a project's board (FR-PJ-04 to FR-PJ-08). */
export const BOARD_COLUMN_KIND = 'board-column';

/** A view of a project (FR-VW-01 to FR-VW-09). */
export const VIEW_KIND = 'view';

/** The next issue number of an issue project (FR-SY-23). */
export const ISSUE_COUNTER_KIND = 'issue-counter';

/** A work item of a project: a task of a normal project (UC-32) or an issue of an issue project (UC-61), §4.11. */
export const WORK_ITEM_KIND = 'work-item';

/** A milestone of an issue project (UC-65), §4.12: milestone-records.ts. */
export const MILESTONE_KIND = 'milestone';

/** The kinds of a project's records, each encrypted with the project's content key (FR-VK-15). */
export const PROJECT_RECORD_KINDS: ReadonlySet<string> = new Set([
  PROJECT_KIND,
  BOARD_COLUMN_KIND,
  VIEW_KIND,
  ISSUE_COUNTER_KIND,
  WORK_ITEM_KIND,
  MILESTONE_KIND,
]);

export type ProjectKind = 'Normal' | 'Issue';

export const PROJECT_KINDS: readonly ProjectKind[] = ['Normal', 'Issue'];

export type ViewType = 'List' | 'Table' | 'Board' | 'Roadmap';

export const VIEW_TYPES: readonly ViewType[] = ['List', 'Table', 'Board', 'Roadmap'];

/** What a project's record says (§4.10 Project). */
export interface ProjectRecord {
  kind: ProjectKind;
  name: string;
  key: string;
  /** The project's current content key, which encrypts its records (FR-VK-15). */
  contentKeyId: string;
  /** Whether it is the vault's Inbox (FR-PJ-03), which UC-54 creates with the vault. */
  inbox: boolean;
  /** When it was created, in milliseconds. */
  createdAt: number;
}

/** What a board column's record says (§4.10 BoardColumn). */
export interface BoardColumnRecord {
  /** The project's item id. */
  project: string;
  name: string;
  /**
   * Its place among the board's columns, the first lowest: new work items go to the first, done ones to the last. A real
   * number, so a column moves between two others by changing its own position alone (UC-30); ties go by item id.
   */
  position: number;
  /** The column its work items went to when it was removed (UC-30 step 3); null, or absent when written, while on the board. */
  removedInto?: string | null;
}

/** When a board column was made and, while it is removed, when it was: the times of its fields. */
export interface BoardColumnTimes {
  madeAt: number;
  removedAt: number | null;
}

/** What a view's record says (§4.10 View): its filters, sorting, grouping and table columns (UC-66, views.ts). */
export interface ViewRecord {
  project: string;
  name: string;
  type: ViewType;
  position: number;
  filters: unknown;
  sorting: unknown;
  grouping: unknown;
  columns: unknown;
  /** When it was deleted, in milliseconds (UC-66 step 4); null, or absent when written, while it is a view of the project. */
  removedAt?: number | null;
}

/** What an issue counter's record says (§4.10 IssueCounter). */
export interface IssueCounterRecord {
  project: string;
  /** The number the next issue numbered gets: from 1, only growing. */
  nextNumber: number;
}

type Values = Record<string, unknown>;

/** A new record of format 1 holding `values`, each changed at `at`. */
function write(values: Values, at: number): Uint8Array {
  const fields: FieldRecord['fields'] = {};
  for (const [name, v] of Object.entries(values)) {
    fields[name] = { v, t: at };
  }
  return writeFieldRecord({ format: PROJECT_RECORD_FORMAT, fields });
}

/** The field of a project's record that says when the project's deletion put it in the Trash (UC-31). */
export const DELETION_MARK = 'deletedAt';

/** The values of a record of format 1; null when the body is none. */
function read(body: Uint8Array): Values | null {
  const record = readFieldRecord(body);
  if (record?.format !== PROJECT_RECORD_FORMAT) {
    return null;
  }
  return Object.fromEntries(Object.entries(record.fields).map(([name, field]) => [name, field.v]));
}

/**
 * `previous` with the fields of `changes` changed at `at`, every other field as it was: what a device writes when it
 * changes a record, so a merge keeps another device's change to another field (FR-SY-06).
 */
export function changeRecord(previous: Uint8Array, changes: Values, at: number): Uint8Array {
  const record = readFieldRecord(previous) ?? { fields: {} };
  const fields: FieldRecord['fields'] = { ...record.fields };
  for (const [name, v] of Object.entries(changes)) {
    fields[name] = { v, t: at };
  }
  return writeFieldRecord({ format: record.format ?? PROJECT_RECORD_FORMAT, fields });
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function writeProjectRecord(record: ProjectRecord, at: number): Uint8Array {
  return write({ ...record }, at);
}

/** What a project's record says; null when it is no project record this version reads. */
export function readProjectRecord(body: Uint8Array): ProjectRecord | null {
  const values = read(body);
  if (values === null) {
    return null;
  }
  const { kind, name, key, contentKeyId, inbox, createdAt } = values;
  if (
    !PROJECT_KINDS.includes(kind as ProjectKind) ||
    !isText(name) ||
    !isText(key) ||
    !isText(contentKeyId) ||
    typeof inbox !== 'boolean' ||
    !isNumber(createdAt)
  ) {
    return null;
  }
  return { kind: kind as ProjectKind, name, key, contentKeyId, inbox, createdAt };
}

export function writeBoardColumnRecord(record: BoardColumnRecord, at: number): Uint8Array {
  return write({ ...record }, at);
}

/** What a board column's record says; null when it is none. */
export function readBoardColumnRecord(body: Uint8Array): BoardColumnRecord | null {
  const values = read(body);
  if (values === null) {
    return null;
  }
  const { project, name, position } = values;
  const removedInto = values.removedInto ?? null;
  if (!isText(project) || !isText(name) || !isNumber(position) || (removedInto !== null && !isText(removedInto))) {
    return null;
  }
  return { project, name, position, removedInto };
}

/**
 * When a board column's record was made, the time of its `project` field, which no change rewrites, and when it was
 * removed, the time of its `removedInto` field while it names a column: what settles two columns of one name and two
 * removals that would leave too few columns (UC-30). Null when the body is no record.
 */
export function readBoardColumnTimes(body: Uint8Array): BoardColumnTimes | null {
  const record = readFieldRecord(body);
  const made = record?.fields.project;
  if (record === null || made === undefined) {
    return null;
  }
  const removed = record.fields.removedInto;
  return { madeAt: made.t, removedAt: removed === undefined || removed.v === null ? null : removed.t };
}

export function writeViewRecord(record: ViewRecord, at: number): Uint8Array {
  return write({ ...record }, at);
}

/**
 * What a view's record says; null when it is none. Filters, sorting, grouping and columns not set are null, and so is
 * `removedAt` while the view was not deleted.
 */
export function readViewRecord(body: Uint8Array): ViewRecord | null {
  const values = read(body);
  if (values === null) {
    return null;
  }
  const { project, name, type, position } = values;
  const removedAt = values.removedAt ?? null;
  if (
    !isText(project) ||
    !isText(name) ||
    !VIEW_TYPES.includes(type as ViewType) ||
    !isNumber(position) ||
    (removedAt !== null && !isNumber(removedAt))
  ) {
    return null;
  }
  return {
    project,
    name,
    type: type as ViewType,
    position,
    filters: values.filters ?? null,
    sorting: values.sorting ?? null,
    grouping: values.grouping ?? null,
    columns: values.columns ?? null,
    removedAt,
  };
}

/** When a view's record was made: the time of its `project` field, which no change rewrites (UC-66). Null for no record. */
export function readViewMadeAt(body: Uint8Array): number | null {
  return readFieldRecord(body)?.fields.project?.t ?? null;
}

export function writeIssueCounterRecord(record: IssueCounterRecord, at: number): Uint8Array {
  return write({ ...record }, at);
}

/** What an issue counter's record says; null when it is none. */
export function readIssueCounterRecord(body: Uint8Array): IssueCounterRecord | null {
  const values = read(body);
  if (values === null) {
    return null;
  }
  const { project, nextNumber } = values;
  return isText(project) && Number.isSafeInteger(nextNumber) && (nextNumber as number) >= 1
    ? { project, nextNumber: nextNumber as number }
    : null;
}

/**
 * When a project's deletion last put the record `body` in the Trash, in milliseconds (its deletion mark, UC-31); null
 * when none did, or when the body is no record of a format this version reads.
 */
export function readDeletionMark(body: Uint8Array): number | null {
  const at = read(body)?.[DELETION_MARK];
  return isNumber(at) ? at : null;
}

/**
 * The project a column's, a view's or an issue counter's record `body` names (its `project` field); null when it names
 * none, or is no record of a format this version reads.
 */
export function readRecordProject(body: Uint8Array): string | null {
  const project = read(body)?.project;
  return isText(project) ? project : null;
}

/**
 * The kinds of record a project holds: they go to the Trash, come back from it and are deleted with it (UC-31), and a
 * work item's or a milestone's go with it when it was deleted with it (UC-32, UC-65).
 */
const HELD_KINDS: ReadonlySet<string> = new Set([
  BOARD_COLUMN_KIND,
  VIEW_KIND,
  ISSUE_COUNTER_KIND,
  WORK_ITEM_KIND,
  MILESTONE_KIND,
]);

/**
 * The project whose record holds the item of `kind` and `body`: a column's, a view's, an issue counter's, a work
 * item's or a milestone's; null for any other item. A sync sends no change of such an item once its project was deleted permanently, and
 * the permanent deletion of one deleted with its project (deletedWithProject) only once its project's went through,
 * dropping it when its project's was refused (UC-31, UC-52).
 */
export function holdingProject(kind: string, body: Uint8Array): string | null {
  return HELD_KINDS.has(kind) ? readRecordProject(body) : null;
}

/**
 * Whether the item of `kind` and `body`, in the Trash since `trashedAt`, went there with its project (UC-31): a
 * column, a view and an issue counter always do; a work item or a milestone when its deletion mark is its time in the
 * Trash, as the project's deletion leaves it, and not when it was deleted on its own (UC-33, UC-65 AF-02), which is
 * deleted permanently on its own too.
 */
export function deletedWithProject(kind: string, body: Uint8Array, trashedAt: Date | null): boolean {
  if (kind !== WORK_ITEM_KIND && kind !== MILESTONE_KIND) {
    return true;
  }
  const mark = readDeletionMark(body);
  return mark !== null && mark === trashedAt?.getTime();
}
