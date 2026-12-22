import { describe, expect, it } from 'vitest';

import {
  AGENDA_DAYS,
  dayLabel,
  daysBetweenInclusive,
  monthWeeks,
  parseCalendarDate,
  parseCalendarView,
  periodOf,
  periodTitle,
  rangeTitle,
  stepPeriod,
  weekdayOf,
} from './periods';

// UC-40, FR-CA-01: the calendar's periods, by view: a month in weeks from Monday, a week from Monday, a day, and the
// agenda from its first day through the next 30. Days are days of the calendar written YYYY-MM-DD, in no time zone.

describe('parseCalendarView and parseCalendarDate (the address)', () => {
  it.each([
    ['month', 'month'],
    ['week', 'week'],
    ['day', 'day'],
    ['agenda', 'agenda'],
    ['year', 'month'],
    [null, 'month'],
  ] as const)('given the view %j in the address, when read, then it is %s', (given, expected) => {
    // Act
    const view = parseCalendarView(given);

    // Assert
    expect(view).toBe(expected);
  });

  it.each([
    ['2026-12-09', '2026-12-09'],
    ['2026-02-30', null],
    ['tomorrow', null],
    [null, null],
  ] as const)('given the date %j in the address, when read, then it is %j', (given, expected) => {
    // Act
    const date = parseCalendarDate(given);

    // Assert
    expect(date).toBe(expected);
  });
});

describe('weekdayOf', () => {
  it.each([
    ['2026-12-07', 0],
    ['2026-12-09', 2],
    ['2026-12-13', 6],
  ])('given %s, when its weekday is asked, then it is %i, Monday being 0', (date, expected) => {
    // Act
    const weekday = weekdayOf(date);

    // Assert
    expect(weekday).toBe(expected);
  });
});

describe('periodOf (FR-CA-01)', () => {
  it('given a day of December 2026, when its month is asked, then it runs from the Monday on or before the 1st to the Sunday on or after the 31st', () => {
    // Act
    const period = periodOf('month', '2026-12-09');

    // Assert
    expect(period).toEqual({ from: '2026-11-30', to: '2027-01-03' });
  });

  it('given a month that starts on a Monday and ends on a Sunday, when asked, then it is its own days only', () => {
    // Act
    const period = periodOf('month', '2021-02-14');

    // Assert
    expect(period).toEqual({ from: '2021-02-01', to: '2021-02-28' });
  });

  it.each([
    ['2026-12-07', '2026-12-07', '2026-12-13'],
    ['2026-12-09', '2026-12-07', '2026-12-13'],
    ['2026-12-13', '2026-12-07', '2026-12-13'],
    ['2027-01-01', '2026-12-28', '2027-01-03'],
  ])('given %s, when its week is asked, then it runs Monday %s to Sunday %s', (date, from, to) => {
    // Act
    const period = periodOf('week', date);

    // Assert
    expect(period).toEqual({ from, to });
  });

  it('given a day, when its day view is asked, then it is that day', () => {
    // Act
    const period = periodOf('day', '2026-12-09');

    // Assert
    expect(period).toEqual({ from: '2026-12-09', to: '2026-12-09' });
  });

  it('given a day, when its agenda is asked, then it runs from that day through the next 30 days', () => {
    // Act
    const period = periodOf('agenda', '2026-12-09');

    // Assert
    expect(AGENDA_DAYS).toBe(30);
    expect(period).toEqual({ from: '2026-12-09', to: '2027-01-08' });
  });
});

describe('stepPeriod (moving between periods, UC-40 step 3)', () => {
  it.each([
    ['month', '2026-12-31', 1, '2027-01-01'],
    ['month', '2026-12-09', -1, '2026-11-01'],
    ['month', '2026-03-31', -1, '2026-02-01'],
    ['week', '2026-12-09', 1, '2026-12-16'],
    ['week', '2026-12-09', -1, '2026-12-02'],
    ['day', '2026-12-31', 1, '2027-01-01'],
    ['day', '2026-03-01', -1, '2026-02-28'],
    ['agenda', '2026-12-09', 1, '2027-01-09'],
    ['agenda', '2026-12-09', -1, '2026-11-08'],
  ] as const)('given the %s view on %s, when moved %i, then it shows %s', (view, date, step, expected) => {
    // Act
    const moved = stepPeriod(view, date, step);

    // Assert
    expect(moved).toBe(expected);
  });

  it('given the agenda, when moved on, then the next period starts the day after the last one shown', () => {
    // Arrange
    const shown = periodOf('agenda', '2026-12-09');

    // Act
    const next = periodOf('agenda', stepPeriod('agenda', '2026-12-09', 1));

    // Assert
    expect(next.from).toBe('2027-01-09');
    expect(daysBetweenInclusive(shown.to, next.from)).toEqual(['2027-01-08', '2027-01-09']);
  });
});

describe('monthWeeks', () => {
  it('given December 2026, when its weeks are asked, then there are five, each of seven days from Monday', () => {
    // Act
    const weeks = monthWeeks('2026-12-09');

    // Assert
    expect(weeks).toHaveLength(5);
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks[0]?.[0]).toBe('2026-11-30');
    expect(weeks[4]?.[6]).toBe('2027-01-03');
  });

  it('given a month over six weeks, when its weeks are asked, then there are six', () => {
    // Act
    const weeks = monthWeeks('2026-08-15');

    // Assert
    expect(weeks).toHaveLength(6);
    expect(weeks[0]?.[0]).toBe('2026-07-27');
    expect(weeks[5]?.[6]).toBe('2026-09-06');
  });
});

describe('rangeTitle (the focus history’s range of days, UC-48)', () => {
  it.each([
    ['2026-11-20', '2026-12-05', 'Nov 20 – Dec 5, 2026'],
    ['2026-12-20', '2027-01-05', 'Dec 20, 2026 – Jan 5, 2027'],
    ['2026-12-09', '2026-12-09', 'Dec 9 – Dec 9, 2026'],
  ])('given %s to %s, when titled, then it reads %j', (from, to, expected) => {
    expect(rangeTitle(from, to)).toBe(expected);
  });
});

describe('periodTitle and dayLabel (what the views say)', () => {
  it.each([
    ['month', '2026-12-09', 'December 2026'],
    ['week', '2026-12-09', 'Dec 7 – Dec 13, 2026'],
    ['week', '2027-01-01', 'Dec 28, 2026 – Jan 3, 2027'],
    ['day', '2026-12-09', 'Wednesday, December 9, 2026'],
    ['agenda', '2026-12-09', 'Dec 9, 2026 – Jan 8, 2027'],
  ] as const)('given the %s view on %s, when titled, then it reads %j', (view, date, expected) => {
    // Act
    const title = periodTitle(view, date);

    // Assert
    expect(title).toBe(expected);
  });

  it('given a day, when labelled, then its weekday, month, day and year are said', () => {
    // Act
    const label = dayLabel('2026-12-09');

    // Assert
    expect(label).toBe('Wednesday, December 9, 2026');
  });
});
