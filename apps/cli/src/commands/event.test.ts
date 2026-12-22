import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessionStore,
  deviceTimeZone,
  EventFieldError,
  EventOccurrenceNotFoundError,
  loadOrCreateDeviceKeys,
  SessionEndedError,
  VaultKeyStore,
  zonedInstant,
  type AccountDevice,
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

import { exitCodeFor, UsageError } from '../output';
import { createFakeServices } from '../testing';
import { calendar, formatCalendar } from './calendar';
import {
  addEvent,
  deleteEvent,
  editEvent,
  formatEventDeleted,
  formatEventSaved,
  formatEventShown,
  localIso,
  occurrenceOf,
  remindersOf,
  repeatOf,
  showEvent,
} from './event';
import { makeInbox } from './project';
import { formatTrash, listTrash, restoreFromTrash } from './trash';

// UC-41 in the CLI: `mosaic event add|edit|delete|show` create, change, show and delete an event of Mosaic's calendar
// with the form's options as flags, an occurrence of a repeating one on its own with --occurrence and --this, or the
// whole series with --series (AF-03). Refusals of the event's fields exit 2 (AF-01); an agent device is refused, exit 8,
// as for `mosaic calendar` (§7). Times are on this computer's clock, whatever its time zone.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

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

async function deviceOf(vault: UnlockedVault, { agent = false }: { agent?: boolean } = {}) {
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
  });
  return { services };
}

const quiet = () => undefined;
const ZONE = deviceTimeZone();

/** The key of the occurrence at `time` on `date` on this computer's clock. */
const keyAt = (date: string, time: string) => new Date(zonedInstant(date, time, ZONE)).toISOString();

/** A weekly standup on Mondays from 7 January 2030 at 09:00, for 15 minutes, until 4 February. */
async function withStandup() {
  const vault = await unlockedVault();
  const cli = await deviceOf(vault);
  await makeInbox(cli.services, quiet);
  const added = await addEvent(cli.services, quiet, {
    title: 'Standup',
    start: '2030-01-07T09:00',
    end: '2030-01-07T09:15',
    place: 'Room 2',
    notes: 'Bring the numbers',
    remind: '10m,1h',
    repeat: 'weekly',
    until: '2030-02-04',
  });
  return { vault, cli, added };
}

function refusalOf(work: () => Promise<unknown>): Promise<unknown> {
  return work().then(
    () => {
      throw new Error('it was not refused');
    },
    (error: unknown) => error,
  );
}

