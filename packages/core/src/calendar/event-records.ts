import { isCalendarDate } from '../projects/task-fields';
import { readFieldRecord, writeFieldRecord, type FieldRecord } from '../sync/field-merge';
import type { EventRepeat, EventWhen } from './event-repeat';

// An event's record (UC-41, the System Requirements Document §4.13): an item of kind `event`, encrypted with the
// personal content key like the notes (the calendar is a full device's, §7: an agent device holds no such key), named
// by its kind and never by its title. Its body is a FieldRecord of format 1, merged field by field, the later change to
// each field winning (FR-SY-06):
//
//   title      required, at most 200 characters
//   when       { allDay: false, start, end }: instants in milliseconds, end after start; or { allDay: true, date }: a
//              day of the calendar, YYYY-MM-DD, in no time zone. One field, so two devices that changed the times
//              before they synced keep one side's, never one's start with the other's end
//   place      text, or null
//   notes      text, or null
//   repeat     { rule, timeZone }: an iCalendar RRULE and the time zone of the device that set it (event-repeat.ts), or
//              null when it does not repeat. One field, so a merge keeps one device's whole rule
//   createdAt  when it was created, in milliseconds
//
// What two devices add or take away of its lists must survive the merge, so each entry is a field of its own:
//
//   reminder:<minutes>   a reminder, so many minutes before the start (0 at the start): true, or null once removed
//   exception:<key>      an occurrence of a repeating event that is not as the series says (the owner's decision of
//                        2026-12-09), named by its original start (event-repeat.ts, `occurrenceKey`): { removed: true }
//                        for one deleted, skipped as iCalendar's EXDATE skips it; or the changed occurrence's own title,
//                        when, place, notes and reminders, whole; null for none. One field per occurrence, so two devices
//                        that changed two occurrences keep both, and two that changed the same one keep the later change
//                        whole, as a field's later change wins.

/** The kind of an event's item (§4.13), merged field by field. */
export const EVENT_KIND = 'event';

/** The format of an event's record this version reads and writes. */
export const EVENT_RECORD_FORMAT = 1;

/** The longest title, in characters, as a task's (FR-TK-01). */
export const MAX_EVENT_TITLE_LENGTH = 200;

/** The furthest a reminder is before the start: 4 weeks, in minutes. */
export const MAX_REMINDER_MINUTES = 40_320;

/** An occurrence of a repeating event changed on its own: its own title, times, place, notes and reminders. */
export interface ChangedOccurrence {
  title: string;
  when: EventWhen;
  place: string | null;
  notes: string | null;
  reminders: number[];
}

/** An occurrence that is not as its series says: removed, or changed on its own. */
export type EventException = { removed: true } | ChangedOccurrence;

/** What an event's record says (§4.13 Event). */
export interface EventRecord {
  title: string;
  when: EventWhen;
  place: string | null;
  notes: string | null;
  /** Minutes before the start, each once, smallest first. */
  reminders: number[];
  repeat: EventRepeat | null;
  /** The exceptions of a repeating event's occurrences, by the occurrence's key. */
  exceptions: Record<string, EventException>;
  createdAt: number;
}

const REMINDER = 'reminder:';
const EXCEPTION = 'exception:';

/** The field of the reminder `minutes` before the start. */
export function reminderField(minutes: number): string {
  return `${REMINDER}${String(minutes)}`;
}

/** The field of the exception of the occurrence `key`. */
export function exceptionField(key: string): string {
  return `${EXCEPTION}${key}`;
}

/** The values of an event's record, each field as it is written. */
export function eventValues(record: EventRecord): Record<string, unknown> {
  const values: Record<string, unknown> = {
    title: record.title,
    when: record.when,
    place: record.place,
    notes: record.notes,
    repeat: record.repeat,
    createdAt: record.createdAt,
  };
  for (const minutes of record.reminders) {
    values[reminderField(minutes)] = true;
  }
  for (const [key, exception] of Object.entries(record.exceptions)) {
    values[exceptionField(key)] = exception;
  }
  return values;
}

