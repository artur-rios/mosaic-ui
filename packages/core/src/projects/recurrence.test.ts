import { describe, expect, it } from 'vitest';

import {
  anchoredOn,
  checkRecurrence,
  daysBetween,
  describeRecurrence,
  firstOccurrence,
  followingDueDate,
  localDate,
  monthEndOf,
  monthStartOf,
  MAX_RECURRENCE_COUNT,
  nextOccurrence,
  shiftDate,
  weekStartOf,
  readRecurrence,
  RecurrenceDayOfMonthInvalidError,
  RecurrenceDaysInvalidError,
  RecurrenceIntervalInvalidError,
  RecurrenceWeekdayRequiredError,
  type Recurrence,
} from './recurrence';
import { TaskFieldError } from './task-fields';

// UC-35's rule (FR-TK-13, FR-TK-14, §4.11 Recurrence): each refusal (AF-01), the first due date a rule sets (step 3),
// the next one after a date (UC-36 asks it), a day of the month a month does not have (AF-03), leap years and the
// boundaries of weeks, months and years; and how a rule is said.

function refusal(work: () => unknown): TaskFieldError {
  try {
    work();
  } catch (error) {
    if (error instanceof TaskFieldError) {
      return error;
    }
    throw error;
  }
  throw new Error('not refused');
}

const weekly = (...weekdays: string[]) => ({ kind: 'Schedule', weekdays }) as Recurrence;
const monthly = (dayOfMonth: number): Recurrence => ({ kind: 'Schedule', dayOfMonth });
const every = (interval: number, intervalUnit: 'days' | 'weeks' | 'months'): Recurrence => ({
  kind: 'Schedule',
  interval,
  intervalUnit,
});
const after = (daysAfterCompletion: number): Recurrence => ({ kind: 'AfterCompletion', daysAfterCompletion });
const anchored = (interval: number, anchorDay: number): Recurrence => ({
  kind: 'Schedule',
  interval,
  intervalUnit: 'months',
  anchorDay,
});

