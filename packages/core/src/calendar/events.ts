import { MosaicError } from '../errors';
import { AmbiguousIdError, matchingIds, type IdMatch } from '../id-prefix';
import type { DeletedPermanently } from '../notes/notes';
import { systemClock, type Clock } from '../platform/clock';
import { daysBetween, WEEKDAYS } from '../projects/recurrence';
import { isCalendarDate, isTimeOfDay } from '../projects/task-fields';
import { ItemChangedError, type ItemChangeInput, type PermanentDeletion } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import { TrashEntryNotFoundError, type TrashEntry } from '../trash/trash';
import { randomUuid } from '../vault/content-keys';
import { AGENT_CANNOT_USE_CALENDAR, AGENT_CANNOT_USE_TRASH } from '../vault/project-content-keys';
import { EventFieldError } from './event-errors';
import {
  changeEventRecord,
  EVENT_KIND,
  exceptionField,
  isReminderMinutes,
  MAX_EVENT_TITLE_LENGTH,
  readEventRecord,
  reminderField,
  writeEventRecord,
  type ChangedOccurrence,
  type EventRecord,
} from './event-records';
import {
  firstDayOf,
  occurrencesOf,
  readRepeatChoice,
  repeatRule,
  type EventRepeat,
  type EventWhen,
  type RepeatChoice,
} from './event-repeat';
import { deviceTimeZone, isTimeZone, wallClock, zonedInstant } from './event-time';

// The calendar's own events (UC-41, FR-CA-02 to FR-CA-05, FR-TR-01): each a record of kind `event` (event-records.ts),
// encrypted with the personal content key, synced and merged field by field. An event is at a time, from a start to an
// end, or all day on a date, and optionally has a place, notes, reminders and a repeat rule (event-repeat.ts). The User
// gives its times on the device's clock; they are kept as instants, so every device shows them on its own.
//
// A repeating event's occurrences are read for the days asked, never stored (FR-CA-05). One of them can be changed or
// removed on its own (AF-03, the owner's decision of 2026-12-09): an exception of the record, named by the occurrence's
// original start. A change to the whole series that moves its start, its rule as it was, moves each exception as much,
// so it stays on its occurrence (the owner's decision of 2026-12-09); any other change keeps the exceptions whose
// occurrence still exists in it. Either way it drops the others, which name no occurrence any more. Deleting the series puts the event in the Trash (AF-02), an entry of its
// own, restored and deleted permanently as a task deleted on its own is (UC-51, UC-52).
//
// The calendar is a full device's (§7): an agent device, which holds no personal key, is refused.

/** A time the User gives: a day and a time of it on this device's clock, YYYY-MM-DDTHH:MM. */
const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/u;

/** How long a timed event lasts when it was all day and is given only a start. */
const DEFAULT_MINUTES = 60;

/** How many times a change of an event is made again when a sync changed it meanwhile. */
const CHANGE_TRIES = 3;

/** AF-01: the title is empty. */
export class EventTitleRequiredError extends EventFieldError {
  constructor() {
    super('event-title-required', 'An event needs a title.', 'title');
  }
}

/** AF-01: the title is longer than 200 characters. */
export class EventTitleTooLongError extends EventFieldError {
  constructor() {
    super(
      'event-title-too-long',
      `An event's title has at most ${String(MAX_EVENT_TITLE_LENGTH)} characters: put the rest in its notes.`,
      'title',
    );
  }
}

/** A day or a time is not one. */
export class EventDateInvalidError extends EventFieldError {
  constructor(field: 'date' | 'start' | 'end') {
    super(
      'event-date-invalid',
      field === 'date'
        ? 'A day of the calendar is written YYYY-MM-DD.'
        : 'A start or an end is a day and a time, written YYYY-MM-DDTHH:MM.',
      field,
    );
  }
}

/** AF-01: a timed event without its start or its end, or an all-day event without its day. */
export class EventTimesRequiredError extends EventFieldError {
  constructor(field: 'date' | 'start' | 'end') {
    super(
      'event-times-required',
      field === 'date' ? 'An all-day event needs its day.' : 'An event at a time needs a start and an end.',
      field,
    );
  }
}

/** AF-01: the end is not after the start. */
export class EventEndNotAfterStartError extends EventFieldError {
  constructor() {
    super('event-end-not-after-start', 'The end must be after the start.', 'end');
  }
}

/** A reminder is not 0 minutes to 4 weeks before the start. */
export class EventReminderInvalidError extends EventFieldError {
  constructor() {
    super(
      'event-reminder-invalid',
      'A reminder is a whole number of minutes before the start, from 0 to 4 weeks.',
      'reminders',
    );
  }
}

