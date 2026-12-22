import { afterEach, describe, expect, it } from 'vitest';

import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { RecordingNotifier } from '../testing/recording-notifier';
import {
  IN_APP_HORIZON_MS,
  InAppReminders,
  MISSED_REMINDERS_MS,
  RecordStoreReminderMemory,
  reminderNotification,
  SYSTEM_REMINDERS_DAYS,
  SYSTEM_REMINDERS_MAX,
  SystemReminders,
  type ReminderMark,
  type ReminderMemory,
  type ScheduledReminder,
} from './event-reminders';
import type { EventReminder } from './events';

// Reminders (UC-41 steps 2 and 3, FR-CA-04; the owner's decision of 2026-12-09): every device decides its own from the
// synced events, and notifies each at most once, keeping what it notified on the device. Android schedules them with
// the system, so they fire while the app is closed, and cancels those no longer wanted; the desktop app and the web
// version notify while they run, and at start the ones missed in the last 15 minutes. The CLI does not notify.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

const NOW = Date.parse('2026-12-14T08:50:00.000Z');
const MINUTE = 60_000;

function reminder(key: string, at: number, title = 'Standup'): EventReminder {
  return {
    key,
    at,
    eventId: key.split('|')[0] ?? key,
    occurrence: null,
    title,
    when: { allDay: false, start: Date.parse('2026-12-14T09:00:00.000Z'), end: Date.parse('2026-12-14T09:15:00.000Z') },
  };
}

/** Events whose reminders are `all`: each window answers those in it. */
function eventsOf(all: () => EventReminder[]) {
  const asked: [number, number][] = [];
  return {
    asked,
    events: () => ({
      remindersBetween: (from: number, to: number) => {
        asked.push([from, to]);
        return Promise.resolve(all().filter((each) => from <= each.at && each.at < to));
      },
    }),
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

/** A timer the test runs: the last one set, and how long it was for. */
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
    last: () => timers.at(-1),
  };
}

describe('reminderNotification (UC-41 step 3)', () => {
  it('given a timed and an all-day reminder, when they are told, then each says the title and its day and time on the device, nothing else', () => {
    // Arrange
    const timed = reminder('e1|k|1', NOW);
    const allDay = { ...reminder('e2|k|1', NOW, 'Holiday'), when: { allDay: true as const, date: '2026-12-15' } };

    // Act and Assert
    expect(reminderNotification(timed, 'Europe/Lisbon')).toEqual({
      title: 'Standup',
      body: 'Monday 14 December, 09:00',
    });
    expect(reminderNotification(timed, 'America/New_York')).toEqual({
      title: 'Standup',
      body: 'Monday 14 December, 04:00',
    });
    expect(reminderNotification(allDay, 'Europe/Lisbon')).toEqual({
      title: 'Holiday',
      body: 'Tuesday 15 December, all day',
    });
  });
});