/** A new event's record holding `record`, each field changed at `at`. */
export function writeEventRecord(record: EventRecord, at: number): Uint8Array {
  const fields: FieldRecord['fields'] = {};
  for (const [name, v] of Object.entries(eventValues(record))) {
    fields[name] = { v, t: at };
  }
  return writeFieldRecord({ format: EVENT_RECORD_FORMAT, fields });
}

/**
 * `previous` with the fields of `changes` changed at `at`, every other field as it was: what a device writes when it
 * changes an event, so a merge keeps another device's change to another field (FR-SY-06).
 */
export function changeEventRecord(previous: Uint8Array, changes: Record<string, unknown>, at: number): Uint8Array {
  const record = readFieldRecord(previous) ?? { fields: {} };
  const fields: FieldRecord['fields'] = { ...record.fields };
  for (const [name, v] of Object.entries(changes)) {
    fields[name] = { v, t: at };
  }
  return writeFieldRecord({ format: record.format ?? EVENT_RECORD_FORMAT, fields });
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const textOrNull = (value: unknown): string | null => (isText(value) ? value : null);

/** Whether `minutes` is a reminder's offset: a whole number of minutes from 0 to 4 weeks. */
export function isReminderMinutes(minutes: unknown): minutes is number {
  return (
    typeof minutes === 'number' && Number.isSafeInteger(minutes) && minutes >= 0 && minutes <= MAX_REMINDER_MINUTES
  );
}

/** The when a record's value is; null when it is none. */
export function readWhen(value: unknown): EventWhen | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const when = value as Record<string, unknown>;
  if (when.allDay === true) {
    return isText(when.date) && isCalendarDate(when.date) ? { allDay: true, date: when.date } : null;
  }
  if (when.allDay === false && isNumber(when.start) && isNumber(when.end) && when.end > when.start) {
    return { allDay: false, start: when.start, end: when.end };
  }
  return null;
}

function readRepeat(value: unknown): EventRepeat | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { rule, timeZone } = value as Record<string, unknown>;
  return isText(rule) && isText(timeZone) ? { rule, timeZone } : null;
}

function readReminders(value: unknown): number[] {
  return Array.isArray(value) ? [...new Set(value.filter(isReminderMinutes))].sort((a, b) => a - b) : [];
}

function readException(value: unknown): EventException | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const exception = value as Record<string, unknown>;
  if (exception.removed === true) {
    return { removed: true };
  }
  const when = readWhen(exception.when);
  if (!isText(exception.title) || when === null) {
    return null;
  }
  return {
    title: exception.title,
    when,
    place: textOrNull(exception.place),
    notes: textOrNull(exception.notes),
    reminders: readReminders(exception.reminders),
  };
}

/** What an event's record says; null when it is no event of a format this version reads. */
export function readEventRecord(body: Uint8Array): EventRecord | null {
  const record = readFieldRecord(body);
  if (record?.format !== EVENT_RECORD_FORMAT) {
    return null;
  }
  const values = Object.fromEntries(Object.entries(record.fields).map(([name, field]) => [name, field.v]));
  const { title, createdAt } = values;
  const when = readWhen(values.when);
  if (!isText(title) || when === null || !isNumber(createdAt)) {
    return null;
  }
  const reminders: number[] = [];
  const exceptions: Record<string, EventException> = {};
  for (const [name, value] of Object.entries(values)) {
    if (name.startsWith(REMINDER)) {
      const minutes = Number(name.slice(REMINDER.length));
      if (value === true && /^\d+$/u.test(name.slice(REMINDER.length)) && isReminderMinutes(minutes)) {
        reminders.push(minutes);
      }
    } else if (name.startsWith(EXCEPTION)) {
      const exception = readException(value);
      if (exception !== null) {
        exceptions[name.slice(EXCEPTION.length)] = exception;
      }
    }
  }
  return {
    title,
    when,
    place: textOrNull(values.place),
    notes: textOrNull(values.notes),
    reminders: reminders.sort((a, b) => a - b),
    repeat: readRepeat(values.repeat),
    exceptions,
    createdAt,
  };
}
