import { deviceTimeZone, VaultLockedError, wallClock, writeEventRecord, zonedInstant, type Events } from '@mosaic/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { StoreApi } from 'zustand/vanilla';

import { createEventFormStore, type EventFormState, type EventFormValues } from './event-form-store';
import { projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-41 in the app's store: the event's dialog, new from a day or a time slot, or open on an event or one of its
// occurrences; saving the form (steps 1 and 2) or the change of one occurrence or the whole series (AF-03), and deleting
// it to the Trash or one occurrence only (AF-02, AF-03). A refusal says why under its field (AF-01). The browser's
// permission to notify is asked when a reminder is set.

const devices: ProjectsDevice[] = [];

afterEach(() => {
  for (const device of devices.splice(0)) {
    device.close();
  }
});

const ZONE = deviceTimeZone();

/** The values of the form open. */
function valuesOf(store: StoreApi<EventFormState>): EventFormValues {
  const { open } = store.getState();
  if (open === null) {
    throw new Error('Nothing is open.');
  }
  return open.values;
}

async function deviceWithForm(options: { askPermission?: () => Promise<boolean> } = {}) {
  const device = await projectsDevice();
  devices.push(device);
  const onChanged = vi.fn();
  const onDeleted = vi.fn();
  const store = createEventFormStore({
    events: () => device.events,
    notifier: options.askPermission === undefined ? {} : { askPermission: options.askPermission },
    onChanged,
    onDeleted,
  });
  return { device, store, onChanged, onDeleted };
}

/** A weekly standup on Mondays from 7 January 2030 at 09:00 for 15 minutes, reminded 10 minutes before. */
async function standup(events: Events) {
  return events.create({
    title: 'Standup',
    start: '2030-01-07T09:00',
    end: '2030-01-07T09:15',
    place: 'Room 2',
    reminders: [10],
    repeat: { frequency: 'weekly', interval: 1, weekdays: ['mon'], ends: { kind: 'never' } },
  });
}

const keyAt = (date: string, time: string) => new Date(zonedInstant(date, time, ZONE)).toISOString();

function shown(occurrences: Awaited<ReturnType<Events['between']>>): string[] {
  return occurrences.map((each) => {
    const at = each.when.allDay
      ? `${each.when.date} all day`
      : Object.values(wallClock(each.when.start, ZONE)).join(' ');
    return `${at} ${each.title}`;
  });
}

describe('createEventFormStore: a new event (UC-41 steps 1 and 2)', () => {
  it('given a time slot, when a new event starts there, then the form is filled for an hour from it; on a day without a time, all day', async () => {
    // Arrange
    const { store } = await deviceWithForm();

    // Act
    store.getState().startNew({ date: '2030-01-07', time: '14:30' });
    const timed = store.getState().open;
    store.getState().startNew({ date: '2030-01-08', time: null });
    const allDay = store.getState().open;

    // Assert
    expect(timed).toMatchObject({
      eventId: null,
      occurrence: null,
      values: {
        title: '',
        allDay: false,
        start: '2030-01-07T14:30',
        end: '2030-01-07T15:30',
        reminders: [],
        repeat: null,
      },
    });
    expect(allDay?.values).toMatchObject({ allDay: true, date: '2030-01-08' });
  });

  it('given the form filled with a reminder and a weekly repeat, when saved, then the event is created, the permission to notify asked, and the calendar told', async () => {
    // Arrange
    const askPermission = vi.fn(() => Promise.resolve(true));
    const { device, store, onChanged } = await deviceWithForm({ askPermission });
    store.getState().startNew({ date: '2030-01-07', time: '09:00' });
    const values: EventFormValues = {
      ...valuesOf(store),
      title: 'Standup',
      end: '2030-01-07T09:15',
      reminders: [10],
      repeat: { frequency: 'weekly', interval: 1, weekdays: ['mon'], ends: { kind: 'after', count: 3 } },
    };

    // Act
    const saved = await store.getState().save(values, 'series');

    // Assert
    expect(saved).toBe(true);
    expect(askPermission).toHaveBeenCalledOnce();
    expect(onChanged).toHaveBeenCalledOnce();
    expect(store.getState().open).toBeNull();
    expect(shown(await device.events.between('2030-01-01', '2030-01-31'))).toEqual([
      '2030-01-07 09:00 Standup',
      '2030-01-14 09:00 Standup',
      '2030-01-21 09:00 Standup',
    ]);
  });

  it('given an empty title or an end before the start, when saved, then nothing is saved and the refusal is said under its field (AF-01)', async () => {
    // Arrange
    const askPermission = vi.fn(() => Promise.resolve(true));
    const { device, store } = await deviceWithForm({ askPermission });
    store.getState().startNew({ date: '2030-01-07', time: '09:00' });
    const values = valuesOf(store);

    // Act
    const untitled = await store.getState().save({ ...values, title: ' ' }, 'series');
    const titleProblem = store.getState().problem;
    await store.getState().save({ ...values, title: 'x', end: '2030-01-07T08:00' }, 'series');
    const endProblem = store.getState().problem;

    // Assert
    expect(untitled).toBe(false);
    expect(titleProblem).toEqual({ field: 'title', message: 'An event needs a title.' });
    expect(endProblem).toEqual({ field: 'end', message: 'The end must be after the start.' });
    expect(store.getState().open).not.toBeNull();
    expect(askPermission).not.toHaveBeenCalled();
    expect(await device.events.events()).toEqual([]);
  });
});

describe('createEventFormStore: an event open (UC-41 FR-CA-03, AF-02, AF-03)', () => {
  it('given an occurrence of a repeating event, when opened, then the form shows that occurrence and the repeat, and says it repeats', async () => {
    // Arrange
    const { device, store } = await deviceWithForm();
    const event = await standup(device.events);

    // Act
    await store.getState().openEvent(event.id, keyAt('2030-01-14', '09:00'));

    // Assert
    expect(store.getState().open).toMatchObject({
      eventId: event.id,
      occurrence: keyAt('2030-01-14', '09:00'),
      repeating: true,
      repeatText: 'Every week on Mon',
      values: {
        title: 'Standup',
        allDay: false,
        start: '2030-01-14T09:00',
        end: '2030-01-14T09:15',
        place: 'Room 2',
        reminders: [10],
        repeat: { frequency: 'weekly', interval: 1, weekdays: ['mon'], ends: { kind: 'never' } },
      },
    });
  });

  it('given an occurrence changed for this occurrence only, when saved, then only it changes', async () => {
    // Arrange
    const { device, store, onChanged } = await deviceWithForm();
    const event = await standup(device.events);
    await store.getState().openEvent(event.id, keyAt('2030-01-14', '09:00'));
    const values = valuesOf(store);

    // Act
    const saved = await store
      .getState()
      .save({ ...values, title: 'Late standup', start: '2030-01-14T10:00', end: '2030-01-14T10:15' }, 'this');

    // Assert
    expect(saved).toBe(true);
    expect(onChanged).toHaveBeenCalledOnce();
    expect(shown(await device.events.between('2030-01-07', '2030-01-21'))).toEqual([
      '2030-01-07 09:00 Standup',
      '2030-01-14 10:00 Late standup',
      '2030-01-21 09:00 Standup',
    ]);
  });

  it('given an occurrence changed for the whole series, when saved, then only what changed is sent, so a changed occurrence’s own title does not become the series’', async () => {
    // Arrange
    const { device, store } = await deviceWithForm();
    const event = await standup(device.events);
    await device.events.editOccurrence(event.id, keyAt('2030-01-14', '09:00'), { title: 'Late standup' });
    await store.getState().openEvent(event.id, keyAt('2030-01-14', '09:00'));
    const values = valuesOf(store);

    // Act
    await store.getState().save({ ...values, place: 'Room 4' }, 'series');

    // Assert
    expect((await device.events.between('2030-01-07', '2030-01-21')).map((each) => [each.title, each.place])).toEqual([
      ['Standup', 'Room 4'],
      ['Late standup', 'Room 2'],
      ['Standup', 'Room 4'],
    ]);
  });

  it('given a repeat changed on an occurrence, when saved for this occurrence only, then it is refused under the repeat', async () => {
    // Arrange
    const { device, store } = await deviceWithForm();
    const event = await standup(device.events);
    await store.getState().openEvent(event.id, keyAt('2030-01-14', '09:00'));
    const values = valuesOf(store);

    // Act
    const saved = await store.getState().save({ ...values, repeat: null }, 'this');

    // Assert
    expect(saved).toBe(false);
    expect(store.getState().problem?.field).toBe('repeat');
  });

  it('given an event whose rule the form cannot show, when opened and saved with another title, then it says Custom repeat and keeps the rule', async () => {
    // Arrange
    const { device, store } = await deviceWithForm();
    const rule = 'FREQ=MONTHLY;BYDAY=2MO';
    const id = crypto.randomUUID();
    await device.engine.save({
      itemId: id,
      kind: 'event',
      name: 'event',
      body: writeEventRecord(
        {
          title: 'Review',
          when: {
            allDay: false,
            start: zonedInstant('2030-01-14', '09:00', ZONE),
            end: zonedInstant('2030-01-14', '10:00', ZONE),
          },
          place: null,
          notes: null,
          reminders: [],
          repeat: { rule, timeZone: ZONE },
          exceptions: {},
          createdAt: Date.now(),
        },
        Date.now(),
      ),
    });
    await store.getState().openEvent(id, null);
    const opened = store.getState().open;

    // Act
    await store.getState().save({ ...valuesOf(store), title: 'Planning' }, 'series');

    // Assert
    expect(opened).toMatchObject({ repeatText: 'Custom repeat', values: { repeat: 'custom' } });
    expect(await device.events.event(id)).toMatchObject({ title: 'Planning', repeat: { rule } });
  });

  it('given an occurrence, when deleted for this occurrence only, then it is skipped; for the whole series, the event goes to the Trash', async () => {
    // Arrange
    const { device, store, onDeleted, onChanged } = await deviceWithForm();
    const event = await standup(device.events);
    await store.getState().openEvent(event.id, keyAt('2030-01-14', '09:00'));

    // Act
    await store.getState().remove('this');
    const skipped = shown(await device.events.between('2030-01-07', '2030-01-21'));
    await store.getState().openEvent(event.id, keyAt('2030-01-21', '09:00'));
    await store.getState().remove('series');

    // Assert
    expect(skipped).toEqual(['2030-01-07 09:00 Standup', '2030-01-21 09:00 Standup']);
    expect(onChanged).toHaveBeenCalledOnce();
    expect(onDeleted).toHaveBeenCalledOnce();
    expect(await device.events.between('2030-01-07', '2030-01-21')).toEqual([]);
    expect((await device.events.trashEntries()).map((entry) => entry.path)).toEqual(['Standup']);
    expect(store.getState().open).toBeNull();
  });

  it('given an event deleted on another device, when opened, then it says it is gone', async () => {
    // Arrange
    const { store } = await deviceWithForm();

    // Act
    await store.getState().openEvent('00000000-0000-4000-8000-000000000000', null);

    // Assert
    expect(store.getState()).toMatchObject({ gone: true, open: null });
  });

  it('given the vault locked, when saved, then it says to unlock it', async () => {
    // Arrange
    const events = { create: () => Promise.reject(new VaultLockedError()) } as unknown as Events;
    const store = createEventFormStore({ events: () => events, notifier: {} });
    store.getState().startNew({ date: '2030-01-07', time: '09:00' });

    // Act
    await store.getState().save({ ...valuesOf(store), title: 'x' }, 'series');

    // Assert
    expect(store.getState().problem).toEqual({
      field: null,
      message: "The vault's keys are not on this device: unlock the vault to change the calendar.",
    });
  });
});
