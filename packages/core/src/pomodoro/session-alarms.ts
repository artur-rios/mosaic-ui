import {
  MISSED_REMINDERS_MS,
  reminderNotificationId,
  RETRY_MS,
  type ReminderMark,
  type ReminderMemory,
  type ReminderScheduler,
} from '../calendar/event-reminders';
import type { Notification, Notifier } from '../platform/notifier';
import { systemClock, type Clock } from '../platform/clock';
import type { PomodoroSession } from './sessions';

// The notification of a session's end (UC-45 steps 2 and 3, FR-PO-04): every full device decides its own from the synced
// session, as the events' reminders are decided (UC-41), and keeps in its own settings what it scheduled or notified.
// What rings is the session of the latest start, running or marked completed at its end (UC-47 step 1), whichever device
// marked it: a completion that reaches a device before the end on its own clock leaves the end to ring there. A break's
// end rings as a focus session's does (UC-47 AF-02).
//
//   Android                  SystemSessionAlarm: the end of the session on is given to the system as an exact alarm that
//                            rings even while the device dozes (the owner's decision of 2026-12-10: USE_EXACT_ALARM, the
//                            notification plugin's Schedule.at(end, false, true)), so it rings on time with the app
//                            closed; planned again at start and after every change made here or synced in, which cancels
//                            it once the session is paused or stopped (UC-46) or another took its place, and gives the
//                            new end once it is resumed
//   the desktop app and      InAppSessionAlarm: notified while the app runs, at the end; at start, an end missed in the
//   the web version          last 15 minutes is notified too; a session paused or stopped is not waited for, one resumed
//                            is waited for until its new end
//   the CLI                  no notification
//
// The notification says the work item's title and nothing else of the vault: it is shown on the device only, never logged
// (NFR-10).

/** The settings key of the session end Android was given to schedule. */
export const SCHEDULED_SESSION_END_KEY = 'pomodoro.scheduled';

/** The settings key of the session ends the desktop app and the web version notified. */
export const NOTIFIED_SESSION_END_KEY = 'pomodoro.notified';

/** How long an end notified or scheduled is remembered after it passed. */
const REMEMBERED_MS = 2 * 86_400_000;

/** What the notification of `session`'s end says: a focus session's, naming its work item, or a break's (UC-47). */
export function sessionEndNotification(session: Pick<PomodoroSession, 'kind' | 'workItem'>): Notification {
  if (session.kind !== 'focus') {
    return { title: 'Break over', body: 'Time for the next focus session.' };
  }
  const title = session.workItem?.title ?? null;
  return {
    title: 'Focus session over',
    body: title === null ? 'Time for a break.' : `“${title}”: time for a break.`,
  };
}

/** The system notification identifier of the session `sessionId`'s end: apart from the reminders'. */
export function sessionNotificationId(sessionId: string): number {
  return reminderNotificationId(`pomodoro-session|${sessionId}`);
}

/** A digest of what a notification says, so one that says otherwise now is scheduled again. */
function digest({ title, body }: Notification): string {
  return `${title}\n${body ?? ''}`;
}

interface AlarmOptions {
  /** The vault's sessions: the one of the latest start, whatever its state. */
  sessions: () => { latest(): Promise<PomodoroSession | null> };
  /** This device's marks (RecordStoreReminderMemory, under its own key). */
  memory: () => Promise<ReminderMemory>;
  clock?: Clock;
}

/** Whether `session` rings at its end: running, or completed there (UC-47), never paused or stopped. */
function rings(session: PomodoroSession | null): session is PomodoroSession {
  return session?.state === 'running' || session?.state === 'completed';
}

/** The session whose end is still to ring at `now`: running, or completed by a device ahead of this one, before its end. */
function ringing(session: PomodoroSession | null, now: number): PomodoroSession | null {
  return rings(session) && session.endsAt.getTime() > now ? session : null;
}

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

export interface SystemSessionAlarmOptions extends AlarmOptions {
  /** The system's scheduled notifications: the notification plugin, which schedules each as an exact alarm. */
  scheduler: ReminderScheduler;
}

/**
 * Android's notification of a session's end (FR-PO-04): `plan`, at start and after every change of the sessions made here
 * or synced in, gives the system the end of the session running, and cancels an end it gave before that no longer rings:
 * the session stopped (AF-01), another started later in its place (the owner's decision of 2026-12-10), or its end moved.
 */
