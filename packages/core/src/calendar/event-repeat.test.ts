import { describe, expect, it } from 'vitest';

import { EventFieldError } from './event-errors';
import {
  checkRepeatChoice,
  describeRepeat,
  occurrencesOf,
  readRepeatChoice,
  repeatRule,
  type EventWhen,
  type RepeatChoice,
} from './event-repeat';
import { wallClock, zonedInstant } from './event-time';

// A repeating event (UC-41, FR-CA-02, FR-CA-05; the owner's decision of 2026-12-09): the form's choice of every N days,
// weeks on chosen weekdays, months on the start's day or years, ending never, on a date or after N occurrences, kept
// as an iCalendar RRULE with the time zone of the device that set it. Its occurrences are counted on that zone's wall
// clock, lazily, and a rule the form cannot show is kept as written and shown as "Custom repeat".

const LISBON = 'Europe/Lisbon';
const NEW_YORK = 'America/New_York';

function timed(date: string, time: string, minutes: number, zone: string): EventWhen {
  const start = zonedInstant(date, time, zone);
  return { allDay: false, start, end: start + minutes * 60_000 };
}

function take<T>(items: Iterable<T>, count: number): T[] {
  const taken: T[] = [];
  for (const item of items) {
    if (taken.length === count) {
      break;
    }
    taken.push(item);
  }
  return taken;
}

describe('repeatRule and readRepeatChoice (UC-41)', () => {
  it('given every 2 weeks on Monday and Wednesday until a date, when it is written and read back, then the RRULE holds it with the end of that day in UTC, and reads back the same choice', () => {
    // Arrange
    const when = timed('2026-12-14', '09:00', 60, LISBON);
    const choice: RepeatChoice = {
      frequency: 'weekly',
      interval: 2,
      weekdays: ['wed', 'mon'],
      ends: { kind: 'on', date: '2027-03-01' },
    };

    // Act
    const rule = repeatRule(choice, when, LISBON);
    const read = readRepeatChoice({ rule, timeZone: LISBON });

    // Assert
    expect(rule).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20270301T235959Z');
    expect(read).toEqual({ ...choice, weekdays: ['mon', 'wed'] });
  });

  it('given daily, monthly and yearly choices ending after a count or never, when they are written and read back, then each round-trips, an all-day end as a date', () => {
    // Arrange
    const day: EventWhen = { allDay: true, date: '2026-12-14' };
    const choices: RepeatChoice[] = [
      { frequency: 'daily', interval: 3, weekdays: [], ends: { kind: 'after', count: 10 } },
      { frequency: 'monthly', interval: 1, weekdays: [], ends: { kind: 'never' } },
      { frequency: 'yearly', interval: 1, weekdays: [], ends: { kind: 'on', date: '2030-12-14' } },
    ];

    // Act
    const rules = choices.map((choice) => repeatRule(choice, day, LISBON));

    // Assert
    expect(rules).toEqual(['FREQ=DAILY;INTERVAL=3;COUNT=10', 'FREQ=MONTHLY', 'FREQ=YEARLY;UNTIL=20301214']);
    expect(rules.map((rule) => readRepeatChoice({ rule, timeZone: LISBON }))).toEqual(choices);
  });

  it('given rules the form cannot show, when they are read, then none is a choice and each is described as a custom repeat', () => {
    // Arrange
    const when = timed('2026-12-08', '09:00', 30, LISBON);
    const custom = ['FREQ=MONTHLY;BYDAY=2TU', 'FREQ=WEEKLY;BYDAY=TU;X-NAME=1', 'FREQ=HOURLY', 'nonsense', ''];

    // Act
    const read = custom.map((rule) => readRepeatChoice({ rule, timeZone: LISBON }));

    // Assert
    expect(read).toEqual([null, null, null, null, null]);
    expect(describeRepeat({ rule: custom[0] ?? '', timeZone: LISBON }, when)).toBe('Custom repeat');
  });

  it('given choices of each kind, when they are described, then each reads as the form shows it', () => {
    // Arrange
    const when = timed('2026-12-14', '09:00', 60, LISBON);
    const describe = (choice: RepeatChoice) =>
      describeRepeat({ rule: repeatRule(choice, when, LISBON), timeZone: LISBON }, when);

    // Act and Assert
    expect(describe({ frequency: 'daily', interval: 1, weekdays: [], ends: { kind: 'never' } })).toBe('Every day');
    expect(
      describe({ frequency: 'weekly', interval: 2, weekdays: ['mon', 'wed'], ends: { kind: 'after', count: 5 } }),
    ).toBe('Every 2 weeks on Mon, Wed, 5 times');
    expect(
      describe({ frequency: 'monthly', interval: 1, weekdays: [], ends: { kind: 'on', date: '2027-06-30' } }),
    ).toBe('Every month on day 14, until 2027-06-30');
    expect(describe({ frequency: 'yearly', interval: 3, weekdays: [], ends: { kind: 'never' } })).toBe('Every 3 years');
  });
});

