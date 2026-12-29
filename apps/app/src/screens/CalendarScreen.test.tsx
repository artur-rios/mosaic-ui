import type { CalendarEntry, CalendarSubscribedEntry, CalendarSubscription, Project, Task } from '@mosaic/core';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, useSearchParams } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { parseCalendarDate, parseCalendarView, type CalendarView } from '../calendar/periods';
import type { CalendarProblem, CalendarState } from '../stores/calendar-store';
import type { EventFormOpen, EventFormState } from '../stores/event-form-store';
import type { SubscriptionsState } from '../stores/subscriptions-store';
import { CalendarScreen, entryLabel } from './CalendarScreen';
import { PROJECTS_PATH, projectTaskPathOf } from './paths';

// UC-40 on screen (FR-CA-01, FR-CA-06): the month, week, day and agenda views; moving between periods and back to today,
// in the address; today marked; "+N more" opening the day; the days a grid the arrow keys move through; each entry in its
// kind's color with its kind, title, project, time and done state in its name, opening in its dialog on its board
// (AF-02); and the entries read for the days shown, following the store as sync and the day change it.

const INBOX: Project = {
  id: 'p1',
  kind: 'Normal',
  name: 'Inbox',
  key: 'inbox',
  contentKeyId: 'k1',
  inbox: true,
  createdAt: 0,
  openWorkItems: 2,
};
const HOME: Project = { ...INBOX, id: 'p2', name: 'Home', key: 'home', inbox: false };

function entry(
  id: string,
  title: string,
  date: string,
  { time = null, done = false, project = INBOX }: { time?: string | null; done?: boolean; project?: Project } = {},
): CalendarEntry {
  return {
    kind: 'work-item',
    id,
    title,
    date,
    time,
    done,
    task: { id, title, dueDate: date, dueTime: time, done } as Task,
    project,
  };
}

const ENTRIES: CalendarEntry[] = [
  entry('t1', 'Pay rent', '2026-12-09', { time: '18:00' }),
  entry('t2', 'Fix the tap', '2026-12-10', { done: true, project: HOME }),
  entry('t3', 'Plan the trip', '2026-12-31'),
];

function calendarStore({
  entries = ENTRIES,
  today = '2026-12-09',
  available = true,
  loadProblem = null,
}: {
  entries?: CalendarEntry[] | null;
  today?: string;
  available?: boolean;
  loadProblem?: CalendarProblem | null;
} = {}) {
  const show = vi.fn<(from: string, to: string) => Promise<void>>(() => Promise.resolve());
  const checkDay = vi.fn();
  const stopWatching = vi.fn();
  const watchDay = vi.fn(() => stopWatching);
  // A move puts the entry on its new day and says so, as the store does once the calendar moved it (UC-42).
  const reschedule = vi.fn<CalendarState['reschedule']>((moved, date) => {
    store.setState((state) => ({
      entries: (state.entries ?? []).map((each) => (each === moved ? { ...each, date } : each)),
      moved: { id: moved.id, title: moved.title, date },
    }));
    return Promise.resolve(true);
  });
  const store = createStore<CalendarState>()(() => ({
    available,
    today,
    range: null,
    entries,
    loadProblem,
    show,
    checkDay,
    watchDay,
    refresh: vi.fn(() => Promise.resolve()),
    forget: vi.fn(),
    moving: false,
    moved: null,
    moveProblem: null,
    reschedule,
  }));
  return { store, show, checkDay, watchDay, stopWatching, reschedule };
}

/** The calendar's route as the app has it: the view and the day in the address, a move pushed onto the history. */
function Route({
  store,
  eventForm,
  subscriptions,
}: {
  store: StoreApi<CalendarState>;
  eventForm?: StoreApi<EventFormState>;
  subscriptions?: StoreApi<SubscriptionsState>;
}) {
  const [params, setParams] = useSearchParams();
  return (
    <CalendarScreen
      store={store}
      {...(eventForm === undefined ? {} : { eventForm })}
      {...(subscriptions === undefined ? {} : { subscriptions })}
      view={parseCalendarView(params.get('view'))}
      date={parseCalendarDate(params.get('date'))}
      onNavigate={(view: CalendarView, date: string | null) => {
        setParams(date === null ? { view } : { view, date });
      }}
    />
  );
}

function show(
  path = '/calendar',
  options: Parameters<typeof calendarStore>[0] = {},
  eventForm?: StoreApi<EventFormState>,
  subscriptions?: StoreApi<SubscriptionsState>,
) {
  const fake = calendarStore(options);
  const router = createMemoryRouter(
    [
      {
        path: '/calendar',
        element: (
          <Route
            store={fake.store}
            {...(eventForm === undefined ? {} : { eventForm })}
            {...(subscriptions === undefined ? {} : { subscriptions })}
          />
        ),
      },
      { path: `${PROJECTS_PATH}/:key`, element: <h1>Board</h1> },
    ],
    { initialEntries: [path] },
  );
  const view = render(<RouterProvider router={router} />);
  const address = () => `${router.state.location.pathname}${router.state.location.search}`;
  return { ...fake, router, address, unmount: view.unmount };
}