describe('mosaic event add (UC-41 steps 1 and 2)', () => {
  it('given a title, times, a place, notes, reminders and a weekly repeat, when added, then the event is saved and uploaded, and --json gives every field', async () => {
    // Arrange and Act
    const { added } = await withStandup();

    // Assert
    expect(added).toEqual({
      event: {
        id: added.event.id,
        title: 'Standup',
        allDay: false,
        start: localIso(zonedInstant('2030-01-07', '09:00', ZONE), ZONE),
        end: localIso(zonedInstant('2030-01-07', '09:15', ZONE), ZONE),
        place: 'Room 2',
        notes: 'Bring the numbers',
        reminders: [10, 60],
        repeat: {
          rule: expect.stringMatching(/^FREQ=WEEKLY;BYDAY=MO;UNTIL=20300204T\d{6}Z$/u) as string,
          timeZone: ZONE,
          description: 'Every week on Mon, until 2030-02-04',
          custom: false,
        },
      },
      scope: 'series',
      synced: true,
    });
    expect(formatEventSaved(added)).toContain('Repeats: Every week on Mon, until 2030-02-04');
    expect(formatEventSaved(added)).toContain('Reminders: 10m before, 1h before');
  });

  it('given an all-day event, when added, then its start and end are its day', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);

    // Act
    const added = await addEvent(cli.services, quiet, { title: 'Holiday', date: '2030-01-01', remind: '1d' });

    // Assert
    expect(added.event).toMatchObject({ allDay: true, start: '2030-01-01', end: '2030-01-01', repeat: null });
    expect(formatEventSaved(added)).toContain('When: 2030-01-01, all day');
  });

  it('given only a start, when added, then it lasts an hour', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);

    // Act
    const added = await addEvent(cli.services, quiet, { title: 'Gym', start: '2030-01-07T18:00' });

    // Assert
    expect(added.event.end).toBe(localIso(zonedInstant('2030-01-07', '19:00', ZONE), ZONE));
  });

  it('given an empty title, an end before the start, or a weekly repeat counted past 999, when added, then each is refused saying why, exit 2 (AF-01)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    const at = { start: '2030-01-07T09:00', end: '2030-01-07T10:00' };

    // Act
    const refused = await Promise.all([
      refusalOf(() => addEvent(cli.services, quiet, { title: ' ', ...at })),
      refusalOf(() => addEvent(cli.services, quiet, { title: 'x', start: at.start, end: '2030-01-07T08:00' })),
      refusalOf(() => addEvent(cli.services, quiet, { title: 'x', ...at, repeat: 'weekly', count: '1000' })),
      refusalOf(() => addEvent(cli.services, quiet, { title: 'x', ...at, repeat: 'daily', every: 'two' })),
    ]);

    // Assert
    expect(refused.map((error) => (error as EventFieldError).code)).toEqual([
      'event-title-required',
      'event-end-not-after-start',
      'event-repeat-count-invalid',
      'event-repeat-interval-invalid',
    ]);
    expect(refused.map((error) => exitCodeFor((error as EventFieldError).code))).toEqual([2, 2, 2, 2]);
  });

  it('given an agent device, when it adds an event, then it is refused before anything is synced, exit 8 (§7)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const refused = await refusalOf(() =>
      addEvent(agent.services, quiet, { title: 'x', start: '2030-01-07T09:00', end: '2030-01-07T10:00' }),
    );

    // Assert
    expect(refused).toBeInstanceOf(AgentDeviceRefusedError);
    expect((refused as AgentDeviceRefusedError).message).toBe(
      'An agent device cannot use the calendar. Use a full device.',
    );
    expect(exitCodeFor((refused as AgentDeviceRefusedError).code)).toBe(8);
  });
});

