import { SessionRunningError, type PomodoroSession, type SessionOffer, type StartSession } from '@mosaic/core';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { createPomodoroStore, type PomodoroService } from '../stores/pomodoro-store';
import { sessionChanges } from '../stores/testing/pomodoro';
import { FocusButton, FocusPanel } from './FocusSession';

// UC-47 on screen: once a session is completed, the panel says when it ended and what comes next (step 4): after a focus
// session, a short break or, after the settings' number of focus sessions today, a long one; after a break, the next
// focus session (AF-02). A focus session for a work item says its count against its estimate, above it once past it
// (step 3, AF-03). The User starts what is offered, or skips it. A break on shows as one, with Pause and Stop, and the
// question asked before stopping it names it (FR-PO-05). The end of the session shown is waited for on this device, which
// completes it (step 2).

const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function session(id: string, changes: Partial<PomodoroSession> = {}): PomodoroSession {
  return {
    id,
    kind: 'focus',
    workItem: null,
    startedAt: new Date(Date.now() - 25 * 60_000),
    endsAt: new Date(Date.now() - 1_000),
    pausedAt: null,
    state: 'completed',
    deviceId: 'd1',
    startedHere: true,
    supersededBy: null,
    ...changes,
  };
}

function offerOf(
  after: PomodoroSession,
  next: SessionOffer['next'],
  changes: Partial<SessionOffer> = {},
): SessionOffer {
  return {
    after,
    next,
    minutes: { focus: 25, 'short-break': 5, 'long-break': 15 }[next],
    focusSessions: next === 'focus' ? 0 : 1,
    count: null,
    ...changes,
  };
}

const MINUTES = { focus: 25, 'short-break': 5, 'long-break': 15 } as const;

function storeWith(options: { current?: PomodoroSession | null; offer?: SessionOffer | null } = {}) {
  let current = options.current ?? null;
  let offer = options.offer ?? null;
  let completes: PomodoroSession[] = [];
  const starts: StartSession[] = [];
  const skipped: string[] = [];
  const timers: (() => void)[] = [];
  const service: PomodoroService = {
    current: () => Promise.resolve(current),
    start: (input) => {
      starts.push(input);
      if (current !== null && input.stopCurrent !== true) {
        return Promise.reject(new SessionRunningError(current));
      }
      const kind = input.kind ?? 'focus';
      current = session(`s${String(starts.length)}`, {
        kind,
        state: 'running',
        startedAt: new Date(),
        endsAt: new Date(Date.now() + MINUTES[kind] * 60_000),
      });
      offer = null;
      return Promise.resolve({ session: current, stopped: [] });
    },
    settle: () => Promise.resolve([]),
    superseded: () => Promise.resolve(null),
    dismissSuperseded: () => Promise.resolve(),
    complete: () => {
      const done = completes;
      completes = [];
      if (done.length > 0) {
        current = null;
      }
      return Promise.resolve(done);
    },
    offer: () => Promise.resolve(offer),
    skipOffer: (sessionId) => {
      skipped.push(sessionId);
      offer = null;
      return Promise.resolve();
    },
    ...sessionChanges(
      () => current,
      (next) => (current = next),
    ),
  };
  const store = createPomodoroStore({
    pomodoro: () => service,
    notifier: { askPermission: () => Promise.resolve(true) },
    sync: null,
    timer: (run) => {
      timers.push(run);
      return () => undefined;
    },
  });
  return {
    store,
    starts,
    skipped,
    timers,
    /** The session on ends: the next completion marks it completed, and `next` is offered. */
    ends: (next: SessionOffer) => {
      completes = current === null ? [] : [{ ...current, state: 'completed' }];
      offer = next;
    },
  };
}