/** AF-03: an occurrence's own change cannot change how the series repeats. */
export class EventOccurrenceRepeatError extends EventFieldError {
  constructor() {
    super(
      'event-occurrence-repeat',
      'One occurrence cannot repeat on its own: change the repeat of the whole series.',
      'repeat',
    );
  }
}

/** No event has that id, out of the Trash. */
export class EventNotFoundError extends MosaicError {
  constructor() {
    super('event-not-found', 'No event has that id: see `mosaic calendar`.');
  }
}

/** The start of an id given is the start of several events' ids. */
export class EventAmbiguousError extends AmbiguousIdError {
  constructor(given: string, matches: readonly IdMatch[]) {
    super(
      'event-ambiguous',
      `${String(matches.length)} events have ids starting “${given}”: give more of it.`,
      matches,
    );
  }
}

/** The event has no such occurrence: it does not repeat, the rule gives none then, or it was removed. */
export class EventOccurrenceNotFoundError extends MosaicError {
  constructor() {
    super(
      'event-occurrence-not-found',
      'The event has no such occurrence: name it by its original start, as `mosaic calendar --json` gives it.',
    );
  }
}

/** An event as the calendar and the CLI show it (§4.13). */
export interface CalendarEvent {
  id: string;
  title: string;
  when: EventWhen;
  place: string | null;
  notes: string | null;
  /** Minutes before the start, smallest first. */
  reminders: number[];
  repeat: EventRepeat | null;
  /** The form's choice its repeat is; null when it does not repeat, or for a custom repeat (kept as written). */
  repeatChoice: RepeatChoice | null;
  createdAt: number;
}

/** An occurrence of an event on the calendar (FR-CA-05): the event itself when it does not repeat. */
export interface EventOccurrence {
  eventId: string;
  /** Its original start, which names it (event-repeat.ts); null for an event that does not repeat. */
  occurrence: string | null;
  title: string;
  when: EventWhen;
  place: string | null;
  notes: string | null;
  reminders: number[];
  /** Whether it was changed on its own (AF-03): its title, times, place, notes and reminders are its own. */
  changed: boolean;
  /** Whether its event repeats. */
  repeating: boolean;
}

/** A reminder of an occurrence (FR-CA-04): when it is, and what it says; its key names it on this device for good. */
export interface EventReminder {
  /** `<event id>|<occurrence key>|<instant>`: the same reminder keeps it, a moved occurrence's is another. */
  key: string;
  /** When it is due, in milliseconds. */
  at: number;
  eventId: string;
  /** The occurrence's original start; null for an event that does not repeat. */
  occurrence: string | null;
  title: string;
  when: EventWhen;
}

/** An event, as the User gives it (UC-41 step 1). */
export interface EventInput {
  title: string;
  /** Whether it takes the whole day: then `date`; otherwise `start` and `end`. */
  allDay?: boolean;
  /** An all-day event's day, YYYY-MM-DD. */
  date?: string;
  /** A timed event's start and end on this device's clock, YYYY-MM-DDTHH:MM. */
  start?: string;
  end?: string;
  place?: string | null;
  notes?: string | null;
  /** Minutes before the start, 0 to 4 weeks. */
  reminders?: readonly number[];
  /** How it repeats; null or absent for not at all. */
  repeat?: RepeatChoice | null;
}

/**
 * Changes to an event or one occurrence (UC-41 step 1, AF-03): each field given is set, null clearing it, and each absent
 * one stays, so only what the User changed is written. Given only a start, a timed event keeps its length.
 */
export interface EditEvent {
  title?: string;
  allDay?: boolean;
  date?: string;
  start?: string;
  end?: string;
  place?: string | null;
  notes?: string | null;
  reminders?: readonly number[];
  /** A new repeat, or null for none; absent keeps it as it is, a custom one included. */
  repeat?: RepeatChoice | null;
}

/** An event deleted to the Trash (AF-02): it as it was, and when. */
export interface DeletedEvent {
  event: CalendarEvent;
  trashedAt: Date;
}

/** An event restored from the Trash (UC-51 for an event): it as it is now, and when it had been deleted. */
export interface RestoredEvent {
  event: CalendarEvent;
  trashedAt: Date;
}

export interface EventsOptions {
  items: () => Promise<{
    ofKind(kind: string): Promise<LocalItem[]>;
    get(itemId: string): Promise<LocalItem | null>;
  }>;
  /** What saves, trashes and deletes permanently the events: the SyncEngine. */
  sync: {
    save(change: ItemChangeInput): Promise<LocalItem>;
    setTrashed(itemId: string, trashedAt: Date | null): Promise<LocalItem | null>;
    deletePermanently(itemId: string): Promise<PermanentDeletion | null>;
  };
  /** Refuses an agent device what it may not do (§7): ProjectContentKeys. */
  keys: { requireFullDevice(refusal: string): Promise<void> };
  clock?: Clock;
  /** The time zone of the device's clock, which the User's times are on: its own when absent. */
  timeZone?: string | (() => string | undefined);
  newId?: () => string;
}

