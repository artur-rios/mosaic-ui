import type { DueMilestone, Milestone, PinnedNote, RecentNote, Task, TodayView } from '@mosaic/core';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { HomeState } from '../stores/home-store';
import type { TodayProblem, TodayState } from '../stores/today-store';
import { CALENDAR_PATH, DRAWINGS_PATH, PROJECTS_PATH, projectTaskPathOf, VAULT_HOME_PATH } from './paths';
import { TodayScreen } from './TodayScreen';

// UC-38 on screen: the dashboard's sections, each a headed region; the due tasks, the overdue marked in words, each
// opening on its board; the clear day (AF-01); the notes, pinned and recent, and a new note; the links; the device's
// status; and the lists read again when the day changes (AF-03). UC-39: the planned tasks after the due ones, an earlier
// day's plan said, each removed from today; the suggestions, each added to today, after the clear day.

const INBOX = {
  id: 'p1',
  kind: 'Normal' as const,
  name: 'Inbox',
  key: 'inbox',
  contentKeyId: 'k1',
  inbox: true,
  createdAt: 0,
  openWorkItems: 2,
};
const HOME = { ...INBOX, id: 'p2', name: 'Home', key: 'home', inbox: false };

function task(id: string, title: string, dueDate: string | null, dueTime: string | null = null): Task {
  return { id, title, dueDate, dueTime } as Task;
}

function plannedTask(id: string, title: string, plannedFor: string): Task {
  return { ...task(id, title, null), plannedFor };
}

const RECENT: RecentNote[] = [
  { itemId: 'n1', path: 'Work/Idea.md', title: 'Idea', changedAt: new Date('2026-12-08T09:00:00.000Z') },
  { itemId: 'n2', path: 'Shopping.md', title: 'Shopping', changedAt: new Date('2026-12-07T09:00:00.000Z') },
];
const PINNED: PinnedNote[] = [{ itemId: 'n3', path: 'Plan.md', title: 'Plan' }];

const VIEW: TodayView = {
  date: '2026-12-08',
  due: [
    { task: task('t1', 'Fix the tap', '2026-12-01', '18:00'), project: HOME, overdue: true },
    { task: task('t2', 'Pay rent', '2026-12-08'), project: INBOX, overdue: false },
  ],
  planned: [
    { task: plannedTask('t3', 'Sort the post', '2026-12-07'), project: HOME, earlier: true },
    { task: plannedTask('t4', 'Call mum', '2026-12-08'), project: INBOX, earlier: false },
  ],
  suggestions: [
    { task: task('t5', 'Paint the hall', null), project: HOME, reason: 'started', date: '2026-12-07' },
    { task: task('t6', 'Book flights', '2026-12-11'), project: INBOX, reason: 'due', date: '2026-12-11' },
  ],
  recentNotes: RECENT,
  pinnedNotes: PINNED,
  milestones: [],
};

function show({
  view = VIEW,
  loadProblem = null,
  available = true,
  planning = null,
  planProblem = null,
}: {
  view?: TodayView | null;
  loadProblem?: TodayProblem | null;
  available?: boolean;
  planning?: string | null;
  planProblem?: string | null;
} = {}) {
  const load = vi.fn(() => Promise.resolve());
  const checkDay = vi.fn();
  const stopWatching = vi.fn();
  const watchDay = vi.fn(() => stopWatching);
  const setPlanned = vi.fn<(taskId: string, planned: boolean) => Promise<boolean>>(() => Promise.resolve(true));
  const store = createStore<TodayState>()(() => ({
    available,
    view,
    loadProblem,
    load,
    checkDay,
    watchDay,
    refresh: vi.fn(() => Promise.resolve()),
    planning,
    planProblem,
    setPlanned,
    forget: vi.fn(),
  }));
  const checkServer = vi.fn(() => Promise.resolve());
  const home = createStore<HomeState>()(() => ({
    server: { state: 'reachable', url: 'https://api.example.com', version: '1.0.0' },
    localData: { state: 'ready', schemaVersion: 11 },
    checkServer,
    openLocalData: () => Promise.resolve(),
  }));
  const onOpenNote = vi.fn<(path: string) => void>();
  const onNewNote = vi.fn<() => void>();
  const router = createMemoryRouter(
    [
      {
        path: VAULT_HOME_PATH,
        element: (
          <TodayScreen store={store} home={home} version="0.1.0" onOpenNote={onOpenNote} onNewNote={onNewNote} />
        ),
      },
      { path: `${PROJECTS_PATH}/:key`, element: <h1>Board</h1> },
      { path: `${PROJECTS_PATH}/:key/milestones`, element: <h1>Milestones</h1> },
      { path: PROJECTS_PATH, element: <h1>Projects</h1> },
      { path: DRAWINGS_PATH, element: <h1>Drawings</h1> },
      { path: CALENDAR_PATH, element: <h1>Calendar</h1> },
    ],
    { initialEntries: [VAULT_HOME_PATH] },
  );
  const view_ = render(<RouterProvider router={router} />);
  return {
    load,
    checkDay,
    watchDay,
    stopWatching,
    onOpenNote,
    onNewNote,
    router,
    checkServer,
    setPlanned,
    unmount: view_.unmount,
  };
}