describe('checkRecurrence (UC-35 step 3, AF-01)', () => {
  it('given each kind of rule, when checked, then it is kept as the task stores it', () => {
    // Act & Assert
    expect(checkRecurrence(weekly('mon', 'wed'))).toEqual({ kind: 'Schedule', weekdays: ['mon', 'wed'] });
    expect(checkRecurrence(monthly(31))).toEqual({ kind: 'Schedule', dayOfMonth: 31 });
    expect(checkRecurrence(every(2, 'weeks'))).toEqual({ kind: 'Schedule', interval: 2, intervalUnit: 'weeks' });
    expect(checkRecurrence(after(3))).toEqual({ kind: 'AfterCompletion', daysAfterCompletion: 3 });
  });

  it('given days of the week repeated and out of order, when checked, then each is kept once, Monday first', () => {
    // Act
    const rule = checkRecurrence(weekly('sun', 'wed', 'mon', 'wed'));

    // Assert
    expect(rule).toEqual({ kind: 'Schedule', weekdays: ['mon', 'wed', 'sun'] });
  });

  it('given a rule written with its fields in another order, when checked, then its fields are in one order', () => {
    // Arrange
    const given = { intervalUnit: 'days', interval: 3, kind: 'Schedule' } as unknown as Recurrence;

    // Act
    const rule = checkRecurrence(given);

    // Assert
    expect(JSON.stringify(rule)).toBe('{"kind":"Schedule","interval":3,"intervalUnit":"days"}');
  });

  it('given no day of the week, or one that is no day, when checked, then it is refused, saying why', () => {
    // Act
    const none = refusal(() => checkRecurrence(weekly()));
    const unknown = refusal(() => checkRecurrence(weekly('mon', 'someday')));

    // Assert
    expect(none).toBeInstanceOf(RecurrenceWeekdayRequiredError);
    expect(none.code).toBe('recurrence-weekday-required');
    expect(none.field).toBe('recurrence');
    expect(none.message).toBe('Pick at least one day of the week for the task to repeat on.');
    expect(unknown).toBeInstanceOf(RecurrenceWeekdayRequiredError);
  });

  it.each([0, -1, 32, 1.5, Number.NaN])(
    'given the day of the month %s, when checked, then it is refused, saying why',
    (day) => {
      // Act
      const refused = refusal(() => checkRecurrence(monthly(day)));

      // Assert
      expect(refused).toBeInstanceOf(RecurrenceDayOfMonthInvalidError);
      expect(refused.code).toBe('recurrence-day-of-month-invalid');
      expect(refused.field).toBe('recurrence');
      expect(refused.message).toBe('The day of the month is a whole number from 1 to 31.');
    },
  );

  it.each([1, 31])('given the day of the month %s, when checked, then it is kept', (day) => {
    // Act & Assert
    expect(checkRecurrence(monthly(day))).toEqual({ kind: 'Schedule', dayOfMonth: day });
  });

  it.each([0, -2, 1.5, Number.NaN, MAX_RECURRENCE_COUNT + 1])(
    'given an interval of %s, when checked, then it is refused, saying why',
    (interval) => {
      // Act
      const refused = refusal(() => checkRecurrence(every(interval, 'days')));

      // Assert
      expect(refused).toBeInstanceOf(RecurrenceIntervalInvalidError);
      expect(refused.code).toBe('recurrence-interval-invalid');
      expect(refused.field).toBe('recurrence');
      expect(refused.message).toBe(
        `The interval is a whole number of days, weeks or months, from 1 to ${String(MAX_RECURRENCE_COUNT)}.`,
      );
    },
  );

  it('given an interval in a unit that is none of days, weeks and months, when checked, then it is refused', () => {
    // Act
    const refused = refusal(() => checkRecurrence({ kind: 'Schedule', interval: 2, intervalUnit: 'years' } as never));

    // Assert
    expect(refused).toBeInstanceOf(RecurrenceIntervalInvalidError);
  });

  it.each([1, MAX_RECURRENCE_COUNT])('given an interval of %s, when checked, then it is kept', (interval) => {
    // Act & Assert
    expect(checkRecurrence(every(interval, 'months'))).toEqual(every(interval, 'months'));
  });

  it.each([0, -1, 2.5, MAX_RECURRENCE_COUNT + 1])(
    'given %s days after completion, when checked, then it is refused, saying why',
    (days) => {
      // Act
      const refused = refusal(() => checkRecurrence(after(days)));

      // Assert
      expect(refused).toBeInstanceOf(RecurrenceDaysInvalidError);
      expect(refused.code).toBe('recurrence-days-invalid');
      expect(refused.field).toBe('recurrence');
      expect(refused.message).toBe(
        `The days after completion are a whole number from 1 to ${String(MAX_RECURRENCE_COUNT)}.`,
      );
    },
  );

  it('given a rule of no kind it knows, when checked, then it is refused', () => {
    // Act
    const refused = refusal(() => checkRecurrence({ kind: 'Sometimes' } as never));

    // Assert
    expect(refused.field).toBe('recurrence');
  });

  it('given every N months with the day it keeps, when checked, then the day is kept after the unit', () => {
    // Arrange
    const given = { anchorDay: 31, intervalUnit: 'months', interval: 2, kind: 'Schedule' } as unknown as Recurrence;

    // Act
    const rule = checkRecurrence(given);

    // Assert
    expect(JSON.stringify(rule)).toBe('{"kind":"Schedule","interval":2,"intervalUnit":"months","anchorDay":31}');
  });

  it('given a day to keep on days or weeks, or no day of a month, when checked, then the day is left out', () => {
    // Act & Assert
    expect(checkRecurrence({ ...every(2, 'weeks'), anchorDay: 3 } as Recurrence)).toEqual(every(2, 'weeks'));
    for (const anchorDay of [0, 32, 1.5, '31']) {
      expect(checkRecurrence({ ...every(1, 'months'), anchorDay } as unknown as Recurrence)).toEqual(
        every(1, 'months'),
      );
    }
  });
});

