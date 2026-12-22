import { eq, inArray } from 'drizzle-orm';

import { MosaicError } from '../errors';
import { systemClock, type Clock } from '../platform/clock';
import { localDate } from '../projects/recurrence';
import { TaskNotFoundError } from '../projects/task-fields';
import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';
import { ANOTHER_DEVICE, type ItemChangeInput } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import { randomUuid } from '../vault/content-keys';
import { AGENT_CANNOT_USE_POMODORO } from '../vault/project-content-keys';
import { sumFocus, type FocusHistory, type FocusItem, type FocusPeriod } from './focus-history';
import {
  VaultPomodoroSettings,
  type PomodoroSettings,
  type PomodoroSettingsChange,
  type PomodoroSettingsSource,
} from './pomodoro-settings';
import {
  changeSessionRecord,
  lastChangedAt,
  POMODORO_SESSION_KIND,
  readSessionRecord,
  writeSessionRecord,
  type SessionKind,
  type SessionRecord,
  type SessionState,
} from './session-records';

// The vault's Pomodoro sessions (UC-45, FR-PO-01 to FR-PO-05): each a record of the vault (session-records.ts), synced
// and encrypted. A session keeps its end time, and every device computes the time left from its own clock (FR-PO-03).
//
// At most one session runs or is paused per vault (FR-PO-05): starting one while another is on asks first (AF-01), and
// stops that one, never completing it, when the User says yes. A running session whose end has passed is not on any
// more: it waits for its completion (UC-47), so starting another asks nothing and leaves it as it is.
//
// Two devices offline can each start one (AF-02). When sync brings them together, the later start keeps running and the
// earlier, when it was still on as the later started, is stopped, never completed, so it never counts toward an
// estimate (the owner's decision of 2026-12-10). Every device decides alike from the records alone: the later start is
// the one of the later StartedAt, and of the greater id at the same instant; so until one device's settlement reaches
// them, every device already shows the same session. Each device writes the settlement it finds (`settle`), after each
// sync; two devices writing it write the same values. The device that started the stopped session says why
// (`superseded`), naming the device that started the later one, until the User dismisses it.
//
// The User pauses, resumes or stops the session on from any full device (UC-46, FR-PO-06): a pause records its time,
// from which the time left is kept; a resume sets a new end, now plus the time left at the pause; a stop marks it
// stopped, never completed. Each change writes the state and the pause time together, and a resume the end with them, so
// when two devices change the session at once and the later change to each field wins (AF-01, FR-SY-06), every device
// ends with one session that holds together: paused exactly while it has a pause time. A change is stamped just after
// the one it replaces when this device's clock is behind the one that made it, so a resume made after a pause on
// another device wins over it everywhere. A stop of any kind, by the User, by a start (AF-01 of UC-45) or by the
// settlement, clears the pause time too.
//
// A session reaches its end (UC-47): the first device to see it marks it completed (`complete`), and a device opened later
// marks one whose end passed while none was running (AF-01). Each writes the state and the pause time together, as a
// change of the session does, so two devices completing it at once write the same values. A session a later start
// stopped is never completed: the settlement stops it. A completed focus session tied to a work item counts toward it
// (FR-PO-11): the count is derived from the completed sessions (`focusCounts`), never stored, so two completions never
// count twice. Once a session is completed, the device offers what comes next (`offer`, FR-PO-08): after a focus session
// a short break, or a long one once the focus sessions completed since the last long break completed, on the same local
// day, reach the settings' number (the owner's decision of 2026-12-10: stopped sessions never count, a skipped break
// does not reset the count, a new day starts it again); after a break, the next focus session (AF-02). A break is a
// session of its own kind, for no work item, as long as the settings say. The offer is the device's own, never synced:
// the User starts it or skips it (`skipOffer`), which this device keeps in its settings.
//
// The vault's Pomodoro settings (UC-49) are its record (pomodoro-settings.ts): every start reads them for its length, and
// every offer for the number of focus sessions before a long break, so a change applies from the next session on every
// device; the session on keeps its end and its length (AF-02).
//
// Pomodoro is a full device's (§7): an agent device, which holds no personal key, is refused.

/** A session is running or paused already: the User is asked whether to stop it before another starts (AF-01). */
export class SessionRunningError extends MosaicError {
  constructor(readonly session: PomodoroSession) {
    super('pomodoro-session-running', 'A session is on already: stop it to start another.');
  }
}