describe('mosaic event edit, show and delete (UC-41 FR-CA-03, AF-02, AF-03)', () => {
  it('given a weekly standup, when one occurrence is changed --this, then only it changes, and the calendar and show say so', async () => {
    // Arrange
    const { cli, added } = await withStandup();
    const occurrence = keyAt('2030-01-14', '09:00');

    // Act
    const edited = await editEvent(cli.services, quiet, {
      event: added.event.id.slice(0, 8),
      occurrence: '2030-01-14T09:00',
      this: true,
      title: 'Standup (late)',
      start: '2030-01-14T10:00',
      end: '2030-01-14T10:30',
    });
    const shown = await showEvent(cli.services, quiet, { event: added.event.id, occurrence });
    const listed = await calendar(cli.services, quiet, { from: '2030-01-07', to: '2030-01-21' });

    // Assert
    expect(edited.scope).toBe('occurrence');
    expect(edited.occurrence).toMatchObject({ occurrence, title: 'Standup (late)', changed: true });
    expect(formatEventSaved(edited)).toContain('Changed one occurrence of Standup.');
    expect(shown.occurrence).toMatchObject({ title: 'Standup (late)', changed: true });
    expect(formatEventShown(shown)).toContain('(changed on its own)');
    expect(listed.entries.map((entry) => [entry.kind, entry.title, entry.date, entry.time])).toEqual([
      ['event', 'Standup', '2030-01-07', '09:00'],
      ['event', 'Standup (late)', '2030-01-14', '10:00'],
      ['event', 'Standup', '2030-01-21', '09:00'],
    ]);
    expect(listed.entries[1]).toEqual({
      kind: 'event',
      id: added.event.id,
      title: 'Standup (late)',
      date: '2030-01-14',
      time: '10:00',
      start: localIso(zonedInstant('2030-01-14', '10:00', ZONE), ZONE),
      end: localIso(zonedInstant('2030-01-14', '10:30', ZONE), ZONE),
      allDay: false,
      place: 'Room 2',
      occurrence,
    });
    expect(formatCalendar(listed)).toContain('10:00–10:30');
  });

  it('given a weekly standup, when it is changed --series from one occurrence, then every occurrence moves, and without --occurrence the whole event changes', async () => {
    // Arrange
    const { cli, added } = await withStandup();

    // Act
    await editEvent(cli.services, quiet, {
      event: added.event.id,
      occurrence: keyAt('2030-01-14', '09:00'),
      series: true,
      start: '2030-01-14T08:30',
    });
    const renamed = await editEvent(cli.services, quiet, { event: added.event.id, title: 'Daily', remind: 'none' });
    const listed = await calendar(cli.services, quiet, { from: '2030-01-07', to: '2030-01-14' });

    // Assert
    expect(renamed.event).toMatchObject({ title: 'Daily', reminders: [] });
    expect(listed.entries.map((entry) => [entry.date, entry.time, entry.title])).toEqual([
      ['2030-01-07', '08:30', 'Daily'],
      ['2030-01-14', '08:30', 'Daily'],
    ]);
  });

  it('given a weekly standup, when one occurrence is deleted --this and then the event, then the occurrence is skipped, and the event goes to the Trash, whence it is restored', async () => {
    // Arrange
    const { cli, added } = await withStandup();

    // Act
    const removed = await deleteEvent(cli.services, quiet, {
      event: added.event.id,
      occurrence: '2030-01-14T09:00',
      this: true,
    });
    const skipped = await calendar(cli.services, quiet, { from: '2030-01-07', to: '2030-01-21' });
    const deleted = await deleteEvent(cli.services, quiet, { event: added.event.id });
    const trash = await listTrash(cli.services, quiet);
    const empty = await calendar(cli.services, quiet, { from: '2030-01-07', to: '2030-01-21' });
    const restored = await restoreFromTrash(cli.services, quiet, { entry: 'Standup' });

    // Assert
    expect(removed).toMatchObject({ scope: 'occurrence', occurrence: keyAt('2030-01-14', '09:00'), synced: true });
    expect(formatEventDeleted(removed)).toContain('Removed the occurrence of Standup');
    expect(skipped.entries.map((entry) => entry.date)).toEqual(['2030-01-07', '2030-01-21']);
    expect(deleted).toMatchObject({ scope: 'series', title: 'Standup', synced: true });
    expect(formatEventDeleted(deleted)).toContain('Moved the event Standup to the Trash');
    expect(trash.entries.map((entry) => [entry.kind, entry.path, entry.event])).toEqual([
      ['event', 'Standup', { date: '2030-01-07', time: '09:00', repeats: true }],
    ]);
    expect(formatTrash(trash)).toContain('Standup (event on 2030-01-07 at 09:00, repeating)');
    expect(empty.entries).toEqual([]);
    expect(restored).toMatchObject({ kind: 'event', path: 'Standup', synced: true });
    expect((await calendar(cli.services, quiet, { from: '2030-01-07', to: '2030-01-07' })).entries).toHaveLength(1);
  });

  it('given occurrences the event does not have, when one is named, then it is refused, exit 2', async () => {
    // Arrange
    const { cli, added } = await withStandup();

    // Act
    const refused = await refusalOf(() =>
      deleteEvent(cli.services, quiet, { event: added.event.id, occurrence: '2030-01-15T09:00', this: true }),
    );

    // Assert
    expect(refused).toBeInstanceOf(EventOccurrenceNotFoundError);
    expect(exitCodeFor('event-occurrence-not-found')).toBe(2);
    expect(exitCodeFor('event-not-found')).toBe(2);
    expect(exitCodeFor('event-ambiguous')).toBe(2);
  });

  it('given the whole event shown, when it repeats, then it says how, and its id', async () => {
    // Arrange
    const { cli, added } = await withStandup();

    // Act
    const shown = await showEvent(cli.services, quiet, { event: added.event.id });

    // Assert
    expect(formatEventShown(shown)).toBe(
      [
        'Standup',
        `  When: 2030-01-07 09:00–09:15`,
        '  Place: Room 2',
        '  Reminders: 10m before, 1h before',
        '  Notes: Bring the numbers',
        '  Repeats: Every week on Mon, until 2030-02-04',
        `  Id: ${added.event.id}`,
      ].join('\n'),
    );
  });
});

