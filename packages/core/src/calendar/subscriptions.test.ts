import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { FeedNotCalendarError, FeedTooManyEventsError } from './calendar-feed';
import { RecordStoreCalendarFeeds } from './calendar-feeds';
import { CalendarFeedError, type CalendarFeedSource } from './feed-sources';
import { changeSubscriptionRecord, readSubscriptionRecord, SUBSCRIPTION_KIND } from './subscription-records';
import {
  CalendarColorInvalidError,
  CalendarSubscriptions,
  SubscriptionNameRequiredError,
  SubscriptionNameTooLongError,
  SubscriptionAmbiguousError,
  SubscriptionNotFoundError,
} from './subscriptions';

// UC-43 (FR-CA-08 to FR-CA-10): the User subscribes to a calendar by its name, its private address and a color; the
// feed must be fetched and parsed before the subscription is saved (AF-03); the subscription syncs, encrypted, and
// each device fetches the feed itself, keeps it in its own cache and shows its events read-only. A refresh that fails
// keeps the cached events, marked possibly out of date (AF-05).

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

const ZONE = 'Europe/Lisbon';
const ADDRESS = 'https://calendar.example/private/basic.ics';
const NOW = new Date('2026-12-09T10:00:00.000Z');

function feed(...events: [uid: string, start: string, title: string][]): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    ...events.flatMap(([uid, start, title]) => [
      'BEGIN:VEVENT',
      `UID:${uid}`,
      'DTSTAMP:20261201T000000Z',
      `DTSTART:${start}`,
      `SUMMARY:${title}`,
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

/** A provider whose feeds can change and fail, and which counts its fetches. */
class FakeProvider implements CalendarFeedSource {
  readonly feeds = new Map<string, string>();
  failure: Error | null = null;
  readonly fetched: string[] = [];

  constructor(readonly throughServer = false) {}

  fetch(address: string): Promise<string> {
    this.fetched.push(address);
    if (this.failure !== null) {
      return Promise.reject(this.failure);
    }
    const text = this.feeds.get(address);
    return text === undefined
      ? Promise.reject(new CalendarFeedError('error-status', { status: 404 }))
      : Promise.resolve(text);
  }
}

interface Device {
  subscriptions: CalendarSubscriptions;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  feeds: RecordStoreCalendarFeeds;
}

async function device(vault: UnlockedVault, clock: FakeClock, provider: FakeProvider): Promise<Device> {
  const storage = new MemorySecureStorage();
  await new VaultKeyStore(storage).save(vault.keys);
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const id = crypto.randomUUID();
  vault.remote.addDevice({
    id,
    name: 'Device',
    platform: 'Linux',
    client: 'App',
    kind: 'Full',
    projects: null,
    signedInAt: clock.now(),
    lastActiveAt: clock.now(),
    current: false,
    encryptionPublicKey: deviceKeys.encryptionPublicKey,
    signingPublicKey: deviceKeys.signingPublicKey,
  });
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const items = new RecordStoreSyncItems(store, {
    vault: new MemoryVaultStore(clock),
    trash: new MemoryVaultStore(clock),
    clock,
  });
  const keys = new ProjectContentKeys({
    storage: () => Promise.resolve(storage),
    uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(store)),
    now: () => clock.now().getTime(),
  });
  const engine = new SyncEngine({
    remote: () => vault.remote,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys: keys,
    device: () => Promise.resolve({ id, signingPrivateKey: deviceKeys.signingPrivateKey }),
    clock,
    retryMs: 60_000,
    pushDelayMs: 60_000,
  });
  closers.push(() => {
    void engine.stop();
  });
  const feeds = new RecordStoreCalendarFeeds(store);
  const subscriptions = new CalendarSubscriptions({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    feeds: () => Promise.resolve(feeds),
    source: () => provider,
    clock,
    timeZone: ZONE,
  });
  return { subscriptions, engine, items, feeds };
}

async function setUp(throughServer = false) {
  const vault = await unlockedVault();
  const clock = new FakeClock(NOW);
  const provider = new FakeProvider(throughServer);
  provider.feeds.set(ADDRESS, feed(['standup', '20261210T090000Z', 'Stand-up']));
  const laptop = await device(vault, clock, provider);
  return { vault, clock, provider, laptop };
}

const titles = async (on: Device, from = '2026-12-01', to = '2026-12-31') =>
  (await on.subscriptions.between(from, to)).map(({ title }) => title);

describe('CalendarSubscriptions.subscribe (UC-43 steps 1 to 4, FR-CA-08)', () => {
  it('given a name, an address and a color, when subscribed, then the feed is fetched, its events shown and the subscription saved encrypted under its kind alone', async () => {
    // Arrange
    const { laptop, provider } = await setUp();

    // Act
    const subscription = await laptop.subscriptions.subscribe({
      name: ' Team ',
      address: ` ${ADDRESS} `,
      color: 'red',
    });

    // Assert
    expect(subscription).toMatchObject({
      name: 'Team',
      address: ADDRESS,
      color: 'red',
      refreshedAt: NOW,
      failedAt: null,
      failure: null,
      outOfDate: false,
    });
    expect(provider.fetched).toEqual([ADDRESS]);
    const [item] = await laptop.items.ofKind(SUBSCRIPTION_KIND);
    expect(item?.name).toBe(SUBSCRIPTION_KIND);
    expect(readSubscriptionRecord(item?.body ?? new Uint8Array())).toMatchObject({ name: 'Team', address: ADDRESS });
    const [occurrence] = await laptop.subscriptions.between('2026-12-10', '2026-12-10');
    expect(occurrence).toMatchObject({
      title: 'Stand-up',
      subscription: { id: subscription.id, name: 'Team', color: 'red' },
    });
  });

  it('given no color, when subscribed, then each takes the first color no subscription has yet', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const first = await laptop.subscriptions.subscribe({ name: 'One', address: ADDRESS });
    const second = await laptop.subscriptions.subscribe({ name: 'Two', address: ADDRESS, color: 'green' });
    const third = await laptop.subscriptions.subscribe({ name: 'Three', address: ADDRESS });

    // Assert
    expect([first.color, second.color, third.color]).toEqual(['blue', 'green', 'gold']);
    expect(await laptop.subscriptions.nextColor()).toBe('orange');
  });

  it.each([
    ['an empty name', { name: '  ' }, SubscriptionNameRequiredError],
    ['a name of 101 characters', { name: 'n'.repeat(101) }, SubscriptionNameTooLongError],
    ['a color out of the palette', { color: 'ultraviolet' }, CalendarColorInvalidError],
  ])('given %s, when subscribed, then it is refused before anything is fetched', async (_, change, refusal) => {
    // Arrange
    const { laptop, provider } = await setUp();

    // Act
    const act = laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS, ...change });

    // Assert
    await expect(act).rejects.toBeInstanceOf(refusal);
    expect(provider.fetched).toEqual([]);
    expect(await laptop.subscriptions.list()).toEqual([]);
  });

  it.each(['webcal://calendar.example/basic.ics', 'ftp://calendar.example/a.ics', 'calendar.example/a.ics'])(
    'given the address %s, when subscribed, then it is refused as no http or https address (AF-01)',
    async (address) => {
      // Arrange
      const { laptop, provider } = await setUp();

      // Act
      const refused = await laptop.subscriptions.subscribe({ name: 'Team', address }).catch((error: unknown) => error);

      // Assert
      expect(refused).toMatchObject({ reason: 'address-invalid' });
      expect(provider.fetched).toEqual([]);
    },
  );

  it.each([
    ['cannot be fetched', new CalendarFeedError('unreachable'), CalendarFeedError],
    ['is too large', new CalendarFeedError('too-large'), CalendarFeedError],
  ])(
    'given a feed that %s, when subscribed, then it says why and nothing is saved (AF-03, AF-04)',
    async (_, failure, type) => {
      // Arrange
      const { laptop, provider } = await setUp();
      provider.failure = failure;

      // Act
      const act = laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });

      // Assert
      await expect(act).rejects.toBeInstanceOf(type);
      expect(await laptop.subscriptions.list()).toEqual([]);
      expect(await laptop.feeds.all()).toEqual([]);
    },
  );

  it.each([
    ['no calendar', '<html>Sign in</html>', FeedNotCalendarError],
    [
      'more events than the cap',
      feed(
        ...Array.from({ length: 20_001 }, (_, index): [string, string, string] => [
          String(index),
          '20261210T090000Z',
          'x',
        ]),
      ),
      FeedTooManyEventsError,
    ],
  ])(
    'given a feed that is %s, when subscribed, then it says why and nothing is saved (AF-03)',
    async (_, text, type) => {
      // Arrange
      const { laptop, provider } = await setUp();
      provider.feeds.set(ADDRESS, text);

      // Act
      const act = laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });

      // Assert
      await expect(act).rejects.toBeInstanceOf(type);
      expect(await laptop.subscriptions.list()).toEqual([]);
    },
  );

  it('given an agent device, when it subscribes, then it is refused: the calendar is a full device’s (§7)', async () => {
    // Arrange
    const { laptop, provider } = await setUp();
    const subscriptions = new CalendarSubscriptions({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: (refusal: string) => Promise.reject(new AgentDeviceRefusedError(refusal)) },
      feeds: () => Promise.resolve(laptop.feeds),
      source: () => provider,
      timeZone: ZONE,
    });

    // Act
    const refused = await subscriptions.subscribe({ name: 'Team', address: ADDRESS }).catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(AgentDeviceRefusedError);
    expect(provider.fetched).toEqual([]);
  });

  it('given a source through the server, when asked, then the subscriptions say the server sees the calendar in transit', async () => {
    // Arrange
    const { laptop } = await setUp(true);

    // Act
    const throughServer = laptop.subscriptions.throughServer;

    // Assert
    expect(throughServer).toBe(true);
  });
});