/** No session is on to pause, resume or stop (UC-46): none, or the one named was stopped or has ended. */
export class SessionNotOnError extends MosaicError {
  constructor(named = false) {
    super(
      'pomodoro-session-not-on',
      named ? 'That focus session is not on any more: it was stopped or has ended.' : 'No focus session is on.',
    );
  }
}

/** The session to pause is paused already (UC-46 step 1). */
export class SessionAlreadyPausedError extends MosaicError {
  constructor(readonly session: PomodoroSession) {
    super('pomodoro-session-already-paused', 'The focus session is paused already.');
  }
}

/** The session to resume is running, not paused (UC-46 step 2). */
export class SessionNotPausedError extends MosaicError {
  constructor(readonly session: PomodoroSession) {
    super('pomodoro-session-not-paused', 'The focus session is not paused: it is running.');
  }
}

/** A Pomodoro session, as the devices show it. */
export interface PomodoroSession {
  id: string;
  kind: SessionKind;
  /** The work item it is for (FR-PO-02), its title null when this device does not hold it; null for one on its own. */
  workItem: { id: string; title: string | null } | null;
  startedAt: Date;
  /** When it ends: the time left is counted down from it (FR-PO-03). */
  endsAt: Date;
  pausedAt: Date | null;
  state: SessionState;
  /** The device that started it; null when unknown. */
  deviceId: string | null;
  /** Whether this device started it. */
  startedHere: boolean;
  /** The later session whose start stopped it (the owner's decision of 2026-12-10); null when none did. */
  supersededBy: string | null;
}

/** A session started (UC-45 step 2): it, and those it stopped when the User said yes (AF-01). */
export interface StartedSession {
  session: PomodoroSession;
  stopped: PomodoroSession[];
}

/** Why this device's session was stopped: a session started later, on another device (the owner's decision). */
export interface SupersededNotice {
  /** This device's session, stopped. */
  session: PomodoroSession;
  /** The session started later that stopped it, and the device that started it. */
  by: { id: string; deviceName: string; startedAt: Date | null };
}

/** The time left of `session` at `now`, in milliseconds (FR-PO-03): kept from its pause while paused, none once over. */
export function remainingMs(session: Pick<PomodoroSession, 'state' | 'endsAt' | 'pausedAt'>, now: Date): number {
  if (session.state === 'paused') {
    return Math.max(0, session.endsAt.getTime() - (session.pausedAt ?? now).getTime());
  }
  return session.state === 'running' ? Math.max(0, session.endsAt.getTime() - now.getTime()) : 0;
}

/** Whether `session` is on at `now`: paused, or running before its end (FR-PO-05). */
export function isActive(session: Pick<PomodoroSession, 'state' | 'endsAt' | 'pausedAt'>, now: Date): boolean {
  return session.state === 'paused' || (session.state === 'running' && session.endsAt.getTime() > now.getTime());
}

/**
 * What comes after a session completed (UC-47 step 4, AF-02, FR-PO-08): a short or a long break after a focus session,
 * the next focus session after a break.
 */
export interface SessionOffer {
  /** The session completed that it follows: the one of the latest start. */
  after: PomodoroSession;
  /** What is offered. */
  next: SessionKind;
  /** How long it would run, in minutes, by the settings. */
  minutes: number;
  /**
   * After a focus session, the focus sessions completed since the last long break on the same local day, that one
   * included: a long break is offered once they reach the settings' number. 0 after a break.
   */
  focusSessions: number;
  /**
   * After a focus session tied to a work item, its completed focus sessions and its estimate, null without one or when
   * this device does not hold it (step 3, AF-03); null otherwise.
   */
  count: { done: number; estimate: number | null } | null;
}

/** Where a device keeps which session's stop it was told of, and which offer it skipped: its own settings, never synced. */
export interface PomodoroNotices {
  /** The session whose stop the User dismissed last; null before any. */
  seen(): Promise<string | null>;
  see(sessionId: string): Promise<void>;
  /** The session whose offer the User skipped last (UC-47 step 4); null before any. */
  skipped(): Promise<string | null>;
  skip(sessionId: string): Promise<void>;
  /** Forgets them: at sign-out. */
  clear(): Promise<void>;
}

/** The settings key of the session whose stop the User dismissed. */
export const SUPERSEDED_SEEN_KEY = 'pomodoro.superseded-seen';

