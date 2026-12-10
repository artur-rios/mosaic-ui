import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  CalendarFeedError,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  localDate,
  SessionEndedError,
  VaultKeyStore,
  type AccountDevice,
  type CalendarFeedSource,
} from '@mosaic/core';
import {
  createMemoryRecordStore,
  MemorySecureStorage,
  MemoryVaultStore,
  PROJECT_A_KEY_ID,
  unlockedVault,
  type UnlockedVault,
} from '@mosaic/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { exitCodeFor } from '../output';
import { createFakeServices } from '../testing';
import {
  formatSubscribed,
  formatSubscriptions,
  formatSubscriptionsRefreshed,
  refreshSubscriptions,
  subscribe,
  subscriptions,
} from './calendar-subscriptions';

// UC-43 in the CLI: `mosaic calendar subscribe` adds a subscribed calendar once its feed was fetched and read, the CLI
// fetching it directly (FR-CA-09); `mosaic calendar subscriptions` lists them, their private addresses hidden unless
// asked; `mosaic calendar refresh` fetches them again. An agent device is refused, exit 8: the calendar is a full
// device's (§7).

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

const ADDRESS = 'https://calendar.example/private-0f3a/basic.ics';
const TODAY = localDate(new Date()).replaceAll('-', '');

function feed(title: string): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Example//EN',
    'BEGIN:VEVENT',
    'UID:review@example',
    'DTSTAMP:20261201T000000Z',
    `DTSTART:${TODAY}T120000`,
    `DTEND:${TODAY}T130000`,
    `SUMMARY:${title}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

/** A provider of feeds: what each address answers, what was fetched, and a failure to answer with. */
function provider() {
  const feeds = new Map<string, string>([[ADDRESS, feed('Review')]]);
  const fetched: string[] = [];
  const state: { failure: Error | null } = { failure: null };
  const source: CalendarFeedSource = {
    throughServer: false,
    fetch(address) {
      fetched.push(address);
      if (state.failure !== null) {
        return Promise.reject(state.failure);
      }
      const text = feeds.get(address);
      return text === undefined
        ? Promise.reject(new CalendarFeedError('error-status', { status: 404 }))
        : Promise.resolve(text);
    },
  };
  return { feeds, fetched, state, source };
}

function listed(id: string, signingPublicKey: Uint8Array, agent: boolean): AccountDevice {
  return {
    id,
    name: id,
    platform: 'Linux',
    client: 'Cli',
    kind: agent ? 'Agent' : 'Full',
    projects: agent ? [PROJECT_A_KEY_ID] : null,
    signedInAt: new Date('2026-12-08T10:00:00Z'),
    lastActiveAt: new Date('2026-12-08T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

/** A device of `vault`, fetching feeds from `source`. */
async function deviceOf(vault: UnlockedVault, source: CalendarFeedSource, { agent = false } = {}) {
  const id = crypto.randomUUID();
  const storage = new MemorySecureStorage();
  const keys = await loadOrCreateDeviceKeys(storage);
  await new DeviceSessionStore(storage).save({
    accountId: 'account',
    deviceId: id,
    accessToken: 'access',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  });
  if (agent) {
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, new Uint8Array(32)]]) });
  } else {
    await new VaultKeyStore(storage).save(vault.keys);
  }
  vault.remote.addDevice(listed(id, keys.signingPublicKey, agent));
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const services = createFakeServices({
    sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
    vaultRemote: () => vault.remote,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store,
        vault: new MemoryVaultStore(),
        trash: new MemoryVaultStore(),
        migration: { applied: 0, schemaVersion: 3 },
        close: () => undefined,
      }),
    feedSource: () => source,
  });
  return { services, store };
}

const quiet = () => undefined;

describe('mosaic calendar subscribe (UC-43)', () => {
  it('given a name and an address that answers a calendar, when run, then the calendar is subscribed in the next free color and uploaded, its address left out of the report', async () => {
    // Arrange
    const vault = await unlockedVault();
    const feeds = provider();
    const cli = await deviceOf(vault, feeds.source);

    // Act
    const report = await subscribe(cli.services, quiet, { name: ' Team ', address: ADDRESS });

    // Assert
    expect(feeds.fetched).toEqual([ADDRESS]);
    expect(report).toMatchObject({
      subscription: { name: 'Team', color: 'blue', outOfDate: false },
      synced: true,
    });
    expect(report.subscription.refreshedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(JSON.stringify(report)).not.toContain('private-0f3a');
    expect(formatSubscribed(report)).toBe('Subscribed to “Team” (blue), and uploaded the subscription.');
  });

  it('given a color, when run, then the calendar takes it; a color not of the palette is refused, exit 2', async () => {
    // Arrange
    const vault = await unlockedVault();
    const feeds = provider();
    const cli = await deviceOf(vault, feeds.source);

    // Act
    const gold = await subscribe(cli.services, quiet, { name: 'Team', address: ADDRESS, color: 'gold' });
    const error: unknown = await subscribe(cli.services, quiet, {
      name: 'Other',
      address: ADDRESS,
      color: 'teal',
    }).catch((caught: unknown) => caught);

    // Assert
    expect(gold.subscription.color).toBe('gold');
    expect((error as { code: string }).code).toBe('calendar-color-invalid');
    expect(exitCodeFor((error as { code: string }).code)).toBe(2);
  });

  it.each([
    [new CalendarFeedError('unreachable'), 'calendar-feed-unreachable', 6],
    [new CalendarFeedError('too-slow'), 'calendar-feed-too-slow', 6],
    [new CalendarFeedError('error-status', { status: 404 }), 'calendar-feed-error-status', 8],
    [new CalendarFeedError('too-large'), 'calendar-feed-too-large', 8],
    [new CalendarFeedError('too-many-redirects'), 'calendar-feed-too-many-redirects', 8],
  ])(
    'given an address whose feed fails with %s, when run, then nothing is subscribed, saying why, exit %s (AF-03)',
    async (failure, code, exit) => {
      // Arrange
      const vault = await unlockedVault();
      const feeds = provider();
      feeds.state.failure = failure;
      const cli = await deviceOf(vault, feeds.source);

      // Act
      const error: unknown = await subscribe(cli.services, quiet, { name: 'Team', address: ADDRESS }).catch(
        (caught: unknown) => caught,
      );

      // Assert
      expect((error as { code: string }).code).toBe(code);
      expect(exitCodeFor(code)).toBe(exit);
      expect((await subscriptions(cli.services, quiet, {})).subscriptions).toEqual([]);
    },
  );

  it.each([
    [{ name: '', address: ADDRESS }, 'subscription-name-required'],
    [{ name: 'x'.repeat(101), address: ADDRESS }, 'subscription-name-too-long'],
    [{ name: 'Team', address: 'ftp://calendar.example/a.ics' }, 'calendar-feed-address-invalid'],
    [{ name: 'Team', address: 'webcal://calendar.example/a.ics' }, 'calendar-feed-address-invalid'],
  ])(
    'given %j, when run, then it is refused before anything is fetched, exit 2 (AF-01, AF-02)',
    async (input, code) => {
      // Arrange
      const vault = await unlockedVault();
      const feeds = provider();
      const cli = await deviceOf(vault, feeds.source);

      // Act
      const error: unknown = await subscribe(cli.services, quiet, input).catch((caught: unknown) => caught);

      // Assert
      expect((error as { code: string }).code).toBe(code);
      expect(exitCodeFor(code)).toBe(2);
      expect(feeds.fetched).toEqual([]);
    },
  );

  it('given an address that answers something other than a calendar, when run, then nothing is subscribed, exit 8 (AF-04)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const feeds = provider();
    feeds.feeds.set(ADDRESS, '<html>Sign in</html>');
    const cli = await deviceOf(vault, feeds.source);

    // Act
    const error: unknown = await subscribe(cli.services, quiet, { name: 'Team', address: ADDRESS }).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect((error as { code: string }).code).toBe('calendar-feed-not-calendar');
    expect(exitCodeFor('calendar-feed-not-calendar')).toBe(8);
  });

  it('given an agent device, when run, then it is refused before anything is fetched, exit 8 (§7)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const feeds = provider();
    const agent = await deviceOf(vault, feeds.source, { agent: true });

    // Act
    const results = await Promise.all(
      [
        () => subscribe(agent.services, quiet, { name: 'Team', address: ADDRESS }),
        () => subscriptions(agent.services, quiet, {}),
        () => refreshSubscriptions(agent.services, quiet, {}),
      ].map((run) => run().catch((caught: unknown) => caught)),
    );

    // Assert
    for (const error of results) {
      expect(error).toBeInstanceOf(AgentDeviceRefusedError);
      expect(exitCodeFor((error as { code: string }).code)).toBe(8);
    }
    expect(feeds.fetched).toEqual([]);
  });
});

describe('mosaic calendar subscriptions (UC-43)', () => {
  it('given a calendar subscribed on another device, when listed, then it shows as not fetched here, its address only with --show-address', async () => {
    // Arrange
    const vault = await unlockedVault();
    const feeds = provider();
    const laptop = await deviceOf(vault, feeds.source);
    const desktop = await deviceOf(vault, feeds.source);
    await subscribe(laptop.services, quiet, { name: 'Team', address: ADDRESS });

    // Act
    const hidden = await subscriptions(desktop.services, quiet, {});
    const shown = await subscriptions(desktop.services, quiet, { showAddress: true });

    // Assert
    expect(hidden.subscriptions).toMatchObject([{ name: 'Team', color: 'blue', fetched: false, refreshedAt: null }]);
    expect(hidden.subscriptions[0]).not.toHaveProperty('address');
    expect(shown.subscriptions[0]?.address).toBe(ADDRESS);
    const text = formatSubscriptions(hidden);
    expect(text).toContain('Team');
    expect(text).toContain('not fetched on this computer yet');
    expect(text).not.toContain('private-0f3a');
    expect(formatSubscriptions(shown)).toContain(ADDRESS);
    expect(formatSubscriptions({ subscriptions: [] })).toBe(
      'No calendar is subscribed: add one with `mosaic calendar subscribe`.',
    );
  });
});

describe('mosaic calendar refresh (UC-43 step 5)', () => {
  it('given a changed feed and one that fails, when refreshed, then the first shows the change and the other keeps its events, marked possibly out of date, a warning saying so', async () => {
    // Arrange
    const vault = await unlockedVault();
    const feeds = provider();
    const cli = await deviceOf(vault, feeds.source);
    const other = 'https://calendar.example/other.ics';
    feeds.feeds.set(other, feed('Other'));
    await subscribe(cli.services, quiet, { name: 'Team', address: ADDRESS });
    await subscribe(cli.services, quiet, { name: 'Holidays', address: other });
    feeds.feeds.set(ADDRESS, feed('Review moved'));
    feeds.feeds.delete(other);
    const warnings: string[] = [];

    // Act
    const report = await refreshSubscriptions(
      cli.services,
      (code, message) => warnings.push(`${code}: ${message}`),
      {},
    );

    // Assert
    expect(report.refreshed.map(({ subscription, error }) => `${subscription.name} ${String(error?.code)}`)).toEqual([
      'Holidays calendar-feed-error-status',
      'Team undefined',
    ]);
    expect(report.refreshed[0]?.subscription).toMatchObject({ outOfDate: true, fetched: true });
    expect(warnings).toEqual([
      expect.stringMatching(
        /^calendar-subscription-out-of-date: “Holidays” could not be refreshed: The calendar's server answered with an error \(404\)/u,
      ),
    ]);
    expect(formatSubscriptionsRefreshed(report)).toContain('Refreshed “Team”.');
    expect(formatSubscriptionsRefreshed(report)).toContain('“Holidays” could not be refreshed');
  });

  it('given a subscription by name, when refreshed, then only it is fetched; one that fails is refused, saying why', async () => {
    // Arrange
    const vault = await unlockedVault();
    const feeds = provider();
    const cli = await deviceOf(vault, feeds.source);
    await subscribe(cli.services, quiet, { name: 'Team', address: ADDRESS });
    feeds.fetched.length = 0;

    // Act
    const report = await refreshSubscriptions(cli.services, quiet, { subscription: 'team' });
    feeds.state.failure = new CalendarFeedError('unreachable');
    const error: unknown = await refreshSubscriptions(cli.services, quiet, { subscription: 'Team' }).catch(
      (caught: unknown) => caught,
    );
    const missing: unknown = await refreshSubscriptions(cli.services, quiet, { subscription: 'nope' }).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(report.refreshed.map(({ subscription }) => subscription.name)).toEqual(['Team']);
    expect(feeds.fetched).toEqual([ADDRESS, ADDRESS]);
    expect((error as { code: string }).code).toBe('calendar-feed-unreachable');
    expect((missing as { code: string }).code).toBe('subscription-not-found');
    expect(exitCodeFor('subscription-not-found')).toBe(2);
  });
});