describe('the flags of mosaic event', () => {
  it('given reminders as written, when read, then each is minutes before the start; none is empty; anything else is a usage error', () => {
    // Arrange, Act and Assert
    expect(remindersOf('0, 10, 15m, 2h, 1d, 1w')).toEqual([0, 10, 15, 120, 1440, 10_080]);
    expect(remindersOf('none')).toEqual([]);
    expect(remindersOf(' ')).toEqual([]);
    expect(() => remindersOf('soon')).toThrow(UsageError);
  });

  it('given repeat flags, when read, then they make the form’s choice, a weekly one on the first day’s weekday unless --on says; flags that do not go together are usage errors', () => {
    // Arrange, Act and Assert
    expect(repeatOf({}, '2030-01-07')).toBeUndefined();
    expect(repeatOf({ repeat: 'none' }, null)).toBeNull();
    expect(repeatOf({ repeat: 'weekly' }, '2030-01-09')).toEqual({
      frequency: 'weekly',
      interval: 1,
      weekdays: ['wed'],
      ends: { kind: 'never' },
    });
    expect(repeatOf({ repeat: 'Weekly', on: 'mon,Friday', every: '2', count: '5' }, null)).toEqual({
      frequency: 'weekly',
      interval: 2,
      weekdays: ['mon', 'fri'],
      ends: { kind: 'after', count: 5 },
    });
    expect(repeatOf({ repeat: 'monthly', until: '2031-01-01' }, null)).toMatchObject({
      ends: { kind: 'on', date: '2031-01-01' },
    });
    expect(() => repeatOf({ every: '2' }, null)).toThrow(UsageError);
    expect(() => repeatOf({ repeat: 'none', count: '2' }, null)).toThrow(UsageError);
    expect(() => repeatOf({ repeat: 'hourly' }, null)).toThrow(UsageError);
    expect(() => repeatOf({ repeat: 'daily', on: 'mon' }, null)).toThrow(UsageError);
    expect(() => repeatOf({ repeat: 'daily', until: '2031-01-01', count: '2' }, null)).toThrow(UsageError);
    expect(() => repeatOf({ repeat: 'weekly', on: 'someday' }, null)).toThrow(UsageError);
  });

  it('given occurrences as written, when read, then a day, a local time or an original start name the same key; anything else is a usage error', () => {
    // Arrange, Act and Assert
    expect(occurrenceOf('2030-01-14', 'Europe/Lisbon')).toBe('2030-01-14');
    expect(occurrenceOf('2030-01-14T09:00', 'Europe/Lisbon')).toBe('2030-01-14T09:00:00.000Z');
    expect(occurrenceOf('2030-07-14T09:00', 'Europe/Lisbon')).toBe('2030-07-14T08:00:00.000Z');
    expect(occurrenceOf('2030-01-14T09:00:00.000Z', 'Asia/Tokyo')).toBe('2030-01-14T09:00:00.000Z');
    expect(occurrenceOf('2030-01-14T10:00+01:00', 'Asia/Tokyo')).toBe('2030-01-14T09:00:00.000Z');
    expect(() => occurrenceOf('next monday', 'UTC')).toThrow(UsageError);
  });

  it('given instants, when written on a clock, then each has its offset from UTC', () => {
    // Arrange, Act and Assert
    expect(localIso(Date.parse('2030-07-14T08:00:00.000Z'), 'Europe/Lisbon')).toBe('2030-07-14T09:00+01:00');
    expect(localIso(Date.parse('2030-01-14T14:00:00.000Z'), 'America/New_York')).toBe('2030-01-14T09:00-05:00');
    expect(localIso(Date.parse('2030-01-14T09:00:00.000Z'), 'Asia/Kolkata')).toBe('2030-01-14T14:30+05:30');
    expect(localIso(Date.parse('2030-01-14T09:00:00.000Z'), 'UTC')).toBe('2030-01-14T09:00+00:00');
  });

  it('given flags that do not go together, when an event is added or changed, then they are usage errors', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);

    // Act
    const refused = await Promise.all([
      refusalOf(() => addEvent(cli.services, quiet, { title: 'x', date: '2030-01-01', start: '2030-01-01T09:00' })),
      refusalOf(() => editEvent(cli.services, quiet, { event: 'x', this: true })),
      refusalOf(() => editEvent(cli.services, quiet, { event: 'x', occurrence: '2030-01-01' })),
      refusalOf(() =>
        deleteEvent(cli.services, quiet, { event: 'x', occurrence: '2030-01-01', this: true, series: true }),
      ),
    ]);

    // Assert
    expect(refused.every((error) => error instanceof UsageError)).toBe(true);
  });
});
