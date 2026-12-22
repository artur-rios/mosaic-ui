import { describe, expect, it } from 'vitest';

import { NO_MILESTONE } from '@mosaic/core';

import {
  addMonths,
  DAY_WIDTH,
  dayAt,
  draggedDates,
  firstShownDay,
  isoWeekOf,
  itemLabel,
  milestoneLabel,
  placementOf,
  roadmapGroups,
  shapeOf,
  timelineRange,
  unitsOf,
  unitStartOf,
  xOf,
  zoomIn,
  zoomOut,
  type LabelledItem,
} from './timeline';

// UC-68, FR-VW-07: a roadmap's timeline. Its scale and header by zoom, weeks, months or quarters (AF-02); where a day is
// drawn and which day is under a point; the shape of a work item by its dates, a bar, a point, or a point at its start;
// the dates a drag gives, a bar moved or one of its ends, a point moved or given a start, the start never after the due
// date (AF-01); the dates an undated item placed takes (step 3); its rows grouped under an issue project's milestones;
// and the words a screen reader says of each. Days are days of the calendar written YYYY-MM-DD, in no time zone, never
// compared with a clock.

describe('zoom (AF-02)', () => {
  it('given each zoom, when zoomed in and out, then it goes weeks, months, quarters, stopping at the ends', () => {
    expect([zoomIn('quarters'), zoomIn('months'), zoomIn('weeks')]).toEqual(['months', 'weeks', 'weeks']);
    expect([zoomOut('weeks'), zoomOut('months'), zoomOut('quarters')]).toEqual(['months', 'quarters', 'quarters']);
  });

  it.each([
    ['weeks', '2030-03-06', '2030-03-04'],
    ['months', '2030-03-06', '2030-03-01'],
    ['quarters', '2030-05-20', '2030-04-01'],
    ['quarters', '2030-12-31', '2030-10-01'],
  ] as const)('given the zoom %s and %s, when its unit starts, then it is %s', (zoom, date, expected) => {
    expect(unitStartOf(zoom, date)).toBe(expected);
  });

  it.each([
    ['2030-01-04', 1],
    ['2030-03-04', 10],
    ['2029-12-31', 1],
    ['2027-01-01', 53],
    ['2026-12-31', 53],
  ])('given %s, when its ISO week is asked, then it is %i', (date, week) => {
    expect(isoWeekOf(date)).toBe(week);
  });

  it('given weeks, when the header is drawn, then each week says its number and its Monday, a week of days wide', () => {
    // Act
    const units = unitsOf('weeks', { from: '2030-03-04', to: '2030-03-17' });

    // Assert
    expect(units).toEqual([
      { start: '2030-03-04', days: 7, label: 'W10', detail: 'Mar 4' },
      { start: '2030-03-11', days: 7, label: 'W11', detail: 'Mar 11' },
    ]);
  });

  it('given months and quarters, when the header is drawn, then each says its month or quarter and year, as wide as its days', () => {
    expect(unitsOf('months', { from: '2030-01-01', to: '2030-02-28' })).toEqual([
      { start: '2030-01-01', days: 31, label: 'Jan', detail: '2030' },
      { start: '2030-02-01', days: 28, label: 'Feb', detail: '2030' },
    ]);
    expect(unitsOf('quarters', { from: '2030-10-01', to: '2031-03-31' })).toEqual([
      { start: '2030-10-01', days: 92, label: 'Q4', detail: '2030' },
      { start: '2031-01-01', days: 90, label: 'Q1', detail: '2031' },
    ]);
  });
});

describe('the range and the scale', () => {
  it.each([
    ['weeks', '2030-03-06', '2030-02-25'],
    ['months', '2030-03-06', '2030-02-01'],
    ['quarters', '2030-03-06', '2029-10-01'],
  ] as const)(
    'given %s and today %s, when first shown, then the timeline starts on %s, the unit before today’s',
    (zoom, today, day) => {
      expect(firstShownDay(zoom, today)).toBe(day);
    },
  );

  it('given dates and today, when the range is made, then it runs from two units before the first to six after the last, whole units', () => {
    // Act
    const range = timelineRange('months', ['2030-03-15', '2030-05-02'], '2030-04-10');

    // Assert
    expect(range).toEqual({ from: '2030-01-01', to: '2030-11-30' });
  });

  it('given nothing dated, when the range is made, then it holds today, and at least 16 weeks, 9 months or 6 quarters', () => {
    expect(timelineRange('weeks', [], '2030-03-06')).toEqual({ from: '2030-02-18', to: '2030-06-09' });
    expect(timelineRange('quarters', [], '2030-03-06')).toEqual({ from: '2029-07-01', to: '2031-09-30' });
  });

  it('given a day, when drawn, then it is as far from the first day as its days times the zoom’s width; a point reads back its day', () => {
    // Act
    const x = xOf('2030-03-11', '2030-03-04', 'weeks');

    // Assert
    expect(x).toBe(7 * DAY_WIDTH.weeks);
    expect(dayAt(x, '2030-03-04', 'weeks')).toBe('2030-03-11');
    expect(dayAt(x + DAY_WIDTH.weeks - 1, '2030-03-04', 'weeks')).toBe('2030-03-11');
    expect(dayAt(-1, '2030-03-04', 'weeks')).toBe('2030-03-03');
  });
});