/** The settings key of the session whose offer the User skipped. */
export const OFFER_SKIPPED_KEY = 'pomodoro.offer-skipped';

/** The notices in the device's settings. */
export class RecordStorePomodoroNotices implements PomodoroNotices {
  constructor(private readonly store: RecordStore) {}

  seen(): Promise<string | null> {
    return this.read(SUPERSEDED_SEEN_KEY);
  }

  see(sessionId: string): Promise<void> {
    return this.write(SUPERSEDED_SEEN_KEY, sessionId);
  }

  skipped(): Promise<string | null> {
    return this.read(OFFER_SKIPPED_KEY);
  }

  skip(sessionId: string): Promise<void> {
    return this.write(OFFER_SKIPPED_KEY, sessionId);
  }

  async clear(): Promise<void> {
    await this.store.db.delete(appSetting).where(inArray(appSetting.key, [SUPERSEDED_SEEN_KEY, OFFER_SKIPPED_KEY]));
  }

  private async read(key: string): Promise<string | null> {
    const rows = await this.store.db
      .select({ value: appSetting.value })
      .from(appSetting)
      .where(eq(appSetting.key, key))
      .limit(1);
    return rows[0]?.value ?? null;
  }

  private async write(key: string, value: string): Promise<void> {
    await this.store.db
      .insert(appSetting)
      .values({ key, value })
      .onConflictDoUpdate({ target: appSetting.key, set: { value } });
  }
}

/** A session to start (UC-45 step 1, UC-47 step 4). */
export interface StartSession {
  /** What it is: a focus session when absent, or a break (UC-47). */
  kind?: SessionKind;
  /** The work item a focus session is for (▶ on it); absent or null for one on its own (Focus). A break is for none. */
  workItemId?: string | null;
  /** The User said yes to stopping the session on (AF-01); without it, one on is refused with SessionRunningError. */
  stopCurrent?: boolean;
}

export interface PomodoroSessionsOptions {
  items: () => Promise<{ ofKind(kind: string): Promise<LocalItem[]> }>;
  /** What saves the sessions: the SyncEngine. */
  sync: { save(change: ItemChangeInput): Promise<LocalItem> };
  /**
   * Refuses an agent device (§7), and names the settings' record (UC-49), derived from the personal key:
   * ProjectContentKeys. Without `pomodoroSettingsId`, the settings are kept in the record held, or a new one.
   */
  keys: { requireFullDevice(refusal: string): Promise<void>; pomodoroSettingsId?(): Promise<string> };
  /** Where the sessions read the settings: the vault's record (UC-49) when absent. */
  settings?: () => PomodoroSettingsSource;
  /**
   * The work items a session is for: their titles and estimates, and whether one is there to start for; and, for the
   * focus history (UC-48), each one this device holds, in the Trash or not, with its project. Without `focusItem`, the
   * history names a work item by its task alone.
   */
  workItems?: () => {
    task(id: string): Promise<{ id: string; title: string; estimate?: number | null } | null>;
    focusItem?(id: string): Promise<FocusItem | null>;
  };
  /** This device's id, as the vault's device list has it; null when unknown. */
  deviceId: () => Promise<string | null>;
  /** The name of the vault's device of that id: the SyncEngine's device list. */
  deviceName?: (deviceId: string) => Promise<string>;
  /** Which stop this device's User dismissed. */
  notices?: () => Promise<PomodoroNotices>;
  clock?: Clock;
  /** The time zone whose days count the focus sessions before a long break (UC-47); the device's when absent. */
  timeZone?: string;
  newId?: () => string;
}