describe('InAppReminders: the desktop app and the web version (UC-41 step 3)', () => {
  it('given reminders missed in the last 15 minutes and one before them, when the app starts, then only the recent ones are notified, once, and the next is waited for', async () => {
    // Arrange
    const clock = new FakeClock(new Date(NOW));
    const notifier = new RecordingNotifier();
    const memory = new MemoryMarks();
    const { timer, last } = fakeTimer();
    const { events } = eventsOf(() => [
      reminder('old|k|1', NOW - MISSED_REMINDERS_MS - MINUTE, 'Too old'),
      reminder('recent|k|1', NOW - 5 * MINUTE, 'Recent'),
      reminder('next|k|1', NOW + 10 * MINUTE, 'Next'),
    ]);
    const reminders = new InAppReminders({
      events,
      notifier,
      memory: () => Promise.resolve(memory),
      clock,
      timeZone: 'UTC',
      timer,
    });

    // Act
    await reminders.start();

    // Assert
    expect(MISSED_REMINDERS_MS).toBe(15 * MINUTE);
    expect(notifier.notifications.map(({ title }) => title)).toEqual(['Recent']);
    expect([...memory.marks.keys()]).toEqual(['recent|k|1']);
    expect(last()?.ms).toBe(10 * MINUTE);
  });

  it('given a reminder due, when its time comes, then it is notified; restarted, the app does not notify it again', async () => {
    // Arrange
    const clock = new FakeClock(new Date(NOW));
    const notifier = new RecordingNotifier();
    const memory = new MemoryMarks();
    const { timer, last } = fakeTimer();
    const { events } = eventsOf(() => [reminder('next|k|1', NOW + 10 * MINUTE, 'Standup')]);
    const options = { events, notifier, memory: () => Promise.resolve(memory), clock, timeZone: 'UTC', timer };
    const first = new InAppReminders(options);
    await first.start();

    // Act
    clock.advance(10 * MINUTE);
    last()?.run();
    await first.idle();
    first.stop();
    const again = new InAppReminders(options);
    await again.start();

    // Assert
    expect(notifier.notifications).toEqual([{ title: 'Standup', body: 'Monday 14 December, 09:00' }]);
    expect(last()?.ms).toBe(IN_APP_HORIZON_MS);
  });

  it('given a change to the events, when the reminders hear of it, then the timer is set again for the next reminder and the old one cancelled', async () => {
    // Arrange
    const clock = new FakeClock(new Date(NOW));
    let all = [reminder('a|k|1', NOW + 30 * MINUTE)];
    const { events } = eventsOf(() => all);
    const { timer, timers } = fakeTimer();
    const reminders = new InAppReminders({
      events,
      notifier: new RecordingNotifier(),
      memory: () => Promise.resolve(new MemoryMarks()),
      clock,
      timeZone: 'UTC',
      timer,
    });
    await reminders.start();

    // Act
    all = [...all, reminder('b|k|1', NOW + 5 * MINUTE)];
    await reminders.changed();

    // Assert
    expect(timers.map(({ ms, cancelled }) => [ms, cancelled])).toEqual([
      [30 * MINUTE, true],
      [5 * MINUTE, false],
    ]);
  });

  it('given a notifier that fails or events that cannot be read, when the reminders check, then nothing is thrown and they try again later', async () => {
    // Arrange
    const clock = new FakeClock(new Date(NOW));
    const { timer, last } = fakeTimer();
    const reminders = new InAppReminders({
      events: () => ({ remindersBetween: () => Promise.reject(new Error('locked')) }),
      notifier: new RecordingNotifier(),
      memory: () => Promise.resolve(new MemoryMarks()),
      clock,
      timeZone: 'UTC',
      timer,
    });

    // Act
    await reminders.start();

    // Assert
    expect(last()?.ms).toBeGreaterThan(0);
  });

  it('given a notified reminder older than two days, when the reminders check, then it is forgotten', async () => {
    // Arrange
    const clock = new FakeClock(new Date(NOW));
    const memory = new MemoryMarks();
    memory.marks.set('old|k|1', { at: NOW - 3 * 86_400_000 });
    memory.marks.set('kept|k|1', { at: NOW - 86_400_000 });
    const { timer } = fakeTimer();
    const reminders = new InAppReminders({
      events: eventsOf(() => []).events,
      notifier: new RecordingNotifier(),
      memory: () => Promise.resolve(memory),
      clock,
      timeZone: 'UTC',
      timer,
    });

    // Act
    await reminders.start();

    // Assert
    expect([...memory.marks.keys()]).toEqual(['kept|k|1']);
  });
});

/** A scheduler that keeps what is pending, as Android's alarms do. */
class FakeScheduler {
  pending = new Map<number, ScheduledReminder>();
  scheduled: number[][] = [];
  cancelled: number[][] = [];
  schedule(reminders: ScheduledReminder[]) {
    this.scheduled.push(reminders.map(({ id }) => id));
    for (const each of reminders) {
      this.pending.set(each.id, each);
    }
    return Promise.resolve();
  }
  cancel(ids: number[]) {
    this.cancelled.push(ids);
    for (const id of ids) {
      this.pending.delete(id);
    }
    return Promise.resolve();
  }
}