describe('readRecurrence (a work item record, §4.11)', () => {
  it('given each kind of rule as stored, when read, then it is the rule', () => {
    // Act & Assert
    for (const rule of [weekly('tue'), monthly(5), every(3, 'days'), anchored(1, 31), after(10)]) {
      expect(readRecurrence(JSON.parse(JSON.stringify(rule)))).toEqual(rule);
    }
  });

  it('given none, or what is no rule it reads, when read, then the task does not repeat', () => {
    // Act & Assert
    for (const value of [
      undefined,
      null,
      'weekly',
      7,
      [],
      { kind: 'Schedule' },
      { kind: 'Schedule', weekdays: [] },
      { kind: 'Schedule', weekdays: 'mon' },
      { kind: 'Schedule', dayOfMonth: 40 },
      { kind: 'Schedule', interval: 0, intervalUnit: 'days' },
      { kind: 'AfterCompletion', daysAfterCompletion: '3' },
      { kind: 'Yearly' },
    ]) {
      expect(readRecurrence(value)).toBeNull();
    }
  });
});

describe('firstOccurrence (UC-35 step 3): the first day the rule allows, the day given included', () => {
  it('given days of the week, when today is one of them, then it is today', () => {
    // 2026-12-07 is a Monday.
    expect(firstOccurrence(weekly('mon', 'wed'), '2026-12-07')).toBe('2026-12-07');
  });

  it('given days of the week, when today is none of them, then it is the next one of them', () => {
    expect(firstOccurrence(weekly('mon', 'wed'), '2026-12-08')).toBe('2026-12-09');
    expect(firstOccurrence(weekly('mon', 'wed'), '2026-12-10')).toBe('2026-12-14');
  });

  it('given days of the week, when the next one is in the next year, then it is that day', () => {
    // 2026-12-31 is a Thursday.
    expect(firstOccurrence(weekly('mon'), '2026-12-31')).toBe('2027-01-04');
  });

  it('given a day of the month, when it is today, later this month, or past, then it is this month or the next', () => {
    expect(firstOccurrence(monthly(8), '2026-12-08')).toBe('2026-12-08');
    expect(firstOccurrence(monthly(20), '2026-12-08')).toBe('2026-12-20');
    expect(firstOccurrence(monthly(5), '2026-12-08')).toBe('2027-01-05');
  });

  it('given the 31st, when this month has 30 days, then it is its last day (AF-03)', () => {
    expect(firstOccurrence(monthly(31), '2026-11-10')).toBe('2026-11-30');
    expect(firstOccurrence(monthly(31), '2026-11-30')).toBe('2026-11-30');
  });

  it('given the 31st or the 30th, when this is February, then it is the 28th, or the 29th in a leap year (AF-03)', () => {
    expect(firstOccurrence(monthly(31), '2027-02-01')).toBe('2027-02-28');
    expect(firstOccurrence(monthly(30), '2028-02-01')).toBe('2028-02-29');
    expect(firstOccurrence(monthly(29), '2027-02-28')).toBe('2027-02-28');
  });

  it('given every N days, weeks or months, or after completion, when asked, then it is today', () => {
    expect(firstOccurrence(every(3, 'days'), '2026-12-08')).toBe('2026-12-08');
    expect(firstOccurrence(every(2, 'weeks'), '2026-12-08')).toBe('2026-12-08');
    expect(firstOccurrence(every(1, 'months'), '2026-12-08')).toBe('2026-12-08');
    expect(firstOccurrence(after(5), '2026-12-08')).toBe('2026-12-08');
  });
});

