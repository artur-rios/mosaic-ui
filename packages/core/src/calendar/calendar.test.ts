import { describe, expect, it } from 'vitest';

import type { Project } from '../projects/projects';
import type { DatedTask, Task } from '../projects/work-items';
import { FakeClock } from '../testing/fake-clock';
import {
  Calendar,
  CalendarDateInvalidError,
  CalendarRangeInvalidError,
  checkCalendarRange,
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
    expect(entries.map((entry) => ({ ...entry, task: entry.task.title }))).toEqual([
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
    ]);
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
});
