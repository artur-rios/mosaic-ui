import { VaultLockedError, type FocusHistory, type FocusPeriod } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FocusSelection } from '../pomodoro/focus-periods';
import { createFocusHistoryStore, type FocusHistoryService } from '../stores/focus-history-store';
import { FocusHistoryScreen } from './FocusHistoryScreen';

// UC-48 in the app: the focus history, from the Pomodoro view. It opens on this week; today, this week and this month
// each step back and forward, and a range of days is picked with two dates (step 1, the owner's decision of 2026-12-10).
// The completed focus sessions show summed per day, per project and per work item, with their total, in tables (step 2);
// a period without any says so (AF-01); a work item in the Trash is marked so, and one deleted for good shows as
// "Deleted work item" (AF-02). Everything is reached by keyboard.

const MINUTE = 60_000;
const HOME = { id: 'p1', key: 'home', name: 'Home' };

const FULL: Omit<FocusHistory, 'period'> = {
  total: { focusMs: 125 * MINUTE, sessions: 5 },
  days: [
    { date: '2026-12-08', focusMs: 75 * MINUTE, sessions: 3 },
    { date: '2026-12-10', focusMs: 50 * MINUTE, sessions: 2 },
  ],
  projects: [
    { project: HOME, focusMs: 75 * MINUTE, sessions: 3 },
    { project: null, focusMs: 50 * MINUTE, sessions: 2 },
  ],
  workItems: [
    {
      workItem: { kind: 'task', id: 't1', title: 'Write the report', trashed: false, project: HOME },
      focusMs: 50 * MINUTE,
      sessions: 2,
    },
    {
      workItem: { kind: 'task', id: 't2', title: 'Call the bank', trashed: true, project: HOME },
      focusMs: 25 * MINUTE,
      sessions: 1,
    },
    { workItem: { kind: 'deleted' }, focusMs: 25 * MINUTE, sessions: 1 },
    { workItem: { kind: 'none' }, focusMs: 25 * MINUTE, sessions: 1 },
  ],
};

const EMPTY: Omit<FocusHistory, 'period'> = {
  total: { focusMs: 0, sessions: 0 },
  days: [],
  projects: [],
  workItems: [],
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-12T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

function show({
  selection = { kind: 'week', date: null },
  answer = () => Promise.resolve(FULL),
  available = true,
}: {
  selection?: FocusSelection;
  answer?: (period: FocusPeriod) => Promise<Omit<FocusHistory, 'period'>>;
  available?: boolean;
} = {}) {
  const history = vi.fn(async (period: FocusPeriod) => ({ period, ...(await answer(period)) }));
  const service: FocusHistoryService = { history, complete: () => Promise.resolve([]) };
  const store = createFocusHistoryStore({ pomodoro: available ? () => service : null, sync: null, timeZone: 'UTC' });
  const onNavigate = vi.fn<(selection: FocusSelection) => void>();
  render(<FocusHistoryScreen store={store} selection={selection} onNavigate={onNavigate} />);
  return { history, onNavigate };
}

/** The rows of the table captioned `name`, each its header's and cells' text. */
function rowsOf(name: string): string[][] {
  const table = screen.getByRole('table', { name });
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      [...within(row).getAllByRole('rowheader'), ...within(row).getAllByRole('cell')].map((cell) => cell.textContent),
    );
}

