import { VaultLockedError, type Calendar, type CalendarEntry, type Task } from '@mosaic/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createCalendarStore } from './calendar-store';
import { FakeProjectsSync } from './testing/projects';

// UC-40 in the app: the calendar's entries for the days shown, read when they are shown, again when a sync brings other
// devices' changes (live), and today marked as the device's calendar says, followed when the day changes while it is
// open, as the dashboard does (UC-38 AF-03).

const INBOX = {
  id: 'p1',
  kind: 'Normal' as const,
  name: 'Inbox',
  key: 'inbox',
  contentKeyId: 'k1',
  inbox: true,
  createdAt: 0,
  openWorkItems: 1,
};

function entryOn(date: string, title = 'Pay rent'): CalendarEntry {
  return {
    kind: 'work-item',
    id: `id-${title}`,
    title,
    date,
    time: null,
    done: false,
    task: { id: `id-${title}`, title, dueDate: date } as Task,
    project: INBOX,
  };
}

/** A calendar that answers one entry on the range's first day, counting what it was asked. */
function fakeCalendar(entries?: (from: string, to: string) => Promise<CalendarEntry[]>) {
  const read = vi.fn<(from: string, to: string) => Promise<CalendarEntry[]>>(
    entries ?? ((from) => Promise.resolve([entryOn(from)])),
  );
  const service: Pick<Calendar, 'entries'> = { entries: read };
  return { service, read };
}

