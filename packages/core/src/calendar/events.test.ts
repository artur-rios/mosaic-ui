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
import { TrashEntryNotFoundError } from '../trash/trash';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { EventFieldError } from './event-errors';
import { EVENT_KIND } from './event-records';
import {
  EventAmbiguousError,
  EventNotFoundError,
  EventOccurrenceNotFoundError,
  Events,
  type EventInput,
  type EventOccurrence,
} from './events';

// UC-41 (FR-CA-02 to FR-CA-05, FR-TR-01): the User creates, edits and deletes an event of Mosaic's calendar, with
// reminders and a repeat rule; an occurrence of a repeating event is changed or removed on its own (AF-03, the owner's
// decision of 2026-12-09), and the event is synced, merged field by field, and deleted to the Trash (AF-02).

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

const ZONE = 'Europe/Lisbon';

interface Device {
  events: Events;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
}

async function device(vault: UnlockedVault, clock: FakeClock, timeZone = ZONE): Promise<Device> {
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
  const events = new Events({ items: () => Promise.resolve(items), sync: engine, keys, clock, timeZone });
  return { events, engine, items };
}

/** Wednesday 9 December 2026, mid-morning in Lisbon (UTC+0 in winter). */
const NOW = new Date('2026-12-09T10:00:00.000Z');

async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(NOW);
  const laptop = await device(vault, clock);
  return { vault, clock, laptop };
}

const STANDUP: EventInput = {
  title: 'Standup',
  start: '2026-12-14T09:00',
  end: '2026-12-14T09:15',
  place: 'Room 2',
  reminders: [10],
  repeat: { frequency: 'weekly', interval: 1, weekdays: ['mon'], ends: { kind: 'never' } },
};

/** Each occurrence as `<day> <HH:MM or all day> <title>`, on the Lisbon clock, `changed` when changed on its own. */
function shown(occurrences: readonly EventOccurrence[]): string[] {
  return occurrences.map((each) => {
    const at = each.when.allDay
      ? `${each.when.date} all day`
      : new Date(each.when.start).toISOString().slice(0, 16).replace('T', ' ');
    return `${at} ${each.title}${each.changed ? ' (changed)' : ''}`;
  });
}

function refusal(work: () => unknown): Promise<EventFieldError> {
  return Promise.resolve()
    .then(work)
    .then(
      () => {
        throw new Error('it was not refused');
      },
      (error: unknown) => error as EventFieldError,
    );
}