describe('nextOccurrence (UC-35 for UC-36): the next day the rule allows after the date given', () => {
  it('given days of the week, when one comes later in the week, then it is that one', () => {
    // 2026-12-07 is a Monday.
    expect(nextOccurrence(weekly('mon', 'wed'), '2026-12-07')).toBe('2026-12-09');
  });

  it('given days of the week, when the last of them is past, then it is the first of them next week', () => {
    expect(nextOccurrence(weekly('mon', 'wed'), '2026-12-09')).toBe('2026-12-14');
    expect(nextOccurrence(weekly('mon'), '2026-12-07')).toBe('2026-12-14');
  });

  it('given Sunday and Monday, when from a Sunday, then it is the Monday after, across the week', () => {
    // 2026-12-13 is a Sunday.
    expect(nextOccurrence(weekly('mon', 'sun'), '2026-12-13')).toBe('2026-12-14');
    expect(nextOccurrence(weekly('sun'), '2026-12-13')).toBe('2026-12-20');
  });

  it('given every day of the week, when from the last day of a year, then it is the first of the next', () => {
    expect(nextOccurrence(weekly('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'), '2026-12-31')).toBe('2027-01-01');
  });

  it('given a day of the month, when it is later this month, then it is this month; otherwise the next month', () => {
    expect(nextOccurrence(monthly(15), '2026-12-10')).toBe('2026-12-15');
    expect(nextOccurrence(monthly(15), '2026-12-15')).toBe('2027-01-15');
    expect(nextOccurrence(monthly(15), '2026-12-20')).toBe('2027-01-15');
  });

  it('given the 31st, when the next month has fewer days, then it falls on its last day, and back on the 31st after (AF-03)', () => {
    expect(nextOccurrence(monthly(31), '2027-01-31')).toBe('2027-02-28');
    expect(nextOccurrence(monthly(31), '2027-02-28')).toBe('2027-03-31');
    expect(nextOccurrence(monthly(31), '2027-03-31')).toBe('2027-04-30');
    expect(nextOccurrence(monthly(31), '2027-04-30')).toBe('2027-05-31');
  });

  it('given the 31st, when February is in a leap year, then it is the 29th (AF-03)', () => {
    expect(nextOccurrence(monthly(31), '2028-01-31')).toBe('2028-02-29');
    expect(nextOccurrence(monthly(29), '2028-02-10')).toBe('2028-02-29');
    expect(nextOccurrence(monthly(29), '2100-02-10')).toBe('2100-02-28');
    expect(nextOccurrence(monthly(29), '2000-02-10')).toBe('2000-02-29');
  });

  it('given the 31st, when from the 31st of December, then it is the 31st of January', () => {
    expect(nextOccurrence(monthly(31), '2026-12-31')).toBe('2027-01-31');
  });

  it('given every N days, when counted, then it is N days on, across months and years', () => {
    expect(nextOccurrence(every(1, 'days'), '2026-12-08')).toBe('2026-12-09');
    expect(nextOccurrence(every(3, 'days'), '2026-12-30')).toBe('2027-01-02');
    expect(nextOccurrence(every(1, 'days'), '2028-02-28')).toBe('2028-02-29');
    expect(nextOccurrence(every(1, 'days'), '2027-02-28')).toBe('2027-03-01');
  });

  it('given every N weeks, when counted, then it is N weeks on, the same day of the week', () => {
    expect(nextOccurrence(every(1, 'weeks'), '2026-12-08')).toBe('2026-12-15');
    expect(nextOccurrence(every(2, 'weeks'), '2026-12-24')).toBe('2027-01-07');
  });

  it('given every N months, when counted, then it is the same day N months on', () => {
    expect(nextOccurrence(every(1, 'months'), '2026-12-15')).toBe('2027-01-15');
    expect(nextOccurrence(every(3, 'months'), '2026-11-08')).toBe('2027-02-08');
    expect(nextOccurrence(every(24, 'months'), '2026-12-08')).toBe('2028-12-08');
  });

  it('given every N months from a day a month on has not, when counted, then it is that month’s last day (AF-03)', () => {
    expect(nextOccurrence(every(1, 'months'), '2027-01-31')).toBe('2027-02-28');
    expect(nextOccurrence(every(1, 'months'), '2028-01-31')).toBe('2028-02-29');
    expect(nextOccurrence(every(1, 'months'), '2027-03-31')).toBe('2027-04-30');
    expect(nextOccurrence(every(3, 'months'), '2026-11-30')).toBe('2027-02-28');
    expect(nextOccurrence(every(12, 'months'), '2028-02-29')).toBe('2029-02-28');
  });

  it('given every N months keeping the 31st, when counted month by month, then it is each month’s 31st or last day, never drifting', () => {
    expect(nextOccurrence(anchored(1, 31), '2027-01-31')).toBe('2027-02-28');
    expect(nextOccurrence(anchored(1, 31), '2027-02-28')).toBe('2027-03-31');
    expect(nextOccurrence(anchored(1, 31), '2027-03-31')).toBe('2027-04-30');
    expect(nextOccurrence(anchored(1, 31), '2027-04-30')).toBe('2027-05-31');
    expect(nextOccurrence(anchored(2, 30), '2027-12-30')).toBe('2028-02-29');
    expect(nextOccurrence(anchored(2, 30), '2028-02-29')).toBe('2028-04-30');
  });

  it('given every N months without the day it keeps (a rule of UC-35), when counted, then it keeps the day counted from', () => {
    expect(nextOccurrence(every(1, 'months'), '2027-02-28')).toBe('2027-03-28');
  });

  it('given after completion, when from the day it was completed, then it is that many days on', () => {
    expect(nextOccurrence(after(1), '2026-12-31')).toBe('2027-01-01');
    expect(nextOccurrence(after(3), '2028-02-27')).toBe('2028-03-01');
  });

  it('given the most a count can be, when counted, then the date is still a day of the calendar', () => {
    expect(nextOccurrence(every(MAX_RECURRENCE_COUNT, 'months'), '2026-12-08')).toBe('2110-03-08');
    expect(nextOccurrence(every(MAX_RECURRENCE_COUNT, 'weeks'), '2026-12-08')).toBe('2046-01-30');
  });
});