describe('calendar store (UC-40)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-08T23:58:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('given the vault, when days are shown, then their entries are read and held with them, and today is the device’s', async () => {
    // Arrange
    const { service, read } = fakeCalendar();
    const store = createCalendarStore({ calendar: () => service, sync: null, timeZone: 'UTC' });

    // Act
    await store.getState().show('2026-12-07', '2026-12-13');

    // Assert
    expect(read).toHaveBeenCalledWith('2026-12-07', '2026-12-13');
    expect(store.getState()).toMatchObject({
      available: true,
      today: '2026-12-08',
      range: { from: '2026-12-07', to: '2026-12-13' },
      entries: [entryOn('2026-12-07')],
      loadProblem: null,
    });
  });

  it.each([
    [new VaultLockedError(), 'locked'],
    [new Error('disk'), 'unavailable'],
  ])('given a reading that fails with %s, when days are shown, then it says %s', async (error, kind) => {
    // Arrange
    const { service } = fakeCalendar(() => Promise.reject(error));
    const store = createCalendarStore({ calendar: () => service, sync: null, timeZone: 'UTC' });

    // Act
    await store.getState().show('2026-12-07', '2026-12-13');

    // Assert
    expect(store.getState()).toMatchObject({ entries: null, loadProblem: { kind } });
  });

  it('given no vault here, when days are shown, then there is nothing to read', async () => {
    // Arrange
    const store = createCalendarStore({ calendar: null, sync: null });

    // Act
    await store.getState().show('2026-12-07', '2026-12-13');

    // Assert
    expect(store.getState()).toMatchObject({ available: false, entries: null, loadProblem: null });
  });

  it('given other days shown meanwhile, when the first reading ends last, then the latest days’ entries show', async () => {
    // Arrange
    let finishFirst: (entries: CalendarEntry[]) => void = () => undefined;
    const answers = [
      new Promise<CalendarEntry[]>((resolve) => {
        finishFirst = resolve;
      }),
      Promise.resolve([entryOn('2026-12-14')]),
    ];
    const { service } = fakeCalendar(() => answers.shift() ?? Promise.reject(new Error('no more')));
    const store = createCalendarStore({ calendar: () => service, sync: null, timeZone: 'UTC' });

    // Act
    const first = store.getState().show('2026-12-07', '2026-12-13');
    await store.getState().show('2026-12-14', '2026-12-20');
    finishFirst([entryOn('2026-12-07')]);
    await first;

    // Assert
    expect(store.getState()).toMatchObject({
      range: { from: '2026-12-14', to: '2026-12-20' },
      entries: [entryOn('2026-12-14')],
    });
  });

  it('given a finished sync, when it brings other devices’ changes, then the days shown are read again, once per sync', async () => {
    // Arrange
    const { service, read } = fakeCalendar();
    const sync = new FakeProjectsSync();
    const store = createCalendarStore({ calendar: () => service, sync, timeZone: 'UTC' });
    await store.getState().show('2026-12-07', '2026-12-13');

    // Act
    sync.synced(new Date('2026-12-08T23:58:10.000Z'));
    sync.synced(new Date('2026-12-08T23:58:10.000Z'));
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledTimes(2);
    });

    // Assert
    expect(read).toHaveBeenLastCalledWith('2026-12-07', '2026-12-13');
  });

  it('given nothing shown yet, when a sync finishes, then nothing is read', () => {
    // Arrange
    const { service, read } = fakeCalendar();
    const sync = new FakeProjectsSync();
    createCalendarStore({ calendar: () => service, sync, timeZone: 'UTC' });

    // Act
    sync.synced(new Date('2026-12-08T23:58:10.000Z'));

    // Assert
    expect(read).not.toHaveBeenCalled();
  });

  it('given the calendar open, when the local midnight passes, then today is the new day', () => {
    // Arrange
    const { service } = fakeCalendar();
    const store = createCalendarStore({ calendar: () => service, sync: null, timeZone: 'UTC' });
    const stop = store.getState().watchDay();

    // Act
    vi.advanceTimersByTime(119_000);
    const before = store.getState().today;
    vi.advanceTimersByTime(1_000);

    // Assert
    expect([before, store.getState().today]).toEqual(['2026-12-08', '2026-12-09']);
    stop();
  });

  it('given the watch stopped, when midnight passes, then today stays as it was', () => {
    // Arrange
    const { service } = fakeCalendar();
    const store = createCalendarStore({ calendar: () => service, sync: null, timeZone: 'UTC' });
    store.getState().watchDay()();

    // Act
    vi.advanceTimersByTime(86_400_000);

    // Assert
    expect(store.getState().today).toBe('2026-12-08');
  });

  it('given a computer asleep over midnight, or a new time zone, when the day is checked, then today follows', () => {
    // Arrange
    const { service } = fakeCalendar();
    let timeZone = 'UTC';
    const store = createCalendarStore({ calendar: () => service, sync: null, timeZone: () => timeZone });

    // Act
    store.getState().checkDay();
    const same = store.getState().today;
    timeZone = 'Asia/Tokyo';
    store.getState().checkDay();

    // Assert
    expect([same, store.getState().today]).toEqual(['2026-12-08', '2026-12-09']);
  });

  it('given the days shown, when refreshed, then they are read again; given none shown, then nothing is read', async () => {
    // Arrange
    const { service, read } = fakeCalendar();
    const store = createCalendarStore({ calendar: () => service, sync: null, timeZone: 'UTC' });

    // Act
    await store.getState().refresh();
    const before = read.mock.calls.length;
    await store.getState().show('2026-12-07', '2026-12-13');
    await store.getState().refresh();

    // Assert
    expect(before).toBe(0);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('given the device signed out, when forgotten, then nothing of the calendar stays, and a reading that ends after shows nothing', async () => {
    // Arrange
    let finish: (entries: CalendarEntry[]) => void = () => undefined;
    const { service } = fakeCalendar(
      () =>
        new Promise<CalendarEntry[]>((resolve) => {
          finish = resolve;
        }),
    );
    const store = createCalendarStore({ calendar: () => service, sync: null, timeZone: 'UTC' });
    const reading = store.getState().show('2026-12-07', '2026-12-13');

    // Act
    store.getState().forget();
    finish([entryOn('2026-12-07')]);
    await reading;

    // Assert
    expect(store.getState()).toMatchObject({ range: null, entries: null, loadProblem: null });
  });
});
