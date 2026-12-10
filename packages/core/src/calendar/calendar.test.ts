import { describe, expect, it } from 'vitest';

import type { Project } from '../projects/projects';
import type { DatedTask, Task } from '../projects/work-items';
import { FakeClock } from '../testing/fake-clock';
import type { EventOccurrence } from './events';
import type { SubscribedEventOccurrence } from './subscriptions';
import {
  Calendar,
  CalendarDateInvalidError,
  CalendarEntryNotMovableError,
  CalendarRangeInvalidError,
  checkCalendarRange,
  isReschedulable,
  type CalendarEntry,
  type CalendarOptions,
} from './calendar';

// UC-40: the calendar's entries for a range of days, one kind beside the other, for the app and `mosaic calendar`
// alike. The work items with a due date are the first kind (FR-CA-06); Mosaic's events (UC-41) and the subscribed
// calendars' events (UC-43) are added beside them.

const HOME: Project = {
  id: 'p1',
  kind: 'Normal',
  name: 'Home',
  key: 'home',
  contentKeyId: 'k1',
  inbox: false,
  createdAt: 0,
  openWorkItems: 2,
};

function dated(title: string, dueDate: string, dueTime: string | null, done = false): DatedTask {
  return { task: { id: `id-${title}`, title, dueDate, dueTime, done } as Task, project: HOME };
}

function options(overrides: Partial<CalendarOptions> = {}) {
  const asked: string[] = [];
  const base: CalendarOptions = {
    workItems: () => ({
      dueBetween: (from: string, to: string) => {
        asked.push(`${from}..${to}`);
        return Promise.resolve([
          dated('Pay rent', '2026-12-08', '18:00'),
          dated('Fix the tap', '2026-12-09', null, true),
        ]);
      },
      rescheduleTask: (id: string, date: string) => {
        asked.push(`move ${id} to ${date}`);
        return Promise.resolve({ id, title: 'Pay rent', dueDate: date, dueTime: '18:00', done: false } as Task);
      },
    }),
    clock: new FakeClock(new Date('2026-12-08T23:30:00.000Z')),
    timeZone: 'UTC',
    ...overrides,
  };
  return { base, asked };
}