describe('FocusPanel once a session is completed (UC-47)', () => {
  it('given a focus session for a work item completed, when shown, then it says when it ended, the count against the estimate, and offers a short break (steps 3 and 4)', async () => {
    // Arrange
    const done = session('f', { workItem: { id: 't', title: 'Write the report' } });
    const { store } = storeWith({ offer: offerOf(done, 'short-break', { count: { done: 1, estimate: 2 } }) });
    await store.getState().load();

    // Act
    render(<FocusPanel store={store} />);

    // Assert
    expect(screen.getByRole('status').textContent).toBe(`The focus session ended at ${TIME.format(done.endsAt)}.`);
    expect(screen.getByText('“Write the report”: 1 of 2 sessions.')).toBeTruthy();
    expect(screen.getByText('Time for a 5-minute short break.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start the break' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeTruthy();
    expect(screen.queryByText('No focus session is on.')).toBeNull();
  });

  it('given a work item past its estimate, when shown, then the count shows above it (AF-03)', async () => {
    // Arrange
    const done = session('f', { workItem: { id: 't', title: 'Write the report' } });
    const { store } = storeWith({ offer: offerOf(done, 'short-break', { count: { done: 3, estimate: 2 } }) });
    await store.getState().load();

    // Act
    render(<FocusPanel store={store} />);

    // Assert
    expect(screen.getByText('“Write the report”: 3 of 2 sessions.')).toBeTruthy();
  });

  it('given a work item with no estimate, or one this device does not hold, when shown, then the count shows alone', async () => {
    // Arrange
    const done = session('f', { workItem: { id: 't', title: null } });
    const { store } = storeWith({ offer: offerOf(done, 'short-break', { count: { done: 1, estimate: null } }) });
    await store.getState().load();

    // Act
    render(<FocusPanel store={store} />);

    // Assert
    expect(screen.getByText('“a task not on this device”: 1 session done.')).toBeTruthy();
  });

  it('given the fourth focus session of the day completed, when shown, then a long break is offered, saying why', async () => {
    // Arrange
    const { store } = storeWith({ offer: offerOf(session('f'), 'long-break', { focusSessions: 4 }) });
    await store.getState().load();

    // Act
    render(<FocusPanel store={store} />);

    // Assert
    expect(screen.getByText('Time for a 15-minute long break: 4 focus sessions done today.')).toBeTruthy();
  });

  it('given a break offered, when Start the break is pressed, then the break runs, counting down, with Pause and Stop', async () => {
    // Arrange
    const user = userEvent.setup();
    const { store, starts } = storeWith({ offer: offerOf(session('f'), 'short-break') });
    await store.getState().load();
    render(<FocusPanel store={store} />);

    // Act
    await user.click(screen.getByRole('button', { name: 'Start the break' }));

    // Assert
    expect(starts).toEqual([{ kind: 'short-break' }]);
    expect(screen.getByText('Short break')).toBeTruthy();
    expect(screen.getByRole('timer', { name: 'Time left' }).textContent).toMatch(/^[45]:\d{2}$/u);
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start the break' })).toBeNull();
  });

  it('given a break completed, when shown, then it says the break ended and offers the next focus session, which Start focusing starts (AF-02)', async () => {
    // Arrange
    const user = userEvent.setup();
    const pause = session('b', { kind: 'long-break' });
    const { store, starts } = storeWith({ offer: offerOf(pause, 'focus') });
    await store.getState().load();
    render(<FocusPanel store={store} />);
    expect(screen.getByRole('status').textContent).toBe(`The break ended at ${TIME.format(pause.endsAt)}.`);
    expect(screen.getByText('Time for the next focus session.')).toBeTruthy();

    // Act
    await user.click(screen.getByRole('button', { name: 'Start focusing' }));

    // Assert
    expect(starts).toEqual([{ workItemId: null }]);
    expect(screen.getByRole('timer', { name: 'Time left' }).textContent).toMatch(/^2[45]:\d{2}$/u);
  });

  it('given a break offered, when Skip is pressed, then nothing is offered here any more and nothing starts', async () => {
    // Arrange
    const user = userEvent.setup();
    const { store, starts, skipped } = storeWith({ offer: offerOf(session('f'), 'short-break') });
    await store.getState().load();
    render(<FocusPanel store={store} />);

    // Act
    await user.click(screen.getByRole('button', { name: 'Skip' }));

    // Assert
    expect(skipped).toEqual(['f']);
    expect(starts).toEqual([]);
    expect(screen.getByText('No focus session is on.')).toBeTruthy();
  });

  it('given a focus session shown running, when its end comes on this device, then it is completed and the break offered (step 2)', async () => {
    // Arrange
    const running = session('s', { state: 'running', endsAt: new Date(Date.now() + 25 * 60_000) });
    const { store, ends, timers } = storeWith({ current: running });
    await store.getState().load();
    render(<FocusPanel store={store} />);
    ends(offerOf({ ...running, state: 'completed' }, 'short-break'));

    // Act
    await act(async () => {
      timers.at(-1)?.();
      await Promise.resolve();
    });

    // Assert
    expect(await screen.findByRole('button', { name: 'Start the break' })).toBeTruthy();
    expect(screen.queryByRole('timer')).toBeNull();
  });

  it('given a break on, when Focus is pressed, then the question names the break; Stop it and start starts the focus session (FR-PO-05)', async () => {
    // Arrange
    const user = userEvent.setup();
    const pause = session('b', {
      kind: 'short-break',
      state: 'running',
      endsAt: new Date(Date.now() + 3 * 60_000),
    });
    const { store, starts } = storeWith({ current: pause });
    await store.getState().load();
    render(
      <>
        <FocusButton store={store} />
        <FocusPanel store={store} />
      </>,
    );

    // Act
    await user.click(screen.getByRole('button', { name: 'Focus' }));
    const question = screen.getByRole('alertdialog', { name: 'Stop the break on?' });
    const said = within(question).getByText(/^A short break is on, \d:\d{2} left\./u).textContent;
    await user.click(within(question).getByRole('button', { name: 'Stop it and start' }));

    // Assert
    expect(said).toMatch(/Stopping it ends it here and on every device\.$/u);
    expect(starts.at(-1)).toEqual({ workItemId: null, stopCurrent: true });
  });

  it('given a long break whose end has passed but not yet completed, when shown, then it says the break ended', async () => {
    // Arrange
    const pause = session('b', { kind: 'long-break', state: 'running' });
    const { store } = storeWith({ current: pause });
    await store.getState().load();

    // Act
    render(<FocusPanel store={store} />);

    // Assert
    expect(screen.getByText(`The break ended at ${TIME.format(pause.endsAt)}.`)).toBeTruthy();
    expect(screen.getByText('Long break')).toBeTruthy();
  });
});

describe('the look of what comes next, and of the question', () => {
  it.each([
    [true, 'button-primary'],
    [false, ''],
  ])(
    'given a break offered, when it is the screen’s main action (%s), then starting it is primary or not, and Focus never',
    async (main, start) => {
      // Arrange
      const { store } = storeWith({ offer: offerOf(session('f'), 'short-break') });
      await store.getState().load();

      // Act
      render(
        <>
          <FocusButton store={store} main={main} />
          <FocusPanel store={store} main={main} />
        </>,
      );

      // Assert
      expect(screen.getByRole('button', { name: 'Start the break' }).className).toBe(start);
      expect(screen.getByRole('button', { name: 'Skip' }).className).toBe('');
      expect(screen.getByRole('button', { name: 'Focus' }).className).toBe('focus-start');
    },
  );

  it.each([
    ['focus', 'button-danger'],
    ['short-break', 'button-primary'],
  ] as const)(
    'given a %s on, when another session is asked for, then stopping it is drawn as what it is: %s',
    async (kind, look) => {
      // Arrange
      const on = session('s', { kind, state: 'running', endsAt: new Date(Date.now() + 5 * 60_000) });
      const { store } = storeWith({ current: on });
      await store.getState().load();
      render(
        <>
          <FocusButton store={store} />
          <FocusPanel store={store} />
        </>,
      );

      // Act
      await userEvent.click(screen.getByRole('button', { name: 'Focus' }));

      // Assert
      const question = within(await screen.findByRole('alertdialog'));
      expect(question.getByRole('button', { name: 'Stop it and start' }).className).toBe(look);
      expect(question.getByRole('button', { name: 'Keep it' }).className).toBe('');
    },
  );
});