/** An event's record as this device holds it, out of the Trash. */
interface Held {
  item: LocalItem;
  record: EventRecord;
}

/** An occurrence as its event and its exception make it. */
interface Resolved {
  key: string;
  original: EventWhen;
  title: string;
  when: EventWhen;
  place: string | null;
  notes: string | null;
  reminders: number[];
  changed: boolean;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function given(value: string | null | undefined): string | null {
  const kept = value?.trim() ?? '';
  return kept === '' ? null : kept;
}

function checkTitle(title: string): string {
  const kept = title.trim();
  if (kept === '') {
    throw new EventTitleRequiredError();
  }
  if (Array.from(kept).length > MAX_EVENT_TITLE_LENGTH) {
    throw new EventTitleTooLongError();
  }
  return kept;
}

function checkReminders(reminders: readonly number[]): number[] {
  if (!reminders.every(isReminderMinutes)) {
    throw new EventReminderInvalidError();
  }
  return [...new Set(reminders)].sort((a, b) => a - b);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Whether `key` names an occurrence of `when`'s kind: a day for an all-day event, an instant otherwise. */
const keyOfKind = (key: string, when: EventWhen) => isCalendarDate(key) === when.allDay;

/**
 * The vault's events (UC-41): created, edited and deleted, each occurrence of a repeating one too, read for the days the
 * calendar shows (UC-40), with their reminders (FR-CA-04), and in the Trash (AF-02).
 */
export class Events {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private changing: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: EventsOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
  }

  /** The time zone of the device's clock now. */
  private zone(): string {
    const { timeZone } = this.options;
    return (typeof timeZone === 'function' ? timeZone() : timeZone) ?? deviceTimeZone();
  }

  /** Runs `work` once every change of events before it ended. */
  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.changing.then(work, work);
    this.changing = next.catch(() => undefined);
    return next;
  }