describe('Events.create (UC-41 step 1 and 2, FR-CA-02)', () => {
  it('given a title, times, a place, notes and reminders, when an event is created, then it is saved as an event of the personal key with every field, and the calendar shows it on its day', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const event = await laptop.events.create({
      title: '  Dentist ',
      start: '2026-12-10T15:30',
      end: '2026-12-10T16:00',
      place: 'Rua Augusta 1',
      notes: 'Bring the X-rays',
      reminders: [60, 0, 60],
    });

    // Assert
    expect(event).toMatchObject({
      title: 'Dentist',
      when: {
        allDay: false,
        start: Date.parse('2026-12-10T15:30:00.000Z'),
        end: Date.parse('2026-12-10T16:00:00.000Z'),
      },
      place: 'Rua Augusta 1',
      notes: 'Bring the X-rays',
      reminders: [0, 60],
      repeat: null,
      repeatChoice: null,
    });
    const item = await laptop.items.get(event.id);
    expect(item?.kind).toBe(EVENT_KIND);
    expect(item?.name).toBe(EVENT_KIND);
    expect(shown(await laptop.events.between('2026-12-07', '2026-12-13'))).toEqual(['2026-12-10 15:30 Dentist']);
    expect(await laptop.events.between('2026-12-11', '2026-12-13')).toEqual([]);
  });

  it('given an all-day event that repeats weekly, when the calendar reads a range, then each occurrence in it shows, on its day (FR-CA-05)', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const event = await laptop.events.create({
      title: 'Bins out',
      allDay: true,
      date: '2026-12-09',
      repeat: { frequency: 'weekly', interval: 1, weekdays: ['wed'], ends: { kind: 'after', count: 3 } },
    });

    // Assert
    expect(event.repeat).toEqual({ rule: 'FREQ=WEEKLY;BYDAY=WE;COUNT=3', timeZone: ZONE });
    expect(event.repeatChoice).toEqual({
      frequency: 'weekly',
      interval: 1,
      weekdays: ['wed'],
      ends: { kind: 'after', count: 3 },
    });
    expect(shown(await laptop.events.between('2026-12-01', '2027-01-31'))).toEqual([
      '2026-12-09 all day Bins out',
      '2026-12-16 all day Bins out',
      '2026-12-23 all day Bins out',
    ]);
    expect((await laptop.events.between('2026-12-15', '2026-12-16')).map((each) => each.occurrence)).toEqual([
      '2026-12-16',
    ]);
  });

  it('given an empty title, an end not after the start, missing or invalid times, or a reminder out of bounds, when the event is created, then it is refused saying why under that field, and nothing is saved (AF-01)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const timed = { title: 'Lunch', start: '2026-12-10T12:00', end: '2026-12-10T13:00' };

    // Act
    const refused = await Promise.all([
      refusal(() => laptop.events.create({ ...timed, title: '   ' })),
      refusal(() => laptop.events.create({ ...timed, title: 'x'.repeat(201) })),
      refusal(() => laptop.events.create({ ...timed, end: '2026-12-10T12:00' })),
      refusal(() => laptop.events.create({ ...timed, end: '2026-12-10T11:00' })),
      refusal(() => laptop.events.create({ title: 'Lunch', start: '2026-12-10T12:00' })),
      refusal(() => laptop.events.create({ ...timed, start: '2026-12-10 12:00' })),
      refusal(() => laptop.events.create({ title: 'Lunch', allDay: true })),
      refusal(() => laptop.events.create({ title: 'Lunch', allDay: true, date: '2026-02-30' })),
      refusal(() => laptop.events.create({ ...timed, reminders: [-1] })),
      refusal(() => laptop.events.create({ ...timed, reminders: [40_321] })),
    ]);

    // Assert
    expect(refused.map((error) => [error.code, error.field])).toEqual([
      ['event-title-required', 'title'],
      ['event-title-too-long', 'title'],
      ['event-end-not-after-start', 'end'],
      ['event-end-not-after-start', 'end'],
      ['event-times-required', 'end'],
      ['event-date-invalid', 'start'],
      ['event-times-required', 'date'],
      ['event-date-invalid', 'date'],
      ['event-reminder-invalid', 'reminders'],
      ['event-reminder-invalid', 'reminders'],
    ]);
    expect(refused.every((error) => error instanceof EventFieldError)).toBe(true);
    expect(await laptop.items.ofKind(EVENT_KIND)).toEqual([]);
  });

  it('given an agent device, when it creates an event, then it is refused: the calendar is a full device’s (§7)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const events = new Events({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: {
        requireFullDevice: (refusal: string) => Promise.reject(new AgentDeviceRefusedError(refusal)),
      },
      timeZone: ZONE,
    });

    // Act
    const refused = await events.create(STANDUP).catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(AgentDeviceRefusedError);
    expect((refused as Error).message).toBe('An agent device cannot use the calendar. Use a full device.');
  });
});