/** The day cell of `date` in the grid shown. */
function day(date: string): HTMLElement {
  const cell = document.querySelector<HTMLElement>(`[data-date="${date}"]`);
  if (cell === null) {
    throw new Error(`no day ${date}`);
  }
  return cell;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CalendarScreen, the month (UC-40, FR-CA-01)', () => {
  it('given the calendar opened without a view or day, when shown, then it is today’s month, its weeks from Monday, the days of the grid read', () => {
    // Act
    const { show: read, watchDay, checkDay } = show();

    // Assert
    expect(screen.getByRole('heading', { name: 'Calendar', level: 1 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'December 2026', level: 2 })).toBeTruthy();
    const grid = screen.getByRole('grid', { name: 'December 2026' });
    expect(
      within(grid)
        .getAllByRole('columnheader')
        .map((header) => header.textContent),
    ).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(within(grid).getAllByRole('row')).toHaveLength(6);
    expect(within(grid).getAllByRole('gridcell')).toHaveLength(35);
    expect(read).toHaveBeenCalledWith('2026-11-30', '2027-01-03');
    expect(watchDay).toHaveBeenCalledTimes(1);
    expect(checkDay).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Month' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('given today in the month, when shown, then its day is marked current, in its name too, and Tab reaches it', () => {
    // Act
    show();

    // Assert
    const today = screen.getByRole('gridcell', { current: 'date' });
    expect(today.dataset.date).toBe('2026-12-09');
    expect(today.getAttribute('aria-label')).toBe('Wednesday, December 9, 2026, today, 1 entry');
    expect(today.tabIndex).toBe(0);
    expect(day('2026-12-08').tabIndex).toBe(-1);
    expect(day('2026-11-30').className).toContain('calendar-day-outside');
  });

  it('given issues on the calendar, when named, then each is an issue, open or closed with its reason, never done (UC-63)', () => {
    // Arrange
    const APP: Project = { ...INBOX, id: 'p3', kind: 'Issue', name: 'Mosaic app', key: 'app', inbox: false };
    const issueOf = (id: string, title: string, closeReason: 'Completed' | 'NotPlanned' | null): CalendarEntry => {
      const done = closeReason !== null;
      return {
        kind: 'work-item',
        id,
        title,
        date: '2026-12-09',
        time: null,
        done,
        task: { id, kind: 'Issue', title, dueDate: '2026-12-09', dueTime: null, done, closeReason } as Task,
        project: APP,
      };
    };

    // Act
    const names = [
      issueOf('i1', 'Fix the login', null),
      issueOf('i2', 'Add dark mode', 'Completed'),
      issueOf('i3', 'Sync conflicts', 'NotPlanned'),
    ].map((each) => entryLabel(each));

    // Assert
    expect(names).toEqual([
      'Issue: Fix the login, Mosaic app, all day, open',
      'Issue: Add dark mode, Mosaic app, all day, closed — completed',
      'Issue: Sync conflicts, Mosaic app, all day, closed — not planned',
    ]);
  });

  it('given work items due in the month, when shown, then each is on its due date with its title and project, its kind, time and done state in its name', () => {
    // Act
    show();

    // Assert
    const rent = within(day('2026-12-09')).getByRole('link', { name: 'Task: Pay rent, Inbox, at 18:00, open' });
    expect(rent.textContent).toBe('Pay rentInbox');
    expect(rent.className).toBe('calendar-entry calendar-entry-work-item');
    const tap = within(day('2026-12-10')).getByRole('link', { name: 'Task: Fix the tap, Home, all day, done' });
    expect(tap.className).toContain('calendar-entry-done');
    expect(tap.textContent).toBe('✓Fix the tapHome');
    expect(within(day('2026-12-31')).getByRole('link', { name: /^Task: Plan the trip/u })).toBeTruthy();
    expect(day('2026-12-11').getAttribute('aria-label')).toBe('Friday, December 11, 2026, nothing on the calendar');
  });

  it('given a day with more entries than it shows, when shown, then it shows two and "+N more", which opens the day', async () => {
    // Arrange
    const many = ['A', 'B', 'C', 'D', 'E'].map((title) => entry(title, title, '2026-12-15'));
    const { address } = show('/calendar', { entries: many });
    const cell = day('2026-12-15');

    // Act
    const shownBefore = within(cell)
      .getAllByRole('link')
      .map((link) => link.textContent);
    await userEvent.click(within(cell).getByRole('button', { name: '3 more on Tuesday, December 15, 2026' }));

    // Assert
    expect(shownBefore).toEqual(['AInbox', 'BInbox']);
    expect(address()).toBe('/calendar?view=day&date=2026-12-15');
    expect(screen.getByRole('heading', { name: 'Tuesday, December 15, 2026', level: 2 })).toBeTruthy();
  });

  it('given a day with exactly as many entries as it shows, when shown, then all show and no "+N more"', () => {
    // Arrange
    const three = ['A', 'B', 'C'].map((title) => entry(title, title, '2026-12-15'));

    // Act
    show('/calendar', { entries: three });

    // Assert
    expect(within(day('2026-12-15')).getAllByRole('link')).toHaveLength(3);
    expect(within(day('2026-12-15')).queryByRole('button')).toBeNull();
  });

  it('given an entry, when followed, then its task opens in its dialog on its board (AF-02)', async () => {
    // Arrange
    const { address } = show();

    // Act
    await userEvent.click(screen.getByRole('link', { name: /^Task: Fix the tap/u }));

    // Assert
    expect(address()).toBe(projectTaskPathOf('home', 't2'));
    expect(screen.getByRole('heading', { name: 'Board' })).toBeTruthy();
  });
});

