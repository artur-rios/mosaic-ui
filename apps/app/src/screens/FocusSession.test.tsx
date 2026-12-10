import { SessionRunningError, type PomodoroSession, type StartSession, type SupersededNotice } from '@mosaic/core';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPomodoroStore, type PomodoroService } from '../stores/pomodoro-store';
import { FocusButton, FocusOnButton, FocusPanel, formatLeft } from './FocusSession';

// UC-45 on screen: Focus starts a session on its own, ▶ one for a work item (FR-TD-09: one action); the session on shows
// its countdown, computed from its end time each second (FR-PO-03), and the task it is for. With a session on, the app
// asks whether to stop it (AF-01): yes stops it and starts the new one, no or Escape changes nothing. Notifications not
// allowed, it says the end will not ring here and counts down anyway (AF-03). A session this device started, stopped by
// a later start elsewhere, is said with the other device's name until dismissed (the owner's decision of 2026-12-10).

const NOW = new Date('2026-12-10T09:00:00.000Z');

function session(id: string, changes: Partial<PomodoroSession> = {}): PomodoroSession {
  return {
    id,
    kind: 'focus',
    workItem: null,
    startedAt: NOW,
    endsAt: new Date(NOW.getTime() + 25 * 60_000),
    pausedAt: null,
    state: 'running',
    deviceId: 'd1',
    startedHere: true,
    supersededBy: null,
    ...changes,
  };
}

