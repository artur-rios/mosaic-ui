import { VaultLockedError, type Task, type Today, type TodayView } from '@mosaic/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeProjectsSync } from './testing/projects';
import { createTodayStore } from './today-store';

// UC-38 in the app: the dashboard's lists, read for the device's today, again when a sync brings other devices' changes
// (live), and again when the day changes while it is open (AF-03).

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

/** A dashboard read on `date`, with one task due then. */
function viewOn(date: string): TodayView {
  return {
    date,
    due: [{ task: { id: 't1', title: 'Pay rent', dueDate: date } as Task, project: INBOX, overdue: false }],
    recentNotes: [],
    pinnedNotes: [],
  };
}

/** A Today service that reads the day the system clock says, in UTC, counting its readings. */
function fakeToday(read?: () => Promise<TodayView>) {
  const reads = vi.fn<() => Promise<TodayView>>(
    read ?? (() => Promise.resolve(viewOn(new Date().toISOString().slice(0, 10)))),
  );
  const service: Pick<Today, 'read'> = { read: reads };
  return { service, reads };
}

describe('today store (UC-38)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-08T23:58:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('given the vault, when the dashboard loads, then it holds today’s lists', async () => {
    // Arrange
    const { service } = fakeToday();
    const store = createTodayStore({ today: () => service, sync: null, timeZone: 'UTC' });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState()).toMatchObject({ available: true, view: viewOn('2026-12-08'), loadProblem: null });
  });

  it.each([
    [new VaultLockedError(), 'locked'],
    [new Error('disk'), 'unavailable'],
  ])('given a reading that fails with %s, when the dashboard loads, then it says %s', async (error, kind) => {
    // Arrange
    const { service } = fakeToday(() => Promise.reject(error));
    const store = createTodayStore({ today: () => service, sync: null, timeZone: 'UTC' });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState()).toMatchObject({ view: null, loadProblem: { kind } });
  });

  it('given no vault here, when the dashboard loads, then there is nothing to read', async () => {
    // Arrange
    const store = createTodayStore({ today: null, sync: null });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState()).toMatchObject({ available: false, view: null, loadProblem: null });
  });

  it('given a finished sync, when it brings other devices’ changes, then the lists are read again, once per sync', async () => {
    // Arrange
    const { service, reads } = fakeToday();
    const sync = new FakeProjectsSync();
    const store = createTodayStore({ today: () => service, sync, timeZone: 'UTC' });
    await store.getState().load();

    // Act
    sync.synced(new Date('2026-12-08T23:58:10.000Z'));
    sync.synced(new Date('2026-12-08T23:58:10.000Z'));
    await vi.waitFor(() => {
      expect(reads).toHaveBeenCalledTimes(2);
    });

    // Assert
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it('given two readings at once, when the first ends last, then the latest one shows', async () => {
    // Arrange
    let finishFirst: (view: TodayView) => void = () => undefined;
    const reads = [
      new Promise<TodayView>((resolve) => {
        finishFirst = resolve;
      }),
      Promise.resolve(viewOn('2026-12-09')),
    ];
    const { service } = fakeToday(() => reads.shift() ?? Promise.reject(new Error('no more')));
    const store = createTodayStore({ today: () => service, sync: null, timeZone: 'UTC' });

    // Act
    const first = store.getState().load();
    await store.getState().load();
    finishFirst(viewOn('2026-12-08'));
    await first;

    // Assert
    expect(store.getState().view?.date).toBe('2026-12-09');
  });

  it('given the dashboard open, when the local midnight passes, then the lists are read again for the new day', async () => {
    // Arrange
    const { service, reads } = fakeToday();
    const store = createTodayStore({ today: () => service, sync: null, timeZone: 'UTC' });
    await store.getState().load();
    const stop = store.getState().watchDay();

    // Act
    await vi.advanceTimersByTimeAsync(119_000);
    const before = reads.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1_000);

    // Assert
    expect(before).toBe(1);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(store.getState().view?.date).toBe('2026-12-09');
    stop();
  });

  it('given the dashboard open over several days, when each midnight passes, then each new day is read', async () => {
    // Arrange
    const { service, reads } = fakeToday();
    const store = createTodayStore({ today: () => service, sync: null, timeZone: 'UTC' });
    await store.getState().load();
    const stop = store.getState().watchDay();

    // Act
    await vi.advanceTimersByTimeAsync(2 * 86_400_000);

    // Assert
    expect(reads).toHaveBeenCalledTimes(3);
    expect(store.getState().view?.date).toBe('2026-12-10');
    stop();
  });

  it('given the watch stopped, when midnight passes, then nothing is read', async () => {
    // Arrange
    const { service, reads } = fakeToday();
    const store = createTodayStore({ today: () => service, sync: null, timeZone: 'UTC' });
    await store.getState().load();
    store.getState().watchDay()();

    // Act
    await vi.advanceTimersByTimeAsync(86_400_000);

    // Assert
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('given the day unchanged, when the day is checked, then nothing is read; given it changed meanwhile, then it is read', async () => {
    // Arrange
    const { service, reads } = fakeToday();
    const store = createTodayStore({ today: () => service, sync: null, timeZone: 'UTC' });
    await store.getState().load();

    // Act
    store.getState().checkDay();
    const same = reads.mock.calls.length;
    // A computer asleep over midnight: no timer fired, the clock moved on.
    vi.setSystemTime(new Date('2026-12-09T07:00:00.000Z'));
    store.getState().checkDay();
    await vi.waitFor(() => {
      expect(store.getState().view?.date).toBe('2026-12-09');
    });

    // Assert
    expect(same).toBe(1);
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it('given the device’s time zone moved to where it is the next day, when the day is checked, then the lists are read again', async () => {
    // Arrange
    const { service, reads } = fakeToday();
    let timeZone = 'UTC';
    const store = createTodayStore({ today: () => service, sync: null, timeZone: () => timeZone });
    await store.getState().load();

    // Act
    timeZone = 'Asia/Tokyo';
    store.getState().checkDay();
    await vi.waitFor(() => {
      expect(reads).toHaveBeenCalledTimes(2);
    });

    // Assert
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it('given the device signed out, when forgotten, then nothing of the lists stays', async () => {
    // Arrange
    const { service } = fakeToday();
    const store = createTodayStore({ today: () => service, sync: null, timeZone: 'UTC' });
    await store.getState().load();

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState()).toMatchObject({ view: null, loadProblem: null });
  });
});