describe('Calendar (UC-40)', () => {
  it('given work items due in a range, when its entries are read, then each is a work-item entry on its due date, at its time, with its title, project and done state', async () => {
    // Arrange
    const { base, asked } = options();

    // Act
    const entries = await new Calendar(base).entries('2026-12-07', '2026-12-13');

    // Assert
    expect(asked).toEqual(['2026-12-07..2026-12-13']);
    expect(entries.map((entry) => (entry.kind === 'work-item' ? { ...entry, task: entry.task.title } : entry))).toEqual(
      [
        {
          kind: 'work-item',
          id: 'id-Pay rent',
          title: 'Pay rent',
          date: '2026-12-08',
          time: '18:00',
          done: false,
          task: 'Pay rent',
          project: HOME,
        },
        {
          kind: 'work-item',
          id: 'id-Fix the tap',
          title: 'Fix the tap',
          date: '2026-12-09',
          time: null,
          done: true,
          task: 'Fix the tap',
          project: HOME,
        },
      ],
    );
  });

  it('given entries of one day with and without a time, when they are read, then they come by date, the all-day ones first, then by time, then by title', async () => {
    // Arrange
    const { base } = options({
      workItems: () => ({
        dueBetween: () =>
          Promise.resolve([
            dated('b late', '2026-12-08', '19:00'),
            dated('next day', '2026-12-09', null),
            dated('all day', '2026-12-08', null),
            dated('a late', '2026-12-08', '19:00'),
            dated('early', '2026-12-08', '07:15'),
          ]),
        rescheduleTask: () => Promise.reject(new Error('no')),
      }),
    });

    // Act
    const entries = await new Calendar(base).entries('2026-12-01', '2026-12-31');

    // Assert
    expect(entries.map(({ title }) => title)).toEqual(['all day', 'early', 'a late', 'b late', 'next day']);
  });

  it('given a range of one day, when its entries are read, then that day is asked', async () => {
    // Arrange
    const { base, asked } = options();

    // Act
    await new Calendar(base).entries('2026-12-08', '2026-12-08');

    // Assert
    expect(asked).toEqual(['2026-12-08..2026-12-08']);
  });

  it('given a range whose end is before its start, when its entries are read, then it is refused and nothing is read', async () => {
    // Arrange
    const { base, asked } = options();

    // Act
    const reading = new Calendar(base).entries('2026-12-09', '2026-12-08');

    // Assert
    await expect(reading).rejects.toBeInstanceOf(CalendarRangeInvalidError);
    await expect(reading).rejects.toMatchObject({ code: 'calendar-range-invalid' });
    expect(asked).toEqual([]);
  });

  it.each(['2026-13-01', '2026-02-30', '9 December', '', '2026-1-1'])(
    'given the day %j, which is not a day of the calendar written YYYY-MM-DD, when a range starts or ends on it, then it is refused',
    (day) => {
      // Arrange
      const valid = '2026-12-08';

      // Act
      const asStart = () => {
        checkCalendarRange(day, valid);
      };
      const asEnd = () => {
        checkCalendarRange(valid, day);
      };

      // Assert
      expect(asStart).toThrow(CalendarDateInvalidError);
      expect(asEnd).toThrow(CalendarDateInvalidError);
    },
  );

  it.each([
    ['Pacific/Auckland', '2026-12-09'],
    ['UTC', '2026-12-08'],
    ['America/Los_Angeles', '2026-12-08'],
  ])(
    'given the device’s calendar in %s at 23:30 UTC on 8 December, when today is asked, then it is %s',
    (timeZone, expected) => {
      // Arrange
      const { base } = options({ timeZone });

      // Act
      const today = new Calendar(base).today();

      // Assert
      expect(today).toBe(expected);
    },
  );

  it('given the clock passing midnight on the device’s calendar, when today is asked again, then it is the new day', () => {
    // Arrange
    const clock = new FakeClock(new Date('2026-12-08T10:59:00.000Z'));
    const { base } = options({ clock, timeZone: 'Pacific/Auckland' });
    const calendar = new Calendar(base);
    const before = calendar.today();

    // Act
    clock.advance(2 * 60_000);
    const after = calendar.today();

    // Assert
    expect([before, after]).toEqual(['2026-12-08', '2026-12-09']);
  });

  it('given events of Mosaic’s calendar beside work items, when a range is read, then each occurrence is an event entry on its day and time on this device’s clock, with its end, place and occurrence, in the calendar’s order (UC-41, FR-CA-05)', async () => {
    // Arrange
    const standup: EventOccurrence = {
      eventId: 'e1',
      occurrence: '2026-12-08T09:00:00.000Z',
      title: 'Standup',
      when: {
        allDay: false,
        start: Date.parse('2026-12-08T09:00:00.000Z'),
        end: Date.parse('2026-12-08T09:30:00.000Z'),
      },
      place: 'Room 2',
      notes: null,
      reminders: [10],
      changed: false,
      repeating: true,
    };
    const holiday: EventOccurrence = {
      eventId: 'e2',
      occurrence: null,
      title: 'Holiday',
      when: { allDay: true, date: '2026-12-08' },
      place: null,
      notes: null,
      reminders: [],
      changed: false,
      repeating: false,
    };
    const party: EventOccurrence = {
      ...holiday,
      eventId: 'e3',
      title: 'Party',
      when: {
        allDay: false,
        start: Date.parse('2026-12-08T22:00:00.000Z'),
        end: Date.parse('2026-12-09T02:00:00.000Z'),
      },
    };
    const asked: string[] = [];
    const { base } = options({
      timeZone: 'Europe/Lisbon',
      events: () => ({
        between: (from: string, to: string) => {
          asked.push(`${from}..${to}`);
          return Promise.resolve([party, standup, holiday]);
        },
      }),
    });

    // Act
    const entries = await new Calendar(base).entries('2026-12-07', '2026-12-13');

    // Assert
    expect(asked).toEqual(['2026-12-07..2026-12-13']);
    expect(entries.map((entry) => [entry.kind, entry.title, entry.date, entry.time])).toEqual([
      ['event', 'Holiday', '2026-12-08', null],
      ['event', 'Standup', '2026-12-08', '09:00'],
      ['work-item', 'Pay rent', '2026-12-08', '18:00'],
      ['event', 'Party', '2026-12-08', '22:00'],
      ['work-item', 'Fix the tap', '2026-12-09', null],
    ]);
    expect(entries[1]).toEqual({
      kind: 'event',
      id: 'e1',
      title: 'Standup',
      date: '2026-12-08',
      time: '09:00',
      until: '09:30',
      allDay: false,
      place: 'Room 2',
      occurrence: '2026-12-08T09:00:00.000Z',
      event: standup,
    });
    expect(entries[0]).toMatchObject({ kind: 'event', allDay: true, until: null, occurrence: null });
    expect(entries[3]).toMatchObject({ kind: 'event', until: '24:00' });
  });

  it('given a device in another zone, when an event is read, then it is on the day and at the time that device’s clock shows', async () => {
    // Arrange
    const call: EventOccurrence = {
      eventId: 'e1',
      occurrence: null,
      title: 'Call',
      when: {
        allDay: false,
        start: Date.parse('2026-12-08T23:30:00.000Z'),
        end: Date.parse('2026-12-09T00:00:00.000Z'),
      },
      place: null,
      notes: null,
      reminders: [],
      changed: false,
      repeating: false,
    };
    const { base } = options({
      timeZone: 'Pacific/Auckland',
      workItems: () => ({
        dueBetween: () => Promise.resolve([]),
        rescheduleTask: () => Promise.reject(new Error('no')),
      }),
      events: () => ({ between: () => Promise.resolve([call]) }),
    });

    // Act
    const entries = await new Calendar(base).entries('2026-12-09', '2026-12-09');

    // Assert
    expect(entries.map(({ date, time }) => `${date} ${String(time)}`)).toEqual(['2026-12-09 12:30']);
    expect(entries[0]).toMatchObject({ until: '13:00' });
  });
});