describe('checkRepeatChoice (UC-41 AF-01)', () => {
  it('given choices out of bounds, when they are checked, then each is refused on the repeat field, saying why', () => {
    // Arrange
    const base: RepeatChoice = { frequency: 'weekly', interval: 1, weekdays: ['mon'], ends: { kind: 'never' } };
    const refused: RepeatChoice[] = [
      { ...base, interval: 0 },
      { ...base, interval: 1000 },
      { ...base, weekdays: [] },
      { ...base, ends: { kind: 'after', count: 0 } },
      { ...base, ends: { kind: 'after', count: 1000 } },
      { ...base, ends: { kind: 'on', date: '2026-12-13' } },
      { ...base, ends: { kind: 'on', date: '2026-02-30' } },
    ];

    // Act
    const errors = refused.map((choice) => {
      try {
        checkRepeatChoice(choice, '2026-12-14');
        return null;
      } catch (error) {
        return error;
      }
    });

    // Assert
    for (const error of errors) {
      expect(error).toBeInstanceOf(EventFieldError);
      expect((error as EventFieldError).field).toBe('repeat');
    }
    expect(errors.map((error) => (error as EventFieldError).code)).toEqual([
      'event-repeat-interval-invalid',
      'event-repeat-interval-invalid',
      'event-repeat-weekday-required',
      'event-repeat-count-invalid',
      'event-repeat-count-invalid',
      'event-repeat-until-invalid',
      'event-repeat-until-invalid',
    ]);
  });

  it('given a choice in bounds, when it is checked, then it is kept with its weekdays once each, Monday first', () => {
    // Arrange
    const choice: RepeatChoice = {
      frequency: 'weekly',
      interval: 1,
      weekdays: ['fri', 'mon', 'fri'],
      ends: { kind: 'after', count: 999 },
    };

    // Act
    const checked = checkRepeatChoice(choice, '2026-12-14');

    // Assert
    expect(checked.weekdays).toEqual(['mon', 'fri']);
  });
});

describe('occurrencesOf (UC-41, FR-CA-05)', () => {
  it('given a weekly 09:00 meeting set in Lisbon, when its occurrences cross the change to summer time there, then each stays at 09:00 in Lisbon', () => {
    // Arrange: Lisbon moves to summer time on 28 March 2027.
    const when = timed('2027-03-15', '09:00', 60, LISBON);
    const repeat = { rule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4', timeZone: LISBON };

    // Act
    const occurrences = [...occurrencesOf(when, repeat, NEW_YORK)];

    // Assert
    expect(occurrences.map(({ when: each }) => (each.allDay ? '' : wallClock(each.start, LISBON).time))).toEqual([
      '09:00',
      '09:00',
      '09:00',
      '09:00',
    ]);
    expect(occurrences.map(({ key }) => key)).toEqual([
      '2027-03-15T09:00:00.000Z',
      '2027-03-22T09:00:00.000Z',
      '2027-03-29T08:00:00.000Z',
      '2027-04-05T08:00:00.000Z',
    ]);
    expect(occurrences.every(({ when: each }) => !each.allDay && each.end - each.start === 3_600_000)).toBe(true);
  });

  it('given the same meeting, when a device in New York shows it, then it shows at the matching New York time, which moves when only one of the zones changes clocks', () => {
    // Arrange: New York is on summer time from 14 March 2027, Lisbon from 28 March.
    const when = timed('2027-03-15', '09:00', 60, LISBON);
    const repeat = { rule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3', timeZone: LISBON };

    // Act
    const shown = [...occurrencesOf(when, repeat, NEW_YORK)].map(({ when: each }) =>
      each.allDay ? null : wallClock(each.start, NEW_YORK),
    );

    // Assert
    expect(shown).toEqual([
      { date: '2027-03-15', time: '05:00' },
      { date: '2027-03-22', time: '05:00' },
      { date: '2027-03-29', time: '04:00' },
    ]);
  });

  it('given a rule without an end, when its occurrences are read, then they come one at a time, as far as they are wanted', () => {
    // Arrange
    const when: EventWhen = { allDay: true, date: '2026-12-31' };
    const repeat = { rule: 'FREQ=MONTHLY', timeZone: LISBON };

    // Act
    const first = take(occurrencesOf(when, repeat, LISBON), 3);

    // Assert: a month without the 31st has no occurrence, as iCalendar counts it.
    expect(first.map(({ key }) => key)).toEqual(['2026-12-31', '2027-01-31', '2027-03-31']);
  });

  it('given an event that does not repeat, or a rule that cannot be read, when its occurrences are read, then the event itself is the only one', () => {
    // Arrange
    const when = timed('2026-12-14', '09:00', 30, LISBON);

    // Act
    const alone = [...occurrencesOf(when, null, LISBON)];
    const unreadable = [...occurrencesOf(when, { rule: 'FREQ=NEVER', timeZone: LISBON }, LISBON)];

    // Assert
    expect(alone).toEqual([{ key: '2026-12-14T09:00:00.000Z', when }]);
    expect(unreadable).toEqual(alone);
  });

  it('given a rule ending on a date as a UTC time, an all-day event, and a time zone the device does not know, when the occurrences are read, then the last is on that day and the device zone counts them', () => {
    // Arrange
    const day: EventWhen = { allDay: true, date: '2026-12-14' };
    const repeat = { rule: 'FREQ=DAILY;UNTIL=20261216T235959Z', timeZone: 'Mars/Olympus' };

    // Act
    const keys = [...occurrencesOf(day, repeat, LISBON)].map(({ key }) => key);

    // Assert
    expect(keys).toEqual(['2026-12-14', '2026-12-15', '2026-12-16']);
  });

  it('given a timed event whose rule ends on a date, when the occurrences are read, then the last is on that day', () => {
    // Arrange
    const when = timed('2026-12-14', '22:00', 60, LISBON);
    const repeat = { rule: 'FREQ=DAILY;UNTIL=20261216', timeZone: LISBON };

    // Act
    const keys = [...occurrencesOf(when, repeat, LISBON)].map(({ key }) => key);

    // Assert
    expect(keys).toEqual(['2026-12-14T22:00:00.000Z', '2026-12-15T22:00:00.000Z', '2026-12-16T22:00:00.000Z']);
  });
});
