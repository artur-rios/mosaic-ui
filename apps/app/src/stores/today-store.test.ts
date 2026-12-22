import { TaskAlreadyDueError, VaultLockedError, type Task, type Today, type TodayView } from '@mosaic/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeProjectsSync } from './testing/projects';
import { createTodayStore } from './today-store';

// UC-38 in the app: the dashboard's lists, read for the device's today, again when a sync brings other devices' changes
// (live), and again when the day changes while it is open (AF-03). UC-39: a task added to today or removed from it on the
// dashboard, the lists read again after.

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
    planned: [],
    suggestions: [],
    recentNotes: [],
    pinnedNotes: [],
    milestones: [],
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

describe('today store, planning (UC-39)', () => {
  /** Work items that plan and unplan, counting what was asked; `refusal` refuses each. */
  function fakeWorkItems(refusal?: Error) {
    const asked: string[] = [];
    const answer = (what: string) => (id: string) => {
      asked.push(`${what} ${id}`);
      return refusal === undefined ? Promise.resolve({ id } as Task) : Promise.reject(refusal);
    };
    return { asked, workItems: { planForToday: answer('plan'), removeFromToday: answer('remove') } };
  }

  it.each([
    [true, 'plan t2'],
    [false, 'remove t2'],
  ])(
    'given the dashboard, when a task is set planned %s, then it is asked, the lists read again and the change told',
    async (planned, expected) => {
      // Arrange
      const { service, reads } = fakeToday();
      const { asked, workItems } = fakeWorkItems();
      const onPlanned = vi.fn();
      const store = createTodayStore({ today: () => service, workItems: () => workItems, onPlanned, sync: null });
      await store.getState().load();

      // Act
      const done = await store.getState().setPlanned('t2', planned);

      // Assert
      expect(done).toBe(true);
      expect(asked).toEqual([expected]);
      expect(reads).toHaveBeenCalledTimes(2);
      expect(onPlanned).toHaveBeenCalledTimes(1);
      expect(store.getState()).toMatchObject({ planning: null, planProblem: null });
    },
  );

  it('given a refusal, when a task is added to today, then the refusal is said and the lists read again', async () => {
    // Arrange
    const { service, reads } = fakeToday();
    const { workItems } = fakeWorkItems(new TaskAlreadyDueError());
    const store = createTodayStore({ today: () => service, workItems: () => workItems, sync: null });
    await store.getState().load();

    // Act
    const done = await store.getState().setPlanned('t2', true);

    // Assert
    expect(done).toBe(false);
    expect(store.getState().planProblem).toBe('The task is due today or overdue: it is on today already.');
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it.each([
    [new VaultLockedError(), "The vault's keys are not on this device: unlock the vault to plan a task."],
    [new Error('disk'), 'The task cannot be planned right now. Try again.'],
  ])('given a failure, when a task is added to today, then it says so', async (error, message) => {
    // Arrange
    const { service } = fakeToday();
    const { workItems } = fakeWorkItems(error);
    const store = createTodayStore({ today: () => service, workItems: () => workItems, sync: null });

    // Act
    await store.getState().setPlanned('t2', true);

    // Assert
    expect(store.getState().planProblem).toBe(message);
  });

  it('given a change being made, when another is asked, then it waits for none and is not made', async () => {
    // Arrange
    const { service } = fakeToday();
    const asked: string[] = [];
    let finish: () => void = () => undefined;
    const workItems = {
      planForToday: (id: string) => {
        asked.push(id);
        return new Promise<Task>((resolve) => {
          finish = () => {
            resolve({ id } as Task);
          };
        });
      },
      removeFromToday: () => Promise.reject(new Error('not asked')),
    };
    const store = createTodayStore({ today: () => service, workItems: () => workItems, sync: null });

    // Act
    const first = store.getState().setPlanned('t1', true);
    const second = await store.getState().setPlanned('t2', true);
    const during = store.getState().planning;
    finish();
    await first;

    // Assert
    expect(second).toBe(false);
    expect(during).toBe('t1');
    expect(asked).toEqual(['t1']);
  });

  it('given no work items here, when a task is added to today, then nothing is done', async () => {
    // Arrange
    const { service } = fakeToday();
    const store = createTodayStore({ today: () => service, sync: null });

    // Act
    const done = await store.getState().setPlanned('t2', true);

    // Assert
    expect(done).toBe(false);
  });

  it('given the dashboard read, when refreshed, then it is read again; given it never was, then it is not', async () => {
    // Arrange
    const { service, reads } = fakeToday();
    const store = createTodayStore({ today: () => service, sync: null });

    // Act
    await store.getState().refresh();
    const unread = reads.mock.calls.length;
    await store.getState().load();
    await store.getState().refresh();

    // Assert
    expect(unread).toBe(0);
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it('given a refusal said, when forgotten, then it is no longer said', async () => {
    // Arrange
    const { service } = fakeToday();
    const { workItems } = fakeWorkItems(new TaskAlreadyDueError());
    const store = createTodayStore({ today: () => service, workItems: () => workItems, sync: null });
    await store.getState().setPlanned('t2', true);

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState().planProblem).toBeNull();
  });
});