describe('the subscribed calendars’ events (UC-43, FR-CA-09, FR-CA-10)', () => {
  const TEAM = {
    id: 's1',
    name: 'Team',
    color: 'green' as const,
    outOfDate: false,
    refreshedAt: new Date('2026-12-08T09:00:00.000Z'),
  };

  function subscribed(overrides: Partial<SubscribedEventOccurrence>): SubscribedEventOccurrence {
    return {
      uid: 'u1',
      occurrence: null,
      title: 'Review',
      when: { allDay: false, start: Date.parse('2026-12-09T15:00:00Z'), end: Date.parse('2026-12-09T16:30:00Z') },
      lastDate: null,
      place: 'Room 4',
      description: 'Bring <b>notes</b>',
      repeating: false,
      subscription: TEAM,
      ...overrides,
    };
  }

  it('given subscribed events beside work items, when a range is read, then each is a read-only entry on its day and time, with its calendar, in the calendar’s order', async () => {
    // Arrange
    const asked: string[] = [];
    const { base } = options({
      subscriptions: () => ({
        between: (from: string, to: string) => {
          asked.push(`${from}..${to}`);
          return Promise.resolve([
            subscribed({}),
            subscribed({
              uid: 'u2',
              occurrence: '2026-12-08T23:00:00.000Z',
              title: 'Late',
              when: {
                allDay: false,
                start: Date.parse('2026-12-08T23:00:00Z'),
                end: Date.parse('2026-12-09T01:00:00Z'),
              },
              repeating: true,
            }),
          ]);
        },
      }),
    });

    // Act
    const entries = await new Calendar(base).entries('2026-12-07', '2026-12-13');

    // Assert
    expect(asked).toEqual(['2026-12-07..2026-12-13']);
    expect(entries.map(({ kind, title, date, time }) => `${kind} ${date} ${String(time)} ${title}`)).toEqual([
      'work-item 2026-12-08 18:00 Pay rent',
      'subscribed-event 2026-12-08 23:00 Late',
      'work-item 2026-12-09 null Fix the tap',
      'subscribed-event 2026-12-09 15:00 Review',
    ]);
    expect(entries[1]).toMatchObject({ until: '24:00', occurrence: '2026-12-08T23:00:00.000Z', allDay: false });
    expect(entries[3]).toMatchObject({
      kind: 'subscribed-event',
      id: 's1:u1:',
      until: '16:30',
      place: 'Room 4',
      description: 'Bring <b>notes</b>',
      subscription: TEAM,
    });
    expect(entries.filter((entry) => isReschedulable(entry)).map(({ title }) => title)).toEqual([
      'Pay rent',
      'Fix the tap',
    ]);
  });

  it('given an all-day subscribed event of several days, when a range is read, then it is an entry on each of its days in the range', async () => {
    // Arrange
    const { base } = options({
      subscriptions: () => ({
        between: () =>
          Promise.resolve([
            subscribed({ title: 'Conference', when: { allDay: true, date: '2026-12-06' }, lastDate: '2026-12-08' }),
          ]),
      }),
      workItems: () => ({ dueBetween: () => Promise.resolve([]), rescheduleTask: () => Promise.reject(new Error()) }),
    });

    // Act
    const entries = await new Calendar(base).entries('2026-12-07', '2026-12-13');

    // Assert
    expect(entries.map(({ date, time, title }) => `${date} ${String(time)} ${title}`)).toEqual([
      '2026-12-07 null Conference',
      '2026-12-08 null Conference',
    ]);
  });
});