describe('anchoredOn (the day every N months keeps, set from the due date)', () => {
  it('given every N months, when anchored on a date, then it keeps that date’s day', () => {
    expect(anchoredOn(every(1, 'months'), '2027-01-31')).toEqual(anchored(1, 31));
    expect(anchoredOn(anchored(3, 31), '2027-02-15')).toEqual(anchored(3, 15));
  });

  it('given any other rule, or no date, when anchored, then it is the rule as it is', () => {
    for (const rule of [weekly('mon'), monthly(31), every(2, 'weeks'), after(3)]) {
      expect(anchoredOn(rule, '2027-01-31')).toBe(rule);
    }
    expect(anchoredOn(anchored(1, 31), null)).toEqual(anchored(1, 31));
  });
});

describe('followingDueDate (UC-36 step 3, FR-TK-15): the due date of the next occurrence', () => {
  it('given a schedule, when the occurrence is completed early or on time, then it is the next day the rule allows after its due date', () => {
    // 2026-12-07 is a Monday.
    const today = '2026-12-08';
    expect(followingDueDate(weekly('mon', 'wed'), { dueDate: '2026-12-09', completedOn: today, today })).toBe(
      '2026-12-14',
    );
    expect(followingDueDate(monthly(31), { dueDate: '2026-12-31', completedOn: today, today })).toBe('2027-01-31');
    expect(followingDueDate(every(3, 'days'), { dueDate: '2026-12-08', completedOn: today, today })).toBe('2026-12-11');
    expect(followingDueDate(every(2, 'weeks'), { dueDate: '2026-12-10', completedOn: today, today })).toBe(
      '2026-12-24',
    );
  });

  it('given a schedule, when the occurrence is overdue, then it steps on until today or later, never born overdue', () => {
    // 2026-12-08 is a Tuesday.
    const today = '2026-12-08';
    const on = (rule: Recurrence, dueDate: string) => followingDueDate(rule, { dueDate, completedOn: today, today });
    expect(on(weekly('mon', 'wed'), '2026-11-02')).toBe('2026-12-09');
    expect(on(weekly('tue'), '2026-11-03')).toBe('2026-12-08');
    expect(on(monthly(5), '2026-09-05')).toBe('2027-01-05');
    expect(on(monthly(8), '2026-10-08')).toBe('2026-12-08');
    expect(on(every(3, 'days'), '2026-12-01')).toBe('2026-12-10');
    expect(on(every(1, 'days'), '2016-12-01')).toBe('2026-12-08');
    expect(on(every(2, 'weeks'), '2026-11-03')).toBe('2026-12-15');
    expect(on(every(1, 'weeks'), '2026-12-01')).toBe('2026-12-08');
    expect(on(anchored(1, 31), '2026-08-31')).toBe('2026-12-31');
    expect(on(every(2, 'months'), '2026-06-08')).toBe('2026-12-08');
  });

  it('given every N months keeping the 31st, when overdue across short months, then it lands on the 31st or the last day', () => {
    const today = '2027-04-02';
    expect(followingDueDate(anchored(1, 31), { dueDate: '2027-01-31', completedOn: today, today })).toBe('2027-04-30');
  });

  it('given after completion, when completed, then it is the completion date plus the days, whatever the due date', () => {
    expect(followingDueDate(after(3), { dueDate: '2026-11-01', completedOn: '2026-12-08', today: '2026-12-08' })).toBe(
      '2026-12-11',
    );
    expect(followingDueDate(after(1), { dueDate: null, completedOn: '2026-12-31', today: '2026-12-31' })).toBe(
      '2027-01-01',
    );
  });

  it('given a schedule and no due date, when completed, then it counts from the completion date', () => {
    expect(followingDueDate(weekly('mon'), { dueDate: null, completedOn: '2026-12-08', today: '2026-12-08' })).toBe(
      '2026-12-14',
    );
    expect(followingDueDate(every(2, 'days'), { dueDate: null, completedOn: '2026-12-08', today: '2026-12-08' })).toBe(
      '2026-12-10',
    );
  });
});

