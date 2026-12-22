import { describe, expect, it } from 'vitest';

import { REFRESH_INTERVAL_MS, SubscriptionRefresher } from './subscription-refresher';
import type { SubscriptionRefresh } from './subscriptions';

// UC-43 step 5 (FR-CA-09; the owner's decision of 2026-12-10): every device refreshes its subscribed calendars when the
// app starts, every 30 minutes while it is open, and when the User asks; a subscription another device added is fetched
// once sync brings it. No refresh runs in the background on Android: only while the app is open.

function fakeTimers() {
  const pending: { run: () => void; ms: number; cancelled: boolean }[] = [];
  return {
    pending,
    every: (run: () => void, ms: number) => {
      const timer = { run, ms, cancelled: false };
      pending.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    tick() {
      for (const timer of pending.filter((each) => !each.cancelled)) {
        timer.run();
      }
    },
  };
}

function recording() {
  const calls: string[] = [];
  const subscriptions = {
    refresh: () => {
      calls.push('refresh');
      return Promise.resolve([] as SubscriptionRefresh[]);
    },
    refreshNew: () => {
      calls.push('refresh new');
      return Promise.resolve([] as SubscriptionRefresh[]);
    },
  };
  return { calls, subscriptions };
}

describe('SubscriptionRefresher', () => {
  it('given the app starts, when the refresher starts, then every subscription is refreshed and again every 30 minutes', async () => {
    // Arrange
    const timers = fakeTimers();
    const { calls, subscriptions } = recording();
    const refreshed: number[] = [];
    const refresher = new SubscriptionRefresher({
      subscriptions: () => subscriptions,
      every: timers.every,
      onRefreshed: () => {
        refreshed.push(calls.length);
      },
    });

    // Act
    await refresher.start();
    timers.tick();
    await refresher.idle();

    // Assert
    expect(REFRESH_INTERVAL_MS).toBe(30 * 60_000);
    expect(timers.pending.map(({ ms }) => ms)).toEqual([REFRESH_INTERVAL_MS]);
    expect(calls).toEqual(['refresh', 'refresh']);
    expect(refreshed).toEqual([1, 2]);
  });

  it('given sync brought changes, when told, then only the subscriptions never fetched here are', async () => {
    // Arrange
    const timers = fakeTimers();
    const { calls, subscriptions } = recording();
    const refresher = new SubscriptionRefresher({ subscriptions: () => subscriptions, every: timers.every });
    await refresher.start();

    // Act
    await refresher.changed();

    // Assert
    expect(calls).toEqual(['refresh', 'refresh new']);
  });

  it('given the device signs out, when the refresher stops, then nothing more is refreshed', async () => {
    // Arrange
    const timers = fakeTimers();
    const { calls, subscriptions } = recording();
    const refresher = new SubscriptionRefresher({ subscriptions: () => subscriptions, every: timers.every });
    await refresher.start();

    // Act
    refresher.stop();
    timers.tick();
    await refresher.changed();

    // Assert
    expect(calls).toEqual(['refresh']);
  });

  it('given started twice, when the time comes, then one timer refreshes', async () => {
    // Arrange
    const timers = fakeTimers();
    const { subscriptions } = recording();
    const refresher = new SubscriptionRefresher({ subscriptions: () => subscriptions, every: timers.every });

    // Act
    await refresher.start();
    await refresher.start();

    // Assert
    expect(timers.pending.filter(({ cancelled }) => !cancelled)).toHaveLength(1);
  });

  it('given a refresh that fails, when it runs, then the refresher goes on', async () => {
    // Arrange
    const timers = fakeTimers();
    let calls = 0;
    const refresher = new SubscriptionRefresher({
      subscriptions: () => ({
        refresh: () => {
          calls += 1;
          return Promise.reject(new Error('the records cannot be read'));
        },
        refreshNew: () => Promise.resolve([]),
      }),
      every: timers.every,
    });

    // Act
    await refresher.start();
    timers.tick();
    await refresher.idle();

    // Assert
    expect(calls).toBe(2);
  });
});