describe('an entry moved to another day on the calendar (UC-42, FR-CA-07)', () => {
  const standup: CalendarEntry = {
    kind: 'event',
    id: 'e1',
    title: 'Standup',
    date: '2026-12-08',
    time: '09:00',
    until: '09:30',
    allDay: false,
    place: null,
    occurrence: null,
    event: {} as EventOccurrence,
  };

  it('given a work item’s entry, when moved to another day, then its work item moves there and its entry is on that day at its time', async () => {
    // Arrange
    const { base, asked } = options();
    const calendar = new Calendar(base);
    const [rent] = await calendar.entries('2026-12-08', '2026-12-08');
    if (rent === undefined) {
      throw new Error('no entry');
    }

    // Act
    const moved = await calendar.reschedule(rent, '2026-12-10');

    // Assert
    expect(asked).toContain('move id-Pay rent to 2026-12-10');
    expect(moved).toMatchObject({
      kind: 'work-item',
      id: 'id-Pay rent',
      date: '2026-12-10',
      time: '18:00',
      project: HOME,
    });
  });

  it('given an event, or an entry of any other kind, when moved, then it is refused and nothing moves (AF-01)', async () => {
    // Arrange
    const { base, asked } = options();
    const calendar = new Calendar(base);
    // The subscribed events of UC-43, or any kind after them.
    const subscribed: CalendarEntry = {
      ...standup,
      kind: 'subscribed-event',
      description: null,
      subscription: { id: 's1', name: 'Team', color: 'green', outOfDate: false, refreshedAt: null },
      event: {} as SubscribedEventOccurrence,
    };

    // Act
    const refusals = await Promise.all(
      [standup, subscribed].map((entry) => calendar.reschedule(entry, '2026-12-10').catch((error: unknown) => error)),
    );

    // Assert
    for (const refusal of refusals) {
      expect(refusal).toBeInstanceOf(CalendarEntryNotMovableError);
    }
    expect(asked).toEqual([]);
  });

  it('given each kind of entry, when asked whether it moves to another day, then only a work item does', async () => {
    // Arrange
    const [rent] = await new Calendar(options().base).entries('2026-12-08', '2026-12-08');

    // Act
    const subscribed: CalendarEntry = {
      ...standup,
      kind: 'subscribed-event',
      description: null,
      subscription: { id: 's1', name: 'Team', color: 'green', outOfDate: false, refreshedAt: null },
      event: {} as SubscribedEventOccurrence,
    };
    const moves = [rent, standup, subscribed].map((entry) => (entry === undefined ? null : isReschedulable(entry)));

    // Assert
    expect(moves).toEqual([true, false, false]);
  });
});