function storeWith(
  options: { current?: PomodoroSession | null; notice?: SupersededNotice | null; permission?: boolean } = {},
) {
  let current = options.current ?? null;
  let notice = options.notice ?? null;
  const starts: StartSession[] = [];
  const service: PomodoroService = {
    current: () => Promise.resolve(current),
    start: (input) => {
      starts.push(input);
      if (current !== null && input.stopCurrent !== true) {
        return Promise.reject(new SessionRunningError(current));
      }
      current = session(`s${String(starts.length)}`, {
        startedAt: new Date(),
        endsAt: new Date(Date.now() + 25 * 60_000),
        workItem: input.workItemId == null ? null : { id: input.workItemId, title: 'Write the report' },
      });
      return Promise.resolve({ session: current, stopped: [] });
    },
    settle: () => Promise.resolve([]),
    superseded: () => Promise.resolve(notice),
    dismissSuperseded: () => {
      notice = null;
      return Promise.resolve();
    },
  };
  const store = createPomodoroStore({
    pomodoro: () => service,
    notifier: { askPermission: () => Promise.resolve(options.permission ?? true) },
    sync: null,
  });
  return { store, starts };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('formatLeft', () => {
  it.each([
    [25 * 60_000, '25:00'],
    [61_001, '1:02'],
    [999, '0:01'],
    [0, '0:00'],
  ])('given %i ms left, when formatted, then it reads %s, the seconds rounded up', (ms, text) => {
    // Act
    const formatted = formatLeft(ms);

    // Assert
    expect(formatted).toBe(text);
  });
});

describe('FocusButton and FocusOnButton (UC-45 step 1, FR-TD-09)', () => {
  it('given no session, when Focus is pressed, then a session starts on its own and its countdown shows', async () => {
    // Arrange
    const { store, starts } = storeWith();
    render(
      <>
        <FocusButton store={store} />
        <FocusPanel store={store} />
      </>,
    );

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Focus' }));

    // Assert
    expect(starts).toEqual([{ workItemId: null }]);
    const timer = await screen.findByRole('timer', { name: 'Time left' });
    expect(timer.textContent).toMatch(/^2[45]:\d{2}$/u);
    expect(screen.getByText(/left, until/u)).toBeTruthy();
  });

  it('given a task, when ▶ is pressed on it, then the session is for it and names it', async () => {
    // Arrange
    const { store, starts } = storeWith();
    render(
      <>
        <FocusOnButton store={store} task={{ id: 'task-1', title: 'Write the report' }} />
        <FocusPanel store={store} />
      </>,
    );

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Focus on: Write the report' }));

    // Assert
    expect(starts).toEqual([{ workItemId: 'task-1' }]);
    expect(await screen.findByText('On “Write the report”')).toBeTruthy();
  });

  it('given notifications not allowed, when Focus is pressed, then the countdown shows and the app says the end will not ring here (AF-03)', async () => {
    // Arrange
    const { store } = storeWith({ permission: false });
    render(
      <>
        <FocusButton store={store} />
        <FocusPanel store={store} />
      </>,
    );

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Focus' }));

    // Assert
    expect(await screen.findByRole('timer', { name: 'Time left' })).toBeTruthy();
    expect(
      screen.getByText(
        'Notifications are not allowed on this device: its end will not ring here. The countdown shows anyway.',
      ),
    ).toBeTruthy();
  });
});

describe('FocusPanel (UC-45)', () => {
  it('given a session running, when time passes, then the countdown follows the clock from the end time (FR-PO-03)', async () => {
    // Arrange
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date(NOW.getTime() + 10 * 60_000));
    const { store } = storeWith({ current: session('s') });
    await store.getState().load();
    render(<FocusPanel store={store} />);
    expect(screen.getByRole('timer', { name: 'Time left' }).textContent).toBe('15:00');

    // Act
    act(() => {
      vi.advanceTimersByTime(61_000);
    });

    // Assert
    expect(screen.getByRole('timer', { name: 'Time left' }).textContent).toBe('13:59');
  });

  it('given a session whose end has passed, when shown, then it says when it ended, with no countdown', async () => {
    // Arrange
    const { store } = storeWith({ current: session('s', { endsAt: new Date(Date.now() - 60_000) }) });
    await store.getState().load();

    // Act
    render(<FocusPanel store={store} />);

    // Assert
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.getByText(/^The focus session ended at \d{2}:\d{2}\.$/u)).toBeTruthy();
  });

  it('given no session, when shown, then it says none is on', () => {
    // Arrange
    const { store } = storeWith();

    // Act
    render(<FocusPanel store={store} />);

    // Assert
    expect(screen.getByText('No focus session is on.')).toBeTruthy();
  });

  it('given a session on, when Focus is pressed, then the app asks, with Keep it focused, and Keep it changes nothing (AF-01)', async () => {
    // Arrange
    const on = session('on', {
      endsAt: new Date(Date.now() + 12 * 60_000),
      workItem: { id: 't9', title: 'Plan the trip' },
    });
    const { store, starts } = storeWith({ current: on });
    await store.getState().load();
    render(
      <>
        <FocusButton store={store} />
        <FocusPanel store={store} />
      </>,
    );

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Focus' }));
    const question = await screen.findByRole('alertdialog', { name: 'Stop the focus session on?' });
    const keep = within(question).getByRole('button', { name: 'Keep it' });
    const focused = document.activeElement === keep;
    await userEvent.click(keep);

    // Assert
    expect(focused).toBe(true);
    expect(question.textContent).toMatch(/on “Plan the trip”, (12:00|11:59) left/u);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(starts).toHaveLength(1);
    expect(store.getState().session?.id).toBe('on');
  });

  it('given the question asked, when Escape is pressed, then nothing changes', async () => {
    // Arrange
    const { store, starts } = storeWith({ current: session('on', { endsAt: new Date(Date.now() + 60_000) }) });
    await store.getState().load();
    render(
      <>
        <FocusButton store={store} />
        <FocusPanel store={store} />
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Focus' }));
    await screen.findByRole('alertdialog');

    // Act
    await userEvent.keyboard('{Escape}');

    // Assert
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(starts).toHaveLength(1);
  });

  it('given the question asked, when Stop it and start is pressed, then the new session runs', async () => {
    // Arrange
    const { store, starts } = storeWith({ current: session('on', { endsAt: new Date(Date.now() + 60_000) }) });
    await store.getState().load();
    render(
      <>
        <FocusOnButton store={store} task={{ id: 'task-1', title: 'Write the report' }} />
        <FocusPanel store={store} />
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Focus on: Write the report' }));

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Stop it and start' }));

    // Assert
    expect(starts.at(-1)).toEqual({ workItemId: 'task-1', stopCurrent: true });
    expect(await screen.findByText('On “Write the report”')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('given this device’s session stopped by a later start on the phone, when shown, then it says so, naming the phone, until dismissed', async () => {
    // Arrange
    const notice: SupersededNotice = {
      session: session('mine', { state: 'stopped', supersededBy: 'theirs' }),
      by: { id: 'theirs', deviceName: 'Phone', startedAt: new Date(NOW.getTime() + 60_000) },
    };
    const { store } = storeWith({ current: session('theirs', { startedHere: false }), notice });
    await store.getState().load();
    render(<FocusPanel store={store} />);
    const said = screen.getByText('Your focus session was stopped: a session started later on Phone.');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    // Assert
    expect(said).toBeTruthy();
    expect(screen.queryByText(/was stopped/u)).toBeNull();
  });

  it('given a start refused, when shown, then it says why', () => {
    // Arrange
    const { store } = storeWith();
    store.setState({ startProblem: 'The session cannot be started right now. Try again.' });

    // Act
    render(<FocusPanel store={store} />);

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('The session cannot be started right now. Try again.');
  });
});