interface Held {
  id: string;
  record: SessionRecord;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Orders sessions by their start, then by id: the order every device settles them in. */
const byStart = (a: Held, b: Held) => a.record.startedAt - b.record.startedAt || byText(a.id, b.id);

const isOpen = ({ record }: Held) => record.state === 'running' || record.state === 'paused';

/** Whether a session's record is on at `now`: paused, or running before its end. */
const isOn = (record: SessionRecord, now: number) =>
  record.state === 'paused' || (record.state === 'running' && record.endsAt > now);

/** Whether a session's record ran to its end at `now` and waits to be marked completed (UC-47 step 2). */
const hasEnded = (record: SessionRecord, now: number) => record.state === 'running' && record.endsAt <= now;

/** How long a session of `kind` runs by `settings`, in minutes. */
function minutesOf(kind: SessionKind, settings: PomodoroSettings): number {
  return {
    focus: settings.focusMinutes,
    'short-break': settings.shortBreakMinutes,
    'long-break': settings.longBreakMinutes,
  }[kind];
}

/**
 * The open sessions a later one stopped, each with the first later one that stopped it: a later session, open or
 * completed since (UC-47), started while it was still on, paused, or running before its end. `held` is ordered by start.
 */
function supersessions(held: readonly Held[]): Map<string, Held> {
  const found = new Map<string, Held>();
  held.forEach((each, index) => {
    if (!isOpen(each)) {
      return;
    }
    const later = held
      .slice(index + 1)
      .find(
        (other) =>
          (isOpen(other) || other.record.state === 'completed') &&
          (each.record.state === 'paused' || each.record.endsAt > other.record.startedAt),
      );
    if (later !== undefined) {
      found.set(each.id, later);
    }
  });
  return found;
}

/** The vault's Pomodoro sessions on this device (UC-45). */
export class PomodoroSessions {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private readonly vaultSettings: VaultPomodoroSettings;
  private changing: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: PomodoroSessionsOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
    const settingsId = options.keys.pomodoroSettingsId?.bind(options.keys);
    this.vaultSettings = new VaultPomodoroSettings({
      items: options.items,
      sync: options.sync,
      ...(settingsId === undefined ? {} : { settingsId }),
      clock: this.clock,
      newId: this.newId,
    });
  }