describe('another device (UC-43 step 5, FR-CA-09)', () => {
  it('given a subscription synced to another device, when it refreshes the ones it never fetched, then it fetches the feed itself and shows its events', async () => {
    // Arrange
    const { vault, clock, provider, laptop } = await setUp();
    const subscription = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS, color: 'pink' });
    await laptop.engine.sync();
    const phone = await device(vault, clock, provider);
    await phone.engine.sync();
    expect(await phone.subscriptions.list()).toMatchObject([
      { id: subscription.id, refreshedAt: null, fetched: false },
    ]);
    expect(await titles(phone)).toEqual([]);

    // Act
    const results = await phone.subscriptions.refreshNew();

    // Assert
    expect(results.map(({ subscription: { id }, error }) => [id, error])).toEqual([[subscription.id, null]]);
    expect(await titles(phone)).toEqual(['Stand-up']);
    expect(provider.fetched).toEqual([ADDRESS, ADDRESS]);
    expect(await phone.subscriptions.refreshNew()).toEqual([]);
  });
});

describe('CalendarSubscriptions.refresh (UC-43 step 5, AF-05)', () => {
  it('given the feed changed, when refreshed, then the calendar shows it as it is now', async () => {
    // Arrange
    const { laptop, clock, provider } = await setUp();
    await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    provider.feeds.set(ADDRESS, feed(['review', '20261211T150000Z', 'Review']));
    clock.advance(30 * 60_000);

    // Act
    const [result] = await laptop.subscriptions.refresh();

    // Assert
    expect(result?.error).toBeNull();
    expect(result?.subscription.refreshedAt).toEqual(clock.now());
    expect(await titles(laptop)).toEqual(['Review']);
  });

  it('given a refresh that fails, when the calendar is read, then the cached events stay, marked possibly out of date since the last good refresh', async () => {
    // Arrange
    const { laptop, clock, provider } = await setUp();
    const subscription = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    provider.failure = new CalendarFeedError('too-slow');
    clock.advance(60 * 60_000);

    // Act
    const [result] = await laptop.subscriptions.refresh();

    // Assert
    expect(result?.error).toBeInstanceOf(CalendarFeedError);
    expect(result?.subscription).toMatchObject({
      refreshedAt: NOW,
      failedAt: clock.now(),
      failure: 'calendar-feed-too-slow',
      outOfDate: true,
    });
    expect(await titles(laptop)).toEqual(['Stand-up']);
    const [occurrence] = await laptop.subscriptions.between('2026-12-10', '2026-12-10');
    expect(occurrence?.subscription.outOfDate).toBe(true);
    expect((await laptop.subscriptions.list())[0]).toMatchObject({ id: subscription.id, outOfDate: true });
  });

  it('given a feed that is no longer a calendar, when refreshed, then the cached events stay, marked possibly out of date', async () => {
    // Arrange
    const { laptop, provider } = await setUp();
    await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    provider.feeds.set(ADDRESS, '<html>Gone</html>');

    // Act
    const [result] = await laptop.subscriptions.refresh();

    // Assert
    expect(result?.error).toBeInstanceOf(FeedNotCalendarError);
    expect(result?.subscription.outOfDate).toBe(true);
    expect(await titles(laptop)).toEqual(['Stand-up']);
  });

  it('given a failed refresh, when the next one succeeds, then the mark is gone', async () => {
    // Arrange
    const { laptop, provider } = await setUp();
    await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    provider.failure = new CalendarFeedError('unreachable');
    await laptop.subscriptions.refresh();
    provider.failure = null;

    // Act
    const [result] = await laptop.subscriptions.refresh();

    // Assert
    expect(result?.subscription).toMatchObject({ outOfDate: false, failure: null });
  });

  it('given two subscriptions, when one is refreshed by its id, then only its feed is fetched', async () => {
    // Arrange
    const { laptop, provider } = await setUp();
    const team = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    const other = 'https://calendar.example/other.ics';
    provider.feeds.set(other, feed(['x', '20261212T090000Z', 'Other']));
    await laptop.subscriptions.subscribe({ name: 'Other', address: other });
    provider.fetched.length = 0;

    // Act
    const results = await laptop.subscriptions.refresh(team.id);

    // Assert
    expect(results.map(({ subscription }) => subscription.name)).toEqual(['Team']);
    expect(provider.fetched).toEqual([ADDRESS]);
  });

  it('given an id no subscription has, when refreshed, then it is not found', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const act = laptop.subscriptions.refresh('nope');

    // Assert
    await expect(act).rejects.toBeInstanceOf(SubscriptionNotFoundError);
  });

  it('given the cached feed of a subscription no longer in the vault, when refreshed, then it is forgotten', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    await laptop.feeds.fetched('gone', feed(['g', '20261210T090000Z', 'Gone']), 1);

    // Act
    await laptop.subscriptions.refresh();

    // Assert
    expect((await laptop.feeds.all()).map(({ subscriptionId }) => subscriptionId)).not.toContain('gone');
    expect(await titles(laptop)).toEqual(['Stand-up']);
  });

  it('given the device signs out, when its feeds are cleared, then no event is left', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });

    // Act
    await laptop.subscriptions.clear();

    // Assert
    expect(await laptop.feeds.all()).toEqual([]);
    expect(await titles(laptop)).toEqual([]);
  });
});