describe('CalendarScreen, moving between periods (UC-40 step 3)', () => {
  it('given the month, when Next, Previous and Today are chosen, then the address and the period follow, Today leaving the day to the device', async () => {
    // Arrange
    const { address, show: read } = show();

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Next month' }));
    const next = address();
    const nextTitle = screen.getByRole('heading', { level: 2 }).textContent;
    await userEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    await userEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    const previous = address();
    await userEvent.click(screen.getByRole('button', { name: 'Today' }));

    // Assert
    expect(next).toBe('/calendar?view=month&date=2027-01-01');
    expect(nextTitle).toBe('January 2027');
    expect(read).toHaveBeenCalledWith('2026-12-28', '2027-01-31');
    expect(previous).toBe('/calendar?view=month&date=2026-11-01');
    expect(address()).toBe('/calendar?view=month');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('December 2026');
    expect(screen.getByRole('button', { name: 'Today' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('given another view chosen, when shown, then the address names it, the day kept', async () => {
    // Arrange
    const { address } = show('/calendar?view=month&date=2026-12-20');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Week' }));

    // Assert
    expect(address()).toBe('/calendar?view=week&date=2026-12-20');
    expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Dec 14 – Dec 20, 2026');
  });

  it('given the week, when moved on and back in the history, then each period comes back from the address', async () => {
    // Arrange
    const { address, router } = show('/calendar?view=week&date=2026-12-09');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Next week' }));
    const moved = address();
    await act(async () => {
      await router.navigate(-1);
    });

    // Assert
    expect(moved).toBe('/calendar?view=week&date=2026-12-16');
    expect(address()).toBe('/calendar?view=week&date=2026-12-09');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Dec 7 – Dec 13, 2026');
  });

  it.each([
    ['/calendar?view=year&date=2026-12-09', 'December 2026'],
    ['/calendar?view=day&date=someday', 'Wednesday, December 9, 2026'],
  ])('given the address %s, when shown, then what it does not name right is the default', (path, title) => {
    // Act
    show(path);

    // Assert
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(title);
  });
});

describe('CalendarScreen, the week and the day (FR-CA-01)', () => {
  it('given the week, when shown, then each day is a column from Monday, today marked, the all-day entries above the hours and the timed ones at their time', () => {
    // Act
    const { show: read } = show('/calendar?view=week&date=2026-12-09');

    // Assert
    expect(read).toHaveBeenCalledWith('2026-12-07', '2026-12-13');
    const grid = screen.getByRole('grid', { name: 'Dec 7 – Dec 13, 2026' });
    const columns = within(grid).getAllByRole('gridcell');
    expect(columns.map((column) => column.dataset.date)).toEqual([
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
    ]);
    expect(columns[2]?.getAttribute('aria-current')).toBe('date');
    const wednesday = day('2026-12-09');
    const timed = within(within(wednesday).getByRole('list', { name: 'By time' })).getByRole('link');
    expect(timed.getAttribute('aria-label')).toBe('Task: Pay rent, Inbox, at 18:00, open');
    expect(timed.textContent).toBe('18:00Pay rentInbox');
    expect(timed.closest('li')?.style.top).toBe('75%');
    const allDay = within(day('2026-12-10')).getByRole('list', { name: 'All day' });
    expect(within(allDay).getByRole('link', { name: /^Task: Fix the tap/u })).toBeTruthy();
    expect(within(within(wednesday).getByRole('list', { name: 'All day' })).queryByRole('link')).toBeNull();
  });

  it('given two entries at one time, when shown in the week, then they sit side by side', () => {
    // Arrange
    const both = [
      entry('a', 'Call the bank', '2026-12-09', { time: '09:00' }),
      entry('b', 'Call the school', '2026-12-09', { time: '09:00' }),
    ];

    // Act
    show('/calendar?view=week&date=2026-12-09', { entries: both });

    // Assert
    const items = within(within(day('2026-12-09')).getByRole('list', { name: 'By time' })).getAllByRole('listitem');
    expect(items.map((item) => [item.style.left, item.style.width])).toEqual([
      ['0%', '50%'],
      ['50%', '50%'],
    ]);
  });

  it('given a day’s name in the week, when chosen, then the day opens', async () => {
    // Arrange
    const { address } = show('/calendar?view=week&date=2026-12-09');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Open Thursday, December 10, 2026' }));

    // Assert
    expect(address()).toBe('/calendar?view=day&date=2026-12-10');
  });

  it('given the day, when shown, then it is one column, with its entries, and Next day moves to the next', async () => {
    // Arrange
    const { address, show: read } = show('/calendar?view=day&date=2026-12-09');

    // Act
    const columns = within(screen.getByRole('grid')).getAllByRole('gridcell');
    await userEvent.click(screen.getByRole('button', { name: 'Next day' }));

    // Assert
    expect(columns.map((column) => column.dataset.date)).toEqual(['2026-12-09']);
    expect(read).toHaveBeenCalledWith('2026-12-09', '2026-12-09');
    expect(address()).toBe('/calendar?view=day&date=2026-12-10');
    expect(within(day('2026-12-10')).getByRole('link', { name: /^Task: Fix the tap/u })).toBeTruthy();
  });
});

describe('CalendarScreen, the agenda (FR-CA-01)', () => {
  it('given the agenda, when shown, then it lists the days with entries from its day through the next 30, by day, the empty days left out', () => {
    // Act
    const { show: read } = show('/calendar?view=agenda&date=2026-12-09');

    // Assert
    expect(read).toHaveBeenCalledWith('2026-12-09', '2027-01-08');
    const list = screen.getByRole('list', { name: 'Dec 9, 2026 – Jan 8, 2027' });
    const days = within(list)
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent);
    expect(days).toEqual([
      'Wednesday, December 9, 2026 · Today',
      'Thursday, December 10, 2026',
      'Thursday, December 31, 2026',
    ]);
    expect(within(day('2026-12-09')).getByRole('link').textContent).toBe('18:00Pay rentInbox');
    expect(within(day('2026-12-10')).getByRole('link').textContent).toBe('All day✓Fix the tapHome');
  });

  it('given nothing in the agenda’s days, when shown, then it says so', () => {
    // Act
    show('/calendar?view=agenda&date=2027-02-01');

    // Assert
    expect(screen.getByText('Nothing is on the calendar in these days.')).toBeTruthy();
  });

  it('given nothing in the agenda’s days, when shown, then its line is drawn as an empty screen’s', () => {
    // Act
    show('/calendar?view=agenda&date=2027-02-01');

    // Assert
    expect([...screen.getByText('Nothing is on the calendar in these days.').classList]).toEqual([
      'calendar-agenda-empty',
      'state-note',
    ]);
  });

  it('given the agenda, when moved on, then it starts the day after its last', async () => {
    // Arrange
    const { address } = show('/calendar?view=agenda&date=2026-12-09');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Next 31 days' }));

    // Assert
    expect(address()).toBe('/calendar?view=agenda&date=2027-01-09');
  });
});

describe('CalendarScreen, the keyboard (NFR-16)', () => {
  it('given today focused in the month, when the arrow keys, Home and End are pressed, then the focus moves a day, a week, and to the week’s ends', async () => {
    // Arrange
    show();
    day('2026-12-09').focus();

    // Act & Assert
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(day('2026-12-10'));
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(day('2026-12-17'));
    await userEvent.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(day('2026-12-16'));
    await userEvent.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(day('2026-12-09'));
    await userEvent.keyboard('{Home}');
    expect(document.activeElement).toBe(day('2026-12-07'));
    await userEvent.keyboard('{End}');
    expect(document.activeElement).toBe(day('2026-12-13'));
    expect(day('2026-12-13').tabIndex).toBe(0);
    expect(day('2026-12-09').tabIndex).toBe(-1);
  });

  it('given the last day of the grid focused, when moved on by a week, then the next month shows with that day focused', async () => {
    // Arrange
    const { address } = show();
    day('2027-01-01').focus();

    // Act
    await userEvent.keyboard('{ArrowDown}');

    // Assert
    expect(address()).toBe('/calendar?view=month&date=2027-01-08');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('January 2027');
    expect(document.activeElement).toBe(day('2027-01-08'));
  });

  it('given a day focused in the month, when Page Down and Enter are pressed, then the next month shows, then the day focused opens', async () => {
    // Arrange
    const { address } = show();
    day('2026-12-09').focus();

    // Act
    await userEvent.keyboard('{PageDown}');
    const paged = address();
    const focused = (document.activeElement as HTMLElement).dataset.date;
    await userEvent.keyboard('{Enter}');

    // Assert
    expect(paged).toBe('/calendar?view=month&date=2027-01-01');
    expect(focused).toBe('2027-01-01');
    expect(address()).toBe('/calendar?view=day&date=2027-01-01');
  });

  it('given the week, when the arrow keys pass its Sunday, then the next week shows with Monday focused', async () => {
    // Arrange
    const { address } = show('/calendar?view=week&date=2026-12-09');
    day('2026-12-13').focus();

    // Act
    await userEvent.keyboard('{ArrowRight}');

    // Assert
    expect(address()).toBe('/calendar?view=week&date=2026-12-14');
    expect(document.activeElement).toBe(day('2026-12-14'));
  });

  it('given the agenda, when the arrow keys are pressed, then the focus moves between its listed days', async () => {
    // Arrange
    show('/calendar?view=agenda&date=2026-12-09');
    day('2026-12-09').focus();

    // Act
    await userEvent.keyboard('{ArrowDown}');
    const second = document.activeElement;
    await userEvent.keyboard('{End}');
    const last = document.activeElement;
    await userEvent.keyboard('{ArrowUp}');

    // Assert
    expect(second).toBe(day('2026-12-10'));
    expect(last).toBe(day('2026-12-31'));
    expect(document.activeElement).toBe(day('2026-12-10'));
  });

  it('given an entry focused in a day, when an arrow key is pressed, then the focus stays on it', async () => {
    // Arrange
    show();
    const link = screen.getByRole('link', { name: /^Task: Pay rent/u });
    link.focus();

    // Act
    await userEvent.keyboard('{ArrowRight}');

    // Assert
    expect(document.activeElement).toBe(link);
  });
});

describe('CalendarScreen, live (UC-40 with UC-38 AF-03)', () => {
  it('given the calendar open, when a sync brings another entry, then it shows on its day', () => {
    // Arrange
    const { store } = show();

    // Act
    act(() => {
      store.setState({ entries: [...ENTRIES, entry('t9', 'Water the plants', '2026-12-12')] });
    });

    // Assert
    expect(within(day('2026-12-12')).getByRole('link', { name: /^Task: Water the plants/u })).toBeTruthy();
  });

  it('given today’s month open, when the day changes, then today’s mark moves; given the last day of the month, then the next month shows', () => {
    // Arrange
    const { store, show: read } = show();

    // Act
    act(() => {
      store.setState({ today: '2026-12-10' });
    });
    const marked = screen.getByRole('gridcell', { current: 'date' }).dataset.date;
    act(() => {
      store.setState({ today: '2027-01-04' });
    });

    // Assert
    expect(marked).toBe('2026-12-10');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('January 2027');
    expect(read).toHaveBeenLastCalledWith('2026-12-28', '2027-01-31');
  });

  it('given a day named in the address, when today changes, then the period shown stays', () => {
    // Arrange
    const { store } = show('/calendar?view=month&date=2026-12-09');

    // Act
    act(() => {
      store.setState({ today: '2027-01-04' });
    });

    // Assert
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('December 2026');
    expect(screen.queryByRole('gridcell', { current: 'date' })).toBeNull();
  });

  it('given the calendar closed, when it unmounts, then the day is no longer watched', () => {
    // Arrange
    const { unmount, stopWatching } = show();

    // Act
    unmount();

    // Assert
    expect(stopWatching).toHaveBeenCalledTimes(1);
  });
});

describe('CalendarScreen, what it says', () => {
  it('given the entries being read, when shown, then it says so over the grid', () => {
    // Act
    show('/calendar', { entries: null });

    // Assert
    expect(screen.getByRole('status').textContent).toBe('Reading the calendar…');
    expect(screen.getByRole('grid')).toBeTruthy();
  });

  it('given the entries being read, when shown, then its line is drawn as a screen’s being read', () => {
    // Act
    show('/calendar', { entries: null });

    // Assert
    expect([...screen.getByRole('status').classList]).toEqual(['state-note']);
  });

  it.each([
    [{ kind: 'locked' } as const, "The vault's keys are not on this device: unlock the vault to see the calendar."],
    [{ kind: 'unavailable' } as const, 'The calendar cannot be read right now. Try again.'],
  ])('given a problem %j, when shown, then it says why', (loadProblem, said) => {
    // Act
    show('/calendar', { entries: null, loadProblem });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(said);
  });

  it('given no vault here, when shown, then it says the calendar needs one', () => {
    // Act
    show('/calendar', { available: false });

    // Assert
    expect(screen.getByText('The calendar needs a vault: sign in to a server and create or unlock it.')).toBeTruthy();
    expect(screen.queryByRole('grid')).toBeNull();
  });

  it('given an open and a done work item, when named, then each says its kind, title, project, time and done state', () => {
    // Act
    const names = ENTRIES.slice(0, 2).map(entryLabel);

    // Assert
    expect(names).toEqual(['Task: Pay rent, Inbox, at 18:00, open', 'Task: Fix the tap, Home, all day, done']);
  });
});

/** An occurrence of an event on the calendar, at `time` until `until` on `date`, or all day without a time. */
function eventEntry(
  id: string,
  title: string,
  date: string,
  {
    time = '09:00',
    until = '09:15',
    occurrence = null,
    place = null,
  }: { time?: string | null; until?: string | null; occurrence?: string | null; place?: string | null } = {},
): CalendarEntry {
  const start = Date.parse(`${date}T${time ?? '00:00'}:00.000Z`);
  return {
    kind: 'event',
    id,
    title,
    date,
    time,
    until: time === null ? null : until,
    allDay: time === null,
    place,
    occurrence,
    event: {
      eventId: id,
      occurrence,
      title,
      when: time === null ? { allDay: true, date } : { allDay: false, start, end: start + 15 * 60_000 },
      place,
      notes: null,
      reminders: [],
      changed: false,
      repeating: occurrence !== null,
    },
  };
}

/** The event dialog's store, fixed at `open`, its actions recorded. */
function eventFormStore(open: EventFormOpen | null = null) {
  const actions = {
    startNew: vi.fn<EventFormState['startNew']>(),
    openEvent: vi.fn<EventFormState['openEvent']>(() => Promise.resolve()),
    save: vi.fn<EventFormState['save']>(() => Promise.resolve(true)),
    remove: vi.fn<EventFormState['remove']>(() => Promise.resolve(true)),
    close: vi.fn(),
    forget: vi.fn(),
  };
  const store = createStore<EventFormState>()(() => ({
    available: true,
    open,
    gone: false,
    saving: false,
    problem: null,
    ...actions,
  }));
  return { store, ...actions };
}

const STANDUPS: CalendarEntry[] = [
  eventEntry('e1', 'Standup', '2026-12-07', { occurrence: '2026-12-07T09:00:00.000Z', place: 'Room 2' }),
  eventEntry('e1', 'Standup', '2026-12-14', { occurrence: '2026-12-14T09:00:00.000Z', place: 'Room 2' }),
  eventEntry('e2', 'Holiday', '2026-12-09', { time: null }),
];

describe('CalendarScreen and events (UC-41, FR-CA-02, FR-CA-05)', () => {
  it('given a repeating event and an all-day one, when shown in the month, then each occurrence is on its day, in the event color, its kind, title, place and times in its name', () => {
    // Act
    show('/calendar', { entries: STANDUPS }, eventFormStore().store);

    // Assert
    const first = within(day('2026-12-07')).getByRole('button', { name: /^Event: Standup/u });
    expect(first.getAttribute('aria-label')).toBe('Event: Standup, Room 2, from 09:00 to 09:15, repeats');
    expect(first.classList.contains('calendar-entry-event')).toBe(true);
    expect(within(day('2026-12-14')).getByRole('button', { name: /^Event: Standup/u })).toBeTruthy();
    expect(within(day('2026-12-09')).getByRole('button', { name: 'Event: Holiday, all day' })).toBeTruthy();
  });

  it('given an event in the week, when shown, then it sits at its time and takes as long as it lasts', () => {
    // Act
    show('/calendar?view=week&date=2026-12-07', { entries: STANDUPS }, eventFormStore().store);

    // Assert
    const timed = within(within(day('2026-12-07')).getByRole('list', { name: 'By time' })).getByRole('button');
    expect(timed.textContent).toBe('09:00–09:15StandupRoom 2');
    expect(timed.closest('li')?.style.top).toBe('37.5%');
    expect(Number.parseFloat(timed.closest('li')?.style.height ?? '')).toBeCloseTo((15 / 1440) * 100, 5);
    expect(within(within(day('2026-12-09')).getByRole('list', { name: 'All day' })).getByRole('button')).toBeTruthy();
  });

  it('given an occurrence, when chosen, then its event opens on that occurrence', async () => {
    // Arrange
    const form = eventFormStore();
    show('/calendar', { entries: STANDUPS }, form.store);

    // Act
    await userEvent.click(within(day('2026-12-14')).getByRole('button', { name: /^Event: Standup/u }));

    // Assert
    expect(form.openEvent).toHaveBeenCalledExactlyOnceWith('e1', '2026-12-14T09:00:00.000Z');
  });

  it('given the calendar, when New event is chosen, then a new event starts on the day shown at 09:00; on an empty day of the month, all day', async () => {
    // Arrange
    const form = eventFormStore();
    show('/calendar?date=2026-12-16', { entries: STANDUPS }, form.store);

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'New event' }));
    await userEvent.click(day('2026-12-18'));

    // Assert
    expect(form.startNew.mock.calls).toEqual([
      [{ date: '2026-12-16', time: '09:00' }],
      [{ date: '2026-12-18', time: null }],
    ]);
  });

  it('given the week, when a time slot or the all-day row of a day is chosen, then a new event starts there, at the half hour chosen', () => {
    // Arrange
    const form = eventFormStore();
    show('/calendar?view=week&date=2026-12-07', { entries: [] }, form.store);
    const hours = within(day('2026-12-08')).getByRole('list', { name: 'By time' });
    vi.spyOn(hours, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 1440 } as DOMRect);

    // Act
    fireEvent.click(hours, { clientY: 10 * 60 + 40 });
    fireEvent.click(within(day('2026-12-08')).getByRole('list', { name: 'All day' }));

    // Assert
    expect(form.startNew.mock.calls).toEqual([
      [{ date: '2026-12-08', time: '10:30' }],
      [{ date: '2026-12-08', time: null }],
    ]);
  });

  it('given a new event started, when shown, then its dialog shows over the calendar', () => {
    // Act
    show(
      '/calendar',
      { entries: [] },
      eventFormStore({
        eventId: null,
        occurrence: null,
        repeating: false,
        repeatText: null,
        values: {
          title: '',
          allDay: false,
          date: '2026-12-09',
          start: '2026-12-09T09:00',
          end: '2026-12-09T10:00',
          place: '',
          notes: '',
          reminders: [],
          repeat: null,
        },
      }).store,
    );

    // Assert
    expect(screen.getByRole('dialog', { name: 'New event' })).toBeTruthy();
  });

  it('given no events here, when shown, then there is no New event', () => {
    // Act
    show('/calendar');

    // Assert
    expect(screen.queryByRole('button', { name: 'New event' })).toBeNull();
  });
});