  /** Runs `work` once every change before it ended, so two starts never both find no session on. */
  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.changing.then(work, work);
    this.changing = next.catch(() => undefined);
    return next;
  }

  /**
   * The session on now, or the last one started that ran to its end and waits for its completion (UC-47): the open
   * session of the latest start, which every device finds alike; null when there is none. AgentDeviceRefusedError on an
   * agent device (§7).
   */
  async current(): Promise<PomodoroSession | null> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
    const latest = (await this.held()).filter(isOpen).at(-1);
    return latest === undefined ? null : this.sessionOf(latest, await this.options.deviceId());
  }

  /**
   * Starts a focus session (UC-45 steps 1 and 2, FR-PO-01, FR-PO-02): running from now until now plus the focus length
   * of the settings, for the work item given or on its own, saved to sync (step 3, AF-02); or a break of `kind` (UC-47
   * step 4), as long as the settings say, for no work item. A session on already, running
   * or paused, is refused with SessionRunningError (AF-01), unless `stopCurrent` says the User agreed to stop it: then it
   * is stopped first. TaskNotFoundError for a work item no task has; AgentDeviceRefusedError on an agent device (§7).
   */
  start(input: StartSession): Promise<StartedSession> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
      const kind = input.kind ?? 'focus';
      const workItemId = kind === 'focus' ? (input.workItemId ?? null) : null;
      if (workItemId !== null && (await this.options.workItems?.().task(workItemId)) === null) {
        throw new TaskNotFoundError();
      }
      const me = await this.options.deviceId();
      const now = this.clock.now().getTime();
      const on = (await this.held()).filter(({ record }) => isOn(record, now));
      const latest = on.at(-1);
      if (latest !== undefined && input.stopCurrent !== true) {
        throw new SessionRunningError(await this.sessionOf(latest, me));
      }
      const stopped: PomodoroSession[] = [];
      for (const each of on) {
        stopped.push(await this.change(each, { state: 'stopped', pausedAt: null }, now, me));
      }
      const minutes = minutesOf(kind, await this.settingsInForce());
      const record: SessionRecord = {
        kind,
        workItemId,
        startedAt: now,
        endsAt: now + minutes * 60_000,
        pausedAt: null,
        state: 'running',
        deviceId: me,
        supersededBy: null,
        // Kept once, never changed: the focus history counts it, whatever pauses moved the end (UC-48).
        lengthMs: minutes * 60_000,
      };
      const item = await this.options.sync.save({
        itemId: this.newId(),
        kind: POMODORO_SESSION_KIND,
        name: POMODORO_SESSION_KIND,
        body: writeSessionRecord(record, now),
      });
      return { session: await this.sessionOf({ id: item.itemId, record }, me), stopped };
    });
  }

  /**
   * Stops the sessions a later start stopped (the owner's decision of 2026-12-10), as a sync brought them together: each
   * open session that was still on when a later one started is marked stopped, naming that later one. Answers those it
   * stopped now; none on a device that holds no Pomodoro (an agent device, a locked vault).
   */
  settle(): Promise<PomodoroSession[]> {
    return this.oneAtATime(async () => {
      try {
        await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
      } catch {
        return [];
      }
      const me = await this.options.deviceId();
      const now = this.clock.now().getTime();
      const held = await this.held();
      const stopped: PomodoroSession[] = [];
      for (const [id, later] of supersessions(held)) {
        const each = held.find((one) => one.id === id);
        if (each !== undefined) {
          stopped.push(await this.change(each, { state: 'stopped', pausedAt: null, supersededBy: later.id }, now, me));
        }
      }
      return stopped;
    });
  }

  /**
   * Marks completed every session that ran to its end (UC-47 step 2, AF-01): running, its end come, and stopped by no
   * later start, which the settlement stops instead. Each is changed as any change of the session is, its state and pause
   * time together, saved to sync: two devices completing it at once write the same values. Answers those it completed
   * now; none on a device that holds no Pomodoro (an agent device, a locked vault).
   */
  complete(): Promise<PomodoroSession[]> {
    return this.oneAtATime(async () => {
      try {
        await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
      } catch {
        return [];
      }
      const me = await this.options.deviceId();
      const now = this.clock.now().getTime();
      const held = await this.held();
      const superseded = supersessions(held);
      const completed: PomodoroSession[] = [];
      for (const each of held) {
        if (hasEnded(each.record, now) && !superseded.has(each.id)) {
          completed.push(await this.change(each, { state: 'completed', pausedAt: null }, now, me));
        }
      }
      return completed;
    });
  }

  /**
   * The session of the latest start, whatever its state: what rings at its end (UC-47 step 1), completed or not; null
   * when there is none. AgentDeviceRefusedError on an agent device (§7).
   */
  async latest(): Promise<PomodoroSession | null> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
    const latest = (await this.held()).at(-1);
    return latest === undefined ? null : this.sessionOf(latest, await this.options.deviceId());
  }

  /**
   * The completed focus sessions of each work item (UC-47 step 3, FR-PO-11), by its id: counted from the sessions, never
   * kept, so a session two devices completed counts once. Stopped sessions, breaks and sessions on their own count
   * toward nothing. AgentDeviceRefusedError on an agent device (§7).
   */
  async focusCounts(): Promise<ReadonlyMap<string, number>> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
    const counts = new Map<string, number>();
    for (const { record } of await this.held()) {
      if (record.kind === 'focus' && record.state === 'completed' && record.workItemId !== null) {
        counts.set(record.workItemId, (counts.get(record.workItemId) ?? 0) + 1);
      }
    }
    return counts;
  }

  /**
   * What this device offers after the session completed last (UC-47 step 4, AF-02, FR-PO-08): with no session on, when
   * the session of the latest start is completed and its offer was not skipped here, a short break after a focus session,
   * a long one once the focus sessions completed since the last long break completed, on the same local day, reach the
   * settings' number, and the next focus session after a break; null otherwise. AgentDeviceRefusedError on an agent device
   * (§7).
   */
  async offer(): Promise<SessionOffer | null> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
    const now = this.clock.now().getTime();
    const held = await this.held();
    const last = held.at(-1);
    if (last?.record.state !== 'completed' || held.some(({ record }) => isOn(record, now))) {
      return null;
    }
    if ((await (await this.options.notices?.())?.skipped()) === last.id) {
      return null;
    }
    const settings = await this.settingsInForce();
    const after = await this.sessionOf(last, await this.options.deviceId());
    if (last.record.kind !== 'focus') {
      return { after, next: 'focus', minutes: settings.focusMinutes, focusSessions: 0, count: null };
    }
    const focusSessions = this.focusSince(held, last);
    const next = focusSessions >= settings.sessionsBeforeLongBreak ? 'long-break' : 'short-break';
    return { after, next, minutes: minutesOf(next, settings), focusSessions, count: await this.countOf(held, last) };
  }

  /**
   * The focus history of `period` (UC-48, FR-PO-10): the completed focus sessions that ended on its days, on this device's
   * calendar, summed per day, per project and per work item, with their total; each counts the length its start kept.
   * Nothing to list when it has none (AF-01). A work item this device holds no more is "deleted work item" (AF-02).
   * AgentDeviceRefusedError on an agent device (§7).
   */
  async history(period: FocusPeriod): Promise<FocusHistory> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
    const workItems = this.options.workItems?.();
    const item = async (id: string): Promise<FocusItem | null> => {
      if (workItems?.focusItem !== undefined) {
        return workItems.focusItem(id);
      }
      const task = await workItems?.task(id);
      return task == null ? null : { id: task.id, title: task.title, trashed: false, project: null };
    };
    const records = (await this.held()).map(({ record }) => record);
    return sumFocus(records, period, item, this.options.timeZone);
  }

  /** The User skipped the offer after the session `sessionId` (UC-47 step 4): this device offers it no more. */
  async skipOffer(sessionId: string): Promise<void> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
    await (await this.options.notices?.())?.skip(sessionId);
  }

  /**
   * The focus sessions completed up to `last`, a completed focus session, on the local day it ended, since the last long
   * break completed before it (the owner's decision of 2026-12-10).
   */
  private focusSince(held: readonly Held[], last: Held): number {
    const day = (each: Held) => localDate(new Date(each.record.endsAt), this.options.timeZone);
    const today = day(last);
    const upTo = held.slice(0, held.indexOf(last) + 1).filter((each) => each.record.state === 'completed');
    const longBreak = upTo.findLastIndex((each) => each.record.kind === 'long-break');
    return upTo.slice(longBreak + 1).filter((each) => each.record.kind === 'focus' && day(each) === today).length;
  }

  /** The count of `last`'s work item against its estimate (step 3, AF-03); null for a session on its own. */
  private async countOf(held: readonly Held[], last: Held): Promise<SessionOffer['count']> {
    const { workItemId } = last.record;
    if (workItemId === null) {
      return null;
    }
    const done = held.filter(
      ({ record }) => record.kind === 'focus' && record.state === 'completed' && record.workItemId === workItemId,
    ).length;
    const task = await this.options.workItems?.().task(workItemId);
    return { done, estimate: task?.estimate ?? null };
  }

  /**
   * The vault's Pomodoro settings (UC-49 step 1, FR-PO-09): 25, 5 and 15 minutes and 4 sessions until changed.
   * AgentDeviceRefusedError on an agent device (§7).
   */
  async settings(): Promise<PomodoroSettings> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
    return this.settingsInForce();
  }

  /**
   * Changes the vault's Pomodoro settings (UC-49 step 2): the values `changes` gives, the others kept, saved to sync, so
   * they apply from the next session on every device; the session on keeps its end and its length (AF-02).
   * PomodoroSettingsInvalidError, nothing saved, for a value that is no whole number from 1 to its most (AF-01);
   * AgentDeviceRefusedError on an agent device (§7).
   */
  async changeSettings(changes: Partial<PomodoroSettings>): Promise<PomodoroSettingsChange> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
    return this.vaultSettings.change(changes);
  }

  private settingsInForce(): Promise<PomodoroSettings> {
    return (this.options.settings?.() ?? this.vaultSettings).read();
  }

  /**
   * Pauses the session on (UC-46 step 1): its pause time recorded, from which its time left is kept, saved to sync (step
   * 4, AF-02). `sessionId`, the session shown, when given: SessionNotOnError when it is not the one on any more.
   * SessionNotOnError when none is on; SessionAlreadyPausedError when it is paused; AgentDeviceRefusedError on an agent
   * device (§7).
   */
  pause(sessionId?: string): Promise<PomodoroSession> {
    return this.changeOn(sessionId, async (on, now, me) => {
      if (on.record.state === 'paused') {
        throw new SessionAlreadyPausedError(await this.sessionOf(on, me));
      }
      return { state: 'paused', pausedAt: now };
    });
  }

  /**
   * Resumes the session paused (UC-46 step 2): running again until now plus the time left at its pause, saved to sync.
   * SessionNotPausedError when it is running; otherwise refused as `pause` is.
   */
  resume(sessionId?: string): Promise<PomodoroSession> {
    return this.changeOn(sessionId, async (on, now, me) => {
      const { state, endsAt, pausedAt } = on.record;
      if (state !== 'paused') {
        throw new SessionNotPausedError(await this.sessionOf(on, me));
      }
      return { state: 'running', pausedAt: null, endsAt: now + Math.max(0, endsAt - (pausedAt ?? now)) };
    });
  }

  /**
   * Stops the session on, running or paused (UC-46 step 3): marked stopped, never completed, so it never counts (UC-47),
   * saved to sync. Refused as `pause` is when none is on.
   */
  stop(sessionId?: string): Promise<PomodoroSession> {
    return this.changeOn(sessionId, () => Promise.resolve({ state: 'stopped', pausedAt: null }));
  }

  /**
   * Changes the session on, or the one of `sessionId` while it is on, with what `changes` answers for it, once every
   * change before it ended.
   */
  private changeOn(
    sessionId: string | undefined,
    changes: (on: Held, now: number, me: string | null) => Promise<Partial<SessionRecord>>,
  ): Promise<PomodoroSession> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
      const me = await this.options.deviceId();
      const now = this.clock.now().getTime();
      const on = (await this.held()).filter(({ record }) => isOn(record, now));
      const target = sessionId === undefined ? on.at(-1) : on.find(({ id }) => id === sessionId);
      if (target === undefined) {
        throw new SessionNotOnError(sessionId !== undefined);
      }
      return this.change(target, await changes(target, now, me), now, me);
    });
  }

  /**
   * Why this device's last session was stopped, when a session started later on another device stopped it and the User
   * has not dismissed it, nor started another here since; null otherwise.
   */
  async superseded(): Promise<SupersededNotice | null> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_POMODORO);
    const me = await this.options.deviceId();
    if (me === null) {
      return null;
    }
    const held = await this.held();
    const last = held.filter(({ record }) => record.deviceId === me).at(-1);
    const by = last?.record.state === 'stopped' ? last.record.supersededBy : null;
    if (last === undefined || by === null) {
      return null;
    }
    if ((await (await this.options.notices?.())?.seen()) === last.id) {
      return null;
    }
    const later = held.find(({ id }) => id === by);
    const device = later?.record.deviceId ?? null;
    return {
      session: await this.sessionOf(last, me),
      by: {
        id: by,
        deviceName: device === null ? ANOTHER_DEVICE : ((await this.options.deviceName?.(device)) ?? ANOTHER_DEVICE),
        startedAt: later === undefined ? null : new Date(later.record.startedAt),
      },
    };
  }

  /** The User read why the session `sessionId` was stopped: it is not said again. */
  async dismissSuperseded(sessionId: string): Promise<void> {
    await (await this.options.notices?.())?.see(sessionId);
  }

  private async change(
    each: Held,
    changes: Partial<SessionRecord>,
    now: number,
    me: string | null,
  ): Promise<PomodoroSession> {
    const items = await this.options.items();
    const item = (await items.ofKind(POMODORO_SESSION_KIND)).find(({ itemId }) => itemId === each.id);
    const previous = item?.body ?? writeSessionRecord(each.record, now);
    // Just after the change it replaces when this device's clock is behind the one that made it (FR-SY-06).
    const body = changeSessionRecord(previous, changes, Math.max(now, lastChangedAt(previous) + 1));
    await this.options.sync.save({ itemId: each.id, kind: POMODORO_SESSION_KIND, name: POMODORO_SESSION_KIND, body });
    return this.sessionOf({ id: each.id, record: { ...each.record, ...changes } }, me);
  }

  /** The sessions this version reads, out of the Trash, by start. */
  private async held(): Promise<Held[]> {
    const held: Held[] = [];
    for (const item of await (await this.options.items()).ofKind(POMODORO_SESSION_KIND)) {
      const record = item.trashedAt === null && item.deleting !== true ? readSessionRecord(item.body) : null;
      if (record !== null) {
        held.push({ id: item.itemId, record });
      }
    }
    return held.sort(byStart);
  }

  private async sessionOf({ id, record }: Held, me: string | null): Promise<PomodoroSession> {
    const { workItemId } = record;
    const task = workItemId === null ? null : ((await this.options.workItems?.().task(workItemId)) ?? null);
    return {
      id,
      kind: record.kind,
      workItem: workItemId === null ? null : { id: workItemId, title: task?.title ?? null },
      startedAt: new Date(record.startedAt),
      endsAt: new Date(record.endsAt),
      pausedAt: record.pausedAt === null ? null : new Date(record.pausedAt),
      state: record.state,
      deviceId: record.deviceId,
      startedHere: me !== null && record.deviceId === me,
      supersededBy: record.supersededBy,
    };
  }
}
