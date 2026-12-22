import { readFieldRecord, writeFieldRecord, type FieldRecord } from '../sync/field-merge';

// A calendar subscription's record (UC-43, the System Requirements Document §4.13 CalendarSubscription): an item of kind
// `calendar-subscription`, encrypted with the personal content key like an event's (the calendar is a full device's,
// §7), named by its kind and never by its name or address, which are the calendar's secrets. Its body is a FieldRecord
// of format 1, merged field by field, the later change to each field winning (FR-SY-06):
//
//   name       required, at most 100 characters: what the calendar shows its events under
//   address    required, an absolute `http` or `https` address: the calendar's private iCalendar address
//   color      required, the name of one of CALENDAR_COLORS (the owner's decision of 2026-12-10): each device shows it
//              in its own light or dark value, so the record holds the name, never a value
//   createdAt  when it was added, in milliseconds
//
// Its events are never synced: each device fetches the feed and keeps them in its own cache (calendar-feeds.ts).

/** The kind of a subscription's item (§4.13), merged field by field. */
export const SUBSCRIPTION_KIND = 'calendar-subscription';

/** The format of a subscription's record this version reads and writes. */
export const SUBSCRIPTION_RECORD_FORMAT = 1;

/** The longest name, in characters. */
export const MAX_SUBSCRIPTION_NAME_LENGTH = 100;

/**
 * The colors a subscribed calendar is shown in (the owner's decision of 2026-12-10): 8, each with a light and a dark
 * value of enough contrast in the app's theme (`--calendar-color-<name>`). The form offers the first one no
 * subscription has yet.
 */
export const CALENDAR_COLORS = ['blue', 'green', 'gold', 'orange', 'red', 'pink', 'brown', 'indigo'] as const;

/** A color of the palette. */
export type CalendarColor = (typeof CALENDAR_COLORS)[number];

/** Whether `value` is a color of the palette. */
export function isCalendarColor(value: unknown): value is CalendarColor {
  return typeof value === 'string' && (CALENDAR_COLORS as readonly string[]).includes(value);
}

/** What a subscription's record says (§4.13 CalendarSubscription). */
export interface SubscriptionRecord {
  name: string;
  address: string;
  /** A color of the palette; one this version does not know is read as the first. */
  color: string;
  createdAt: number;
}

/** Whether `address` is an absolute `http` or `https` address with a host (UC-43 AF-01). */
export function isFeedAddress(address: string): boolean {
  try {
    const url = new URL(address);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
  } catch {
    return false;
  }
}

/** A new subscription's record holding `record`, each field changed at `at`. */
export function writeSubscriptionRecord(record: SubscriptionRecord, at: number): Uint8Array {
  const fields: FieldRecord['fields'] = {};
  for (const [name, v] of Object.entries(record)) {
    fields[name] = { v, t: at };
  }
  return writeFieldRecord({ format: SUBSCRIPTION_RECORD_FORMAT, fields });
}

/** `previous` with the fields of `changes` changed at `at`, every other field as it was (FR-SY-06). */
export function changeSubscriptionRecord(
  previous: Uint8Array,
  changes: Partial<SubscriptionRecord>,
  at: number,
): Uint8Array {
  const record = readFieldRecord(previous) ?? { fields: {} };
  const fields: FieldRecord['fields'] = { ...record.fields };
  for (const [name, v] of Object.entries(changes)) {
    fields[name] = { v, t: at };
  }
  return writeFieldRecord({ format: record.format ?? SUBSCRIPTION_RECORD_FORMAT, fields });
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** What a subscription's record says; null when it is no subscription of a format this version reads. */
export function readSubscriptionRecord(body: Uint8Array): SubscriptionRecord | null {
  const record = readFieldRecord(body);
  if (record?.format !== SUBSCRIPTION_RECORD_FORMAT) {
    return null;
  }
  const { name, address, color, createdAt } = Object.fromEntries(
    Object.entries(record.fields).map(([field, value]) => [field, value.v]),
  );
  if (
    !isText(name) ||
    !isText(address) ||
    !isFeedAddress(address) ||
    typeof createdAt !== 'number' ||
    !Number.isFinite(createdAt)
  ) {
    return null;
  }
  return { name, address, color: isCalendarColor(color) ? color : CALENDAR_COLORS[0], createdAt };
}