describe('CalendarSubscriptions.refreshDue (the CLI, FR-CA-09)', () => {
  it('given subscriptions refreshed at different times, when those due are refreshed, then only those never fetched or older than the age are fetched', async () => {
    // Arrange
    const { laptop, clock, provider } = await setUp();
    const old = await laptop.subscriptions.subscribe({ name: 'Old', address: ADDRESS });
    clock.advance(20 * 60_000);
    const other = 'https://calendar.example/other.ics';
    provider.feeds.set(other, feed(['x', '20261212T090000Z', 'Other']));
    await laptop.subscriptions.subscribe({ name: 'Recent', address: other });
    clock.advance(15 * 60_000);
    provider.fetched.length = 0;

    // Act
    const results = await laptop.subscriptions.refreshDue(30 * 60_000);

    // Assert
    expect(results.map(({ subscription }) => subscription.id)).toEqual([old.id]);
    expect(provider.fetched).toEqual([ADDRESS]);
  });

  it('given a refresh that failed a moment ago, when those due are refreshed, then it is not tried again yet', async () => {
    // Arrange
    const { laptop, clock, provider } = await setUp();
    await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    clock.advance(31 * 60_000);
    provider.failure = new CalendarFeedError('unreachable');
    await laptop.subscriptions.refresh();
    provider.fetched.length = 0;

    // Act
    const results = await laptop.subscriptions.refreshDue(30 * 60_000);

    // Assert
    expect(results).toEqual([]);
    expect(provider.fetched).toEqual([]);
  });
});

