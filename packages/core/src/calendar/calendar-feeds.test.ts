import { afterEach, describe, expect, it } from 'vitest';

import { createMemoryRecordStore } from '../testing/memory-record-store';
import { RecordStoreCalendarFeeds } from './calendar-feeds';

// UC-43 (§4.13 SubscribedEvent): each device keeps its subscriptions' feeds in its own records, never synced; a failed
// refresh keeps the feed fetched before (AF-05), and signing out forgets them all.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

async function feeds() {
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  return new RecordStoreCalendarFeeds(store);
}

describe('the device’s feeds', () => {
  it('given a feed fetched, when a later refresh fails, then the feed stays with the failure and its time', async () => {
    // Arrange
    const cache = await feeds();
    await cache.fetched('a', 'BEGIN:VCALENDAR', 1_000);

    // Act
    await cache.failed('a', 'calendar-feed-unreachable', 2_000);

    // Assert
    expect(await cache.one('a')).toEqual({
      subscriptionId: 'a',
      feed: 'BEGIN:VCALENDAR',
      refreshedAt: 1_000,
      failedAt: 2_000,
      failure: 'calendar-feed-unreachable',
    });
  });

  it('given a failed refresh, when the next one succeeds, then the failure is forgotten', async () => {
    // Arrange
    const cache = await feeds();
    await cache.failed('a', 'calendar-feed-too-slow', 1_000);

    // Act
    await cache.fetched('a', 'BEGIN:VCALENDAR', 2_000);

    // Assert
    expect(await cache.one('a')).toMatchObject({ refreshedAt: 2_000, failedAt: null, failure: null });
  });

  it('given a subscription never fetched, when its refresh fails, then it has no feed', async () => {
    // Arrange
    const cache = await feeds();

    // Act
    await cache.failed('a', 'calendar-feed-unreachable', 1_000);

    // Assert
    expect(await cache.one('a')).toMatchObject({ feed: null, refreshedAt: null, failedAt: 1_000 });
  });

  it('given feeds of three subscriptions, when only one is kept, then the others are forgotten', async () => {
    // Arrange
    const cache = await feeds();
    for (const id of ['a', 'b', 'c']) {
      await cache.fetched(id, id, 1_000);
    }

    // Act
    await cache.keepOnly(['b']);

    // Assert
    expect((await cache.all()).map(({ subscriptionId }) => subscriptionId)).toEqual(['b']);
  });

  it('given feeds of two subscriptions, when one is forgotten, then only its feed goes (UC-44)', async () => {
    // Arrange
    const cache = await feeds();
    for (const id of ['a', 'b']) {
      await cache.fetched(id, id, 1_000);
    }

    // Act
    await cache.forget('a');
    await cache.forget('none');

    // Assert
    expect((await cache.all()).map(({ subscriptionId }) => subscriptionId)).toEqual(['b']);
  });

  it.each([
    ['none is kept', (cache: RecordStoreCalendarFeeds) => cache.keepOnly([])],
    ['the device signs out', (cache: RecordStoreCalendarFeeds) => cache.clear()],
  ])('given feeds, when %s, then none is left', async (_, forget) => {
    // Arrange
    const cache = await feeds();
    await cache.fetched('a', 'a', 1_000);

    // Act
    await forget(cache);

    // Assert
    expect(await cache.all()).toEqual([]);
    expect(await cache.one('a')).toBeNull();
  });
});