describe('Events.find (UC-41)', () => {
  it('given events, when one is named by its id or the start of it, then it is found; a start two share, or none, is refused', async () => {
    // Arrange
    const { laptop } = await setUp();
    let next = 0;
    const ids = ['aaaa1111-1111-4000-8000-000000000000', 'aaaa1111-2222-4000-8000-000000000000'];
    const events = new Events({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: () => Promise.resolve() },
      timeZone: ZONE,
      newId: () => ids[next++] ?? crypto.randomUUID(),
    });
    await events.create({ ...STANDUP, repeat: null });
    await events.create({ ...STANDUP, title: 'Retro', repeat: null });

    // Act and Assert
    expect((await events.find('aaaa1111-2')).title).toBe('Retro');
    expect((await events.find(' AAAA1111-1111-4000-8000-000000000000 ')).title).toBe('Standup');
    await expect(events.find('aaaa1111')).rejects.toBeInstanceOf(EventAmbiguousError);
    await expect(events.find('aaaa1111')).rejects.toMatchObject({
      matches: [
        { id: 'aaaa1111-1111-4000-8000-000000000000', kind: 'event', title: 'Standup' },
        { id: 'aaaa1111-2222-4000-8000-000000000000', kind: 'event', title: 'Retro' },
      ],
    });
    await expect(events.find('aaaa')).rejects.toMatchObject({ code: 'id-prefix-too-short' });
    await expect(events.find('bbbb')).rejects.toBeInstanceOf(EventNotFoundError);
    await expect(events.find('')).rejects.toBeInstanceOf(EventNotFoundError);
  });
});

describe('Events.editOccurrence and Events.deleteOccurrence (UC-41 AF-03)', () => {
  it('given a weekly standup, when one occurrence is changed on its own, then only that one has its title, time and place, and the others stay as the series says', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create(STANDUP);

    // Act
    const changed = await laptop.events.editOccurrence(event.id, '2026-12-21T09:00:00.000Z', {
      title: 'Standup (late)',
      start: '2026-12-21T10:00',
      end: '2026-12-21T10:30',
      place: null,
      reminders: [5],
    });

    // Assert
    expect(changed).toMatchObject({
      eventId: event.id,
      occurrence: '2026-12-21T09:00:00.000Z',
      title: 'Standup (late)',
      place: null,
      reminders: [5],
      changed: true,
      repeating: true,
    });
    expect(shown(await laptop.events.between('2026-12-14', '2027-01-04'))).toEqual([
      '2026-12-14 09:00 Standup',
      '2026-12-21 10:00 Standup (late) (changed)',
      '2026-12-28 09:00 Standup',
      '2027-01-04 09:00 Standup',
    ]);
  });

  it('given an occurrence moved to another week, when the calendar reads either week, then it shows where it was moved to, and not where it was', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create(STANDUP);

    // Act
    await laptop.events.editOccurrence(event.id, '2026-12-28T09:00:00.000Z', {
      start: '2027-01-08T09:00',
      end: '2027-01-08T09:15',
    });

    // Assert
    expect(shown(await laptop.events.between('2026-12-28', '2027-01-03'))).toEqual([]);
    expect(shown(await laptop.events.between('2027-01-04', '2027-01-10'))).toEqual([
      '2027-01-04 09:00 Standup',
      '2027-01-08 09:00 Standup (changed)',
    ]);
  });

  it('given an occurrence removed on its own, when the calendar reads its week, then it is skipped and the event is not in the Trash', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create(STANDUP);

    // Act
    await laptop.events.deleteOccurrence(event.id, '2026-12-21T09:00:00.000Z');

    // Assert
    expect(shown(await laptop.events.between('2026-12-14', '2026-12-28'))).toEqual([
      '2026-12-14 09:00 Standup',
      '2026-12-28 09:00 Standup',
    ]);
    expect(await laptop.events.trashEntries()).toEqual([]);
    await expect(laptop.events.deleteOccurrence(event.id, '2026-12-21T09:00:00.000Z')).rejects.toBeInstanceOf(
      EventOccurrenceNotFoundError,
    );
  });

  it('given occurrences that are not the event’s, an event that does not repeat, or a repeat changed on one occurrence, when one is changed, then it is refused', async () => {
    // Arrange
    const { laptop } = await setUp();
    const weekly = await laptop.events.create(STANDUP);
    const once = await laptop.events.create({ ...STANDUP, repeat: null });

    // Act
    const refused = await Promise.all([
      laptop.events.editOccurrence(weekly.id, '2026-12-15T09:00:00.000Z', { title: 'x' }).catch((e: unknown) => e),
      laptop.events.editOccurrence(once.id, '2026-12-14T09:00:00.000Z', { title: 'x' }).catch((e: unknown) => e),
      laptop.events
        .editOccurrence(weekly.id, '2026-12-21T09:00:00.000Z', {
          repeat: { frequency: 'daily', interval: 1, weekdays: [], ends: { kind: 'never' } },
        })
        .catch((e: unknown) => e),
      laptop.events.editOccurrence(weekly.id, '2026-12-21T09:00:00.000Z', { title: '' }).catch((e: unknown) => e),
    ]);

    // Assert
    expect(refused[0]).toBeInstanceOf(EventOccurrenceNotFoundError);
    expect(refused[1]).toBeInstanceOf(EventOccurrenceNotFoundError);
    expect((refused[2] as EventFieldError).code).toBe('event-occurrence-repeat');
    expect((refused[3] as EventFieldError).code).toBe('event-title-required');
  });
});