describe('CalendarSubscriptions.find', () => {
  it('given subscriptions, when one is named by its id, the start of it or its name, then it is found', async () => {
    // Arrange
    const { laptop } = await setUp();
    const team = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });

    // Act
    const found = [
      await laptop.subscriptions.find(team.id),
      await laptop.subscriptions.find(team.id.slice(0, 8)),
      await laptop.subscriptions.find('team'),
    ];

    // Assert
    expect(found.map(({ id }) => id)).toEqual([team.id, team.id, team.id]);
    await expect(laptop.subscriptions.find('nothing')).rejects.toBeInstanceOf(SubscriptionNotFoundError);
    await expect(laptop.subscriptions.find(team.id.slice(0, 4))).rejects.toMatchObject({
      code: 'id-prefix-too-short',
    });
  });

  it('given two subscriptions whose ids share their first 8 characters, when that start is given, then it is refused listing both (FR-CL-05)', async () => {
    // Arrange
    const { laptop, provider } = await setUp();
    const ids = ['abcd0000-0001-4000-8000-000000000000', 'abcd0000-0002-4000-8000-000000000000'];
    const subscriptions = new CalendarSubscriptions({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: () => Promise.resolve() },
      feeds: () => Promise.resolve(laptop.feeds),
      source: () => provider,
      timeZone: ZONE,
      newId: () => ids.shift() ?? crypto.randomUUID(),
    });
    await subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    await subscriptions.subscribe({ name: 'Family', address: ADDRESS });

    // Act
    const finding = subscriptions.find('abcd0000');

    // Assert
    await expect(finding).rejects.toBeInstanceOf(SubscriptionAmbiguousError);
    await expect(finding).rejects.toMatchObject({
      matches: [
        { id: 'abcd0000-0002-4000-8000-000000000000', kind: 'subscription', title: 'Family' },
        { id: 'abcd0000-0001-4000-8000-000000000000', kind: 'subscription', title: 'Team' },
      ],
    });
  });
});