describe('followingDueDate of an occurrence moved on the calendar (UC-42 AF-02): the rule’s, after both its days', () => {
  // 2026-12-07 is a Monday.
  const today = '2026-12-08';
  const moved = (rule: Recurrence, scheduledFor: string, dueDate: string, on = today) =>
    followingDueDate(rule, { dueDate, scheduledFor, completedOn: on, today: on });

  it('given every 3 days moved a day later, when completed, then the next is on the original 3-day grid', () => {
    expect(moved(every(3, 'days'), '2026-12-08', '2026-12-09')).toBe('2026-12-11');
  });

  it('given every 3 days moved past its next day on the grid, when completed, then the next is the grid’s first day after the move', () => {
    expect(moved(every(3, 'days'), '2026-12-08', '2026-12-12')).toBe('2026-12-14');
    expect(moved(every(3, 'days'), '2026-12-08', '2026-12-11')).toBe('2026-12-14');
  });

  it('given an occurrence moved earlier, when completed, then the next is the rule’s first day after the day it was scheduled for', () => {
    expect(moved(every(3, 'days'), '2026-12-11', '2026-12-09')).toBe('2026-12-14');
    expect(moved(weekly('mon'), '2026-12-14', '2026-12-10')).toBe('2026-12-21');
  });

  it('given a Monday task moved to Wednesday, when completed, then it comes back the next Monday', () => {
    expect(moved(weekly('mon'), '2026-12-07', '2026-12-09')).toBe('2026-12-14');
    expect(moved(weekly('mon'), '2026-12-07', '2026-12-14')).toBe('2026-12-21');
  });

  it('given every 2 weeks or a day of the month moved, when completed, then the next keeps the schedule', () => {
    expect(moved(every(2, 'weeks'), '2026-12-10', '2026-12-11')).toBe('2026-12-24');
    expect(moved(monthly(15), '2026-12-15', '2026-12-20')).toBe('2027-01-15');
  });

  it('given every month keeping the 31st moved into the next month, when completed, then the next keeps the 31st, its last day in a shorter month', () => {
    expect(moved(anchored(1, 31), '2027-01-31', '2027-02-02', '2027-01-30')).toBe('2027-02-28');
    expect(moved(anchored(1, 31), '2027-01-31', '2027-03-01', '2027-01-30')).toBe('2027-03-31');
  });

  it('given every month without the day it keeps (a rule of UC-35) moved, when completed, then it keeps the day it was scheduled for', () => {
    expect(moved(every(1, 'months'), '2027-01-31', '2027-02-03', '2027-01-30')).toBe('2027-02-28');
  });

  it('given a moved occurrence overdue, when completed, then the next steps on along the schedule until today or later', () => {
    expect(moved(every(3, 'days'), '2026-12-01', '2026-12-02')).toBe('2026-12-10');
    expect(moved(weekly('tue'), '2026-11-03', '2026-11-05')).toBe('2026-12-08');
  });

  it('given after completion, when a moved occurrence is completed, then the day it was scheduled for changes nothing', () => {
    expect(moved(after(3), '2026-12-01', '2026-12-05')).toBe('2026-12-11');
  });

  it('given no day it was scheduled for (an older record), when completed, then the next counts from its due date, as before', () => {
    expect(
      followingDueDate(every(3, 'days'), { dueDate: '2026-12-09', scheduledFor: null, completedOn: today, today }),
    ).toBe('2026-12-12');
  });
});