/** A drag's data, as the browser carries it from dragstart to drop. */
function dragData() {
  const data = new Map<string, string>();
  return {
    get types() {
      return [...data.keys()];
    },
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    effectAllowed: 'all',
    dropEffect: 'none',
  };
}

/** Drags `source` onto `target`, as the browser does: dragstart, then dragover and drop on the target. */
function drag(source: HTMLElement, target: HTMLElement): { accepted: boolean } {
  const dataTransfer = dragData();
  fireEvent.dragStart(source, { dataTransfer });
  const accepted = !fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
  return { accepted };
}

describe('CalendarScreen, moving a work item to another day (UC-42, FR-CA-07)', () => {
  it('given a work item in the month, when dragged onto another day, then it moves to that day, said', async () => {
    // Arrange
    const { reschedule } = show();
    const rent = within(day('2026-12-09')).getByRole('link', { name: /^Task: Pay rent/u });

    // Act
    const { accepted } = drag(rent, day('2026-12-17'));

    // Assert
    expect(accepted).toBe(true);
    expect(rent.getAttribute('draggable')).toBe('true');
    expect(reschedule).toHaveBeenCalledWith(ENTRIES[0], '2026-12-17');
    expect(await screen.findByRole('status')).toHaveProperty(
      'textContent',
      'Moved “Pay rent” to Thursday, December 17, 2026.',
    );
    expect(within(day('2026-12-17')).getByRole('link', { name: /^Task: Pay rent/u })).toBeTruthy();
  });

  it('given a done work item, when dragged onto another day, then it moves too', () => {
    // Arrange
    const { reschedule } = show();

    // Act
    drag(within(day('2026-12-10')).getByRole('link', { name: /^Task: Fix the tap/u }), day('2026-12-11'));

    // Assert
    expect(reschedule).toHaveBeenCalledWith(ENTRIES[1], '2026-12-11');
  });

  it('given the week, when a work item is dropped on another day’s time slot or all-day row, then it moves to that day, its time kept', () => {
    // Arrange
    const { reschedule } = show('/calendar?view=week&date=2026-12-09');
    const rent = within(day('2026-12-09')).getByRole('link', { name: /^Task: Pay rent/u });
    const tap = within(day('2026-12-10')).getByRole('link', { name: /^Task: Fix the tap/u });

    // Act
    drag(rent, within(day('2026-12-11')).getByRole('list', { name: 'By time' }));
    drag(tap, within(day('2026-12-12')).getByRole('list', { name: 'All day' }));

    // Assert
    expect(reschedule.mock.calls).toEqual([
      [ENTRIES[0], '2026-12-11'],
      [ENTRIES[1], '2026-12-12'],
    ]);
  });

  it('given a work item dropped on its own day, or something else dropped on a day, when dropped, then nothing moves', () => {
    // Arrange
    const { reschedule } = show();
    const foreign = { types: ['text/plain'], getData: () => 'hello', dropEffect: 'none' };

    // Act
    drag(within(day('2026-12-09')).getByRole('link', { name: /^Task: Pay rent/u }), day('2026-12-09'));
    const refused = fireEvent.dragOver(day('2026-12-11'), { dataTransfer: foreign });
    fireEvent.drop(day('2026-12-11'), { dataTransfer: foreign });

    // Assert
    expect(refused).toBe(true);
    expect(reschedule).not.toHaveBeenCalled();
  });

  it('given an event of Mosaic’s calendar, when dragged or moved by keyboard, then it does not move: only work items do (AF-01)', async () => {
    // Arrange
    const { reschedule } = show('/calendar', { entries: STANDUPS }, eventFormStore().store);
    const standup = within(day('2026-12-07')).getByRole('button', { name: /^Event: Standup/u });

    // Act
    drag(standup, day('2026-12-08'));
    standup.focus();
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');

    // Assert
    expect(standup.getAttribute('draggable')).toBeNull();
    expect(standup.getAttribute('aria-keyshortcuts')).toBeNull();
    expect(reschedule).not.toHaveBeenCalled();
  });

  it('given a work item focused, when Alt and the arrow keys are pressed, then it moves a day either way, or a week, and keeps the focus', async () => {
    // Arrange
    const { reschedule } = show();
    const rent = () => screen.getByRole('link', { name: /^Task: Pay rent/u });
    rent().focus();

    // Act
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(rent());
    });
    await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await vi.waitFor(() => {
      expect(rent().closest('[data-date]')?.getAttribute('data-date')).toBe('2026-12-17');
    });
    await userEvent.keyboard('{Alt>}{ArrowLeft}{/Alt}');
    await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}');

    // Assert
    expect(reschedule.mock.calls.map(([, date]) => date)).toEqual([
      '2026-12-10',
      '2026-12-17',
      '2026-12-16',
      '2026-12-09',
    ]);
    expect(document.activeElement).toBe(rent());
    expect(rent().getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown');
    const hint = document.getElementById(rent().getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toBe(
      'Alt and the arrow keys move a focused task to another day: left and right a day, up and down a week.',
    );
    expect(screen.getByRole('status').textContent).toBe('Moved “Pay rent” to Wednesday, December 9, 2026.');
  });

  it('given the day view, when a work item is moved by keyboard to the next day, then that day shows with it focused', async () => {
    // Arrange
    const { reschedule, address } = show('/calendar?view=day&date=2026-12-09');
    screen.getByRole('link', { name: /^Task: Pay rent/u }).focus();

    // Act
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');

    // Assert
    expect(reschedule).toHaveBeenCalledWith(ENTRIES[0], '2026-12-10');
    await vi.waitFor(() => {
      expect(address()).toBe('/calendar?view=day&date=2026-12-10');
    });
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('link', { name: /^Task: Pay rent/u }));
    });
  });

  it('given a move refused, when shown, then it says why', () => {
    // Arrange
    const { store } = show();

    // Act
    act(() => {
      store.setState({ moveProblem: 'The task has no due date: set one to put it on the calendar.' });
    });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('The task has no due date: set one to put it on the calendar.');
  });
});

