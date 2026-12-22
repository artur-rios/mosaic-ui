import { eq } from 'drizzle-orm';

import type { Notification, Notifier } from '../platform/notifier';
import { systemClock, type Clock } from '../platform/clock';
import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';
import { deviceTimeZone } from './event-time';
import type { EventReminder, Events } from './events';

// An event's reminders (UC-41 steps 2 and 3, FR-CA-04; the owner's decision of 2026-12-09). Every device decides its own
// from the synced events (Events.remindersBetween), and notifies each reminder at most once: it keeps, in its own
// settings, which ones it notified or handed to the system, by their key, never their title.
//
//   Android                  SystemReminders: each reminder of the next 30 days (the nearest 200) is scheduled with the
//                            system (the notification plugin's alarms), so it fires while the app is closed; planned
//                            again at start and after every change made here or synced in, which cancels those no
//                            longer wanted (an event deleted or changed, an occurrence removed) and schedules the new
//   the desktop app and      InAppReminders: notified while the app runs, at each reminder's time; at start, and after
//   the web version          a sleep, those missed in the last 15 minutes are notified too, older ones never
//   the CLI                  no reminders
//
// A notification says the event's title and its day and time on this device, and nothing else: it is shown on the device
// only, and never logged (NFR-10).

/** How far back the desktop app and the web version notify the reminders they missed, when they start: 15 minutes. */
export const MISSED_REMINDERS_MS = 15 * 60_000;

/** How long a reminder notified or scheduled is remembered, after it was due: then no reading brings it back. */
export const REMEMBERED_MS = 2 * 86_400_000;

/** How far ahead the desktop app and the web version look for the next reminder before they look again. */
export const IN_APP_HORIZON_MS = 6 * 3_600_000;

/** When reading the events fails (the vault locked meanwhile), how long before the reminders are read again. */
export const RETRY_MS = 5 * 60_000;

/** How many days ahead Android is given the reminders: the app plans again whenever it runs. */
export const SYSTEM_REMINDERS_DAYS = 30;

/** The most reminders Android is given at once, the nearest first: its alarms are limited per app. */
export const SYSTEM_REMINDERS_MAX = 200;

const DAY_MS = 86_400_000;

/** A reminder notified or scheduled on this device: when it was due and, scheduled, its notification and what it said. */
export interface ReminderMark {
  at: number;
  /** The system notification's identifier (Android). */
  id?: number;
  /** A digest of what the notification says, so one whose title or time changed is scheduled again (Android). */
  text?: string;
}

/** Where a device keeps its reminders' marks: its own settings, never synced. */
export interface ReminderMemory {
  load(): Promise<Map<string, ReminderMark>>;
  save(marks: Map<string, ReminderMark>): Promise<void>;
}

/** The reminders' marks in the device's settings, under `key`, as JSON. */
export class RecordStoreReminderMemory implements ReminderMemory {
  constructor(
    private readonly store: RecordStore,
    private readonly key: string,
  ) {}

  async load(): Promise<Map<string, ReminderMark>> {
    const rows = await this.store.db
      .select({ value: appSetting.value })
      .from(appSetting)
      .where(eq(appSetting.key, this.key))
      .limit(1);
    try {
      const parsed = JSON.parse(rows[0]?.value ?? '{}') as Record<string, ReminderMark>;
      return new Map(Object.entries(parsed).filter(([, mark]) => typeof mark.at === 'number'));
    } catch {
      return new Map();
    }
  }

  async save(marks: Map<string, ReminderMark>): Promise<void> {
    const value = JSON.stringify(Object.fromEntries(marks));
    await this.store.db
      .insert(appSetting)
      .values({ key: this.key, value })
      .onConflictDoUpdate({ target: appSetting.key, set: { value } });
  }
}

/** The settings key of what the desktop app and the web version notified. */
export const NOTIFIED_REMINDERS_KEY = 'event-reminders.notified';

/** The settings key of what Android was given to schedule. */
export const SCHEDULED_REMINDERS_KEY = 'event-reminders.scheduled';

const DAY_FORMATS = new Map<string, Intl.DateTimeFormat>();

function dayFormat(timeZone: string): Intl.DateTimeFormat {
  let format = DAY_FORMATS.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long', day: 'numeric', month: 'long' });
    DAY_FORMATS.set(timeZone, format);
  }
  return format;
}

/**
 * What the notification of `reminder` says on a device in `timeZone`: the event's title, and the day and time of its
 * occurrence there ("Monday 14 December, 09:00", or "…, all day").
 */
