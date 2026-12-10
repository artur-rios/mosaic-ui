import {
  CalendarFeedError,
  SubscriptionNameRequiredError,
  VaultLockedError,
  type CalendarSubscription,
  type SubscribeInput,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createSubscriptionsStore, type SubscriptionsService } from './subscriptions-store';
import { FakeProjectsSync } from './testing/projects';

// UC-43 in the app: the subscribed calendars listed with when each was last refreshed, a new one subscribed from the
// form (its color preselected: the first unused), each refusal said by its field, and Refresh, which fetches them all
// again; the calendar reads its entries again after each change.

function subscription(overrides: Partial<CalendarSubscription> = {}): CalendarSubscription {
  return {
    id: 's1',
    name: 'Team',
    address: 'https://calendar.example/team.ics',
    color: 'blue',
    createdAt: new Date('2026-12-08T09:00:00Z'),
    fetched: true,
    refreshedAt: new Date('2026-12-08T09:00:00Z'),
    failedAt: null,
    failure: null,
    outOfDate: false,
    ...overrides,
  };
}

function fakeService(held: CalendarSubscription[] = []) {
  const subscribed: SubscribeInput[] = [];
  const service: SubscriptionsService = {
    list: vi.fn(() => Promise.resolve([...held])),
    nextColor: vi.fn(() => Promise.resolve(held.length === 0 ? ('blue' as const) : ('green' as const))),
    subscribe: vi.fn((input: SubscribeInput) => {
      subscribed.push(input);
      const added = subscription({ id: `s${String(held.length + 1)}`, name: input.name, color: 'green' });
      held.push(added);
      return Promise.resolve(added);
    }),
    refresh: vi.fn(() => Promise.resolve(held.map((each) => ({ subscription: each, error: null })))),
  };
  return { service, subscribed, held };
}

describe('createSubscriptionsStore', () => {
  it('given subscriptions, when loaded, then they are listed with the color the form preselects', async () => {
    // Arrange
    const { service } = fakeService([subscription()]);
    const store = createSubscriptionsStore({ subscriptions: () => service, feeds: 'direct', sync: null });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState()).toMatchObject({ available: true, feeds: 'direct', nextColor: 'green', loadProblem: null });
    expect(store.getState().subscriptions?.map(({ name }) => name)).toEqual(['Team']);
  });

  it('given a name and an address, when subscribed, then the calendar is added, the list and the calendar read again', async () => {
    // Arrange
    const { service, subscribed } = fakeService();
    const changed = vi.fn();
    const store = createSubscriptionsStore({
      subscriptions: () => service,
      feeds: 'server',
      sync: null,
      onChanged: changed,
    });

    // Act
    const done = await store
      .getState()
      .subscribe({ name: 'Team', address: 'https://calendar.example/team.ics', color: 'gold' });

    // Assert
    expect(done).toBe(true);
    expect(subscribed).toEqual([{ name: 'Team', address: 'https://calendar.example/team.ics', color: 'gold' }]);
    expect(store.getState()).toMatchObject({ saving: false, formProblem: null, added: 'Team' });
    expect(store.getState().subscriptions?.map(({ name }) => name)).toEqual(['Team']);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it.each([
    [new SubscriptionNameRequiredError(), 'name', 'A subscribed calendar needs a name.'],
    [
      new CalendarFeedError('address-invalid', { address: 'webcal://x' }),
      'address',
      "Use the calendar's https:// address",
    ],
    [new CalendarFeedError('unreachable'), 'address', "The calendar's server could not be reached"],
    [new CalendarFeedError('rate-limited', { retryAfterSeconds: 600 }), 'form', 'try again in 10 minutes'],
    [new VaultLockedError(), 'form', 'unlock the vault'],
    [new Error('boom'), 'form', 'The calendar cannot be subscribed right now. Try again.'],
  ])(
    'given a refusal %s, when subscribed, then nothing is added and it is said by its field',
    async (error, field, words) => {
      // Arrange
      const { service } = fakeService();
      service.subscribe = () => Promise.reject(error);
      const store = createSubscriptionsStore({ subscriptions: () => service, feeds: 'direct', sync: null });

      // Act
      const done = await store
        .getState()
        .subscribe({ name: 'Team', address: 'https://calendar.example/a.ics', color: null });

      // Assert
      expect(done).toBe(false);
      expect(store.getState().formProblem?.field).toBe(field);
      expect(store.getState().formProblem?.message).toContain(words);
      expect(store.getState().saving).toBe(false);
    },
  );

  it('given subscriptions, one of which fails, when refreshed, then the list shows how each went and the calendar reads again', async () => {
    // Arrange
    const team = subscription();
    const holidays = subscription({ id: 's2', name: 'Holidays' });
    const { service } = fakeService([team, holidays]);
    service.refresh = () =>
      Promise.resolve([
        { subscription: team, error: null },
        {
          subscription: { ...holidays, outOfDate: true },
          error: new CalendarFeedError('unreachable'),
        },
      ]);
    const changed = vi.fn();
    const store = createSubscriptionsStore({
      subscriptions: () => service,
      feeds: 'direct',
      sync: null,
      onChanged: changed,
    });

    // Act
    await store.getState().refresh();

    // Assert
    expect(store.getState().refreshing).toBe(false);
    expect(store.getState().refreshResult).toBe('Refreshed 1 of 2 calendars: “Holidays” could not be refreshed.');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('given a sync that brought changes, when it finished, then the list is read again', async () => {
    // Arrange
    const { service, held } = fakeService();
    const sync = new FakeProjectsSync();
    const store = createSubscriptionsStore({ subscriptions: () => service, feeds: 'direct', sync });
    await store.getState().load();
    held.push(subscription());

    // Act
    sync.synced(new Date('2026-12-10T10:00:00Z'));
    await vi.waitFor(() => {
      expect(store.getState().subscriptions).toHaveLength(1);
    });

    // Assert
    expect(store.getState().subscriptions?.[0]?.name).toBe('Team');
  });

  it('given no subscriptions here, when made, then it is not available, and nothing is read; signing out forgets the list', async () => {
    // Arrange
    const none = createSubscriptionsStore({ subscriptions: null, feeds: 'none', sync: null });
    const { service } = fakeService([subscription()]);
    const store = createSubscriptionsStore({ subscriptions: () => service, feeds: 'direct', sync: null });
    await store.getState().load();

    // Act
    await none.getState().load();
    store.getState().forget();

    // Assert
    expect(none.getState()).toMatchObject({ available: false, feeds: 'none', subscriptions: null });
    expect(store.getState().subscriptions).toBeNull();
  });
});