describe('a work item’s shape (step 1, FR-VW-07)', () => {
  it.each([
    [{ startDate: '2030-03-01', dueDate: '2030-03-20' }, 'bar'],
    [{ startDate: null, dueDate: '2030-03-20' }, 'point'],
    [{ startDate: '2030-03-01', dueDate: null }, 'start'],
    [{ startDate: null, dueDate: null }, null],
  ] as const)('given %j, when drawn, then it is a %s', (dates, shape) => {
    expect(shapeOf(dates)).toBe(shape);
  });
});

describe('the dates a drag gives (step 2, AF-01)', () => {
  const bar = { startDate: '2030-03-01', dueDate: '2030-03-20' };
  const point = { startDate: null, dueDate: '2030-03-20' };
  const startOnly = { startDate: '2030-03-01', dueDate: null };

  it('given a bar moved, then both dates shift by the days, whole days', () => {
    expect(draggedDates(bar, 'move', 3)).toEqual({ startDate: '2030-03-04', dueDate: '2030-03-23' });
    expect(draggedDates(bar, 'move', -7)).toEqual({ startDate: '2030-02-22', dueDate: '2030-03-13' });
  });

  it('given a bar’s ends dragged, then only that date changes', () => {
    expect(draggedDates(bar, 'start', -2)).toEqual({ startDate: '2030-02-27', dueDate: '2030-03-20' });
    expect(draggedDates(bar, 'due', 5)).toEqual({ startDate: '2030-03-01', dueDate: '2030-03-25' });
  });

  it('given an end dragged past the other, then it stops at it, a one-day bar (AF-01)', () => {
    expect(draggedDates(bar, 'start', 40)).toEqual({ startDate: '2030-03-20', dueDate: '2030-03-20' });
    expect(draggedDates(bar, 'due', -40)).toEqual({ startDate: '2030-03-01', dueDate: '2030-03-01' });
  });

  it('given a point moved, then its due date moves; given its start handle dragged left, it becomes a bar; right, a one-day bar', () => {
    expect(draggedDates(point, 'move', 2)).toEqual({ startDate: null, dueDate: '2030-03-22' });
    expect(draggedDates(point, 'due', -1)).toEqual({ startDate: null, dueDate: '2030-03-19' });
    expect(draggedDates(point, 'start', -4)).toEqual({ startDate: '2030-03-16', dueDate: '2030-03-20' });
    expect(draggedDates(point, 'start', 3)).toEqual({ startDate: '2030-03-20', dueDate: '2030-03-20' });
  });

  it('given a work item with a start only, when moved or its start dragged, then its start moves; its due end is none', () => {
    expect(draggedDates(startOnly, 'move', 1)).toEqual({ startDate: '2030-03-02', dueDate: null });
    expect(draggedDates(startOnly, 'start', -1)).toEqual({ startDate: '2030-02-28', dueDate: null });
    expect(draggedDates(startOnly, 'due', 1)).toBeNull();
  });

  it('given no days, or a change that changes nothing, then it is no change', () => {
    expect(draggedDates(bar, 'move', 0)).toBeNull();
    expect(draggedDates({ startDate: '2030-03-20', dueDate: '2030-03-20' }, 'start', 2)).toBeNull();
    expect(draggedDates({ startDate: null, dueDate: null }, 'move', 2)).toBeNull();
  });
});