export function reminderNotification(reminder: EventReminder, timeZone: string): Notification {
  const { when } = reminder;
  if (when.allDay) {
    const day = dayFormat('UTC').format(new Date(`${when.date}T12:00:00.000Z`));
    return { title: reminder.title, body: `${day}, all day` };
  }
  const start = new Date(when.start);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return { title: reminder.title, body: `${dayFormat(timeZone).format(start)}, ${time.format(start)}` };
}

/** Forgets the marks due more than REMEMBERED_MS before `now`; answers whether it forgot any. */
function forgetOld(marks: Map<string, ReminderMark>, now: number): boolean {
  let forgot = false;
  for (const [key, mark] of marks) {
    if (mark.at < now - REMEMBERED_MS) {
      marks.delete(key);
      forgot = true;
    }
  }
  return forgot;
}

interface RemindersOptions {
  /** The vault's events. */
  events: () => Pick<Events, 'remindersBetween'>;
  /** This device's marks (RecordStoreReminderMemory). */
  memory: () => Promise<ReminderMemory>;
  clock?: Clock;
  /** The device's time zone, which the notifications say the times in: its own when absent. */
  timeZone?: string | (() => string | undefined);
}

function zoneOf(timeZone: RemindersOptions['timeZone']): string {
  return (typeof timeZone === 'function' ? timeZone() : timeZone) ?? deviceTimeZone();
}

export interface InAppRemindersOptions extends RemindersOptions {
  notifier: Notifier;
  /** Runs `run` in `ms` milliseconds; answers what cancels it. A timeout by default. */
  timer?: (run: () => void, ms: number) => () => void;
}

/** The longest a timeout waits: past it, a browser runs it at once. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

function timeout(run: () => void, ms: number): () => void {
  const handle = setTimeout(run, Math.min(ms, MAX_TIMEOUT_MS));
  return () => {
    clearTimeout(handle);
  };
}

/**
 * The reminders of the desktop app and the web version (FR-CA-04): notified while the app runs, each at most once on
 * this device. `start` notifies those missed in the last 15 minutes and waits for the next; `changed`, after every
 * change of the events made here or synced in, looks again; `stop` stops waiting.
 */
export class InAppReminders {
  private readonly clock: Clock;
  private readonly timer: (run: () => void, ms: number) => () => void;
  private cancel: (() => void) | null = null;
  private checking: Promise<void> = Promise.resolve();
  /** Up to when (excluded) the reminders were checked: none before it is notified again. */
  private checkedUntil: number | null = null;
  private running = false;

  constructor(private readonly options: InAppRemindersOptions) {
    this.clock = options.clock ?? systemClock;
    this.timer = options.timer ?? timeout;
  }

  /** Starts: notifies the reminders missed in the last 15 minutes, then waits for the next. */
  start(): Promise<void> {
    this.running = true;
    this.checkedUntil = null;
    return this.check();
  }

  /** The events changed: the next reminder may be another. */
  changed(): Promise<void> {
    return this.running ? this.check() : Promise.resolve();
  }

  /** Stops waiting: nothing is notified until it starts again. */
  stop(): void {
    this.running = false;
    this.cancel?.();
    this.cancel = null;
  }

  /** The device signs out (UC-06): it stops, and forgets what it notified, the account's events with it. */
  async forget(): Promise<void> {
    this.stop();
    await this.checking.catch(() => undefined);
    await (await this.options.memory()).save(new Map());
  }

  /** Whether it was started and not stopped since: a stop during a check sets no timer after it. */
  private isRunning(): boolean {
    return this.running;
  }

  /** Resolves once the check under way, if any, is over. */
  idle(): Promise<void> {
    return this.checking;
  }

  private check(): Promise<void> {
    const next = this.checking.then(() => this.checkNow());
    this.checking = next;
    return next;
  }

  private async checkNow(): Promise<void> {
    if (!this.running) {
      return;
    }
    this.cancel?.();
    this.cancel = null;
    const now = this.clock.now().getTime();
    let wait = RETRY_MS;
    try {
      const events = this.options.events();
      const from = Math.max(now - MISSED_REMINDERS_MS, this.checkedUntil ?? -Infinity);
      const due = await events.remindersBetween(from, now + 1);
      const memory = await this.options.memory();
      const marks = await memory.load();
      let changed = forgetOld(marks, now);
      for (const reminder of due) {
        if (!marks.has(reminder.key)) {
          marks.set(reminder.key, { at: reminder.at });
          changed = true;
          // A notifier that fails shows nothing; the reminder is not tried again.
          await this.options.notifier
            .notify(reminderNotification(reminder, zoneOf(this.options.timeZone)))
            .catch(() => undefined);
        }
      }
      if (changed) {
        await memory.save(marks);
      }
      this.checkedUntil = now + 1;
      const upcoming = await events.remindersBetween(now + 1, now + IN_APP_HORIZON_MS);
      const times = upcoming.filter((reminder) => !marks.has(reminder.key)).map((reminder) => reminder.at);
      wait = times.length === 0 ? IN_APP_HORIZON_MS : Math.min(...times) - now;
    } catch {
      // The events cannot be read now (the vault locked, its records unavailable): read them again later.
    }
    if (this.isRunning()) {
      this.cancel = this.timer(() => void this.check(), Math.max(0, wait));
    }
  }
}