describe('SystemReminders: Android (UC-41 step 2, AF-02)', () => {
  it('given upcoming reminders, when they are planned, then each is scheduled with the system once, at its time, saying its title and time; planned again, nothing is scheduled twice', async () => {
    // Arrange
    const clock = new FakeClock(new Date(NOW));
    const memory = new MemoryMarks();
    const scheduler = new FakeScheduler();
    const { events, asked } = eventsOf(() => [
      reminder('a|k|1', NOW + 10 * MINUTE),
      reminder('b|k|1', NOW + 60 * MINUTE, 'Lunch'),
    ]);
    const reminders = new SystemReminders({
      events,
      scheduler,
      memory: () => Promise.resolve(memory),
      clock,
      timeZone: 'Europe/Lisbon',
    });

    // Act
    await reminders.plan();
    await reminders.plan();

    // Assert
    expect(asked[0]).toEqual([NOW, NOW + SYSTEM_REMINDERS_DAYS * 86_400_000]);
    expect(scheduler.scheduled).toHaveLength(1);
    expect([...scheduler.pending.values()].map(({ title, body, at }) => [title, body, at.toISOString()])).toEqual([
      ['Standup', 'Monday 14 December, 09:00', new Date(NOW + 10 * MINUTE).toISOString()],
      ['Lunch', 'Monday 14 December, 09:00', new Date(NOW + 60 * MINUTE).toISOString()],
    ]);
    const ids = [...scheduler.pending.keys()];
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => Number.isSafeInteger(id) && id > 0 && id <= 0x7fffffff)).toBe(true);
  });

  it('given an event deleted, an occurrence removed or a reminder changed, when the reminders are planned again, then the ones no longer wanted are cancelled and the changed one is scheduled again', async () => {
    // Arrange
    const clock = new FakeClock(new Date(NOW));
    const memory = new MemoryMarks();
    const scheduler = new FakeScheduler();
    let all = [
      reminder('deleted|k|1', NOW + 10 * MINUTE, 'Deleted'),
      reminder('renamed|k|1', NOW + 20 * MINUTE, 'Old title'),
      reminder('kept|k|1', NOW + 30 * MINUTE, 'Kept'),
    ];
    const { events } = eventsOf(() => all);
    const reminders = new SystemReminders({
      events,
      scheduler,
      memory: () => Promise.resolve(memory),
      clock,
      timeZone: 'UTC',
    });
    await reminders.plan();
    const before = new Map([...scheduler.pending].map(([id, each]) => [each.title, id]));

    // Act
    all = [reminder('renamed|k|1', NOW + 20 * MINUTE, 'New title'), reminder('kept|k|1', NOW + 30 * MINUTE, 'Kept')];
    await reminders.plan();

    // Assert
    expect([...scheduler.pending.values()].map(({ title }) => title).sort()).toEqual(['Kept', 'New title']);
    expect(scheduler.cancelled.flat().sort()).toEqual([before.get('Deleted'), before.get('Old title')].sort());
    expect(scheduler.pending.get(before.get('Kept') ?? 0)?.title).toBe('Kept');
  });

  it('given a reminder that fired, when the reminders are planned again, then it is neither scheduled again nor cancelled', async () => {
    // Arrange
    const clock = new FakeClock(new Date(NOW));
    const memory = new MemoryMarks();
    const scheduler = new FakeScheduler();
    const { events } = eventsOf(() => [reminder('a|k|1', NOW + 10 * MINUTE)]);
    const reminders = new SystemReminders({
      events,
      scheduler,
      memory: () => Promise.resolve(memory),
      clock,
      timeZone: 'UTC',
    });
    await reminders.plan();

    // Act
    clock.advance(11 * MINUTE);
    await reminders.plan();

    // Assert
    expect(scheduler.scheduled).toHaveLength(1);
    expect(scheduler.cancelled).toEqual([]);
  });

  it('given more upcoming reminders than the system is given, when they are planned, then the nearest are scheduled', async () => {
    // Arrange
    const clock = new FakeClock(new Date(NOW));
    const scheduler = new FakeScheduler();
    const { events } = eventsOf(() =>
      Array.from({ length: SYSTEM_REMINDERS_MAX + 5 }, (_, index) =>
        reminder(`e${String(index)}|k|1`, NOW + (index + 1) * MINUTE),
      ),
    );
    const reminders = new SystemReminders({
      events,
      scheduler,
      memory: () => Promise.resolve(new MemoryMarks()),
      clock,
      timeZone: 'UTC',
    });

    // Act
    await reminders.plan();

    // Assert
    expect(scheduler.pending.size).toBe(SYSTEM_REMINDERS_MAX);
    expect(Math.max(...[...scheduler.pending.values()].map(({ at }) => at.getTime()))).toBe(
      NOW + SYSTEM_REMINDERS_MAX * MINUTE,
    );
  });
});

describe('Forgetting the reminders at sign-out (UC-06, NFR-10)', () => {
  it('given reminders scheduled with the system, when the device signs out, then those still to come are cancelled and nothing is remembered', async () => {
    // Arrange
    const clock = new FakeClock(new Date(NOW));
    const memory = new MemoryMarks();
    const scheduler = new FakeScheduler();
    const { events } = eventsOf(() => [reminder('a|k|1', NOW + 10 * MINUTE), reminder('b|k|1', NOW + 20 * MINUTE)]);
    const reminders = new SystemReminders({ events, scheduler, memory: () => Promise.resolve(memory), clock });
    await reminders.plan();

    // Act
    await reminders.forget();

    // Assert
    expect(scheduler.pending.size).toBe(0);
    expect(memory.marks.size).toBe(0);
  });

  it('given reminders notified in the app, when the device signs out, then it stops and nothing is remembered', async () => {
    // Arrange
    const clock = new FakeClock(new Date(NOW));
    const memory = new MemoryMarks();
    const notifier = new RecordingNotifier();
    const { timer, timers } = fakeTimer();
    const { events } = eventsOf(() => [reminder('a|k|1', NOW - MINUTE), reminder('b|k|1', NOW + 10 * MINUTE)]);
    const reminders = new InAppReminders({ events, notifier, memory: () => Promise.resolve(memory), clock, timer });
    await reminders.start();

    // Act
    await reminders.forget();

    // Assert
    expect(memory.marks.size).toBe(0);
    expect(timers.every((each) => each.cancelled)).toBe(true);
  });
});

describe('RecordStoreReminderMemory', () => {
  it('given marks saved in the device’s settings, when they are loaded again, then they come back; an unreadable value reads as none', async () => {
    // Arrange
    const { store, close } = await createMemoryRecordStore();
    closers.push(close);
    const memory = new RecordStoreReminderMemory(store, 'event-reminders.test');
    const empty = await memory.load();

    // Act
    await memory.save(new Map([['a|k|1', { at: 5, id: 7, text: 'x' }]]));
    const loaded = await new RecordStoreReminderMemory(store, 'event-reminders.test').load();

    // Assert
    expect(empty.size).toBe(0);
    expect([...loaded]).toEqual([['a|k|1', { at: 5, id: 7, text: 'x' }]]);
  });
});
