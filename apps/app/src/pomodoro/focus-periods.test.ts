import { describe, expect, it } from 'vitest';

import { focusPeriodTitle, parseFocusSelection, periodOfSelection, selectionParams } from './focus-periods';

// UC-48 step 1 in the app: the period of the focus history is in the address, `?period=week&date=2026-12-07` or
// `?period=range&from=2026-11-01&to=2026-11-30`, so reloading and going back keep it. Without one it is this week, which
// follows today (the owner's decision of 2026-12-10).

describe('parseFocusSelection (the address)', () => {
  it.each([
    ['', { kind: 'week', date: null }],
    ['period=day', { kind: 'day', date: null }],
    ['period=month&date=2026-11-03', { kind: 'month', date: '2026-11-03' }],
    ['period=week&date=not-a-day', { kind: 'week', date: null }],
    ['period=year', { kind: 'week', date: null }],
    ['period=range&from=2026-11-01&to=2026-11-30', { kind: 'range', from: '2026-11-01', to: '2026-11-30' }],
    ['period=range&from=2026-11-30&to=2026-11-01', { kind: 'week', date: null }],
    ['period=range&from=2026-11-01', { kind: 'week', date: null }],
  ])('given ?%s, when read, then it is %j', (query, selection) => {
    expect(parseFocusSelection(new URLSearchParams(query))).toEqual(selection);
  });

  it.each([
    [{ kind: 'week', date: null }, {}],
    [{ kind: 'day', date: null }, { period: 'day' }],
    [
      { kind: 'month', date: '2026-11-03' },
      { period: 'month', date: '2026-11-03' },
    ],
    [
      { kind: 'range', from: '2026-11-01', to: '2026-11-30' },
      { period: 'range', from: '2026-11-01', to: '2026-11-30' },
    ],
  ] as const)('given %j, when written in the address, then it is %j', (selection, params) => {
    expect(selectionParams(selection)).toEqual(params);
  });
});

describe('periodOfSelection and focusPeriodTitle', () => {
  it.each([
    [{ kind: 'week', date: null }, { kind: 'week', from: '2026-12-07', to: '2026-12-13' }, 'Dec 7 – Dec 13, 2026'],
    [{ kind: 'day', date: null }, { kind: 'day', from: '2026-12-12', to: '2026-12-12' }, 'Saturday, December 12, 2026'],
    [{ kind: 'month', date: '2026-11-03' }, { kind: 'month', from: '2026-11-01', to: '2026-11-30' }, 'November 2026'],
    [
      { kind: 'range', from: '2026-10-20', to: '2026-11-05' },
      { kind: 'range', from: '2026-10-20', to: '2026-11-05' },
      'Oct 20 – Nov 5, 2026',
    ],
  ] as const)(
    'given %j on 12 December 2026, when its period is read, then it is %j, titled %j',
    (selection, period, title) => {
      // Act
      const read = periodOfSelection(selection, '2026-12-12');

      // Assert
      expect(read).toEqual(period);
      expect(focusPeriodTitle(read)).toBe(title);
    },
  );
});