/** A reminder for the system to show at its time (Android). */
export interface ScheduledReminder {
  /** The notification's identifier, which cancels it. */
  id: number;
  title: string;
  body: string;
  at: Date;
}

/** The system's scheduled notifications (Android: @tauri-apps/plugin-notification's schedule and cancel). */
export interface ReminderScheduler {
  schedule(reminders: ScheduledReminder[]): Promise<void>;
  cancel(ids: number[]): Promise<void>;
}

export interface SystemRemindersOptions extends RemindersOptions {
  scheduler: ReminderScheduler;
}

/** FNV-1a, 32 bits, of `text`. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** The notification identifier of the reminder `key`: from 1 to 2^31 − 1, as Android's are positive 32-bit numbers. */
export function reminderNotificationId(key: string): number {
  return (fnv1a(key) % 0x7fffffff) + 1;
}

/**
 * Android's reminders (FR-CA-04): scheduled with the system, so each fires at its time while the app is closed. `plan`,
 * at start and after every change of the events made here or synced in, gives the system the reminders of the next 30
 * days it does not have yet, those whose title or time changed again, and cancels those no longer wanted (AF-02: the
 * event deleted, or an occurrence removed). A reminder that fired is never given again.
 */
export class SystemReminders {
  private readonly clock: Clock;
  private planning: Promise<void> = Promise.resolve();

  constructor(private readonly options: SystemRemindersOptions) {
    this.clock = options.clock ?? systemClock;
  }

  plan(): Promise<void> {
    const next = this.planning.then(() => this.planNow());
    this.planning = next.catch(() => undefined);
    return next;
  }

  /**
   * The device signs out (UC-06): the reminders still to come are cancelled, so no title of the account's shows after
   * it, and nothing of them is remembered.
   */
  forget(): Promise<void> {
    const next = this.planning.then(async () => {
      const now = this.clock.now().getTime();
      const memory = await this.options.memory();
      const marks = await memory.load();
      const ids = [...marks.values()]
        .filter((mark) => mark.at > now && mark.id !== undefined)
        .map((mark) => mark.id ?? 0);
      if (ids.length > 0) {
        await this.options.scheduler.cancel(ids);
      }
      await memory.save(new Map());
    });
    this.planning = next.catch(() => undefined);
    return next;
  }

  private async planNow(): Promise<void> {
    const now = this.clock.now().getTime();
    const zone = zoneOf(this.options.timeZone);
    const upcoming = (await this.options.events().remindersBetween(now, now + SYSTEM_REMINDERS_DAYS * DAY_MS)).slice(
      0,
      SYSTEM_REMINDERS_MAX,
    );
    const memory = await this.options.memory();
    const marks = await memory.load();
    let changed = forgetOld(marks, now);
    const wanted = new Map(
      upcoming.map((reminder) => {
        const notification = reminderNotification(reminder, zone);
        return [
          reminder.key,
          { reminder, notification, text: fnv1a(`${notification.title}\n${notification.body ?? ''}`).toString(36) },
        ];
      }),
    );
    // Those still to come that are no longer wanted, or no longer say what they should.
    const cancelled = [...marks].filter(
      ([key, mark]) => mark.at > now && mark.id !== undefined && wanted.get(key)?.text !== mark.text,
    );
    if (cancelled.length > 0) {
      await this.options.scheduler.cancel(cancelled.map(([, mark]) => mark.id ?? 0));
      for (const [key] of cancelled) {
        marks.delete(key);
      }
      changed = true;
    }
    const added = [...wanted.values()].filter(({ reminder }) => !marks.has(reminder.key));
    if (added.length > 0) {
      await this.options.scheduler.schedule(
        added.map(({ reminder, notification }) => ({
          id: reminderNotificationId(reminder.key),
          title: notification.title,
          body: notification.body ?? '',
          at: new Date(reminder.at),
        })),
      );
      for (const { reminder, text } of added) {
        marks.set(reminder.key, { at: reminder.at, id: reminderNotificationId(reminder.key), text });
      }
      changed = true;
    }
    if (changed) {
      await memory.save(marks);
    }
  }
}