  /**
   * Creates an event (UC-41 steps 1 and 2, FR-CA-02): its title, its times on this device's clock, and optionally its
   * place, notes, reminders and repeat, each refusal the EventFieldError of its field (AF-01). It is saved encrypted
   * with the personal key and syncs. AgentDeviceRefusedError on an agent device (§7).
   */
  create(input: EventInput): Promise<CalendarEvent> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_CALENDAR);
      const zone = this.zone();
      const title = checkTitle(input.title);
      const when = this.whenOf(null, input, zone);
      const record: EventRecord = {
        title,
        when,
        place: given(input.place),
        notes: given(input.notes),
        reminders: checkReminders(input.reminders ?? []),
        repeat: input.repeat == null ? null : { rule: repeatRule(input.repeat, when, zone), timeZone: zone },
        exceptions: {},
        createdAt: this.clock.now().getTime(),
      };
      const item = await this.options.sync.save({
        itemId: this.newId(),
        kind: EVENT_KIND,
        name: EVENT_KIND,
        body: writeEventRecord(record, this.clock.now().getTime()),
      });
      return this.eventOf({ item, record: readEventRecord(item.body) ?? record });
    });
  }

  /** The events out of the Trash, by their first start, then by title. */
  async events(): Promise<CalendarEvent[]> {
    const held = await this.held();
    return held
      .map((each) => this.eventOf(each))
      .sort((a, b) => startOf(a.when, this.zone()) - startOf(b.when, this.zone()) || byText(a.title, b.title));
  }

  /** The event `id` out of the Trash; null without it. */
  async event(id: string): Promise<CalendarEvent | null> {
    const held = (await this.held()).find(({ item }) => item.itemId === id);
    return held === undefined ? null : this.eventOf(held);
  }

  /** The event `given` names: its id, or the start of it, in any case. EventNotFoundError, EventAmbiguousError. */
  async find(given: string): Promise<CalendarEvent> {
    const found = matchingIds(await this.held(), given, ({ item }) => item.itemId);
    const [only] = found;
    if (only === undefined) {
      throw new EventNotFoundError();
    }
    if (found.length > 1) {
      const events = found.map((held) => this.eventOf(held));
      throw new EventAmbiguousError(
        given.trim(),
        events.map((event) => ({ id: event.id, kind: 'event', title: event.title })),
      );
    }
    return this.eventOf(only);
  }

  /** The occurrence `key` of the event `id`, as it is (AF-03). EventNotFoundError; EventOccurrenceNotFoundError. */
  async occurrence(id: string, key: string): Promise<EventOccurrence> {
    const held = await this.heldOne(id);
    return this.occurrenceOf(held, this.resolvedAt(held, key));
  }

  /**
   * The occurrences on the days from `from` to `to` (YYYY-MM-DD, both included, on this device's calendar), of every
   * event out of the Trash (UC-40 step 2, FR-CA-05): a timed one by its start, an all-day one by its day; a repeating
   * event's as its rule gives them, those removed on their own skipped and those changed on their own where they are now.
   */
  async between(from: string, to: string): Promise<EventOccurrence[]> {
    const zone = this.zone();
    const start = zonedInstant(from, '00:00', zone);
    const end = zonedInstant(shiftDay(to, 1), '00:00', zone);
    const inside = (when: EventWhen) =>
      when.allDay ? from <= when.date && when.date <= to : start <= when.start && when.start < end;
    const beyond = (when: EventWhen) => (when.allDay ? when.date > to : when.start >= end);
    const occurrences: EventOccurrence[] = [];
    for (const held of await this.held()) {
      for (const each of this.resolvedUntil(held, beyond, zone)) {
        if (inside(each.when)) {
          occurrences.push(this.occurrenceOf(held, each));
        }
      }
    }
    return occurrences.sort((a, b) => startOf(a.when, zone) - startOf(b.when, zone) || byText(a.title, b.title));
  }

  /**
   * The reminders due from `from` to `to` (instants in ms, `to` excluded) of the occurrences of every event out of the
   * Trash (FR-CA-04): each the occurrence's own reminders before its start, an all-day one's day starting at 00:00 on
   * this device's clock; by when they are due.
   */
  async remindersBetween(from: number, to: number): Promise<EventReminder[]> {
    const zone = this.zone();
    const reminders: EventReminder[] = [];
    // No reminder is more than 4 weeks before its start: past that, none falls before `to`.
    const beyond = (when: EventWhen) => startOf(when, zone) >= to + 40_320 * 60_000;
    for (const held of await this.held()) {
      for (const each of this.resolvedUntil(held, beyond, zone)) {
        const start = startOf(each.when, zone);
        for (const minutes of each.reminders) {
          const at = start - minutes * 60_000;
          if (from <= at && at < to) {
            const occurrence = held.record.repeat === null ? null : each.key;
            reminders.push({
              key: `${held.item.itemId}|${each.key}|${String(at)}`,
              at,
              eventId: held.item.itemId,
              occurrence,
              title: each.title,
              when: each.when,
            });
          }
        }
      }
    }
    return reminders.sort((a, b) => a.at - b.at || byText(a.key, b.key));
  }

  /**
   * Changes the whole event `id` (UC-41 step 1, FR-CA-03): the fields `changes` gives, checked as a new event's are
   * (AF-01). Only the fields whose value changes are written, at this device's time, so sync merges them with another
   * device's changes field by field; nothing changed saves nothing. When its start moves, its repeat as it was, its
   * exceptions move as much, each written again under its occurrence's new start; when it becomes all day or timed, or
   * its repeat changes, they stay where they were. Then those of occurrences that no longer exist are dropped.
   * EventNotFoundError without it.
   */
  edit(id: string, changes: EditEvent): Promise<CalendarEvent> {
    return this.changeEvent(id, (held) => {
      const zone = this.zone();
      const { record } = held;
      const values: Record<string, unknown> = {};
      if (changes.title !== undefined) {
        values.title = checkTitle(changes.title);
      }
      const when = this.whenOf(record.when, changes, zone);
      values.when = when;
      Object.assign(values, this.placeAndNotes(changes));
      const moved = movedWeekdays(record, when, zone);
      let repeat = moved;
      if (changes.repeat === null) {
        repeat = null;
      } else if (changes.repeat !== undefined) {
        const rule = repeatRule(changes.repeat, when, zone);
        repeat = record.repeat?.rule === rule ? record.repeat : { rule, timeZone: zone };
      }
      values.repeat = repeat;
      const written = this.differences(record, values);
      if (changes.reminders !== undefined) {
        Object.assign(written, reminderChanges(record.reminders, checkReminders(changes.reminders)));
      }
      if (!same(when, record.when) || !same(repeat, record.repeat)) {
        const shift = repeat !== null && same(repeat, moved) ? seriesShift(record.when, when, repeat, zone) : null;
        Object.assign(written, this.movedExceptions(record, when, repeat, zone, shift));
      }
      return written;
    });
  }

  /**
   * Changes the whole repeating event `id` from its occurrence `key`, as the User saw and changed it (AF-03, "the whole
   * series"): as `edit` does, but times given are the occurrence's, and the series moves as much: to the same time of
   * day, as many days later or earlier, lasting as long. EventOccurrenceNotFoundError when the event has no such
   * occurrence; EventNotFoundError without it.
   */
  async editSeriesFrom(id: string, key: string, changes: EditEvent): Promise<CalendarEvent> {
    const timed = [changes.allDay, changes.date, changes.start, changes.end].some((each) => each !== undefined);
    const held = await this.heldOne(id);
    const occurrence = this.resolvedAt(held, key);
    if (!timed) {
      return this.edit(id, changes);
    }
    const zone = this.zone();
    const moved = this.whenOf(occurrence.when, changes, zone);
    const shift = daysBetween(firstDayOf(occurrence.when, zone), firstDayOf(moved, zone));
    const day = shiftDay(firstDayOf(held.record.when, zone), shift);
    if (moved.allDay) {
      return this.edit(id, { ...changes, allDay: true, date: day, start: undefined, end: undefined });
    }
    const start = zonedInstant(day, wallClock(moved.start, zone).time, zone);
    const end = wallClock(start + (moved.end - moved.start), zone);
    return this.edit(id, {
      ...changes,
      allDay: false,
      date: undefined,
      start: `${day}T${wallClock(start, zone).time}`,
      end: `${end.date}T${end.time}`,
    });
  }

  /**
   * Changes the occurrence `key` of the repeating event `id` on its own (AF-03): it keeps its own title, times, place,
   * notes and reminders from then on, whatever the series says of them. EventOccurrenceRepeatError for a repeat given;
   * EventOccurrenceNotFoundError when the event has no such occurrence; EventNotFoundError without it.
   */
  editOccurrence(id: string, key: string, changes: EditEvent): Promise<EventOccurrence> {
    return this.oneAtATime(async () => {
      if (changes.repeat !== undefined) {
        throw new EventOccurrenceRepeatError();
      }
      await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_CALENDAR);
      for (let tries = 1; ; tries++) {
        const held = await this.heldOne(id);
        const current = this.resolvedAt(held, key);
        const zone = this.zone();
        const own: ChangedOccurrence = {
          title: changes.title === undefined ? current.title : checkTitle(changes.title),
          when: this.whenOf(current.when, changes, zone),
          place: changes.place === undefined ? current.place : given(changes.place),
          notes: changes.notes === undefined ? current.notes : given(changes.notes),
          reminders: changes.reminders === undefined ? current.reminders : checkReminders(changes.reminders),
        };
        const unchanged = current.changed
          ? same(own, held.record.exceptions[key])
          : same(own, {
              title: held.record.title,
              when: current.original,
              place: held.record.place,
              notes: held.record.notes,
              reminders: held.record.reminders,
            });
        if (unchanged) {
          return this.occurrenceOf(held, current);
        }
        try {
          await this.change(held, { [exceptionField(key)]: own });
        } catch (error) {
          if (error instanceof ItemChangedError && tries < CHANGE_TRIES) {
            continue;
          }
          throw error;
        }
        return this.occurrence(id, key);
      }
    });
  }

  /**
   * Removes the occurrence `key` of the repeating event `id` on its own (AF-03): it is skipped from then on, as
   * iCalendar's EXDATE skips it, and its reminders with it; the event is not in the Trash. EventOccurrenceNotFoundError
   * when the event has no such occurrence, or it is removed already; EventNotFoundError without it.
   */
  deleteOccurrence(id: string, key: string): Promise<EventOccurrence> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_CALENDAR);
      for (let tries = 1; ; tries++) {
        const held = await this.heldOne(id);
        const current = this.occurrenceOf(held, this.resolvedAt(held, key));
        try {
          await this.change(held, { [exceptionField(key)]: { removed: true } });
        } catch (error) {
          if (error instanceof ItemChangedError && tries < CHANGE_TRIES) {
            continue;
          }
          throw error;
        }
        return current;
      }
    });
  }

  /**
   * Deletes the event `id`, its whole series, to the Trash (AF-02, FR-TR-01): it leaves the calendar, and its reminders
   * with it, and syncs as trashed with its deletion time; a change another device made to it before the deletion reached
   * it brings it back (FR-SY-27). EventNotFoundError without it.
   */
  delete(id: string): Promise<DeletedEvent> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_CALENDAR);
      const held = await this.heldOne(id);
      const trashedAt = this.clock.now();
      await this.options.sync.setTrashed(id, trashedAt);
      return { event: this.eventOf(held), trashedAt };
    });
  }

  /**
   * The events in the Trash (UC-51 step 1 for an event): each one entry under its title, with its first day and time on
   * this device's calendar and whether it repeats. AgentDeviceRefusedError on an agent device.
   */
  async trashEntries(): Promise<TrashEntry[]> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_TRASH);
    const zone = this.zone();
    const entries: TrashEntry[] = [];
    for (const item of await (await this.options.items()).ofKind(EVENT_KIND)) {
      const record = item.trashedAt === null || item.deleting === true ? null : readEventRecord(item.body);
      if (record === null || item.trashedAt === null) {
        continue;
      }
      const at = record.when.allDay ? null : wallClock(record.when.start, zone);
      entries.push({
        id: item.itemId,
        kind: EVENT_KIND,
        path: record.title,
        trashedAt: item.trashedAt,
        files: [],
        folders: [],
        items: [{ itemId: item.itemId, kind: EVENT_KIND, path: record.title }],
        event: {
          date: record.when.allDay ? record.when.date : (at?.date ?? ''),
          time: at?.time ?? null,
          repeats: record.repeat !== null,
        },
      });
    }
    return entries;
  }

  /**
   * Restores the event `id` from the Trash (UC-51 for an event): back on the calendar as it was, its reminders scheduled
   * again on each device. TrashEntryNotFoundError when it is not in the Trash; AgentDeviceRefusedError on an agent device.
   */
  restoreFromTrash(id: string): Promise<RestoredEvent> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_TRASH);
      const item = await (await this.options.items()).get(id);
      const record = item === null ? null : readEventRecord(item.body);
      if (item?.trashedAt == null || item.deleting === true || item.kind !== EVENT_KIND || record === null) {
        throw new TrashEntryNotFoundError(id);
      }
      const { trashedAt } = item;
      const saved = await this.options.sync.save({
        itemId: item.itemId,
        kind: item.kind,
        name: item.name,
        contentKeyId: item.contentKeyId,
        body: item.body,
        trashedAt: null,
        expectedBody: item.body,
      });
      return { event: this.eventOf({ item: saved, record: readEventRecord(saved.body) ?? record }), trashedAt };
    });
  }

  /**
   * Deletes the event `id`, in the Trash, permanently (UC-52 for an event): it leaves the Trash at once and waits to be
   * deleted from the remote at the next sync. TrashEntryNotFoundError when it is not in the Trash; AgentDeviceRefusedError
   * on an agent device.
   */
  deleteFromTrash(id: string): Promise<DeletedPermanently> {
    return this.oneAtATime(async () => {
      const entry = (await this.trashEntries()).find((each) => each.id === id);
      if (entry === undefined) {
        throw new TrashEntryNotFoundError(id);
      }
      const deleted = await this.options.sync.deletePermanently(id);
      return { entry, waiting: deleted !== null && !deleted.removed ? 1 : 0 };
    });
  }

  // Reading ----------------------------------------------------------------------------------------------------------

  /** The events out of the Trash this version reads. */
  private async held(): Promise<Held[]> {
    const held: Held[] = [];
    for (const item of await (await this.options.items()).ofKind(EVENT_KIND)) {
      const record = item.trashedAt === null && item.deleting !== true ? readEventRecord(item.body) : null;
      if (record !== null) {
        held.push({ item, record });
      }
    }
    return held;
  }

  private async heldOne(id: string): Promise<Held> {
    const held = (await this.held()).find(({ item }) => item.itemId === id);
    if (held === undefined) {
      throw new EventNotFoundError();
    }
    return held;
  }

  private eventOf({ item, record }: Held): CalendarEvent {
    return {
      id: item.itemId,
      title: record.title,
      when: record.when,
      place: record.place,
      notes: record.notes,
      reminders: record.reminders,
      repeat: record.repeat,
      repeatChoice: record.repeat === null ? null : readRepeatChoice(record.repeat),
      createdAt: record.createdAt,
    };
  }

  private occurrenceOf({ item, record }: Held, resolved: Resolved): EventOccurrence {
    return {
      eventId: item.itemId,
      occurrence: record.repeat === null ? null : resolved.key,
      title: resolved.title,
      when: resolved.when,
      place: resolved.place,
      notes: resolved.notes,
      reminders: resolved.reminders,
      changed: resolved.changed,
      repeating: record.repeat !== null,
    };
  }

  /**
   * The occurrences of `held`, its exceptions applied, those removed skipped, until the rule gives one `beyond` says is
   * past what is wanted and no occurrence changed on its own is left to meet: one moved into the days wanted from after
   * them still shows. Never more than the rule's steps (event-repeat.ts).
   */
  private *resolvedUntil(held: Held, beyond: (when: EventWhen) => boolean, zone: string): Generator<Resolved> {
    const { record } = held;
    const pending = new Set(
      Object.entries(record.exceptions)
        .filter(([key, exception]) => !('removed' in exception) && keyOfKind(key, record.when))
        .map(([key]) => key),
    );
    for (const { key, when } of occurrencesOf(record.when, record.repeat, zone)) {
      if (beyond(when) && (pending.size === 0 || [...pending].every((each) => each < key))) {
        return;
      }
      pending.delete(key);
      const resolved = resolve(record, key, when);
      if (resolved !== null) {
        yield resolved;
      }
    }
  }

  /** The occurrence `key` of `held`, as it is now. EventOccurrenceNotFoundError when it has none, or it was removed. */
  private resolvedAt(held: Held, key: string): Resolved {
    const { record } = held;
    if (record.repeat === null || !keyOfKind(key, record.when)) {
      throw new EventOccurrenceNotFoundError();
    }
    for (const occurrence of occurrencesOf(record.when, record.repeat, this.zone())) {
      if (occurrence.key > key) {
        break;
      }
      if (occurrence.key === key) {
        const resolved = resolve(record, key, occurrence.when);
        if (resolved === null) {
          break;
        }
        return resolved;
      }
    }
    throw new EventOccurrenceNotFoundError();
  }

  // Writing ----------------------------------------------------------------------------------------------------------

  /**
   * The when `changes` gives on the clock of `zone`, from `current` (null for a new event): all day on its day, or from
   * its start to its end; a start alone keeps a timed event's length, or lasts an hour after an all-day one.
   */
  private whenOf(current: EventWhen | null, changes: EditEvent, zone: string): EventWhen {
    const allDay = changes.allDay ?? current?.allDay ?? false;
    if (allDay) {
      const date =
        changes.date ??
        (current === null ? undefined : current.allDay ? current.date : wallClock(current.start, zone).date);
      if (date === undefined) {
        throw new EventTimesRequiredError('date');
      }
      if (!isCalendarDate(date.trim())) {
        throw new EventDateInvalidError('date');
      }
      return { allDay: true, date: date.trim() };
    }
    const timed = current?.allDay === false ? current : null;
    const start = changes.start === undefined ? timed?.start : instantOf(changes.start, 'start', zone);
    if (start === undefined) {
      throw new EventTimesRequiredError('start');
    }
    let end: number | undefined;
    if (changes.end !== undefined) {
      end = instantOf(changes.end, 'end', zone);
    } else if (timed !== null) {
      end = changes.start === undefined ? timed.end : start + (timed.end - timed.start);
    } else if (current !== null) {
      end = start + DEFAULT_MINUTES * 60_000;
    }
    if (end === undefined) {
      throw new EventTimesRequiredError('end');
    }
    if (end <= start) {
      throw new EventEndNotAfterStartError();
    }
    return { allDay: false, start, end };
  }

  private placeAndNotes(changes: EditEvent): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    if (changes.place !== undefined) {
      values.place = given(changes.place);
    }
    if (changes.notes !== undefined) {
      values.notes = given(changes.notes);
    }
    return values;
  }

  /** Those of `values` that differ from `record`'s. */
  private differences(record: EventRecord, values: Record<string, unknown>): Record<string, unknown> {
    const current = record as unknown as Record<string, unknown>;
    return Object.fromEntries(Object.entries(values).filter(([name, value]) => !same(value, current[name])));
  }

  /**
   * The changes that take `record`'s exceptions to the series at `when` repeating by `repeat`: each moved to the key
   * `shift` gives it (none: where it was), written again there with its value and cleared where it was; and those whose
   * occurrence does not exist in it cleared: they would name nothing, and would come back if the series came back.
   */
  private movedExceptions(
    record: EventRecord,
    when: EventWhen,
    repeat: EventRepeat | null,
    zone: string,
    shift: ((key: string) => string) | null,
  ): Record<string, unknown> {
    const moved = Object.entries(record.exceptions).map(([key, exception]) => ({
      key,
      to: shift === null ? key : shift(key),
      exception,
    }));
    const last = moved
      .map((each) => each.to)
      .sort(byText)
      .at(-1);
    const existing = new Set<string>();
    if (repeat !== null && last !== undefined) {
      for (const occurrence of occurrencesOf(when, repeat, zone)) {
        if (occurrence.key > last) {
          break;
        }
        existing.add(occurrence.key);
      }
    }
    const values: Record<string, unknown> = {};
    for (const { key } of moved) {
      values[exceptionField(key)] = null;
    }
    for (const { to, exception } of moved) {
      if (existing.has(to)) {
        values[exceptionField(to)] = exception;
      }
    }
    return Object.fromEntries(
      Object.entries(values).filter(
        ([field, value]) => !same(value, record.exceptions[field.slice(exceptionField('').length)] ?? null),
      ),
    );
  }

  /**
   * Saves the changes `make` makes of the event `id` as it is now: nothing when it makes none. Made again from the event
   * as it is when a sync changed it meanwhile. EventNotFoundError without it.
   */
  private changeEvent(id: string, make: (held: Held) => Record<string, unknown>): Promise<CalendarEvent> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_CALENDAR);
      for (let tries = 1; ; tries++) {
        const held = await this.heldOne(id);
        const changes = make(held);
        if (Object.keys(changes).length === 0) {
          return this.eventOf(held);
        }
        try {
          await this.change(held, changes);
        } catch (error) {
          if (error instanceof ItemChangedError && tries < CHANGE_TRIES) {
            continue;
          }
          throw error;
        }
        return this.eventOf(await this.heldOne(id));
      }
    });
  }

  /** Saves `changes` to the event `held`, as it was read, at this device's time: ItemChangedError when changed since. */
  private async change(held: Held, changes: Record<string, unknown>): Promise<void> {
    const { item } = held;
    await this.options.sync.save({
      itemId: item.itemId,
      kind: item.kind,
      name: item.name,
      contentKeyId: item.contentKeyId,
      body: changeEventRecord(item.body, changes, this.clock.now().getTime()),
      expectedBody: item.body,
    });
  }
}