describe('CalendarSubscriptions.unsubscribe (UC-44, FR-CA-13)', () => {
  /** A provider whose next fetch waits until `release` is called: a refresh in flight. */
  function held(provider: FakeProvider) {
    let release: (failure?: Error) => void = () => undefined;
    const fetch = provider.fetch.bind(provider);
    provider.fetch = (address: string) =>
      new Promise<string>((resolve, reject) => {
        release = (failure?: Error) => {
          provider.fetch = fetch;
          if (failure === undefined) {
            void fetch(address).then(resolve, reject);
          } else {
            reject(failure);
          }
        };
      });
    return {
      release: (failure?: Error) => {
        release(failure);
      },
    };
  }

  const cachedIds = async (on: Device) => (await on.feeds.all()).map(({ subscriptionId }) => subscriptionId);

  it('given a subscription with its events, when removed, then it and its cached events are gone at once, never in the Trash, and the sync deletes it from the server', async () => {
    // Arrange
    const { vault, laptop } = await setUp();
    const team = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    await laptop.engine.sync();

    // Act
    const removed = await laptop.subscriptions.unsubscribe(team.id);

    // Assert
    expect(removed).toMatchObject({ id: team.id, name: 'Team' });
    expect(await laptop.subscriptions.list()).toEqual([]);
    expect(await titles(laptop)).toEqual([]);
    expect(await laptop.feeds.all()).toEqual([]);
    expect(await laptop.items.trashed()).toEqual([]);
    await laptop.engine.sync();
    expect(await vault.remote.getItem(team.id)).toBeNull();
    expect(await laptop.items.get(team.id)).toBeNull();
  });

  it('given a subscription never uploaded, when removed, then nothing of it is left to send', async () => {
    // Arrange
    const { vault, laptop } = await setUp();
    const team = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });

    // Act
    await laptop.subscriptions.unsubscribe(team.id);
    await laptop.engine.sync();

    // Assert
    expect(await laptop.items.all()).toEqual([]);
    expect(await vault.remote.getItem(team.id)).toBeNull();
  });

  it.each([
    ['refreshes the ones it never fetched, after a sync (the app)', (on: Device) => on.subscriptions.refreshNew()],
    ['refreshes those due (the CLI’s `mosaic calendar`)', (on: Device) => on.subscriptions.refreshDue(30 * 60_000)],
    ['forgets the feeds of those removed (the CLI’s `mosaic sync`)', (on: Device) => on.subscriptions.forgetRemoved()],
  ])(
    'given another device holding the subscription and its feed, when it syncs the removal and %s, then it drops both',
    async (_, after) => {
      // Arrange
      const { vault, clock, provider, laptop } = await setUp();
      const team = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
      const other = 'https://calendar.example/other.ics';
      provider.feeds.set(other, feed(['x', '20261212T090000Z', 'Other']));
      const kept = await laptop.subscriptions.subscribe({ name: 'Other', address: other });
      await laptop.engine.sync();
      const phone = await device(vault, clock, provider);
      await phone.engine.sync();
      await phone.subscriptions.refresh();
      await laptop.subscriptions.unsubscribe(team.id);
      await laptop.engine.sync();

      // Act
      await phone.engine.sync();
      const shown = await phone.subscriptions.list();
      await after(phone);

      // Assert
      expect(shown.map(({ id }) => id)).toEqual([kept.id]);
      expect(await titles(phone)).toEqual(['Other']);
      expect(await cachedIds(phone)).toEqual([kept.id]);
      expect(await phone.items.get(team.id)).toBeNull();
    },
  );

  it('given another device renamed it and changed its color without syncing, when both sync after the removal, then the removal wins: it is gone from both, nothing kept as a new subscription', async () => {
    // Arrange
    const { vault, clock, provider, laptop } = await setUp();
    const team = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    await laptop.engine.sync();
    const phone = await device(vault, clock, provider);
    await phone.engine.sync();
    const item = await phone.items.get(team.id);
    await phone.engine.save({
      itemId: team.id,
      kind: SUBSCRIPTION_KIND,
      name: SUBSCRIPTION_KIND,
      body: changeSubscriptionRecord(item?.body ?? new Uint8Array(), { name: 'Work', color: 'red' }, 2),
    });

    // Act
    await laptop.subscriptions.unsubscribe(team.id);
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(await phone.subscriptions.list()).toEqual([]);
    expect(await laptop.subscriptions.list()).toEqual([]);
    expect(await phone.items.all()).toEqual([]);
    expect(await vault.remote.getItem(team.id)).toBeNull();
  });

  it('given a refresh in flight, when the subscription is removed meanwhile, then the refresh does not cache its feed again', async () => {
    // Arrange
    const { laptop, provider } = await setUp();
    const team = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    const fetching = held(provider);
    const refreshing = laptop.subscriptions.refresh();

    // Act
    await laptop.subscriptions.unsubscribe(team.id);
    fetching.release();
    const results = await refreshing;

    // Assert
    expect(results).toEqual([]);
    expect(await laptop.feeds.all()).toEqual([]);
    expect(await titles(laptop)).toEqual([]);
  });

  it('given a refresh in flight that fails, when the subscription is removed meanwhile, then nothing of it is cached', async () => {
    // Arrange
    const { laptop, provider } = await setUp();
    const team = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    const fetching = held(provider);
    const refreshing = laptop.subscriptions.refresh();

    // Act
    await laptop.subscriptions.unsubscribe(team.id);
    fetching.release(new CalendarFeedError('too-slow'));
    await refreshing;

    // Assert
    expect(await laptop.feeds.all()).toEqual([]);
  });

  it('given a refresh writing the feed, when the removal lands as it is written, then the feed is forgotten right after', async () => {
    // Arrange
    const { laptop } = await setUp();
    const team = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    const write = laptop.feeds.fetched.bind(laptop.feeds);
    laptop.feeds.fetched = async (...args) => {
      await laptop.engine.setTrashed(team.id, NOW);
      await laptop.engine.deletePermanently(team.id);
      await write(...args);
    };

    // Act
    const results = await laptop.subscriptions.refresh();

    // Assert
    expect(results).toEqual([]);
    expect(await laptop.feeds.all()).toEqual([]);
  });

  it('given a refresh in flight on another device, when the removal syncs to it meanwhile, then the refresh does not cache the feed again', async () => {
    // Arrange
    const { vault, clock, provider, laptop } = await setUp();
    const team = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    await laptop.engine.sync();
    const phone = await device(vault, clock, provider);
    await phone.engine.sync();
    const fetching = held(provider);
    const refreshing = phone.subscriptions.refreshNew();

    // Act
    await laptop.subscriptions.unsubscribe(team.id);
    await laptop.engine.sync();
    await phone.engine.sync();
    fetching.release();
    await refreshing;

    // Assert
    expect(await phone.feeds.all()).toEqual([]);
    expect(await titles(phone)).toEqual([]);
  });

  it('given an id no subscription has, or one removed already, when removed, then it is not found', async () => {
    // Arrange
    const { laptop } = await setUp();
    const team = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    await laptop.subscriptions.unsubscribe(team.id);

    // Act
    const unknown = laptop.subscriptions.unsubscribe('nope');
    const again = laptop.subscriptions.unsubscribe(team.id);

    // Assert
    await expect(unknown).rejects.toBeInstanceOf(SubscriptionNotFoundError);
    await expect(again).rejects.toBeInstanceOf(SubscriptionNotFoundError);
  });

  it('given an agent device, when it removes a subscription, then it is refused and nothing changes (§7)', async () => {
    // Arrange
    const { laptop, provider } = await setUp();
    const team = await laptop.subscriptions.subscribe({ name: 'Team', address: ADDRESS });
    const subscriptions = new CalendarSubscriptions({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: (refusal: string) => Promise.reject(new AgentDeviceRefusedError(refusal)) },
      feeds: () => Promise.resolve(laptop.feeds),
      source: () => provider,
      timeZone: ZONE,
    });

    // Act
    const refused = await subscriptions.unsubscribe(team.id).catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(AgentDeviceRefusedError);
    expect((await laptop.subscriptions.list()).map(({ id }) => id)).toEqual([team.id]);
    expect(await cachedIds(laptop)).toEqual([team.id]);
  });
});
