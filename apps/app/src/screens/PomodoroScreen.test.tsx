import { type PomodoroSession, type StartSession, type Task, type TodayView } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import { createPomodoroStore, type PomodoroService } from '../stores/pomodoro-store';
import { noneFinished, sessionChanges } from '../stores/testing/pomodoro';
import type { TodayState } from '../stores/today-store';
import { PomodoroScreen } from './PomodoroScreen';

// UC-45 in the Pomodoro view (FR-TD-08: the dashboard links to it): the session on with its countdown, Focus for a
// session on its own, and today's work items, due and planned, each with ▶ for a session for it.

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
  suggestions: [],
  recentNotes: [],
  pinnedNotes: [],
  milestones: [],
};

function show({ view = VIEW, available = true }: { view?: TodayView | null; available?: boolean } = {}) {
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
  const pomodoro = available
    ? createPomodoroStore({ pomodoro: () => service, notifier: {}, sync: null })
    : createPomodoroStore({ pomodoro: null, notifier: {}, sync: null });
  const load = vi.fn(() => Promise.resolve());
  const today = createStore<TodayState>()(() => ({
    available: true,
    view,
    loadProblem: null,
    load,
    checkDay: vi.fn(),
    watchDay: vi.fn(() => vi.fn()),
    refresh: vi.fn(() => Promise.resolve()),
    planning: null,
    planProblem: null,
    setPlanned: vi.fn(() => Promise.resolve(true)),
    forget: vi.fn(),
  }));
  render(
    <MemoryRouter>
      <PomodoroScreen pomodoro={pomodoro} today={today} />
    </MemoryRouter>,
  );
  return { service, starts, load };
}

describe('PomodoroScreen (UC-45)', () => {
  it('given the view, when it opens, then it is headed, reads the session on and says none is on', async () => {
    // Act
    const { service } = show();

    // Assert
    expect(screen.getByRole('heading', { name: 'Pomodoro', level: 1 })).toBeTruthy();
    expect(await screen.findByText('No focus session is on.')).toBeTruthy();
    expect(service.current).toHaveBeenCalled();
  });

  it('given the view, when Focus is pressed, then a session on its own starts and counts down', async () => {
    // Arrange
    const { starts } = show();

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Focus' }));

    // Assert
    expect(starts).toEqual([{ workItemId: null }]);
    expect(await screen.findByRole('timer', { name: 'Time left' })).toBeTruthy();
  });

  it('given today’s work items, when ▶ is pressed on one, then a session for it starts', async () => {
    // Arrange
    const { starts } = show();
    const list = screen.getByRole('region', { name: 'Focus on a work item for today' });

    // Act
    await userEvent.click(within(list).getByRole('button', { name: 'Focus on: Pay rent' }));

    // Assert
    expect(within(list).getByRole('button', { name: 'Focus on: Call mum' })).toBeTruthy();
    expect(starts).toEqual([{ workItemId: 't1' }]);
    expect(await screen.findByText('On “Pay rent”')).toBeTruthy();
  });

  it('given today’s lists not read yet, when it opens, then it reads them', () => {
    // Act
    const { load } = show({ view: null });

    // Assert
    expect(load).toHaveBeenCalledOnce();
  });

  it('given nothing due or planned, when shown, then it says so', () => {
    // Act
    show({ view: { ...VIEW, due: [], planned: [] } });

    // Assert
    expect(screen.getByText('Nothing is due or planned today.')).toBeTruthy();
  });

  it('given the view, when shown, then it links to the focus history (UC-48)', () => {
    // Act
    show();

    // Assert
    expect(screen.getByRole('link', { name: 'Focus history' }).getAttribute('href')).toBe('/pomodoro/history');
  });

  it('given the view, when shown, then it links to the Pomodoro settings (UC-49)', () => {
    // Act
    show();

    // Assert
    expect(screen.getByRole('link', { name: 'Pomodoro settings' }).getAttribute('href')).toBe('/pomodoro/settings');
  });

  it('given no vault, when shown, then it says Pomodoro needs the vault, with no Focus', () => {
    // Act
    show({ available: false });

    // Assert
    expect(screen.getByText('Pomodoro needs the vault: sign in and unlock it first.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Focus' })).toBeNull();
  });
});

describe('PomodoroScreen: Pause, Resume and Stop (UC-46)', () => {
  it('given a session started from the view, when it is paused, resumed and stopped there, then each shows', async () => {
    // Arrange
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Focus' }));
    await screen.findByRole('timer', { name: 'Time left' });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    const paused = await screen.findByText(/^Paused,/u);
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    const resumed = await screen.findByText(/left, until/u);
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));

    // Assert
    expect(paused).toBeTruthy();
    expect(resumed).toBeTruthy();
    expect(await screen.findByText('No focus session is on.')).toBeTruthy();
  });
});

describe('the look of the Pomodoro view', () => {
  it('given no session, when shown, then Focus is its one primary button, until a session is on', async () => {
    // Arrange
    show();
    await screen.findByText('No focus session is on.');
    const primary = () => [...document.querySelectorAll('.button-primary')].map(({ textContent }) => textContent);
    const before = primary();

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Focus' }));
    await screen.findByRole('timer', { name: 'Time left' });

    // Assert
    expect(before).toEqual(['Focus']);
    expect(primary()).toEqual([]);
  });

  it('given nothing due or planned, or no vault, when shown, then the line that says so is a state line', () => {
    // Act
    show({ view: { ...VIEW, due: [], planned: [] } });
    show({ available: false });

    // Assert
    for (const line of ['Nothing is due or planned today.', 'Pomodoro needs the vault: sign in and unlock it first.']) {
      expect([...screen.getByText(line).classList]).toContain('state-note');
    }
  });
});
