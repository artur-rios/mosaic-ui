import {
  describeRepeat,
  EventFieldError,
  EventNotFoundError,
  EventOccurrenceNotFoundError,
  VaultLockedError,
  wallClock,
  zonedInstant,
  deviceTimeZone,
  type EditEvent,
  type EventField,
  type EventInput,
  type Events,
  type EventWhen,
  type Notifier,
  type RepeatChoice,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** The event's form as the User fills it: its times on the device's clock. */
export interface EventFormValues {
  title: string;
  allDay: boolean;
  /** The day of an all-day event, YYYY-MM-DD. */
  date: string;
  /** The start and end of an event at a time, YYYY-MM-DDTHH:MM. */
  start: string;
  end: string;
  place: string;
  notes: string;
  /** Minutes before the start, sorted. */
  reminders: number[];
  /** How it repeats; null when it does not; `custom` for a rule the form cannot show, kept as it is. */
  repeat: RepeatChoice | null | 'custom';
}

/** What the dialog shows: a new event, or an event or one occurrence of a repeating one, and its form's values. */
export interface EventFormOpen {
  /** Null for a new event. */
  eventId: string | null;
  /** The occurrence open, by its original start: set for a repeating event's. */
  occurrence: string | null;
  /** Whether the event repeats: saving or deleting asks "this occurrence or the whole series" (AF-03). */
  repeating: boolean;
  /** How it repeats in words, "Custom repeat" for a rule the form cannot show; null when it does not. */
  repeatText: string | null;
  /** The values it opened with, which a change is told from. */
  values: EventFormValues;
}

/** Why the last save or deletion did nothing: under its field when it has one (AF-01). */
export interface EventFormProblem {
  field: EventField | null;
  message: string;
}

export interface EventFormState {
  /** Whether there are events here: not without a vault to sync, until UC-54. */
  available: boolean;
  open: EventFormOpen | null;
  /** Whether the event asked for is no longer there: deleted, here or on another device. */
  gone: boolean;
  saving: boolean;
  problem: EventFormProblem | null;
  /** A new event at `time` on `date`, for an hour; all day without a time (step 1). */
  startNew: (at: { date: string; time: string | null }) => void;
  /** The event `eventId`, or its occurrence `occurrence` (FR-CA-03). */
  openEvent: (eventId: string, occurrence: string | null) => Promise<void>;
  /**
   * Saves the form (step 2): a new event, the event, or for an occurrence open, that occurrence alone (`this`) or the
   * whole series from it (`series`, AF-03); only what changed is sent. Answers whether it saved.
   */
  save: (values: EventFormValues, scope: 'this' | 'series') => Promise<boolean>;
  /** Deletes the event to the Trash (AF-02), or for an occurrence open with `this`, that occurrence only (AF-03). */
  remove: (scope: 'this' | 'series') => Promise<boolean>;
  close: () => void;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface EventFormStoreOptions {
  /** The vault's events; null when the app has none (no server, until UC-54). */
  events: (() => Events) | null;
  /** What asks the permission to notify when a reminder is set: the browser's once (UC-41). */
  notifier: Pick<Notifier, 'askPermission'>;
  /** An event or an occurrence was saved or skipped: the calendar is read again, and the reminders decided again. */
  onChanged?: () => void;
  /** An event went to the Trash: the calendar, the reminders and the Trash are read again. */
  onDeleted?: () => void;
  /** The device's time zone: its own when absent. */
  timeZone?: string | (() => string | undefined);
}

const HOUR_MS = 3_600_000;
/** The time a new all-day event takes when made one at a time. */
const DEFAULT_TIME = '09:00';

function localOf(at: number, zone: string): string {
  const { date, time } = wallClock(at, zone);
  return `${date}T${time}`;
}

/** The form's times for `when`: both kinds filled, so switching between all day and a time keeps the day. */
function timesOf(when: EventWhen, zone: string): Pick<EventFormValues, 'allDay' | 'date' | 'start' | 'end'> {
  if (when.allDay) {
    const start = zonedInstant(when.date, DEFAULT_TIME, zone);
    return { allDay: true, date: when.date, start: localOf(start, zone), end: localOf(start + HOUR_MS, zone) };
  }
  return {
    allDay: false,
    date: wallClock(when.start, zone).date,
    start: localOf(when.start, zone),
    end: localOf(when.end, zone),
  };
}

const sameList = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && [...a].sort((x, y) => x - y).every((each, at) => each === [...b].sort((x, y) => x - y)[at]);

/** The changes from `before` to `after`: only what the User changed, so nothing else is written (AF-03). */
function changesOf(before: EventFormValues, after: EventFormValues): EditEvent {
  const changes: EditEvent = {};
  if (after.title !== before.title) {
    changes.title = after.title;
  }
  const moved =
    after.allDay !== before.allDay ||
    (after.allDay ? after.date !== before.date : after.start !== before.start || after.end !== before.end);
  if (moved) {
    Object.assign(
      changes,
      after.allDay ? { allDay: true, date: after.date } : { allDay: false, start: after.start, end: after.end },
    );
  }
  if (after.place !== before.place) {
    changes.place = after.place;
  }
  if (after.notes !== before.notes) {
    changes.notes = after.notes;
  }
  if (!sameList(after.reminders, before.reminders)) {
    changes.reminders = after.reminders;
  }
  if (after.repeat !== 'custom' && JSON.stringify(after.repeat) !== JSON.stringify(before.repeat)) {
    changes.repeat = after.repeat;
  }
  return changes;
}

/** A new event of the form's values. */
function inputOf(values: EventFormValues): EventInput {
  return {
    title: values.title,
    ...(values.allDay ? { allDay: true, date: values.date } : { allDay: false, start: values.start, end: values.end }),
    place: values.place,
    notes: values.notes,
    reminders: values.reminders,
    ...(values.repeat === null || values.repeat === 'custom' ? {} : { repeat: values.repeat }),
  };
}

function problemOf(error: unknown, doing: 'change' | 'read'): EventFormProblem {
  if (error instanceof EventFieldError) {
    return { field: error.field, message: error.message };
  }
  if (error instanceof VaultLockedError) {
    return {
      field: null,
      message: `The vault's keys are not on this device: unlock the vault to ${doing} the calendar.`,
    };
  }
  return { field: null, message: 'The calendar cannot be changed right now. Try again.' };
}

const isGone = (error: unknown) => error instanceof EventNotFoundError || error instanceof EventOccurrenceNotFoundError;

/**
 * The event's dialog (UC-41): a new event from a day or a time slot, or an event or one of its occurrences opened from
 * the calendar; saving it, or one occurrence or the whole series (AF-03), and deleting it to the Trash or one occurrence
 * only. Only what the User changed is written, so another device's change to the rest stays. A refusal says why under
 * its field (AF-01). Setting a reminder asks the permission to notify, which the browser asks once.
 */
export function createEventFormStore({
  events,
  notifier,
  onChanged,
  onDeleted,
  timeZone,
}: EventFormStoreOptions): StoreApi<EventFormState> {
  const zone = () => (typeof timeZone === 'function' ? timeZone() : timeZone) ?? deviceTimeZone();
  let openings = 0;
  const store = createStore<EventFormState>()((set, get) => ({
    available: events !== null,
    open: null,
    gone: false,
    saving: false,
    problem: null,

    startNew({ date, time }) {
      openings += 1;
      const start = zonedInstant(date, time ?? DEFAULT_TIME, zone());
      set({
        gone: false,
        problem: null,
        open: {
          eventId: null,
          occurrence: null,
          repeating: false,
          repeatText: null,
          values: {
            title: '',
            ...(time === null ? { allDay: true } : { allDay: false }),
            date,
            start: localOf(start, zone()),
            end: localOf(start + HOUR_MS, zone()),
            place: '',
            notes: '',
            reminders: [],
            repeat: null,
          },
        },
      });
    },

    async openEvent(eventId, occurrence) {
      if (events === null) {
        return;
      }
      const opening = ++openings;
      set({ open: null, gone: false, problem: null });
      try {
        const service = events();
        const event = await service.event(eventId);
        if (event === null) {
          throw new EventNotFoundError();
        }
        const shown = occurrence === null ? event : await service.occurrence(eventId, occurrence);
        if (opening !== openings) {
          return;
        }
        const repeat = event.repeat === null ? null : (event.repeatChoice ?? 'custom');
        set({
          open: {
            eventId,
            occurrence: event.repeat === null ? null : occurrence,
            repeating: event.repeat !== null,
            repeatText: event.repeat === null ? null : describeRepeat(event.repeat, event.when),
            values: {
              title: shown.title,
              ...timesOf(shown.when, zone()),
              place: shown.place ?? '',
              notes: shown.notes ?? '',
              reminders: [...shown.reminders],
              repeat,
            },
          },
        });
      } catch (error) {
        if (opening === openings) {
          set(isGone(error) ? { gone: true } : { problem: problemOf(error, 'read') });
        }
      }
    },

    async save(values, scope) {
      const { open, saving } = get();
      if (events === null || open === null || saving) {
        return false;
      }
      // A reminder set: the permission to notify is asked now, while the User's click lets the browser ask, which it does
      // once, rather than when the first reminder comes.
      if (values.reminders.length > 0) {
        void notifier.askPermission?.().catch(() => false);
      }
      const changes = open.eventId === null ? null : changesOf(open.values, values);
      if (changes !== null && Object.keys(changes).length === 0) {
        set({ open: null, problem: null });
        return true;
      }
      set({ saving: true, problem: null });
      try {
        const service = events();
        if (open.eventId === null) {
          await service.create(inputOf(values));
        } else if (changes !== null && open.occurrence !== null && scope === 'this') {
          await service.editOccurrence(open.eventId, open.occurrence, changes);
        } else if (changes !== null && open.occurrence !== null) {
          await service.editSeriesFrom(open.eventId, open.occurrence, changes);
        } else if (changes !== null) {
          await service.edit(open.eventId, changes);
        }
        set({ open: null });
        onChanged?.();
        return true;
      } catch (error) {
        set(isGone(error) ? { open: null, gone: true } : { problem: problemOf(error, 'change') });
        return false;
      } finally {
        set({ saving: false });
      }
    },

    async remove(scope) {
      const { open, saving } = get();
      const eventId = open?.eventId ?? null;
      if (events === null || open === null || eventId === null || saving) {
        return false;
      }
      set({ saving: true, problem: null });
      try {
        const service = events();
        if (open.occurrence !== null && scope === 'this') {
          await service.deleteOccurrence(eventId, open.occurrence);
          set({ open: null });
          onChanged?.();
        } else {
          await service.delete(eventId);
          set({ open: null });
          onDeleted?.();
        }
        return true;
      } catch (error) {
        set(isGone(error) ? { open: null, gone: true } : { problem: problemOf(error, 'change') });
        return false;
      } finally {
        set({ saving: false });
      }
    },

    close() {
      openings += 1;
      set({ open: null, gone: false, problem: null });
    },

    forget() {
      get().close();
    },
  }));
  return store;
}
