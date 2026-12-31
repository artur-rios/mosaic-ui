import type { PomodoroSession, StartSession, Task, TodayView } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { HomeState } from '../stores/home-store';
import { createPomodoroStore, type PomodoroService } from '../stores/pomodoro-store';
import { noneFinished, sessionChanges } from '../stores/testing/pomodoro';
import type { TodayState } from '../stores/today-store';
import { POMODORO_PATH, VAULT_HOME_PATH } from './paths';
import { TodayScreen } from './TodayScreen';

// UC-45 on the dashboard (FR-TD-08, FR-TD-09, as UC-38 left room for): Focus beside the heading starts a session on its
// own in one press, ▶ on each work item due or planned one for it; the session on shows with its countdown; the links
// lead to the Pomodoro view.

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

const VIEW: TodayView = {
  date: '2026-12-10',
  due: [{ task: { id: 't1', title: 'Pay rent', dueDate: '2026-12-10' } as Task, project: INBOX, overdue: false }],
  planned: [
    { task: { id: 't2', title: 'Call mum', plannedFor: '2026-12-10' } as Task, project: INBOX, earlier: false },
  ],
  suggestions: [
    { task: { id: 't3', title: 'Paint the hall' } as Task, project: INBOX, reason: 'started', date: '2026-12-09' },
  ],
  recentNotes: [],
  pinnedNotes: [],
  milestones: [],
};

function show() {
  let current: PomodoroSession | null = null;
  const starts: StartSession[] = [];
  const service: PomodoroService = {
    current: vi.fn(() => Promise.resolve(current)),
    start: (input) => {
      starts.push(input);
      current = {
        id: 's',
        kind: 'focus',
        workItem: input.workItemId == null ? null : { id: input.workItemId, title: 'Pay rent' },
        startedAt: new Date(),
        endsAt: new Date(Date.now() + 25 * 60_000),
        pausedAt: null,
        state: 'running',
        deviceId: 'd',
        startedHere: true,
        supersededBy: null,
      };
      return Promise.resolve({ session: current, stopped: [] });
    },
    settle: () => Promise.resolve([]),
    superseded: () => Promise.resolve(null),
    dismissSuperseded: () => Promise.resolve(),
    ...noneFinished(),
    ...sessionChanges(
      () => current,
      (next) => (current = next),
    ),
  };
  const pomodoro = createPomodoroStore({ pomodoro: () => service, notifier: {}, sync: null });
  const today = createStore<TodayState>()(() => ({
    available: true,
    view: VIEW,
    loadProblem: null,
    load: vi.fn(() => Promise.resolve()),
    checkDay: vi.fn(),
    watchDay: vi.fn(() => vi.fn()),
    refresh: vi.fn(() => Promise.resolve()),
    planning: null,
    planProblem: null,
    setPlanned: vi.fn(() => Promise.resolve(true)),
    forget: vi.fn(),
  }));
  const home = createStore<HomeState>()(() => ({
    server: { state: 'reachable', url: 'https://api.example.com', version: '1.0.0' },
    localData: { state: 'ready', schemaVersion: 11 },
    checkServer: vi.fn(() => Promise.resolve()),
    openLocalData: () => Promise.resolve(),
  }));
  const router = createMemoryRouter(
    [
      {
        path: VAULT_HOME_PATH,
        element: (
          <TodayScreen
            store={today}
            home={home}
            pomodoro={pomodoro}
            version="0.1.0"
            onOpenNote={vi.fn()}
            onNewNote={vi.fn()}
          />
        ),
      },
      { path: POMODORO_PATH, element: <h1>Pomodoro view</h1> },
    ],
    { initialEntries: [VAULT_HOME_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { service, starts, router };
}

describe('TodayScreen with Pomodoro (UC-45)', () => {
  it('given the dashboard, when it opens, then it reads the session on and shows that none is on', async () => {
    // Act
    const { service } = show();

    // Assert
    const focus = screen.getByRole('region', { name: 'Focus session' });
    expect(await within(focus).findByText('No focus session is on.')).toBeTruthy();
    expect(service.current).toHaveBeenCalled();
  });

  it('given the dashboard, when Focus beside the heading is pressed, then a session on its own starts and counts down (FR-TD-09)', async () => {
    // Arrange
    const { starts } = show();

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Focus' }));

    // Assert
    expect(starts).toEqual([{ workItemId: null }]);
    expect(await screen.findByRole('timer', { name: 'Time left' })).toBeTruthy();
  });

  it('given work items due and planned, when ▶ is pressed on one, then a session for it starts', async () => {
    // Arrange
    const { starts } = show();

    // Act
    await userEvent.click(
      within(screen.getByRole('region', { name: 'Due today and overdue' })).getByRole('button', {
        name: 'Focus on: Pay rent',
      }),
    );

    // Assert
    expect(starts).toEqual([{ workItemId: 't1' }]);
    expect(
      within(screen.getByRole('region', { name: 'Planned for today' })).getByRole('button', {
        name: 'Focus on: Call mum',
      }),
    ).toBeTruthy();
  });

  it('given a suggested task, when ▶ is pressed on it, then a session for it starts (FR-TD-09)', async () => {
    // Arrange
    const { starts } = show();

    // Act
    await userEvent.click(
      within(screen.getByRole('region', { name: 'Suggestions' })).getByRole('button', {
        name: 'Focus on: Paint the hall',
      }),
    );

    // Assert
    expect(starts).toEqual([{ workItemId: 't3' }]);
  });

  it('given the links, when Pomodoro is followed, then the Pomodoro view opens (FR-TD-08)', async () => {
    // Arrange
    const { router } = show();

    // Act
    await userEvent.click(
      within(screen.getByRole('navigation', { name: 'Go to' })).getByRole('link', { name: 'Pomodoro' }),
    );

    // Assert
    expect(router.state.location.pathname).toBe(POMODORO_PATH);
  });
});

describe('TodayScreen with Pomodoro: Pause, Resume and Stop (UC-46)', () => {
  it('given a session started from the dashboard, when it is paused, resumed and stopped there, then each shows in its section', async () => {
    // Arrange
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Focus' }));
    const focus = screen.getByRole('region', { name: 'Focus session' });
    await within(focus).findByRole('timer', { name: 'Time left' });

    // Act
    await userEvent.click(within(focus).getByRole('button', { name: 'Pause' }));
    const paused = await within(focus).findByText(/^Paused,/u);
    await userEvent.click(within(focus).getByRole('button', { name: 'Resume' }));
    const resumed = await within(focus).findByText(/left, until/u);
    await userEvent.click(within(focus).getByRole('button', { name: 'Stop' }));

    // Assert
    expect(paused).toBeTruthy();
    expect(resumed).toBeTruthy();
    expect(await within(focus).findByText('No focus session is on.')).toBeTruthy();
  });
});

describe('the look of the session on Today', () => {
  it('given the dashboard, when shown, then its session is a card, and Focus is not its primary button', async () => {
    // Act
    show();

    // Assert
    const focus = screen.getByRole('region', { name: 'Focus session' });
    expect((await within(focus).findByText('No focus session is on.')).closest('.focus-panel')?.className).toBe(
      'focus-panel card',
    );
    expect(screen.getByRole('button', { name: 'Focus' }).className).toBe('focus-start');
  });
});