describe('Events.edit (UC-41 step 1, FR-CA-03): the whole series', () => {
  it('given a series with a changed and a removed occurrence, when its title and place change, then every occurrence follows but the changed one, which keeps its own, and the removed one stays removed', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create(STANDUP);
    await laptop.events.editOccurrence(event.id, '2026-12-21T09:00:00.000Z', { title: 'Standup (late)' });
    await laptop.events.deleteOccurrence(event.id, '2026-12-28T09:00:00.000Z');

    // Act
    const edited = await laptop.events.edit(event.id, { title: 'Daily sync', place: 'Room 5' });

    // Assert
    expect(edited.place).toBe('Room 5');
    expect(shown(await laptop.events.between('2026-12-14', '2027-01-04'))).toEqual([
      '2026-12-14 09:00 Daily sync',
      '2026-12-21 09:00 Standup (late) (changed)',
      '2027-01-04 09:00 Daily sync',
    ]);
  });

  it('given a series whose repeat changes to more days, when it is saved, then the exceptions whose occurrence still exists are kept, and the others are dropped', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create(STANDUP);
    await laptop.events.deleteOccurrence(event.id, '2026-12-21T09:00:00.000Z');

    // Act: Mondays and Wednesdays now; the removed Monday stays removed.
    await laptop.events.edit(event.id, {
      repeat: { frequency: 'weekly', interval: 1, weekdays: ['mon', 'wed'], ends: { kind: 'never' } },
    });
    const kept = shown(await laptop.events.between('2026-12-14', '2026-12-27'));
    // The series moves to 10:00: the removed Monday moves with it, and stays removed.
    await laptop.events.edit(event.id, { start: '2026-12-14T10:00' });
    const moved = shown(await laptop.events.between('2026-12-14', '2026-12-27'));

    // Assert
    expect(kept).toEqual(['2026-12-14 09:00 Standup', '2026-12-16 09:00 Standup', '2026-12-23 09:00 Standup']);
    expect(moved).toEqual(['2026-12-14 10:00 Standup', '2026-12-16 10:00 Standup', '2026-12-23 10:00 Standup']);
    expect((await laptop.events.event(event.id))?.when).toEqual({
      allDay: false,
      start: Date.parse('2026-12-14T10:00:00.000Z'),
      end: Date.parse('2026-12-14T10:15:00.000Z'),
    });
  });

  it('given a series with a changed and a removed occurrence, when its time moves, then both exceptions move with it: the removed one stays removed, and the changed one keeps its changes, named by its new start (the owner’s decision of 2026-12-09)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create(STANDUP);
    await laptop.events.editOccurrence(event.id, '2026-12-21T09:00:00.000Z', { title: 'Standup (late)' });
    await laptop.events.deleteOccurrence(event.id, '2026-12-28T09:00:00.000Z');

    // Act
    await laptop.events.edit(event.id, { start: '2026-12-14T10:00', end: '2026-12-14T10:15' });

    // Assert: the changed occurrence keeps its own title and times; it is named by the series' new start.
    expect(shown(await laptop.events.between('2026-12-14', '2027-01-04'))).toEqual([
      '2026-12-14 10:00 Standup',
      '2026-12-21 09:00 Standup (late) (changed)',
      '2027-01-04 10:00 Standup',
    ]);
    const renamed = await laptop.events.editOccurrence(event.id, '2026-12-21T10:00:00.000Z', { place: 'Room 9' });
    expect(renamed).toMatchObject({ title: 'Standup (late)', place: 'Room 9', changed: true });
    await expect(
      laptop.events.editOccurrence(event.id, '2026-12-21T09:00:00.000Z', { title: 'x' }),
    ).rejects.toBeInstanceOf(EventOccurrenceNotFoundError);
  });

  it('given a series with a removed occurrence, when it becomes all day, then the exception names no occurrence any more and is dropped, as when the repeat itself changes', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create(STANDUP);
    await laptop.events.deleteOccurrence(event.id, '2026-12-21T09:00:00.000Z');

    // Act
    await laptop.events.edit(event.id, { allDay: true });
    await laptop.events.edit(event.id, { allDay: false, start: '2026-12-14T09:00', end: '2026-12-14T09:15' });

    // Assert
    expect(shown(await laptop.events.between('2026-12-14', '2026-12-27'))).toEqual([
      '2026-12-14 09:00 Standup',
      '2026-12-21 09:00 Standup',
    ]);
  });

  it('given an event, when it becomes all day and back, or stops repeating, then its times follow and only what changed is written', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const event = await laptop.events.create(STANDUP);

    // Act
    const allDay = await laptop.events.edit(event.id, { allDay: true });
    clock.advance(1000);
    const timed = await laptop.events.edit(event.id, { allDay: false, start: '2026-12-15T08:00' });
    const once = await laptop.events.edit(event.id, { repeat: null, reminders: [] });
    const same = await laptop.events.edit(event.id, { title: 'Standup' });

    // Assert
    expect(allDay.when).toEqual({ allDay: true, date: '2026-12-14' });
    expect(timed.when).toEqual({
      allDay: false,
      start: Date.parse('2026-12-15T08:00:00.000Z'),
      end: Date.parse('2026-12-15T09:00:00.000Z'),
    });
    expect(once.repeat).toBeNull();
    expect(once.reminders).toEqual([]);
    expect(same).toEqual(once);
    await expect(laptop.events.edit(event.id, { end: '2026-12-15T07:00' })).rejects.toMatchObject({
      code: 'event-end-not-after-start',
    });
    await expect(laptop.events.edit('nope', { title: 'x' })).rejects.toBeInstanceOf(EventNotFoundError);
  });
});