export class SystemSessionAlarm {
  private readonly clock: Clock;
  private planning: Promise<void> = Promise.resolve();

  constructor(private readonly options: SystemSessionAlarmOptions) {
    this.clock = options.clock ?? systemClock;
  }

  plan(): Promise<void> {
    const next = this.planning.then(() => this.planNow());
    this.planning = next.catch(() => undefined);
    return next;
  }

  /** The device signs out (UC-06): the end still to ring is cancelled, and nothing of it remembered. */
  forget(): Promise<void> {
    const next = this.planning.then(async () => {
      const now = this.clock.now().getTime();
      const memory = await this.options.memory();
      const ids = [...(await memory.load()).values()]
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
    let current: PomodoroSession | null;
    try {
      current = await this.options.sessions().latest();
    } catch {
      // The sessions cannot be read (the vault locked): what was scheduled stays until they can.
      return;
    }
    const session = ringing(current, now);
    const notification = session === null ? null : sessionEndNotification(session);
    const memory = await this.options.memory();
    const marks = await memory.load();
    let changed = forgetOld(marks, now);
    const kept = (key: string, mark: ReminderMark) =>
      session !== null &&
      notification !== null &&
      key === session.id &&
      mark.at === session.endsAt.getTime() &&
      mark.text === digest(notification);
    const cancelled = [...marks].filter(([key, mark]) => mark.at > now && mark.id !== undefined && !kept(key, mark));
    if (cancelled.length > 0) {
      await this.options.scheduler.cancel(cancelled.map(([, mark]) => mark.id ?? 0));
      for (const [key] of cancelled) {
        marks.delete(key);
      }
      changed = true;
    }
    if (session !== null && notification !== null && !marks.has(session.id)) {
      const id = sessionNotificationId(session.id);
      await this.options.scheduler.schedule([
        { id, title: notification.title, body: notification.body ?? '', at: session.endsAt },
      ]);
      marks.set(session.id, { at: session.endsAt.getTime(), id, text: digest(notification) });
      changed = true;
    }
    if (changed) {
      await memory.save(marks);
    }
  }
}

export interface InAppSessionAlarmOptions extends AlarmOptions {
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
 * The notification of a session's end in the desktop app and the web version (FR-PO-04): notified while the app runs, at
 * the end of the session running, once on this device; at start, an end missed in the last 15 minutes is notified too.
 * `changed`, after every change of the sessions made here or synced in, looks again: a session stopped rings no more.
 */
export class InAppSessionAlarm {
  private readonly clock: Clock;
  private readonly timer: (run: () => void, ms: number) => () => void;
  private cancel: (() => void) | null = null;
  private checking: Promise<void> = Promise.resolve();
  private running = false;

  constructor(private readonly options: InAppSessionAlarmOptions) {
    this.clock = options.clock ?? systemClock;
    this.timer = options.timer ?? timeout;
  }

  start(): Promise<void> {
    this.running = true;
    return this.check();
  }

  changed(): Promise<void> {
    return this.running ? this.check() : Promise.resolve();
  }

  stop(): void {
    this.running = false;
    this.cancel?.();
    this.cancel = null;
  }

  /** The device signs out (UC-06): it stops, and forgets what it notified. */
  async forget(): Promise<void> {
    this.stop();
    await this.checking.catch(() => undefined);
    await (await this.options.memory()).save(new Map());
  }

  /** Resolves once the check under way, if any, is over. */
  idle(): Promise<void> {
    return this.checking;
  }

  private isRunning(): boolean {
    return this.running;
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
    let wait: number | null = RETRY_MS;
    try {
      const session = await this.options.sessions().latest();
      const end = session?.endsAt.getTime() ?? 0;
      if (rings(session) && end <= now && end > now - MISSED_REMINDERS_MS) {
        const memory = await this.options.memory();
        const marks = await memory.load();
        forgetOld(marks, now);
        if (!marks.has(session.id)) {
          marks.set(session.id, { at: end });
          await memory.save(marks);
          // A notifier that fails shows nothing; the end is not notified again.
          await this.options.notifier.notify(sessionEndNotification(session)).catch(() => undefined);
        }
      }
      wait = ringing(session, now) === null ? null : end - now;
    } catch {
      // The sessions cannot be read now (the vault locked): read them again later.
    }
    if (this.isRunning() && wait !== null) {
      this.cancel = this.timer(() => void this.check(), Math.max(0, wait));
    }
  }
}