const TEAM = {
  id: 's1',
  name: 'Team',
  color: 'green' as const,
  outOfDate: false,
  refreshedAt: new Date('2026-12-08T09:00:00Z'),
};

/** A subscribed calendar's event on `date`, at `time` or all day. */
function subscribedEntry(
  title: string,
  date: string,
  {
    time = '15:00',
    until = '16:30',
    subscription = TEAM,
  }: { time?: string | null; until?: string | null; subscription?: CalendarSubscribedEntry['subscription'] } = {},
): CalendarSubscribedEntry {
  const start = Date.parse(`${date}T${time ?? '00:00'}:00Z`);
  return {
    kind: 'subscribed-event',
    id: `${subscription.id}:${title}:`,
    title,
    date,
    time,
    until: time === null ? null : until,
    allDay: time === null,
    place: 'Room 4',
    description: 'Bring <b>notes</b>\nand coffee',
    occurrence: null,
    subscription,
    event: {
      uid: title,
      occurrence: null,
      title,
      when: time === null ? { allDay: true, date } : { allDay: false, start, end: start + 90 * 60_000 },
      lastDate: null,
      place: 'Room 4',
      description: 'Bring <b>notes</b>\nand coffee',
      repeating: false,
      subscription,
    },
  };
}

/** The subscribed calendars' store, fixed at `list`, its actions recorded. */
function subscriptionsStore(list: CalendarSubscription[] = [], feeds: SubscriptionsState['feeds'] = 'direct') {
  const actions = {
    load: vi.fn<SubscriptionsState['load']>(() => Promise.resolve()),
    subscribe: vi.fn<SubscriptionsState['subscribe']>(() => Promise.resolve(true)),
    refresh: vi.fn<SubscriptionsState['refresh']>(() => Promise.resolve()),
    remove: vi.fn<SubscriptionsState['remove']>(() => Promise.resolve(true)),
    forget: vi.fn(),
  };
  const store = createStore<SubscriptionsState>()(() => ({
    available: true,
    feeds,
    subscriptions: list,
    nextColor: 'gold',
    loadProblem: null,
    saving: false,
    formProblem: null,
    added: null,
    removing: null,
    removed: null,
    removeProblem: null,
    refreshing: false,
    refreshResult: null,
    ...actions,
  }));
  return { store, ...actions };
}