describe('Events.editSeriesFrom (UC-41 AF-03): the whole series, from one of its occurrences', () => {
  it('given a weekly standup opened on one occurrence, when its time changes for the whole series, then every occurrence moves to that time', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create(STANDUP);

    // Act
    const edited = await laptop.events.editSeriesFrom(event.id, '2026-12-21T09:00:00.000Z', {
      start: '2026-12-21T10:00',
      end: '2026-12-21T10:30',
      title: 'Later standup',
    });

    // Assert
    expect(edited.when).toEqual({
      allDay: false,
      start: Date.parse('2026-12-14T10:00:00.000Z'),
      end: Date.parse('2026-12-14T10:30:00.000Z'),
    });
    expect(shown(await laptop.events.between('2026-12-14', '2026-12-27'))).toEqual([
      '2026-12-14 10:00 Later standup',
      '2026-12-21 10:00 Later standup',
    ]);
  });

  it('given a weekly standup opened on one occurrence, when it moves a day later for the whole series, then the series moves a day too, its weekday with it', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create(STANDUP);

    // Act
    const edited = await laptop.events.editSeriesFrom(event.id, '2026-12-21T09:00:00.000Z', {
      start: '2026-12-22T09:00',
    });

    // Assert
    expect(edited.repeatChoice?.weekdays).toEqual(['tue']);
    expect(shown(await laptop.events.between('2026-12-14', '2026-12-27'))).toEqual([
      '2026-12-15 09:00 Standup',
      '2026-12-22 09:00 Standup',
    ]);
  });

  it('given a weekly standup with a removed occurrence, when it moves a day later for the whole series, then the removed one moves a day too and stays removed', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create(STANDUP);
    await laptop.events.deleteOccurrence(event.id, '2026-12-28T09:00:00.000Z');

    // Act
    await laptop.events.editSeriesFrom(event.id, '2026-12-21T09:00:00.000Z', { start: '2026-12-22T09:00' });

    // Assert
    expect(shown(await laptop.events.between('2026-12-14', '2027-01-06'))).toEqual([
      '2026-12-15 09:00 Standup',
      '2026-12-22 09:00 Standup',
      '2027-01-05 09:00 Standup',
    ]);
  });

  it('given an all-day series with a changed occurrence, when it moves two days later for the whole series, then the changed one moves with it; one that lands past the series’ end is dropped', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create({
      title: 'Bins out',
      allDay: true,
      date: '2026-12-09',
      repeat: { frequency: 'weekly', interval: 1, weekdays: ['wed'], ends: { kind: 'on', date: '2026-12-31' } },
    });
    await laptop.events.editOccurrence(event.id, '2026-12-16', { title: 'Bins and glass' });
    await laptop.events.deleteOccurrence(event.id, '2026-12-30');

    // Act
    await laptop.events.editSeriesFrom(event.id, '2026-12-09', { date: '2026-12-11' });
    await laptop.events.editSeriesFrom(event.id, '2026-12-11', { date: '2026-12-09' });

    // Assert: the 30th moved to 1 January, past the end, and was dropped; moved back, the 30th shows again.
    expect(shown(await laptop.events.between('2026-12-07', '2027-01-03'))).toEqual([
      '2026-12-09 all day Bins out',
      '2026-12-16 all day Bins and glass (changed)',
      '2026-12-23 all day Bins out',
      '2026-12-30 all day Bins out',
    ]);
  });

  it('given an all-day series opened on one occurrence, when it moves two days later for the whole series, then the series moves two days', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create({
      title: 'Bins out',
      allDay: true,
      date: '2026-12-09',
      repeat: { frequency: 'daily', interval: 7, weekdays: [], ends: { kind: 'never' } },
    });

    // Act
    const edited = await laptop.events.editSeriesFrom(event.id, '2026-12-16', { date: '2026-12-18' });

    // Assert
    expect(edited.when).toEqual({ allDay: true, date: '2026-12-11' });
    await expect(laptop.events.editSeriesFrom(event.id, '2026-12-17', { title: 'x' })).rejects.toBeInstanceOf(
      EventOccurrenceNotFoundError,
    );
  });
});