/** The occurrence `key` at `original` of `record`, its exception applied; null when it was removed. */
function resolve(record: EventRecord, key: string, original: EventWhen): Resolved | null {
  const exception = record.repeat === null ? undefined : record.exceptions[key];
  if (exception !== undefined && 'removed' in exception) {
    return null;
  }
  const own = exception ?? {
    title: record.title,
    when: original,
    place: record.place,
    notes: record.notes,
    reminders: record.reminders,
  };
  return { key, original, ...own, changed: exception !== undefined };
}

/**
 * The repeat of `record` once it is at `when`: a weekly repeat the form shows moves its days of the week as many days as
 * its first day moved, so a series moved from Monday to Tuesday repeats on Tuesdays; any other stays as it is.
 */
function movedWeekdays(record: EventRecord, when: EventWhen, zone: string): EventRepeat | null {
  const { repeat } = record;
  const choice = repeat === null ? null : readRepeatChoice(repeat);
  if (repeat === null || choice?.frequency !== 'weekly') {
    return repeat;
  }
  const shift = daysBetween(firstDayOf(record.when, zone), firstDayOf(when, zone));
  if (shift % 7 === 0) {
    return repeat;
  }
  const weekdays = choice.weekdays.map((day) => WEEKDAYS[(((WEEKDAYS.indexOf(day) + shift) % 7) + 7) % 7] ?? day);
  return { rule: repeatRule({ ...choice, weekdays }, when, repeat.timeZone), timeZone: repeat.timeZone };
}