describe('CalendarScreen and subscribed calendars (UC-43, FR-CA-09, FR-CA-10)', () => {
  it('given a subscribed calendar’s events, when shown in the month, then each is on its day in its calendar’s color, named as a subscribed event of its calendar', () => {
    // Act
    show('/calendar', { entries: [subscribedEntry('Review', '2026-12-09')] }, undefined, subscriptionsStore().store);

    // Assert
    const review = within(day('2026-12-09')).getByRole('button', { name: /^Subscribed event, Team: Review/u });
    expect(review.getAttribute('aria-label')).toBe('Subscribed event, Team: Review, Room 4, from 15:00 to 16:30');
    expect(review.classList.contains('calendar-entry-subscribed-event')).toBe(true);
    expect(review.style.getPropertyValue('--calendar-entry-color')).toBe('var(--calendar-color-green)');
    expect(review.getAttribute('draggable')).toBeNull();
    expect(entryLabel(subscribedEntry('Trip', '2026-12-09', { time: null }))).toBe(
      'Subscribed event, Team: Trip, Room 4, all day',
    );
  });

  it('given a subscribed event in the week, when shown, then it sits at its time and takes as long as it lasts', () => {
    // Act
    show(
      '/calendar?view=week&date=2026-12-07',
      { entries: [subscribedEntry('Review', '2026-12-09')] },
      undefined,
      subscriptionsStore().store,
    );

    // Assert
    const timed = within(within(day('2026-12-09')).getByRole('list', { name: 'By time' })).getByRole('button');
    expect(timed.closest('li')?.style.top).toBe(`${String((15 / 24) * 100)}%`);
    expect(Number.parseFloat(timed.closest('li')?.style.height ?? '')).toBeCloseTo((90 / 1440) * 100, 5);
  });

  it('given a subscribed event, when chosen, then it opens read-only: its title, times, place, description as plain text and calendar, nothing to edit, delete or move; Escape closes it', async () => {
    // Arrange
    const form = eventFormStore();
    show('/calendar', { entries: [subscribedEntry('Review', '2026-12-09')] }, form.store, subscriptionsStore().store);

    // Act
    await userEvent.click(within(day('2026-12-09')).getByRole('button', { name: /^Subscribed event/u }));

    // Assert
    const dialog = screen.getByRole('dialog', { name: 'Review' });
    expect(form.openEvent).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/15:00 to 16:30/u)).toBeTruthy();
    expect(within(dialog).getByText('Room 4')).toBeTruthy();
    const description = dialog.querySelector('.subscribed-event-description');
    expect(description?.textContent).toBe('Bring <b>notes</b>\nand coffee');
    expect(description?.querySelector('b')).toBeNull();
    expect(within(dialog).getByText(/read-only in Mosaic/u)).toBeTruthy();
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Close']);
    expect(document.activeElement?.textContent).toBe('Close');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Review' })).toBeNull();
  });

  it('given a subscribed event, when dragged onto another day or moved by keyboard, then it does not move (AF-01 of UC-42)', async () => {
    // Arrange
    const fake = show(
      '/calendar',
      { entries: [subscribedEntry('Review', '2026-12-09')] },
      undefined,
      subscriptionsStore().store,
    );
    const review = within(day('2026-12-09')).getByRole('button', { name: /^Subscribed event/u });

    // Act
    const { accepted } = drag(review, day('2026-12-10'));
    review.focus();
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');

    // Assert
    expect(accepted).toBe(false);
    expect(fake.reschedule).not.toHaveBeenCalled();
  });

  it('given a calendar whose last refresh failed, when shown, then its events are marked and the calendar says it may be out of date, with its last refresh (AF-05)', () => {
    // Arrange
    const stale = { ...TEAM, outOfDate: true };
    const subscriptions = subscriptionsStore([
      {
        id: 's1',
        name: 'Team',
        address: 'https://calendar.example/team.ics',
        color: 'green',
        createdAt: new Date('2026-12-08T09:00:00Z'),
        fetched: true,
        refreshedAt: new Date('2026-12-08T09:00:00Z'),
        failedAt: new Date('2026-12-09T09:00:00Z'),
        failure: 'calendar-feed-unreachable',
        outOfDate: true,
      },
    ]);

    // Act
    show(
      '/calendar',
      { entries: [subscribedEntry('Review', '2026-12-09', { subscription: stale })] },
      undefined,
      subscriptions.store,
    );

    // Assert
    const review = within(day('2026-12-09')).getByRole('button', { name: /^Subscribed event/u });
    expect(review.getAttribute('aria-label')).toMatch(/, possibly out of date$/u);
    expect(review.classList.contains('calendar-entry-out-of-date')).toBe(true);
    expect(
      screen.getByText(/^“Team” could not be refreshed: its events may be out of date\. Last refreshed /u),
    ).toBeTruthy();
    expect(subscriptions.load).toHaveBeenCalled();
  });

  it('given subscriptions here, when Subscribed calendars is chosen, then their dialog opens; without, there is no such button', async () => {
    // Arrange
    show('/calendar', {}, undefined, subscriptionsStore().store);

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Subscribed calendars' }));

    // Assert
    expect(screen.getByRole('dialog', { name: 'Subscribed calendars' })).toBeTruthy();
  });

  it('given the calendar, when its toolbar is drawn, then New event is its one main button and the subscriptions’ is quiet', () => {
    // Act
    show('/calendar', {}, eventFormStore().store, subscriptionsStore().store);

    // Assert
    expect([...document.querySelectorAll('.button-primary')].map(({ textContent }) => textContent)).toEqual([
      'New event',
    ]);
    expect([...screen.getByRole('button', { name: 'Subscribed calendars' }).classList]).toContain('button-quiet');
  });

  it('given no subscribed calendars here, when shown, then there is no Subscribed calendars button', () => {
    // Act
    show('/calendar');

    // Assert
    expect(screen.queryByRole('button', { name: 'Subscribed calendars' })).toBeNull();
  });
});