describe('Events across devices (UC-41 step 2, FR-SY-06)', () => {
  it('given two devices offline that change two occurrences of one series, when both sync, then both changes are kept on both', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const event = await laptop.events.create(STANDUP);
    await laptop.engine.sync();
    await phone.engine.sync();

    // Act
    clock.advance(1000);
    await laptop.events.editOccurrence(event.id, '2026-12-21T09:00:00.000Z', { title: 'Standup (laptop)' });
    clock.advance(1000);
    await phone.events.deleteOccurrence(event.id, '2026-12-28T09:00:00.000Z');
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    const expected = [
      '2026-12-14 09:00 Standup',
      '2026-12-21 09:00 Standup (laptop) (changed)',
      '2027-01-04 09:00 Standup',
    ];
    expect(shown(await laptop.events.between('2026-12-14', '2027-01-04'))).toEqual(expected);
    expect(shown(await phone.events.between('2026-12-14', '2027-01-04'))).toEqual(expected);
  });

  it('given two devices offline that change the same occurrence, when both sync, then the later change is the occurrence on both', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const event = await laptop.events.create(STANDUP);
    await laptop.engine.sync();
    await phone.engine.sync();

    // Act
    clock.advance(1000);
    await laptop.events.editOccurrence(event.id, '2026-12-21T09:00:00.000Z', { title: 'Earlier change' });
    clock.advance(1000);
    await phone.events.editOccurrence(event.id, '2026-12-21T09:00:00.000Z', { place: 'Later place' });
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const each of [laptop, phone]) {
      const occurrence = await each.events.occurrence(event.id, '2026-12-21T09:00:00.000Z');
      expect(occurrence).toMatchObject({ title: 'Standup', place: 'Later place', changed: true });
    }
  });
});

