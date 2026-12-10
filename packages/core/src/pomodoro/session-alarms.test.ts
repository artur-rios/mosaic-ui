import { describe, expect, it } from 'vitest';

import type { ReminderMark, ReminderMemory, ScheduledReminder } from '../calendar/event-reminders';
import { FakeClock } from '../testing/fake-clock';
import { RecordingNotifier } from '../testing/recording-notifier';
import { InAppSessionAlarm, sessionEndNotification, sessionNotificationId, SystemSessionAlarm } from './session-alarms';
import type { PomodoroSession } from './sessions';

// UC-45 step 2 and 3, FR-PO-04: every full device schedules a notification for the session's end. Android gives it to
// the system as an exact alarm, so it rings on time while the app is closed (the owner's decision of 2026-12-10); the
// desktop app and the web version notify while they run; the CLI never notifies. A session stopped, by the User (AF-01)
// or by a later start on another device (the owner's decision of 2026-12-10), has its notification cancelled.

const NOW = new Date('2026-12-10T09:00:00.000Z');
const MINUTE = 60_000;

function session(id: string, changes: Partial<PomodoroSession> = {}): PomodoroSession {
  return {
    id,
    kind: 'focus',
    workItem: null,
    startedAt: NOW,
    endsAt: new Date(NOW.getTime() + 25 * MINUTE),
    pausedAt: null,
    state: 'running',
    deviceId: 'device-1',
    startedHere: true,
    supersededBy: null,
    ...changes,
  };
}

class MemoryMarks implements ReminderMemory {
  marks = new Map<string, ReminderMark>();
  load() {
    return Promise.resolve(new Map(this.marks));
  }
  save(marks: Map<string, ReminderMark>) {
    this.marks = new Map(marks);
    return Promise.resolve();
  }
}

class FakeScheduler {
  readonly scheduled: ScheduledReminder[] = [];
  readonly cancelled: number[] = [];
  schedule(reminders: ScheduledReminder[]) {
    this.scheduled.push(...reminders);
    return Promise.resolve();
  }
  cancel(ids: number[]) {
    this.cancelled.push(...ids);
    return Promise.resolve();
  }
}