/**
 * How a series at `from` moved to `to` moves each of its occurrences, by their keys: as many days, and for a timed one
 * as many hours and minutes on the clock of `repeat`'s zone, so an occurrence past a change of summer time moves as its
 * series' first did. Null when it became all day or timed: its occurrences are not the same kind of key any more.
 */
function seriesShift(
  from: EventWhen,
  to: EventWhen,
  repeat: EventRepeat,
  fallbackZone: string,
): ((key: string) => string) | null {
  if (from.allDay && to.allDay) {
    const days = daysBetween(from.date, to.date);
    return (key) => shiftDay(key, days);
  }
  if (from.allDay || to.allDay) {
    return null;
  }
  const zone = isTimeZone(repeat.timeZone) ? repeat.timeZone : fallbackZone;
  const onClock = (at: number) => {
    const clock = wallClock(at, zone);
    return Date.parse(`${clock.date}T${clock.time}:00.000Z`);
  };
  const by = onClock(to.start) - onClock(from.start);
  return (key) => {
    const moved = new Date(onClock(Date.parse(key)) + by).toISOString();
    return new Date(zonedInstant(moved.slice(0, 10), moved.slice(11, 16), zone)).toISOString();
  };
}

/** The changes that take `from`'s reminders to `to`'s, one field each. */
function reminderChanges(from: readonly number[], to: readonly number[]): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  for (const minutes of from) {
    if (!to.includes(minutes)) {
      changes[reminderField(minutes)] = null;
    }
  }
  for (const minutes of to) {
    if (!from.includes(minutes)) {
      changes[reminderField(minutes)] = true;
    }
  }
  return changes;
}

/** The instant a time the User gave is on the clock of `zone`: EventDateInvalidError when it is none. */
function instantOf(given: string, field: 'start' | 'end', zone: string): number {
  const match = LOCAL_TIME.exec(given.trim());
  const [, date = '', time = ''] = match ?? [];
  if (match === null || !isCalendarDate(date) || !isTimeOfDay(time)) {
    throw new EventDateInvalidError(field);
  }
  return zonedInstant(date, time, zone);
}

/** When `when` starts: an all-day one at 00:00 of its day on the clock of `zone`. */
export function startOf(when: EventWhen, zone: string): number {
  return when.allDay ? zonedInstant(when.date, '00:00', zone) : when.start;
}

/** The day `days` after `date` (YYYY-MM-DD). */
function shiftDay(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