describe('shiftDate and daysBetween (the start date moves with the due date)', () => {
  it('given a date, when shifted by days, then it is that many days on or back, across months and years', () => {
    expect(shiftDate('2026-12-30', 3)).toBe('2027-01-02');
    expect(shiftDate('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('given two dates, when counted between, then it is the days from the first to the second', () => {
    expect(daysBetween('2026-12-08', '2026-12-15')).toBe(7);
    expect(daysBetween('2027-01-02', '2026-12-30')).toBe(-3);
  });
});

describe('describeRecurrence (the app and the CLI say a rule the same)', () => {
  it.each<[Recurrence, string]>([
    [weekly('mon'), 'Every week on Monday'],
    [weekly('mon', 'wed'), 'Every week on Monday and Wednesday'],
    [weekly('mon', 'wed', 'fri'), 'Every week on Monday, Wednesday and Friday'],
    [weekly('sat', 'sun'), 'Every week on Saturday and Sunday'],
    [weekly('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'), 'Every day of the week'],
    [monthly(1), 'Monthly on day 1'],
    [monthly(28), 'Monthly on day 28'],
    [monthly(29), 'Monthly on day 29 (last day in shorter months)'],
    [monthly(31), 'Monthly on day 31 (last day in shorter months)'],
    [every(1, 'days'), 'Every day'],
    [every(1, 'weeks'), 'Every week'],
    [every(1, 'months'), 'Every month'],
    [every(2, 'weeks'), 'Every 2 weeks'],
    [every(10, 'days'), 'Every 10 days'],
    [every(6, 'months'), 'Every 6 months'],
    [after(1), '1 day after completion'],
    [after(3), '3 days after completion'],
  ])('given %j, when said, then it is "%s"', (rule, said) => {
    expect(describeRecurrence(rule)).toBe(said);
  });
});

describe('localDate (the device’s calendar)', () => {
  it('given an instant, when read in a time zone, then it is the day it is there', () => {
    // Arrange
    const at = new Date('2026-12-08T01:30:00.000Z');

    // Act & Assert
    expect(localDate(at, 'UTC')).toBe('2026-12-08');
    expect(localDate(at, 'America/Sao_Paulo')).toBe('2026-12-07');
    expect(localDate(new Date('2026-12-31T23:30:00.000Z'), 'Asia/Tokyo')).toBe('2027-01-01');
  });

  it('given no time zone, when read, then it is the day in the device’s own', () => {
    // Arrange
    const at = new Date('2026-12-08T12:00:00.000Z');

    // Act & Assert
    expect(localDate(at)).toBe(localDate(at, Intl.DateTimeFormat().resolvedOptions().timeZone));
  });
});

describe('weekStartOf, monthStartOf and monthEndOf (the calendar’s weeks from Monday, UC-40; the focus history, UC-48)', () => {
  it.each([
    ['2026-12-07', '2026-12-07'],
    ['2026-12-09', '2026-12-07'],
    ['2026-12-13', '2026-12-07'],
    ['2027-01-01', '2026-12-28'],
  ])('given %s, when its week is read, then it starts on the Monday %s', (date, monday) => {
    expect(weekStartOf(date)).toBe(monday);
  });

  it.each([
    ['2026-12-12', '2026-12-01', '2026-12-31'],
    ['2028-02-10', '2028-02-01', '2028-02-29'],
    ['2027-02-28', '2027-02-01', '2027-02-28'],
    ['2026-04-30', '2026-04-01', '2026-04-30'],
  ])('given %s, when its month is read, then it runs from %s to %s', (date, first, last) => {
    expect(monthStartOf(date)).toBe(first);
    expect(monthEndOf(date)).toBe(last);
  });
});