function fakeTimer() {
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
  return {
    timers,
    timer: (run: () => void, ms: number) => {
      const timer = { run, ms, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    live: () => timers.filter((each) => !each.cancelled),
  };
}

/** The sessions, the latest started being what `current` answers: running, paused, completed, stopped, or none. */
function sessionsOf(current: () => PomodoroSession | null | Error) {
  return () => ({
    latest: () => {
      const now = current();
      return now instanceof Error ? Promise.reject(now) : Promise.resolve(now);
    },
  });
}

describe('the notification of a session’s end', () => {
  it('given a session on its own, when it ends, then the notification says the focus is over and it is time for a break', () => {
    // Arrange
    const alone = session('s');

    // Act
    const notification = sessionEndNotification(alone);

    // Assert
    expect(notification).toEqual({ title: 'Focus session over', body: 'Time for a break.' });
  });

  it('given a session for a work item, when it ends, then the notification names the work item', () => {
    // Arrange
    const forTask = session('s', { workItem: { id: 't', title: 'Write the report' } });

    // Act
    const notification = sessionEndNotification(forTask);

    // Assert
    expect(notification).toEqual({ title: 'Focus session over', body: '“Write the report”: time for a break.' });
  });

  it.each(['short-break', 'long-break'] as const)(
    'given a %s, when it ends, then the notification says the break is over and it is time to focus (UC-47 AF-02)',
    (kind) => {
      // Arrange
      const pause = session('s', { kind });

      // Act
      const notification = sessionEndNotification(pause);

      // Assert
      expect(notification).toEqual({ title: 'Break over', body: 'Time for the next focus session.' });
    },
  );

  it('given a session, when its notification id is made, then it is a positive 32-bit number, the same each time', () => {
    // Arrange
    const id = 'f00d0000-0000-4000-8000-000000000000';

    // Act
    const first = sessionNotificationId(id);

    // Assert
    expect(first).toBe(sessionNotificationId(id));
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(2 ** 31);
  });
});

describe('SystemSessionAlarm (Android: an exact alarm with the system)', () => {
  it('given a session running, when planned, then its end is given to the system once, at its end time', async () => {
    // Arrange
    const scheduler = new FakeScheduler();
    const memory = new MemoryMarks();
    const running = session('s', { workItem: { id: 't', title: 'Write the report' } });
    const alarm = new SystemSessionAlarm({
      sessions: sessionsOf(() => running),
      scheduler,
      memory: () => Promise.resolve(memory),
      clock: new FakeClock(NOW),
    });

    // Act
    await alarm.plan();
    await alarm.plan();

    // Assert
    expect(scheduler.scheduled).toEqual([
      {
        id: sessionNotificationId('s'),
        title: 'Focus session over',
        body: '“Write the report”: time for a break.',
        at: running.endsAt,
      },
    ]);
    expect(scheduler.cancelled).toEqual([]);
  });

  it('given a session scheduled, when it is stopped, then its notification is cancelled', async () => {
    // Arrange
    const scheduler = new FakeScheduler();
    const memory = new MemoryMarks();
    let current: PomodoroSession | null = session('s');
    const alarm = new SystemSessionAlarm({
      sessions: sessionsOf(() => current),
      scheduler,
      memory: () => Promise.resolve(memory),
      clock: new FakeClock(NOW),
    });
    await alarm.plan();
    current = null;

    // Act
    await alarm.plan();

    // Assert
    expect(scheduler.cancelled).toEqual([sessionNotificationId('s')]);
    expect(memory.marks.size).toBe(0);
  });

  it('given a session scheduled, when a later start on another device takes its place, then its notification is cancelled and the later one scheduled', async () => {
    // Arrange
    const scheduler = new FakeScheduler();
    const memory = new MemoryMarks();
    let current = session('earlier');
    const alarm = new SystemSessionAlarm({
      sessions: sessionsOf(() => current),
      scheduler,
      memory: () => Promise.resolve(memory),
      clock: new FakeClock(NOW),
    });
    await alarm.plan();
    current = session('later', {
      startedAt: new Date(NOW.getTime() + MINUTE),
      endsAt: new Date(NOW.getTime() + 26 * MINUTE),
      startedHere: false,
    });

    // Act
    await alarm.plan();

    // Assert
    expect(scheduler.cancelled).toEqual([sessionNotificationId('earlier')]);
    expect(scheduler.scheduled.map(({ id }) => id)).toEqual([
      sessionNotificationId('earlier'),
      sessionNotificationId('later'),
    ]);
  });

  it.each([
    ['paused', session('s', { state: 'paused', pausedAt: NOW })],
    ['past its end', session('s', { endsAt: new Date(NOW.getTime() - MINUTE) })],
  ])('given a session %s, when planned, then nothing is scheduled', async (_, current) => {
    // Arrange
    const scheduler = new FakeScheduler();
    const alarm = new SystemSessionAlarm({
      sessions: sessionsOf(() => current),
      scheduler,
      memory: () => Promise.resolve(new MemoryMarks()),
      clock: new FakeClock(NOW),
    });

    // Act
    await alarm.plan();

    // Assert
    expect(scheduler.scheduled).toEqual([]);
  });

  it('given the sessions cannot be read (the vault locked), when planned, then nothing changes', async () => {
    // Arrange
    const scheduler = new FakeScheduler();
    const memory = new MemoryMarks();
    memory.marks.set('s', { at: NOW.getTime() + MINUTE, id: 7 });
    const alarm = new SystemSessionAlarm({
      sessions: sessionsOf(() => new Error('locked')),
      scheduler,
      memory: () => Promise.resolve(memory),
      clock: new FakeClock(NOW),
    });

    // Act
    await alarm.plan();

    // Assert
    expect(scheduler.cancelled).toEqual([]);
    expect(memory.marks.size).toBe(1);
  });

  it('given a session scheduled, when the device signs out, then its notification is cancelled and nothing remembered', async () => {
    // Arrange
    const scheduler = new FakeScheduler();
    const memory = new MemoryMarks();
    const alarm = new SystemSessionAlarm({
      sessions: sessionsOf(() => session('s')),
      scheduler,
      memory: () => Promise.resolve(memory),
      clock: new FakeClock(NOW),
    });
    await alarm.plan();

    // Act
    await alarm.forget();

    // Assert
    expect(scheduler.cancelled).toEqual([sessionNotificationId('s')]);
    expect(memory.marks.size).toBe(0);
  });
});

describe('InAppSessionAlarm (the desktop app and the web version: notified while running)', () => {
  it('given a session running, when started, then it waits for its end and notifies it once there', async () => {
    // Arrange
    const clock = new FakeClock(NOW);
    const notifier = new RecordingNotifier();
    const { timer, live } = fakeTimer();
    const memory = new MemoryMarks();
    const alarm = new InAppSessionAlarm({
      sessions: sessionsOf(() => session('s')),
      notifier,
      memory: () => Promise.resolve(memory),
      clock,
      timer,
    });
    await alarm.start();
    const [waiting] = live();

    // Act
    clock.advance(25 * MINUTE);
    waiting?.run();
    await alarm.idle();
    await alarm.changed();

    // Assert
    expect(waiting?.ms).toBe(25 * MINUTE);
    expect(notifier.notifications).toEqual([{ title: 'Focus session over', body: 'Time for a break.' }]);
  });

  it('given a session stopped while waiting, when its end comes, then nothing is notified', async () => {
    // Arrange
    const clock = new FakeClock(NOW);
    const notifier = new RecordingNotifier();
    const { timer, live } = fakeTimer();
    let current: PomodoroSession | null = session('s');
    const alarm = new InAppSessionAlarm({
      sessions: sessionsOf(() => current),
      notifier,
      memory: () => Promise.resolve(new MemoryMarks()),
      clock,
      timer,
    });
    await alarm.start();
    current = session('s', { state: 'stopped' });
    await alarm.changed();

    // Act
    clock.advance(25 * MINUTE);
    for (const waiting of live()) {
      waiting.run();
    }
    await alarm.idle();

    // Assert
    expect(live()).toHaveLength(0);
    expect(notifier.notifications).toEqual([]);
  });

  it('given a session that ended 10 minutes before the app started, when started, then its end is notified; 20 minutes, it is not', async () => {
    // Arrange
    const notifier = new RecordingNotifier();
    const recent = new InAppSessionAlarm({
      sessions: sessionsOf(() => session('recent', { endsAt: new Date(NOW.getTime() - 10 * MINUTE) })),
      notifier,
      memory: () => Promise.resolve(new MemoryMarks()),
      clock: new FakeClock(NOW),
      timer: fakeTimer().timer,
    });
    const old = new InAppSessionAlarm({
      sessions: sessionsOf(() => session('old', { endsAt: new Date(NOW.getTime() - 20 * MINUTE) })),
      notifier,
      memory: () => Promise.resolve(new MemoryMarks()),
      clock: new FakeClock(NOW),
      timer: fakeTimer().timer,
    });

    // Act
    await recent.start();
    await old.start();

    // Assert
    expect(notifier.notifications).toHaveLength(1);
  });

  it('given a session’s end notified, when the app starts again, then it is not notified twice', async () => {
    // Arrange
    const notifier = new RecordingNotifier();
    const memory = new MemoryMarks();
    const ended = session('s', { endsAt: new Date(NOW.getTime() - MINUTE) });
    const options = {
      sessions: sessionsOf(() => ended),
      notifier,
      memory: () => Promise.resolve(memory),
      clock: new FakeClock(NOW),
      timer: fakeTimer().timer,
    };
    await new InAppSessionAlarm(options).start();

    // Act
    await new InAppSessionAlarm(options).start();

    // Assert
    expect(notifier.notifications).toHaveLength(1);
  });

  it('given it is stopped, when the end comes, then nothing is notified, and signing out forgets what was', async () => {
    // Arrange
    const clock = new FakeClock(NOW);
    const notifier = new RecordingNotifier();
    const memory = new MemoryMarks();
    memory.marks.set('old', { at: NOW.getTime() });
    const { timer, live } = fakeTimer();
    const alarm = new InAppSessionAlarm({
      sessions: sessionsOf(() => session('s')),
      notifier,
      memory: () => Promise.resolve(memory),
      clock,
      timer,
    });
    await alarm.start();

    // Act
    alarm.stop();
    await alarm.changed();
    await alarm.forget();

    // Assert
    expect(live()).toHaveLength(0);
    expect(notifier.notifications).toEqual([]);
    expect(memory.marks.size).toBe(0);
  });

  it('given the sessions cannot be read, when started, then it reads them again later', async () => {
    // Arrange
    const { timer, live } = fakeTimer();
    const alarm = new InAppSessionAlarm({
      sessions: sessionsOf(() => new Error('locked')),
      notifier: new RecordingNotifier(),
      memory: () => Promise.resolve(new MemoryMarks()),
      clock: new FakeClock(NOW),
      timer,
    });

    // Act
    await alarm.start();

    // Assert
    expect(live().map(({ ms }) => ms)).toEqual([5 * MINUTE]);
  });
});

// UC-46 (FR-PO-04, FR-PO-07): pausing or stopping a session, here or on another device as sync brings it, cancels this
// device's notification of its end; resuming it plans the new end.

describe('SystemSessionAlarm as a session is paused, resumed or stopped (UC-46, Android)', () => {
  it('given a session scheduled, when it is paused, then its end is cancelled; resumed, the new end is given to the system', async () => {
    // Arrange
    const clock = new FakeClock(NOW);
    const scheduler = new FakeScheduler();
    const memory = new MemoryMarks();
    let current = session('s');
    const alarm = new SystemSessionAlarm({
      sessions: sessionsOf(() => current),
      scheduler,
      memory: () => Promise.resolve(memory),
      clock,
    });
    await alarm.plan();
    clock.advance(5 * MINUTE);
    current = session('s', { state: 'paused', pausedAt: clock.now() });

    // Act: paused (step 1).
    await alarm.plan();

    // Assert
    expect(scheduler.cancelled).toEqual([sessionNotificationId('s')]);
    expect(memory.marks.size).toBe(0);

    // Act: resumed ten minutes later, 20 minutes left (step 2).
    clock.advance(10 * MINUTE);
    const newEnd = new Date(clock.now().getTime() + 20 * MINUTE);
    current = session('s', { endsAt: newEnd });
    await alarm.plan();

    // Assert
    expect(scheduler.scheduled.map(({ id, at }) => ({ id, at }))).toEqual([
      { id: sessionNotificationId('s'), at: new Date(NOW.getTime() + 25 * MINUTE) },
      { id: sessionNotificationId('s'), at: newEnd },
    ]);
    expect(memory.marks.get('s')?.at).toBe(newEnd.getTime());
  });

  it('given a session scheduled, when it is stopped (its record stopped, none on), then its end is cancelled and nothing scheduled again', async () => {
    // Arrange
    const scheduler = new FakeScheduler();
    const memory = new MemoryMarks();
    let current: PomodoroSession | null = session('s');
    const alarm = new SystemSessionAlarm({
      sessions: sessionsOf(() => current),
      scheduler,
      memory: () => Promise.resolve(memory),
      clock: new FakeClock(NOW),
    });
    await alarm.plan();
    current = null;

    // Act
    await alarm.plan();
    await alarm.plan();

    // Assert
    expect(scheduler.cancelled).toEqual([sessionNotificationId('s')]);
    expect(scheduler.scheduled).toHaveLength(1);
  });
});

describe('InAppSessionAlarm as a session is paused, resumed or stopped (UC-46, the desktop app and the web version)', () => {
  it('given a session waited for, when it is paused, then nothing rings at its old end; resumed, it rings at the new end, once', async () => {
    // Arrange
    const clock = new FakeClock(NOW);
    const notifier = new RecordingNotifier();
    const { timer, live } = fakeTimer();
    let current = session('s');
    const alarm = new InAppSessionAlarm({
      sessions: sessionsOf(() => current),
      notifier,
      memory: () => Promise.resolve(new MemoryMarks()),
      clock,
      timer,
    });
    await alarm.start();
    clock.advance(5 * MINUTE);
    current = session('s', { state: 'paused', pausedAt: clock.now() });

    // Act: paused (step 1), past the old end.
    await alarm.changed();
    const whilePaused = live().length;
    clock.advance(25 * MINUTE);

    // Assert
    expect(whilePaused).toBe(0);
    expect(notifier.notifications).toEqual([]);

    // Act: resumed, 20 minutes left (step 2), and the new end comes.
    current = session('s', { endsAt: new Date(clock.now().getTime() + 20 * MINUTE) });
    await alarm.changed();
    const [waiting] = live();
    clock.advance(20 * MINUTE);
    waiting?.run();
    await alarm.idle();

    // Assert
    expect(waiting?.ms).toBe(20 * MINUTE);
    expect(notifier.notifications).toEqual([{ title: 'Focus session over', body: 'Time for a break.' }]);
  });
});

describe('SystemSessionAlarm as a session is completed (UC-47 step 1, Android)', () => {
  it('given a session scheduled, when another device whose clock is ahead marks it completed before its end here, then its end still rings here', async () => {
    // Arrange
    const scheduler = new FakeScheduler();
    const memory = new MemoryMarks();
    const clock = new FakeClock(NOW);
    let latest = session('s');
    const alarm = new SystemSessionAlarm({
      sessions: sessionsOf(() => latest),
      scheduler,
      memory: () => Promise.resolve(memory),
      clock,
    });
    await alarm.plan();
    clock.set(new Date(latest.endsAt.getTime() - 30_000));
    latest = { ...latest, state: 'completed' };

    // Act
    await alarm.plan();

    // Assert
    expect(scheduler.scheduled).toHaveLength(1);
    expect(scheduler.cancelled).toEqual([]);
  });

  it('given a session whose end rang, when it is marked completed, then nothing is cancelled or scheduled again', async () => {
    // Arrange
    const scheduler = new FakeScheduler();
    const memory = new MemoryMarks();
    const clock = new FakeClock(NOW);
    let latest = session('s');
    const alarm = new SystemSessionAlarm({
      sessions: sessionsOf(() => latest),
      scheduler,
      memory: () => Promise.resolve(memory),
      clock,
    });
    await alarm.plan();
    clock.set(latest.endsAt);
    latest = { ...latest, state: 'completed' };

    // Act
    await alarm.plan();

    // Assert
    expect(scheduler.scheduled).toHaveLength(1);
    expect(scheduler.cancelled).toEqual([]);
  });

  it('given a break started, when planned, then its end is given to the system, saying the break is over (AF-02)', async () => {
    // Arrange
    const scheduler = new FakeScheduler();
    const pause = session('b', { kind: 'short-break', endsAt: new Date(NOW.getTime() + 5 * MINUTE) });
    const alarm = new SystemSessionAlarm({
      sessions: sessionsOf(() => pause),
      scheduler,
      memory: () => Promise.resolve(new MemoryMarks()),
      clock: new FakeClock(NOW),
    });

    // Act
    await alarm.plan();

    // Assert
    expect(scheduler.scheduled).toEqual([
      {
        id: sessionNotificationId('b'),
        title: 'Break over',
        body: 'Time for the next focus session.',
        at: pause.endsAt,
      },
    ]);
  });
});

describe('InAppSessionAlarm as a session is completed (UC-47 step 1, the desktop app and the web version)', () => {
  it('given a session waited for, when it is marked completed as its end comes, then its end is notified once all the same', async () => {
    // Arrange
    const clock = new FakeClock(NOW);
    const notifier = new RecordingNotifier();
    const { timer, live } = fakeTimer();
    const memory = new MemoryMarks();
    let latest = session('s');
    const alarm = new InAppSessionAlarm({
      sessions: sessionsOf(() => latest),
      notifier,
      memory: () => Promise.resolve(memory),
      clock,
      timer,
    });
    await alarm.start();
    const [waiting] = live();

    // Act
    clock.advance(25 * MINUTE);
    latest = { ...latest, state: 'completed' };
    await alarm.changed();
    waiting?.run();
    await alarm.idle();

    // Assert
    expect(notifier.notifications).toEqual([{ title: 'Focus session over', body: 'Time for a break.' }]);
    expect(live()).toHaveLength(0);
  });

  it('given a session another device completed 10 minutes before the app started, when started, then its end is notified', async () => {
    // Arrange
    const notifier = new RecordingNotifier();
    const alarm = new InAppSessionAlarm({
      sessions: sessionsOf(() => session('s', { state: 'completed', endsAt: new Date(NOW.getTime() - 10 * MINUTE) })),
      notifier,
      memory: () => Promise.resolve(new MemoryMarks()),
      clock: new FakeClock(NOW),
      timer: fakeTimer().timer,
    });

    // Act
    await alarm.start();

    // Assert
    expect(notifier.notifications).toHaveLength(1);
  });

  it('given a break waited for, when its end comes, then the break’s end is notified (AF-02)', async () => {
    // Arrange
    const clock = new FakeClock(NOW);
    const notifier = new RecordingNotifier();
    const { timer, live } = fakeTimer();
    const alarm = new InAppSessionAlarm({
      sessions: sessionsOf(() => session('b', { kind: 'long-break', endsAt: new Date(NOW.getTime() + 15 * MINUTE) })),
      notifier,
      memory: () => Promise.resolve(new MemoryMarks()),
      clock,
      timer,
    });
    await alarm.start();
    const [waiting] = live();

    // Act
    clock.advance(15 * MINUTE);
    waiting?.run();
    await alarm.idle();

    // Assert
    expect(waiting?.ms).toBe(15 * MINUTE);
    expect(notifier.notifications).toEqual([{ title: 'Break over', body: 'Time for the next focus session.' }]);
  });
});