describe('Events in the Trash (UC-41 AF-02, FR-TR-01, UC-50 to UC-52)', () => {
  it('given an event, when it is deleted, then it leaves the calendar for the Trash, an entry of its own under its title, and is restored back onto the calendar', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const event = await laptop.events.create(STANDUP);

    // Act
    const deleted = await laptop.events.delete(event.id);
    const listed = await laptop.events.trashEntries();
    const gone = await laptop.events.between('2026-12-14', '2026-12-20');
    clock.advance(60_000);
    const restored = await laptop.events.restoreFromTrash(event.id);

    // Assert
    expect(deleted.trashedAt).toEqual(NOW);
    expect(listed).toEqual([
      {
        id: event.id,
        kind: EVENT_KIND,
        path: 'Standup',
        trashedAt: NOW,
        files: [],
        folders: [],
        items: [{ itemId: event.id, kind: EVENT_KIND, path: 'Standup' }],
        event: { date: '2026-12-14', time: '09:00', repeats: true },
      },
    ]);
    expect(gone).toEqual([]);
    expect(restored).toMatchObject({ event: { id: event.id, title: 'Standup' }, trashedAt: NOW });
    expect(shown(await laptop.events.between('2026-12-14', '2026-12-20'))).toEqual(['2026-12-14 09:00 Standup']);
    expect(await laptop.events.trashEntries()).toEqual([]);
  });

  it('given an event in the Trash, when it is deleted permanently, then it leaves the Trash and waits to be deleted from the remote; one not in the Trash is not found', async () => {
    // Arrange
    const { laptop } = await setUp();
    const event = await laptop.events.create(STANDUP);
    await laptop.engine.sync();
    await laptop.events.delete(event.id);

    // Act
    const deleted = await laptop.events.deleteFromTrash(event.id);

    // Assert
    expect(deleted.waiting).toBe(1);
    expect(await laptop.events.trashEntries()).toEqual([]);
    await expect(laptop.events.restoreFromTrash(event.id)).rejects.toBeInstanceOf(TrashEntryNotFoundError);
    await expect(laptop.events.deleteFromTrash(event.id)).rejects.toBeInstanceOf(TrashEntryNotFoundError);
    await expect(laptop.events.delete('nope')).rejects.toBeInstanceOf(EventNotFoundError);
  });
});

describe('Events.remindersBetween (UC-41 step 2 and 3, FR-CA-04)', () => {
  it('given events with reminders, an all-day one and a changed occurrence, when the reminders of a window are read, then each is at its offset before its occurrence’s start, the all-day one before its day’s start on this device', async () => {
    // Arrange
    const { laptop } = await setUp();
    const standup = await laptop.events.create(STANDUP);
    await laptop.events.editOccurrence(standup.id, '2026-12-21T09:00:00.000Z', { reminders: [30, 0] });
    const day = await laptop.events.create({ title: 'Holiday', allDay: true, date: '2026-12-21', reminders: [60] });
    await laptop.events.create({ title: 'No reminders', start: '2026-12-21T08:00', end: '2026-12-21T09:00' });

    // Act
    const reminders = await laptop.events.remindersBetween(
      Date.parse('2026-12-20T00:00:00.000Z'),
      Date.parse('2026-12-22T00:00:00.000Z'),
    );

    // Assert
    expect(reminders.map((each) => [new Date(each.at).toISOString(), each.title, each.occurrence])).toEqual([
      ['2026-12-20T23:00:00.000Z', 'Holiday', null],
      ['2026-12-21T08:30:00.000Z', 'Standup', '2026-12-21T09:00:00.000Z'],
      ['2026-12-21T09:00:00.000Z', 'Standup', '2026-12-21T09:00:00.000Z'],
    ]);
    expect(reminders[0]?.key).toBe(`${day.id}|2026-12-21|${String(Date.parse('2026-12-20T23:00:00.000Z'))}`);
  });
});
