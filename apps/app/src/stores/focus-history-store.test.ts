import { VaultLockedError, type FocusHistory, type FocusPeriod } from '@mosaic/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFocusHistoryStore, type FocusHistoryService } from './focus-history-store';
import { FakeProjectsSync } from './testing/projects';

// UC-48 in the app: the focus history of the period shown, read when it is shown, a session whose end has passed
// completed first (UC-47), and read again when a sync brings other devices' sessions; only the latest reading shows.
// Today follows the device's calendar, so "today", "this week" and "this month" stay current.

const WEEK: FocusPeriod = { kind: 'week', from: '2026-12-07', to: '2026-12-13' };

function historyOf(period: FocusPeriod, sessions = 1): FocusHistory {
  return {
    period,
    total: { focusMs: sessions * 25 * 60_000, sessions },
    days: [],
    projects: [],
    workItems: [],
  };
}

function fakeSessions(read?: (period: FocusPeriod) => Promise<FocusHistory>) {
  const history = vi.fn<(period: FocusPeriod) => Promise<FocusHistory>>(
    read ?? ((period) => Promise.resolve(historyOf(period))),
  );
  const complete = vi.fn(() => Promise.resolve([]));
  const service: FocusHistoryService = { history, complete };
  return { service, history, complete };
}

describe('focus history store (UC-48)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('given a period, when shown, then the sessions ended are completed first and its history read', async () => {
    // Arrange
    const { service, history, complete } = fakeSessions();
    const store = createFocusHistoryStore({ pomodoro: () => service, sync: null, timeZone: 'UTC' });

    // Act
    await store.getState().show(WEEK);

    // Assert
    expect(complete).toHaveBeenCalledBefore(history);
    expect(history).toHaveBeenCalledWith(WEEK);
    expect(store.getState()).toMatchObject({ available: true, today: '2026-12-12', history: historyOf(WEEK) });
  });

  it('given two periods shown one after the other, when the first answers last, then the second’s history shows', async () => {
    // Arrange
    let answerFirst: (value: FocusHistory) => void = () => undefined;
    const { service } = fakeSessions((period) =>
      period === WEEK ? new Promise((resolve) => (answerFirst = resolve)) : Promise.resolve(historyOf(period, 3)),
    );
    const store = createFocusHistoryStore({ pomodoro: () => service, sync: null });
    const day: FocusPeriod = { kind: 'day', from: '2026-12-12', to: '2026-12-12' };

    // Act
    const first = store.getState().show(WEEK);
    await store.getState().show(day);
    answerFirst(historyOf(WEEK));
    await first;

    // Assert
    expect(store.getState().history?.period).toEqual(day);
  });

  it('given a period shown, when a sync finishes, then its history is read again, once per sync', async () => {
    // Arrange
    const sync = new FakeProjectsSync();
    const { service, history } = fakeSessions();
    const store = createFocusHistoryStore({ pomodoro: () => service, sync });
    await store.getState().show(WEEK);

    // Act
    const at = new Date();
    sync.synced(at);
    sync.synced(at);
    await vi.waitFor(() => {
      expect(history).toHaveBeenCalledTimes(2);
    });

    // Assert
    expect(history).toHaveBeenLastCalledWith(WEEK);
  });

  it('given nothing shown, when a sync finishes, then nothing is read', async () => {
    // Arrange
    const sync = new FakeProjectsSync();
    const { service, history } = fakeSessions();
    const store = createFocusHistoryStore({ pomodoro: () => service, sync });

    // Act
    sync.synced(new Date());
    await store.getState().refresh();

    // Assert
    expect(history).not.toHaveBeenCalled();
  });

  it.each([
    [new VaultLockedError(), 'locked'],
    [new Error('down'), 'unavailable'],
  ])(
    'given the history cannot be read (%s), when shown, then the problem shows and no history',
    async (error, problem) => {
      // Arrange
      const { service } = fakeSessions(() => Promise.reject(error));
      const store = createFocusHistoryStore({ pomodoro: () => service, sync: null });

      // Act
      await store.getState().show(WEEK);

      // Assert
      expect(store.getState()).toMatchObject({ history: null, loadProblem: problem });
    },
  );

  it('given the day changed on the device, when checked, then today follows it', () => {
    // Arrange
    const store = createFocusHistoryStore({ pomodoro: null, sync: null, timeZone: () => 'UTC' });
    vi.setSystemTime(new Date('2026-12-13T00:01:00.000Z'));

    // Act
    store.getState().checkDay();

    // Assert
    expect(store.getState().today).toBe('2026-12-13');
  });

  it('given no vault, when a period is shown, then there is nothing to read', async () => {
    // Arrange
    const store = createFocusHistoryStore({ pomodoro: null, sync: null });

    // Act
    await store.getState().show(WEEK);

    // Assert
    expect(store.getState()).toMatchObject({ available: false, history: null });
  });

  it('given a history shown, when the device signs out, then nothing of it stays', async () => {
    // Arrange
    const { service } = fakeSessions();
    const store = createFocusHistoryStore({ pomodoro: () => service, sync: null });
    await store.getState().show(WEEK);

    // Act
    store.getState().forget();
    await store.getState().refresh();

    // Assert
    expect(store.getState()).toMatchObject({ period: null, history: null, loadProblem: null });
  });
});
