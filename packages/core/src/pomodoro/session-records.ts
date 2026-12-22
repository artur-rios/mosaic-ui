import { readFieldRecord, writeFieldRecord, type FieldRecord } from '../sync/field-merge';

// A Pomodoro session's record (UC-45, the System Requirements Document §4.14 PomodoroSession): an item of kind
// `pomodoro-session`, encrypted with the personal content key (Pomodoro is a full device's, §7), named by its kind. Its
// body is a FieldRecord of format 1, merged field by field, the later change to each field winning (FR-SY-06):
//
//   kind          `focus`, `short-break` or `long-break` (§4.14 Kind)
//   workItemId    the work item it is for (FR-PO-02); null for a session on its own (FR-PO-01)
//   startedAt     when it started, in milliseconds
//   endsAt        when it ends, in milliseconds: kept, so every device computes the time left from its clock (FR-PO-03)
//   pausedAt      when it was paused (UC-46); null while it is not
//   state         `running`, `paused`, `completed` or `stopped`; at most one running or paused per vault (FR-PO-05)
//   deviceId      the device that started it: that device says why when a session started later stops it (the owner's
//                 decision of 2026-12-10); null when unknown
//   supersededBy  the session started later whose start stopped it, after an offline start on two devices; null when
//                 it was not stopped so
//   lengthMs      how long it was to run, in milliseconds, by the settings in force at its start: written once by the
//                 start and never changed (UC-48, the owner's decision of 2026-12-12), so a pause, which moves its end,
//                 never counts as focus, nor a change of the settings since. Absent from a record written before: the
//                 focus history counts that one from its start to its end

/** The kind of a session's item (§4.14), merged field by field. */
export const POMODORO_SESSION_KIND = 'pomodoro-session';

/** The format of a session's record this version reads and writes. */
export const SESSION_RECORD_FORMAT = 1;

/** What a session is: a focus session or a break (§4.14 Kind). UC-45 starts focus sessions; UC-47 the breaks. */
export const SESSION_KINDS = ['focus', 'short-break', 'long-break'] as const;

export type SessionKind = (typeof SESSION_KINDS)[number];

/** Where a session is (§4.14 State). */
export const SESSION_STATES = ['running', 'paused', 'completed', 'stopped'] as const;

export type SessionState = (typeof SESSION_STATES)[number];

/** What a session's record says (§4.14 PomodoroSession). */
export interface SessionRecord {
  kind: SessionKind;
  workItemId: string | null;
  startedAt: number;
  endsAt: number;
  pausedAt: number | null;
  state: SessionState;
  deviceId: string | null;
  supersededBy: string | null;
  /** How long it was to run, in milliseconds, by the settings at its start; null in a record written before it was kept. */
  lengthMs: number | null;
}

/** A new session's record holding `record`, each field changed at `at`. */
export function writeSessionRecord(record: SessionRecord, at: number): Uint8Array {
  const fields: FieldRecord['fields'] = {};
  for (const [name, v] of Object.entries(record)) {
    fields[name] = { v, t: at };
  }
  return writeFieldRecord({ format: SESSION_RECORD_FORMAT, fields });
}

/** `previous` with the fields of `changes` changed at `at`, every other field as it was (FR-SY-06). */
export function changeSessionRecord(previous: Uint8Array, changes: Partial<SessionRecord>, at: number): Uint8Array {
  const record = readFieldRecord(previous) ?? { fields: {} };
  const fields: FieldRecord['fields'] = { ...record.fields };
  for (const [name, v] of Object.entries(changes)) {
    fields[name] = { v, t: at };
  }
  return writeFieldRecord({ format: record.format ?? SESSION_RECORD_FORMAT, fields });
}

/** When the record `body` was last changed: its latest field's time; 0 for a body that is no record. */
export function lastChangedAt(body: Uint8Array): number {
  const record = readFieldRecord(body);
  return Math.max(0, ...Object.values(record?.fields ?? {}).map(({ t }) => t));
}

const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

/** What a session's record says; null when it is no session of a format this version reads. */
export function readSessionRecord(body: Uint8Array): SessionRecord | null {
  const record = readFieldRecord(body);
  if (record?.format !== SESSION_RECORD_FORMAT) {
    return null;
  }
  const { kind, workItemId, startedAt, endsAt, pausedAt, state, deviceId, supersededBy, lengthMs } = Object.fromEntries(
    Object.entries(record.fields).map(([field, value]) => [field, value.v]),
  );
  if (!isOneOf(SESSION_KINDS, kind) || !isOneOf(SESSION_STATES, state) || !isTime(startedAt) || !isTime(endsAt)) {
    return null;
  }
  return {
    kind,
    workItemId: textOrNull(workItemId),
    startedAt,
    endsAt,
    pausedAt: isTime(pausedAt) ? pausedAt : null,
    state,
    deviceId: textOrNull(deviceId),
    supersededBy: textOrNull(supersededBy),
    lengthMs: isTime(lengthMs) && lengthMs > 0 ? lengthMs : null,
  };
}