function region(name: string) {
  return screen.getByRole('region', { name });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TodayScreen (UC-38)', () => {
  it('given the dashboard, when it opens, then its lists are read, the day watched, and it is headed with today’s date', () => {
    // Act
    const { load, watchDay } = show();

    // Assert
    expect(load).toHaveBeenCalledTimes(1);
    expect(watchDay).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Today', level: 1 })).toBeTruthy();
    expect(screen.getByText('Tuesday, December 8, 2026')).toBeTruthy();
  });

  it('given due tasks, when shown, then each lists its title, project and due date, the overdue one marked in words', () => {
    // Act
    show();

    // Assert
    const due = region('Due today and overdue');
    const items = within(due).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Fix the tapHome · Overdue · due 2026-12-01 18:00',
      'Pay rentInbox · due 2026-12-08',
    ]);
    expect(
      within(due)
        .getByRole('link', { name: /^Fix the tap/u })
        .getAttribute('aria-label'),
    ).toBe('Fix the tap, Home, overdue, due 2026-12-01 18:00');
    expect(
      within(due)
        .getByRole('link', { name: /^Pay rent/u })
        .getAttribute('aria-label'),
    ).toBe('Pay rent, Inbox, due 2026-12-08');
  });

  it('given a due task, when followed, then its board opens with it', async () => {
    // Arrange
    const { router } = show();

    // Act
    await userEvent.click(within(region('Due today and overdue')).getByRole('link', { name: /^Fix the tap/u }));

    // Assert
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(projectTaskPathOf('home', 't1'));
    expect(screen.getByRole('heading', { name: 'Board' })).toBeTruthy();
  });

  it('given nothing due or planned, when shown, then it says the day is clear, and the suggestions follow (AF-01)', () => {
    // Act
    show({ view: { ...VIEW, due: [], planned: [] } });

    // Assert
    const due = region('Due today and overdue');
    expect(within(due).getByText('Nothing is due or planned: the day is clear.')).toBeTruthy();
    expect(within(due).queryByRole('list')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Planned for today' })).toBeNull();
    expect(due.compareDocumentPosition(region('Suggestions')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('given nothing due but tasks planned, when shown, then the due part says only that nothing is due', () => {
    // Act
    show({ view: { ...VIEW, due: [] } });

    // Assert
    expect(within(region('Due today and overdue')).getByText('Nothing is due.')).toBeTruthy();
  });

  it('given due tasks, when shown, then they offer no plan to add or remove', () => {
    // Act
    show();

    // Assert
    expect(within(region('Due today and overdue')).queryByRole('button')).toBeNull();
  });

  it('given planned tasks, when shown, then they come after the due ones, each with its project, an earlier day’s plan said', () => {
    // Act
    show();

    // Assert
    const planned = region('Planned for today');
    expect(
      region('Due today and overdue').compareDocumentPosition(planned) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(planned)
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('aria-label')]),
    ).toEqual([
      ['Sort the postHome · planned Dec 7', 'Sort the post, Home, planned Dec 7'],
      ['Call mumInbox', 'Call mum, Inbox'],
    ]);
  });

  it('given a planned task, when followed, then its board opens with it', async () => {
    // Arrange
    const { router } = show();

    // Act
    await userEvent.click(within(region('Planned for today')).getByRole('link', { name: /^Sort the post/u }));

    // Assert
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(projectTaskPathOf('home', 't3'));
  });

  it('given a planned task, when removed from today, then its plan is removed (step 3)', async () => {
    // Arrange
    const { setPlanned } = show();

    // Act
    await userEvent.click(
      within(region('Planned for today')).getByRole('button', { name: 'Remove from today: Call mum' }),
    );

    // Assert
    expect(setPlanned.mock.calls).toEqual([['t4', false]]);
  });

  it('given suggestions, when shown, then each says its project and why, and adds it to today (step 1)', async () => {
    // Arrange
    const { setPlanned } = show();
    const suggestions = region('Suggestions');

    // Act
    await userEvent.click(within(suggestions).getByRole('button', { name: 'Add to today: Book flights' }));

    // Assert
    expect(
      within(suggestions)
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('aria-label')]),
    ).toEqual([
      ['Paint the hallHome · started Dec 7', 'Paint the hall, Home, started Dec 7'],
      ['Book flightsInbox · due Dec 11', 'Book flights, Inbox, due Dec 11'],
    ]);
    expect(setPlanned.mock.calls).toEqual([['t6', true]]);
  });

  it('given no planned tasks and no suggestions, when shown, then neither part shows', () => {
    // Act
    show({ view: { ...VIEW, planned: [], suggestions: [] } });

    // Assert
    expect(screen.queryByRole('region', { name: 'Planned for today' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Suggestions' })).toBeNull();
  });

  it('given a plan being changed, when shown, then the plan actions wait', () => {
    // Act
    show({ planning: 't4' });

    // Assert
    for (const button of [
      ...within(region('Planned for today')).getAllByRole('button'),
      ...within(region('Suggestions')).getAllByRole('button'),
    ]) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('given a plan change refused, when shown, then the refusal is said', () => {
    // Act
    show({ planProblem: 'The task is due today or overdue: it is on today already.' });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('The task is due today or overdue: it is on today already.');
  });

  it('given pinned and recent notes, when shown, then each list has them, by title, opening each', async () => {
    // Arrange
    const { onOpenNote } = show();
    const notes = region('Notes');

    // Act
    await userEvent.click(within(region('Recent notes')).getByRole('button', { name: 'Idea' }));
    await userEvent.click(within(region('Pinned notes')).getByRole('button', { name: 'Plan' }));

    // Assert
    expect(
      within(region('Pinned notes'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Plan']);
    expect(
      within(region('Recent notes'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['IdeaWork', 'Shopping']);
    expect(notes.contains(region('Recent notes'))).toBe(true);
    expect(onOpenNote.mock.calls).toEqual([['Work/Idea.md'], ['Plan.md']]);
  });

  it('given no notes, when shown, then each list says it is empty', () => {
    // Act
    show({ view: { ...VIEW, recentNotes: [], pinnedNotes: [] } });

    // Assert
    expect(within(region('Pinned notes')).getByText('No pinned notes.')).toBeTruthy();
    expect(within(region('Recent notes')).getByText('No notes yet.')).toBeTruthy();
  });

  it('given notes that cannot be read here, when shown, then the notes section is left out', () => {
    // Act
    show({ view: { ...VIEW, recentNotes: null, pinnedNotes: null } });

    // Assert
    expect(screen.queryByRole('region', { name: 'Notes' })).toBeNull();
  });

  it('given the new-note action, when chosen, then a new note starts', async () => {
    // Arrange
    const { onNewNote } = show();

    // Act
    await userEvent.click(within(region('Notes')).getByRole('button', { name: 'New note' }));

    // Assert
    expect(onNewNote).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Calendar', CALENDAR_PATH],
    ['Boards', PROJECTS_PATH],
    ['Drawings', DRAWINGS_PATH],
  ])('given the links, when %s is followed, then it opens', async (name, path) => {
    // Arrange
    const { router } = show();

    // Act
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Go to' })).getByRole('link', { name }));

    // Assert
    expect(router.state.location.pathname).toBe(path);
  });

  it('given the dashboard, when shown, then this device’s status is in a section of its own', () => {
    // Act
    const { checkServer } = show();

    // Assert
    const device = region('This device');
    expect(within(device).getByText('Version 0.1.0')).toBeTruthy();
    expect(within(device).getByRole('status', { name: 'Server' }).textContent).toBe(
      'The server at https://api.example.com answers (version 1.0.0).',
    );
    expect(within(device).getByRole('status', { name: 'Data on this device' }).textContent).toBe(
      'The data on this device is ready (schema version 11).',
    );
    expect(checkServer).toHaveBeenCalledTimes(1);
  });

  it('given the lists not read yet, when shown, then it says they are being read', () => {
    // Act
    show({ view: null });

    // Assert
    expect(screen.getByRole('status', { name: 'Today' }).textContent).toBe('Reading today’s lists…');
  });

  it('given the lists unreadable, when shown, then it says so', () => {
    // Act
    show({ view: null, loadProblem: { kind: 'unavailable' } });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('Today’s lists cannot be read right now. Try again.');
  });

  it('given the vault locked, when shown, then the home screen shows as before, the device’s status with it', () => {
    // Act
    show({ view: null, loadProblem: { kind: 'locked' } });

    // Assert
    expect(screen.getByRole('heading', { name: 'Mosaic', level: 1 })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Today' })).toBeNull();
    expect(screen.getByRole('status', { name: 'Server' })).toBeTruthy();
  });

  it('given the page shown again or focused, when it happens, then the day is checked (AF-03)', () => {
    // Arrange
    const { checkDay } = show();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');

    // Act
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });

    // Assert
    expect(checkDay).toHaveBeenCalledTimes(2);
  });

  it('given the page hidden, when its visibility changes, then the day is not checked', () => {
    // Arrange
    const { checkDay } = show();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    // Act
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // Assert
    expect(checkDay).not.toHaveBeenCalled();
  });

  it('given the dashboard left, when it closes, then the day is no longer watched', () => {
    // Arrange
    const { stopWatching, checkDay, unmount } = show();

    // Act
    unmount();
    window.dispatchEvent(new Event('focus'));

    // Assert
    expect(stopWatching).toHaveBeenCalledTimes(1);
    expect(checkDay).not.toHaveBeenCalled();
  });
});

describe('TodayScreen’s milestones due (UC-65, FR-TD-02)', () => {
  const APP = { ...INBOX, id: 'p3', kind: 'Issue' as const, name: 'Mosaic app', key: 'app', inbox: false };
  function milestone(id: string, title: string, dueDate: string, closed: number, total: number): Milestone {
    return {
      id,
      projectId: APP.id,
      title,
      description: null,
      dueDate,
      closed: false,
      closedAt: null,
      createdAt: 0,
      progress: { closed, total },
    };
  }
  function issue(id: string, title: string, number: number | null): Task {
    return { ...task(id, title, null), kind: 'Issue', number };
  }
  const MILESTONES: DueMilestone[] = [
    {
      milestone: milestone('m1', 'Beta', '2026-12-01', 1, 3),
      project: APP,
      overdue: true,
      issues: [issue('i1', 'Fix the login', 12), issue('i2', 'Dark mode', null)],
    },
    {
      milestone: milestone('m2', 'Launch', '2026-12-08', 0, 1),
      project: APP,
      overdue: false,
      issues: [issue('i3', 'Notes', 3)],
    },
  ];

  it('given open milestones due today and overdue, when shown, then each is listed with its project, the overdue said, its progress and its open issues', () => {
    // Act
    show({ view: { ...VIEW, milestones: MILESTONES } });

    // Assert
    const section = screen.getByRole('region', { name: 'Milestones due' });
    const beta = within(section).getByRole('link', {
      name: 'Milestone Beta, Mosaic app, Overdue, due 2026-12-01, 1 of 3 issues closed',
    });
    expect(beta.getAttribute('href')).toBe('/projects/app/milestones');
    expect(
      within(section).getByRole('link', { name: 'Milestone Launch, Mosaic app, due 2026-12-08, 0 of 1 issue closed' }),
    ).toBeTruthy();
    const issues = within(section).getByRole('list', { name: 'Open issues of Beta' });
    expect(
      within(issues)
        .getAllByRole('link')
        .map((link) => [link.getAttribute('aria-label'), link.getAttribute('href')]),
    ).toEqual([
      ['Fix the login, app#12', projectTaskPathOf('app', 'i1')],
      ['Dark mode, Draft — no number yet', projectTaskPathOf('app', 'i2')],
    ]);
  });

  it('given no milestone due, when shown, then the dashboard has no milestones section', () => {
    // Act
    show();

    // Assert
    expect(screen.queryByRole('region', { name: 'Milestones due' })).toBeNull();
  });
});

/** The classes of `element`. */
const classesOf = (element: Element) => [...element.classList];

describe('the look of Today', () => {
  it('given nothing due, planned or noted, when shown, then each empty line is a state line', () => {
    // Act
    show({ view: { ...VIEW, due: [], planned: [], suggestions: [], recentNotes: [], pinnedNotes: [] } });

    // Assert
    for (const line of ['Nothing is due or planned: the day is clear.', 'No pinned notes.', 'No notes yet.']) {
      expect(classesOf(screen.getByText(line))).toContain('state-note');
    }
  });

  it('given the lists not read yet, when shown, then the line that says so is a state line', () => {
    // Act
    show({ view: null });

    // Assert
    expect(classesOf(screen.getByText('Reading today’s lists…'))).toContain('state-note');
  });

  it('given tasks planned and suggested, when shown, then what each row does is a quiet button, and nothing is primary', () => {
    // Act
    show();

    // Assert
    expect(classesOf(screen.getByRole('button', { name: 'Add to today: Paint the hall' }))).toContain('button-quiet');
    expect(classesOf(screen.getByRole('button', { name: 'Remove from today: Call mum' }))).toContain('button-quiet');
    expect(document.querySelectorAll('.button-primary')).toHaveLength(0);
  });
});