describe('FocusHistoryScreen (UC-48 main flow)', () => {
  it('given this week, when it opens, then it reads the week and shows the total and the tables per day, project and work item', async () => {
    // Act
    const { history } = show();

    // Assert
    expect(screen.getByRole('heading', { name: 'Focus history', level: 1 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Dec 7 – Dec 13, 2026', level: 2 })).toBeTruthy();
    expect(await screen.findByText('2 h 5 min of focus in 5 sessions')).toBeTruthy();
    expect(history).toHaveBeenCalledWith({ kind: 'week', from: '2026-12-07', to: '2026-12-13' });
    expect(rowsOf('By day')).toEqual([
      ['Tuesday, December 8, 2026', '1 h 15 min', '3'],
      ['Thursday, December 10, 2026', '50 min', '2'],
    ]);
    expect(rowsOf('By project')).toEqual([
      ['Home', '1 h 15 min', '3'],
      ['No project', '50 min', '2'],
    ]);
    expect(rowsOf('By work item')).toEqual([
      ['Write the report', 'Home', '50 min', '2'],
      ['Call the bank (in the Trash)', 'Home', '25 min', '1'],
      ['Deleted work item', 'No project', '25 min', '1'],
      ['No work item', 'No project', '25 min', '1'],
    ]);
  });

  it.each([
    [{ kind: 'day', date: null }, 'Saturday, December 12, 2026', { kind: 'day', from: '2026-12-12', to: '2026-12-12' }],
    [{ kind: 'month', date: '2026-11-03' }, 'November 2026', { kind: 'month', from: '2026-11-01', to: '2026-11-30' }],
    [
      { kind: 'range', from: '2026-11-20', to: '2026-12-05' },
      'Nov 20 – Dec 5, 2026',
      { kind: 'range', from: '2026-11-20', to: '2026-12-05' },
    ],
  ] as const)('given the period %j, when shown, then it is titled %j and read', async (selection, title, period) => {
    // Act
    const { history } = show({ selection });

    // Assert
    expect(screen.getByRole('heading', { name: title, level: 2 })).toBeTruthy();
    await screen.findByText(/of focus in/u);
    expect(history).toHaveBeenCalledWith(period);
  });
});

describe('FocusHistoryScreen: picking a period (UC-48 step 1)', () => {
  it.each([
    [{ kind: 'week', date: null }, 'Previous week', { kind: 'week', date: '2026-11-30' }],
    [{ kind: 'week', date: null }, 'Next week', { kind: 'week', date: '2026-12-14' }],
    [{ kind: 'day', date: '2026-12-01' }, 'Previous day', { kind: 'day', date: '2026-11-30' }],
    [{ kind: 'month', date: null }, 'Next month', { kind: 'month', date: '2027-01-01' }],
    [{ kind: 'month', date: '2026-03-15' }, 'Previous month', { kind: 'month', date: '2026-02-01' }],
  ] as const)('given %j, when %s is pressed, then it goes to %j', async (selection, button, to) => {
    // Arrange
    const { onNavigate } = show({ selection });

    // Act
    await userEvent.click(screen.getByRole('button', { name: button }));

    // Assert
    expect(onNavigate).toHaveBeenCalledWith(to);
  });

  it.each([
    ['Today', { kind: 'day', date: null }],
    ['This week', { kind: 'week', date: null }],
    ['This month', { kind: 'month', date: null }],
  ] as const)('given another period, when %s is pressed, then it goes there', async (button, to) => {
    // Arrange
    const { onNavigate } = show({ selection: { kind: 'range', from: '2026-11-01', to: '2026-11-05' } });

    // Act
    await userEvent.click(screen.getByRole('button', { name: button }));

    // Assert
    expect(onNavigate).toHaveBeenCalledWith(to);
  });

  it('given this week, when shown, then This week is pressed, and a range has no previous or next', () => {
    // Act
    show();

    // Assert
    expect(screen.getByRole('button', { name: 'This week' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Today' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('given a range shown, when shown, then it cannot step back or forward', () => {
    // Act
    show({ selection: { kind: 'range', from: '2026-11-01', to: '2026-11-05' } });

    // Assert
    expect(screen.queryByRole('button', { name: /^(Previous|Next) /u })).toBeNull();
  });

  it('given two days typed, when the range is shown, then it goes to those days', async () => {
    // Arrange
    const { onNavigate } = show();
    const form = screen.getByRole('form', { name: 'Range of days' });

    // Act
    await userEvent.clear(within(form).getByLabelText('From'));
    await userEvent.type(within(form).getByLabelText('From'), '2026-11-01');
    await userEvent.clear(within(form).getByLabelText('To'));
    await userEvent.type(within(form).getByLabelText('To'), '2026-11-30');
    await userEvent.click(within(form).getByRole('button', { name: 'Show' }));

    // Assert
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'range', from: '2026-11-01', to: '2026-11-30' });
  });

  it('given a range ending before it starts, when shown, then it says why and goes nowhere', async () => {
    // Arrange
    const { onNavigate } = show();
    const form = screen.getByRole('form', { name: 'Range of days' });

    // Act
    await userEvent.clear(within(form).getByLabelText('From'));
    await userEvent.type(within(form).getByLabelText('From'), '2026-12-05');
    await userEvent.clear(within(form).getByLabelText('To'));
    await userEvent.type(within(form).getByLabelText('To'), '2026-12-01');
    await userEvent.click(within(form).getByRole('button', { name: 'Show' }));

    // Assert
    expect(within(form).getByRole('alert').textContent).toBe(
      'The range ends before it starts: give its first day, then its last.',
    );
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('given this week, when the range form opens, then it holds the week’s days', () => {
    // Act
    show();

    // Assert
    const form = screen.getByRole('form', { name: 'Range of days' });
    expect(within(form).getByLabelText<HTMLInputElement>('From').value).toBe('2026-12-07');
    expect(within(form).getByLabelText<HTMLInputElement>('To').value).toBe('2026-12-13');
  });

  it('given the keyboard only, when Tab reaches Previous week and Enter is pressed, then it goes back a week', async () => {
    // Arrange
    const { onNavigate } = show();

    // Act
    await userEvent.tab();
    await userEvent.keyboard('{Enter}');

    // Assert
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Previous week');
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'week', date: '2026-11-30' });
  });
});

describe('FocusHistoryScreen with nothing to show (UC-48 AF-01) or nothing to read', () => {
  it('given no completed focus session in the period, when shown, then it says so, with no tables', async () => {
    // Act
    show({ answer: () => Promise.resolve(EMPTY) });

    // Assert
    expect(await screen.findByText('No completed focus sessions in this period.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it.each([
    [new VaultLockedError(), "The vault's keys are not on this device: unlock the vault to see the focus history."],
    [new Error('down'), 'The focus history cannot be read right now. Try again.'],
  ])('given the history cannot be read (%s), when shown, then it says why', async (error, said) => {
    // Act
    show({ answer: () => Promise.reject(error) });

    // Assert
    expect(await screen.findByText(said)).toBeTruthy();
  });

  it('given no vault, when shown, then it says the history needs the vault', () => {
    // Act
    show({ available: false });

    // Assert
    expect(screen.getByText('The focus history needs the vault: sign in and unlock it first.')).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
  });
});

describe('the look of the focus history', () => {
  it('given the focus history, when a table of sums shows, then every part keeps its role and each cell names its column', async () => {
    // Arrange
    show();

    // Act
    const table = await screen.findByRole('table', { name: 'By work item' });

    // Assert
    // Laid out as cards on a phone, a table's elements lose the roles they do not name.
    const roles = (selector: string) => [
      ...new Set([...table.querySelectorAll(selector)].map((part) => part.getAttribute('role'))),
    ];
    expect(table.getAttribute('role')).toBe('table');
    expect(roles('thead, tbody')).toEqual(['rowgroup']);
    expect(roles('tr')).toEqual(['row']);
    expect(roles('thead th')).toEqual(['columnheader']);
    expect(roles('tbody th')).toEqual(['rowheader']);
    expect(roles('tbody td')).toEqual(['cell']);
    const heads = within(table)
      .getAllByRole('columnheader')
      .map(({ textContent }) => textContent);
    expect(heads).toEqual(['Work item', 'Project', 'Focus time', 'Sessions']);
    for (const row of table.querySelectorAll('tbody tr')) {
      expect([...row.children].map((cell) => cell.getAttribute('data-label'))).toEqual(heads);
      expect(row.children[0]?.tagName).toBe('TH');
    }
    expect(within(table).getAllByRole('rowgroup')).toHaveLength(2);
    expect(within(table).getAllByRole('row')).toHaveLength(5);
  });

  it('given nothing to show, when shown, then the line that says so is a state line', async () => {
    // Act
    show({ answer: () => Promise.resolve(EMPTY) });
    show({ available: false });

    // Assert
    for (const line of [
      await screen.findByText('No completed focus sessions in this period.'),
      screen.getByText('The focus history needs the vault: sign in and unlock it first.'),
    ]) {
      expect([...line.classList]).toContain('state-note');
    }
  });
});