describe('an undated item placed (step 3)', () => {
  it.each([
    ['weeks', '2030-03-04', '2030-03-10'],
    ['months', '2030-03-15', '2030-04-14'],
    ['months', '2030-01-31', '2030-02-27'],
    ['quarters', '2030-03-15', '2030-06-14'],
    ['quarters', '2030-11-30', '2031-02-27'],
  ] as const)('given %s and the day %s, when placed, then it is a bar to %s, one unit less a day', (zoom, day, due) => {
    expect(placementOf(zoom, day)).toEqual({ startDate: day, dueDate: due });
  });

  it.each([
    ['2030-01-31', 1, '2030-02-28'],
    ['2032-01-31', 1, '2032-02-29'],
    ['2030-03-15', 3, '2030-06-15'],
    ['2030-11-30', 3, '2031-02-28'],
    ['2030-03-31', -1, '2030-02-28'],
  ])('given %s, when %i months are added, then it is %s, a shorter month’s last day', (date, months, expected) => {
    expect(addMonths(date, months)).toBe(expected);
  });
});

describe('a roadmap’s rows (step 1)', () => {
  const issue = (title: string, milestone: string | null) => ({
    title,
    milestone: milestone === null ? null : { id: milestone, title: milestone, closed: false },
  });
  const milestones = [
    { id: 'later', title: 'Later', closed: false, dueDate: null },
    { id: 'beta', title: 'Beta', closed: true, dueDate: '2030-05-01' },
    { id: 'alpha', title: 'Alpha', closed: false, dueDate: '2030-04-01' },
  ];

  it('given a normal project, when grouped, then its work items are one group, under no milestone', () => {
    // Act
    const groups = roadmapGroups([issue('Paint', null)], 'Normal', [], {});

    // Assert
    expect(groups).toEqual([{ key: '', milestone: null, name: null, tasks: [issue('Paint', null)] }]);
    expect(roadmapGroups([], 'Normal', [], {})).toEqual([]);
  });

  it('given an issue project, when grouped, then each milestone groups its issues, by due date, undated after, closed ones too, and the issues with none last', () => {
    // Act
    const groups = roadmapGroups(
      [issue('Login', 'alpha'), issue('Sync', null), issue('Export', 'beta'), issue('Docs', 'alpha')],
      'Issue',
      milestones,
      {},
    );

    // Assert
    expect(groups.map((group) => [group.name, group.tasks.map((task) => task.title)])).toEqual([
      ['Alpha', ['Login', 'Docs']],
      ['Beta', ['Export']],
      ['Later', []],
      ['No milestone', ['Sync']],
    ]);
    expect(groups[1]?.milestone).toEqual(milestones[1]);
    expect(groups[3]).toMatchObject({ key: NO_MILESTONE, milestone: null });
  });

  it('given a milestone filter, when grouped, then the milestones it leaves out are not shown; no issue without one, no group for them', () => {
    // Act
    const groups = roadmapGroups([issue('Login', 'alpha')], 'Issue', milestones, { milestones: ['alpha'] });

    // Assert
    expect(groups.map((group) => group.name)).toEqual(['Alpha']);
  });
});

describe('what a screen reader says (NFR-16)', () => {
  const base: LabelledItem = {
    title: 'Paint',
    number: null,
    kind: 'Task',
    done: false,
    startDate: '2030-03-01',
    dueDate: '2030-03-20',
    dueTime: null,
  };

  it.each([
    [base, 'Paint: Mar 1, 2030 to Mar 20, 2030'],
    [{ ...base, dueTime: '14:30' }, 'Paint: Mar 1, 2030 to Mar 20, 2030 at 14:30'],
    [{ ...base, startDate: null }, 'Paint: due Mar 20, 2030'],
    [{ ...base, dueDate: null }, 'Paint: starts Mar 1, 2030, no due date'],
    [{ ...base, startDate: null, dueDate: null }, 'Paint: no dates'],
    [{ ...base, done: true }, 'Paint: Mar 1, 2030 to Mar 20, 2030, done'],
    [{ ...base, kind: 'Issue', number: 12, done: true }, '#12 Paint: Mar 1, 2030 to Mar 20, 2030, closed'],
  ] as const)('given %j, when named, then it is %j', (item, label) => {
    expect(itemLabel(item)).toBe(label);
  });

  it('given a milestone, when named, then it says it is one, its due date, and whether it is closed', () => {
    expect(milestoneLabel({ title: 'Beta', dueDate: '2030-05-01', closed: false })).toBe(
      'Milestone Beta: due May 1, 2030',
    );
    expect(milestoneLabel({ title: 'Beta', dueDate: '2030-05-01', closed: true })).toBe(
      'Milestone Beta: due May 1, 2030, closed',
    );
  });
});
