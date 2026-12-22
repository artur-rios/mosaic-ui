import { FOCUS_PRESETS, focusPeriodOf, isCalendarDate, type FocusPeriod, type FocusPreset } from '@mosaic/core';

import { dayLabel, periodTitle, rangeTitle } from '../calendar/periods';

// The focus history's period in the app (UC-48 step 1): today, this week, this month, each stepping back and forward, or
// a range of days (the owner's decision of 2026-12-10). It is in the address so reloading and going back keep it: a preset
// with a day it holds, `?period=week&date=2026-12-07`, or none for the one holding today, which follows the day as it
// changes; a range with its days, `?period=range&from=2026-11-01&to=2026-11-30`. Without a period, or with one that is not
// one, it is this week.

/** The period the address names: a preset holding `date`, today's when null, or a range of days. */
export type FocusSelection = { kind: FocusPreset; date: string | null } | { kind: 'range'; from: string; to: string };

/** This week, which the history opens on (the owner's decision of 2026-12-10). */
export const THIS_WEEK: FocusSelection = { kind: 'week', date: null };

/** The period the address's `params` name: this week when they name none, or one that is not a period. */
export function parseFocusSelection(params: URLSearchParams): FocusSelection {
  const kind = params.get('period');
  if (kind === 'range') {
    const from = params.get('from') ?? '';
    const to = params.get('to') ?? '';
    return isCalendarDate(from) && isCalendarDate(to) && from <= to ? { kind, from, to } : THIS_WEEK;
  }
  const preset = FOCUS_PRESETS.find((each) => each === kind);
  if (preset === undefined) {
    return THIS_WEEK;
  }
  const date = params.get('date');
  return { kind: preset, date: date !== null && isCalendarDate(date) ? date : null };
}

/** The address's parameters for `selection`: none for this week. */
export function selectionParams(selection: FocusSelection): Record<string, string> {
  if (selection.kind === 'range') {
    return { period: 'range', from: selection.from, to: selection.to };
  }
  if (selection.kind === 'week' && selection.date === null) {
    return {};
  }
  return selection.date === null ? { period: selection.kind } : { period: selection.kind, date: selection.date };
}

/** The period `selection` names, its preset's holding `today` when it names no day. */
export function periodOfSelection(selection: FocusSelection, today: string): FocusPeriod {
  return selection.kind === 'range' ? selection : focusPeriodOf(selection.kind, selection.date ?? today);
}

/** The period in words: "Saturday, December 12, 2026", "Dec 7 – Dec 13, 2026", "December 2026", or the range's days. */
export function focusPeriodTitle(period: FocusPeriod): string {
  switch (period.kind) {
    case 'day':
      return dayLabel(period.from);
    case 'month':
      return periodTitle('month', period.from);
    default:
      return rangeTitle(period.from, period.to);
  }
}
