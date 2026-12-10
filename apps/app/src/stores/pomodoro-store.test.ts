import {
  AgentDeviceRefusedError,
  SessionNotOnError,
  SessionRunningError,
  TaskNotFoundError,
  VaultLockedError,
  type PomodoroSession,
  type SessionOffer,
  type StartSession,
  type SupersededNotice,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createPomodoroStore, type PomodoroService } from './pomodoro-store';
import { FakeProjectsSync } from './testing/projects';

// UC-45 in the app: Focus starts a session on its own and ▶ one for a work item, from the dashboard and the Pomodoro
// view; with a session on, the app asks first, and a yes stops it and starts the new one, a no changes nothing (AF-01).
// Notifications not allowed: the app asks within the press that starts it, and shows the countdown anyway (AF-03). The
// session shows on every device after each sync, settled first (the owner's decision of 2026-12-10), and this device
// says why its own was stopped by a later start elsewhere, until dismissed.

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

function fakeService(
  options: {
    current?: PomodoroSession | null;
    notice?: SupersededNotice | null;
    /** The sessions the next completion marks completed, leaving none on. */
    completes?: PomodoroSession[];
    offer?: SessionOffer | null;
  } = {},
) {
  let current = options.current ?? null;
  let notice = options.notice ?? null;
  let completes = options.completes ?? [];
  let offer = options.offer ?? null;
  const starts: StartSession[] = [];
  const service: PomodoroService = {
    current: vi.fn(() => Promise.resolve(current)),
    start: vi.fn((input: StartSession) => {
      starts.push(input);
      if (current !== null && input.stopCurrent !== true) {
        return Promise.reject(new SessionRunningError(current));
      }
      const stopped = current === null ? [] : [{ ...current, state: 'stopped' as const }];
      current = session(`s${String(starts.length)}`, {
        kind: input.kind ?? 'focus',
        workItem: input.workItemId == null ? null : { id: input.workItemId, title: 'Write the report' },
      });
      offer = null;
      return Promise.resolve({ session: current, stopped });
    }),
    complete: vi.fn(() => {
      const done = completes.map((each) => ({ ...each, state: 'completed' as const }));
      if (done.length > 0) {
        current = null;
      }
      completes = [];
      return Promise.resolve(done);
    }),
    offer: vi.fn(() => Promise.resolve(offer)),
    skipOffer: vi.fn(() => {
      offer = null;
      return Promise.resolve();
    }),
    settle: vi.fn(() => Promise.resolve([])),
    superseded: vi.fn(() => Promise.resolve(notice)),
    dismissSuperseded: vi.fn(() => {
      notice = null;
      return Promise.resolve();
    }),
    pause: vi.fn((sessionId?: string) => {
      if (current === null || current.id !== sessionId) {
        return Promise.reject(new SessionNotOnError(true));
      }
      current = { ...current, state: 'paused' as const, pausedAt: new Date(NOW.getTime() + 5 * 60_000) };
      return Promise.resolve(current);
    }),
    resume: vi.fn((sessionId?: string) => {
      if (current === null || current.id !== sessionId) {
        return Promise.reject(new SessionNotOnError(true));
      }
      current = {
        ...current,
        state: 'running' as const,
        pausedAt: null,
        endsAt: new Date(NOW.getTime() + 35 * 60_000),
      };
      return Promise.resolve(current);
    }),
    stop: vi.fn((sessionId?: string) => {
      if (current === null || current.id !== sessionId) {
        return Promise.reject(new SessionNotOnError(true));
      }
      const stopped = { ...current, state: 'stopped' as const, pausedAt: null };
      current = null;
      return Promise.resolve(stopped);
    }),
  };
  return {
    service,
    starts,
    set: (next: PomodoroSession | null) => (current = next),
    /** The session `ending` ends: the next completion marks it completed, and `next` is offered. */
    ends: (ending: PomodoroSession, next: SessionOffer) => {
      completes = [ending];
      offer = next;
    },
  };
}

/** What comes next after `after`, completed: `next`, with what the offer says of it. */
function offerAfter(
  after: PomodoroSession,
  next: SessionOffer['next'],
  changes: Partial<SessionOffer> = {},
): SessionOffer {
  return {
    after: { ...after, state: 'completed' },
    next,
    minutes: { focus: 25, 'short-break': 5, 'long-break': 15 }[next],
    focusSessions: next === 'focus' ? 0 : 1,
    count: null,
    ...changes,
  };
}

/** A timer the test runs: the end of the session shown is waited for with it. */
function fakeTimer() {
  const timers: { run: () => void; ms: number; done: boolean }[] = [];
  return {
    timer: (run: () => void, ms: number) => {
      const timer = {
        run: () => {
          timer.done = true;
          run();
        },
        ms,
        done: false,
      };
      timers.push(timer);
      return () => {
        timer.done = true;
      };
    },
    /** The timers still waiting: neither run nor cancelled. */
    live: () => timers.filter((each) => !each.done),
  };
}

const allowed = () => ({ askPermission: vi.fn(() => Promise.resolve(true)) });

describe('createPomodoroStore (UC-45)', () => {
  it('given no session, when Focus is pressed, then a session starts on its own, shows, and the end is planned', async () => {
    // Arrange
    const { service, starts } = fakeService();
    const onChanged = vi.fn();
    const notifier = allowed();
    const store = createPomodoroStore({ pomodoro: () => service, notifier, sync: null, onChanged });
    await store.getState().load();

    // Act
    const started = await store.getState().start(null);

    // Assert
    expect(started).toBe(true);
    expect(starts).toEqual([{ workItemId: null }]);
    expect(store.getState().session?.id).toBe('s1');
    expect(store.getState().notificationsOff).toBe(false);
    expect(notifier.askPermission).toHaveBeenCalledOnce();
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('given a work item, when ▶ is pressed on it, then the session is for it', async () => {
    // Arrange
    const { service, starts } = fakeService();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });

    // Act
    await store.getState().start('task-1');

    // Assert
    expect(starts).toEqual([{ workItemId: 'task-1' }]);
    expect(store.getState().session?.workItem).toEqual({ id: 'task-1', title: 'Write the report' });
  });

  it('given a session on, when Focus is pressed, then the app asks, naming it, and nothing starts yet (AF-01)', async () => {
    // Arrange
    const running = session('on', { workItem: { id: 'task-9', title: 'Plan the trip' } });
    const { service, starts } = fakeService({ current: running });
    const onChanged = vi.fn();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null, onChanged });
    await store.getState().load();

    // Act
    const started = await store.getState().start('task-1');

    // Assert
    expect(started).toBe(false);
    expect(store.getState().confirm).toEqual({ session: running, workItemId: 'task-1', kind: 'focus' });
    expect(store.getState().session?.id).toBe('on');
    expect(starts).toEqual([{ workItemId: 'task-1' }]);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('given the question asked, when the User says yes, then the session on is stopped and the new one starts', async () => {
    // Arrange
    const { service, starts } = fakeService({ current: session('on') });
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().start('task-1');

    // Act
    const started = await store.getState().confirmStop();

    // Assert
    expect(started).toBe(true);
    expect(starts.at(-1)).toEqual({ workItemId: 'task-1', stopCurrent: true });
    expect(store.getState().confirm).toBeNull();
    expect(store.getState().session?.workItem?.id).toBe('task-1');
  });

  it('given the question asked, when the User says no, then nothing changes', async () => {
    // Arrange
    const { service, starts } = fakeService({ current: session('on') });
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().load();
    await store.getState().start(null);

    // Act
    store.getState().cancelStop();

    // Assert
    expect(store.getState().confirm).toBeNull();
    expect(store.getState().session?.id).toBe('on');
    expect(starts).toHaveLength(1);
  });

  it('given notifications not allowed, when Focus is pressed, then permission is asked within the press and the countdown shows anyway (AF-03)', async () => {
    // Arrange
    const { service } = fakeService();
    let asked = false;
    const notifier = {
      askPermission: vi.fn(() => {
        asked = true;
        return Promise.resolve(false);
      }),
    };
    const store = createPomodoroStore({ pomodoro: () => service, notifier, sync: null });

    // Act
    const pressed = store.getState().start(null);
    const askedWithinThePress = asked;
    await pressed;

    // Assert
    expect(askedWithinThePress).toBe(true);
    expect(store.getState().session?.state).toBe('running');
    expect(store.getState().notificationsOff).toBe(true);
  });

  it('given the permission not answered yet, when Focus is pressed, then the session shows and counts down at once, and what is said of notifications follows the answer', async () => {
    // Arrange
    const { service } = fakeService();
    let answer: (allowed: boolean) => void = () => undefined;
    const notifier = { askPermission: vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve))) };
    const store = createPomodoroStore({ pomodoro: () => service, notifier, sync: null });

    // Act
    const started = await store.getState().start(null);
    const shownBeforeTheAnswer = store.getState().session?.state;
    answer(false);

    // Assert
    expect(started).toBe(true);
    expect(shownBeforeTheAnswer).toBe('running');
    await vi.waitFor(() => {
      expect(store.getState().notificationsOff).toBe(true);
    });
  });

  it('given no way to ask (no notifier asking), when Focus is pressed, then the session starts and nothing is said of notifications', async () => {
    // Arrange
    const { service } = fakeService();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: {}, sync: null });

    // Act
    await store.getState().start(null);

    // Assert
    expect(store.getState().session).not.toBeNull();
    expect(store.getState().notificationsOff).toBe(false);
  });

  it.each([
    ['a task gone', new TaskNotFoundError(), 'There is no such task: it was deleted, or its id is not that of a task.'],
    [
      'a locked vault',
      new VaultLockedError(),
      "The vault's keys are not on this device: unlock the vault to start a session.",
    ],
    [
      'an agent device',
      new AgentDeviceRefusedError('An agent device cannot use Pomodoro. Use a full device.'),
      'An agent device cannot use Pomodoro. Use a full device.',
    ],
    ['something else', new Error('boom'), 'The session cannot be started right now. Try again.'],
  ])('given %s, when Focus is pressed, then it says why', async (_, error, said) => {
    // Arrange
    const { service } = fakeService();
    service.start = vi.fn(() => Promise.reject(error));
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });

    // Act
    const started = await store.getState().start(null);

    // Assert
    expect(started).toBe(false);
    expect(store.getState().startProblem).toBe(said);
  });

  it('given a sync that finished, when it is heard, then the sessions are settled, read again, and the end planned again', async () => {
    // Arrange
    const sync = new FakeProjectsSync();
    const { service, set } = fakeService();
    const onChanged = vi.fn();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync, onChanged });
    await store.getState().load();
    set(session('from-phone', { startedHere: false }));

    // Act
    sync.synced(new Date());
    await vi.waitFor(() => {
      expect(store.getState().session?.id).toBe('from-phone');
    });

    // Assert
    expect(service.settle).toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
  });

  it('given this device’s session stopped by a later start on the phone, when loaded, then it says why until dismissed', async () => {
    // Arrange
    const notice: SupersededNotice = {
      session: session('mine', { state: 'stopped', supersededBy: 'theirs' }),
      by: { id: 'theirs', deviceName: 'Phone', startedAt: new Date(NOW.getTime() + 60_000) },
    };
    const { service } = fakeService({ current: session('theirs', { startedHere: false }), notice });
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().load();
    const shown = store.getState().notice;

    // Act
    await store.getState().dismissNotice();

    // Assert
    expect(shown).toEqual(notice);
    expect(service.dismissSuperseded).toHaveBeenCalledWith('mine');
    expect(store.getState().notice).toBeNull();
  });

  it('given the vault locked, when loaded, then it says so; signing out forgets the session', async () => {
    // Arrange
    const { service } = fakeService({ current: session('s') });
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().load();
    service.current = vi.fn(() => Promise.reject(new VaultLockedError()));

    // Act
    await store.getState().load();
    const locked = store.getState().loadProblem;
    store.getState().forget();

    // Assert
    expect(locked).toBe('locked');
    expect(store.getState().session).toBeNull();
  });

  it('given no vault, when composed, then there is no Pomodoro to show and Focus does nothing', async () => {
    // Arrange
    const store = createPomodoroStore({ pomodoro: null, notifier: allowed(), sync: null });

    // Act
    await store.getState().load();
    const started = await store.getState().start(null);

    // Assert
    expect(store.getState().available).toBe(false);
    expect(started).toBe(false);
  });
});

// UC-46 in the app: Pause, Resume and Stop on the session on, on the dashboard and the Pomodoro view, each acting on the
// session shown; the end's notification is planned again after each (cancelled on a pause or a stop, the new end on a
// resume). A change made on another device shows after the sync that brings it, and its notification follows (step 4,
// AF-02).

describe('createPomodoroStore: pause, resume and stop (UC-46)', () => {
  it('given a session running, when Pause is pressed, then that session is paused, shows paused, and its end is planned again (step 1)', async () => {
    // Arrange
    const { service } = fakeService({ current: session('s') });
    const onChanged = vi.fn();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null, onChanged });
    await store.getState().load();

    // Act
    const changed = await store.getState().pause();

    // Assert
    expect(changed).toBe(true);
    expect(service.pause).toHaveBeenCalledWith('s');
    expect(store.getState().session).toMatchObject({ id: 's', state: 'paused' });
    expect(store.getState().changing).toBe(false);
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('given a session paused, when Resume is pressed, then it runs again until its new end, which is planned (step 2)', async () => {
    // Arrange
    const { service } = fakeService({ current: session('s', { state: 'paused', pausedAt: NOW }) });
    const onChanged = vi.fn();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null, onChanged });
    await store.getState().load();

    // Act
    await store.getState().resume();

    // Assert
    expect(service.resume).toHaveBeenCalledWith('s');
    expect(store.getState().session).toMatchObject({
      state: 'running',
      pausedAt: null,
      endsAt: new Date(NOW.getTime() + 35 * 60_000),
    });
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it.each([
    ['running', session('s')],
    ['paused', session('s', { state: 'paused', pausedAt: NOW })],
  ])(
    'given a session %s, when Stop is pressed, then it is stopped, none shows, and its end is cancelled (step 3)',
    async (_, on) => {
      // Arrange
      const { service } = fakeService({ current: on });
      const onChanged = vi.fn();
      const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null, onChanged });
      await store.getState().load();

      // Act
      await store.getState().stop();

      // Assert
      expect(service.stop).toHaveBeenCalledWith('s');
      expect(store.getState().session).toBeNull();
      expect(onChanged).toHaveBeenCalledOnce();
    },
  );

  it('given the session shown was stopped on another device meanwhile, when Pause is pressed, then it says why and shows the session as it is', async () => {
    // Arrange
    const { service, set } = fakeService({ current: session('s') });
    const onChanged = vi.fn();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null, onChanged });
    await store.getState().load();
    set(null);

    // Act
    const changed = await store.getState().pause();

    // Assert
    expect(changed).toBe(false);
    expect(store.getState().changeProblem).toBe('That focus session is not on any more: it was stopped or has ended.');
    expect(store.getState().session).toBeNull();
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it.each([
    [
      'a locked vault',
      new VaultLockedError(),
      "The vault's keys are not on this device: unlock the vault to change the session.",
    ],
    ['something else', new Error('boom'), 'The session cannot be changed right now. Try again.'],
  ])('given %s, when Stop is pressed, then it says why', async (_, error, said) => {
    // Arrange
    const { service } = fakeService({ current: session('s') });
    service.stop = vi.fn(() => Promise.reject(error));
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().load();

    // Act
    await store.getState().stop();

    // Assert
    expect(store.getState().changeProblem).toBe(said);
  });

  it('given no session shown, when Pause, Resume or Stop is asked, then nothing is done', async () => {
    // Arrange
    const { service } = fakeService();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().load();

    // Act
    const results = [await store.getState().pause(), await store.getState().resume(), await store.getState().stop()];

    // Assert
    expect(results).toEqual([false, false, false]);
    expect(service.pause).not.toHaveBeenCalled();
    expect(service.resume).not.toHaveBeenCalled();
    expect(service.stop).not.toHaveBeenCalled();
  });

  it('given a change under way, when another is pressed, then it waits its turn: nothing more is done', async () => {
    // Arrange
    const { service } = fakeService({ current: session('s') });
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().load();

    // Act
    const first = store.getState().pause();
    const second = await store.getState().stop();
    await first;

    // Assert
    expect(second).toBe(false);
    expect(service.stop).not.toHaveBeenCalled();
    expect(store.getState().session?.state).toBe('paused');
  });

  it('given the phone paused the session, when the sync that brings it finishes, then it shows paused here and its end is planned again (step 4, AF-02)', async () => {
    // Arrange
    const sync = new FakeProjectsSync();
    const { service, set } = fakeService({ current: session('s') });
    const onChanged = vi.fn();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync, onChanged });
    await store.getState().load();
    set(session('s', { state: 'paused', pausedAt: NOW }));

    // Act
    sync.synced(new Date());
    await vi.waitFor(() => {
      expect(store.getState().session?.state).toBe('paused');
    });

    // Assert
    expect(onChanged).toHaveBeenCalled();
  });

  it('given a change refused, when the device signs out, then nothing of it stays', async () => {
    // Arrange
    const { service, set } = fakeService({ current: session('s') });
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().load();
    set(null);
    await store.getState().stop();

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState().changeProblem).toBeNull();
  });
});

// UC-47 in the app: a session whose end has passed is marked completed when the sessions are read, at load, after each
// sync, and when the end of the session shown comes on this device (step 2, AF-01); the end's notification is planned
// again then. With none on, what comes next shows: a break after a focus session, the next focus session after a break
// (step 4, AF-02); the User starts it, as a start is, asking first when a session is on (FR-PO-05), or skips it.

describe('createPomodoroStore: finishing a session (UC-47)', () => {
  it('given a session whose end passed while the app was closed, when loaded, then it is marked completed first, the break offered, and the end planned again (AF-01)', async () => {
    // Arrange
    const ended = session('s', { endsAt: new Date(Date.now() - 60_000) });
    const { service, ends } = fakeService({ current: ended });
    ends(ended, offerAfter(ended, 'short-break'));
    const onChanged = vi.fn();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null, onChanged });

    // Act
    await store.getState().load();

    // Assert
    expect(service.complete).toHaveBeenCalledBefore(service.current as never);
    expect(store.getState().session).toBeNull();
    expect(store.getState().offer).toMatchObject({ next: 'short-break', after: { id: 's', state: 'completed' } });
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('given nothing to complete, when loaded, then the end is not planned again', async () => {
    // Arrange
    const { service } = fakeService({ current: session('s', { endsAt: new Date(Date.now() + 60_000) }) });
    const onChanged = vi.fn();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null, onChanged });

    // Act
    await store.getState().load();

    // Assert
    expect(onChanged).not.toHaveBeenCalled();
    expect(store.getState().offer).toBeNull();
  });

  it('given a session shown running, when its end comes on this device, then it is marked completed and the break offered (step 2)', async () => {
    // Arrange
    const running = session('s', { endsAt: new Date(Date.now() + 25 * 60_000) });
    const { service, ends } = fakeService({ current: running });
    const { timer, live } = fakeTimer();
    const onChanged = vi.fn();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null, onChanged, timer });
    await store.getState().load();
    const [waiting] = live();
    ends(running, offerAfter(running, 'long-break', { focusSessions: 4 }));

    // Act
    waiting?.run();
    await vi.waitFor(() => {
      expect(store.getState().offer).not.toBeNull();
    });

    // Assert
    expect(waiting?.ms).toBeGreaterThan(24 * 60_000);
    expect(waiting?.ms).toBeLessThanOrEqual(25 * 60_000);
    expect(store.getState().session).toBeNull();
    expect(store.getState().offer).toMatchObject({ next: 'long-break', focusSessions: 4 });
    expect(onChanged).toHaveBeenCalledOnce();
    expect(live()).toHaveLength(0);
  });

  it('given a session shown, when it is paused, stopped, or the device forgets it, then its end is no longer waited for', async () => {
    // Arrange
    const running = () => session('s', { endsAt: new Date(Date.now() + 25 * 60_000) });
    const { service, set } = fakeService({ current: running() });
    const { timer, live } = fakeTimer();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null, timer });
    await store.getState().load();
    const waiting = live().length;

    // Act
    await store.getState().pause();
    const whilePaused = live().length;
    set(running());
    await store.getState().load();
    const runningAgain = live().length;
    await store.getState().stop();
    const whileStopped = live().length;
    set(running());
    await store.getState().load();
    store.getState().forget();

    // Assert
    expect([waiting, whilePaused, runningAgain, whileStopped]).toEqual([1, 0, 1, 0]);
    expect(live()).toHaveLength(0);
  });

  it('given a short break offered, when the User starts it, then the break starts, shows, the offer goes and the end is planned (step 4)', async () => {
    // Arrange
    const done = session('f', { state: 'completed' });
    const { service, starts } = fakeService({ offer: offerAfter(done, 'short-break') });
    const onChanged = vi.fn();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null, onChanged });
    await store.getState().load();

    // Act
    const started = await store.getState().startNext();

    // Assert
    expect(started).toBe(true);
    expect(starts).toEqual([{ kind: 'short-break' }]);
    expect(store.getState().session?.kind).toBe('short-break');
    expect(store.getState().offer).toBeNull();
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('given the next focus session offered after a break, when the User starts it, then a focus session on its own starts (AF-02)', async () => {
    // Arrange
    const pause = session('b', { kind: 'short-break', state: 'completed' });
    const { service, starts } = fakeService({ offer: offerAfter(pause, 'focus') });
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().load();

    // Act
    await store.getState().startNext();

    // Assert
    expect(starts).toEqual([{ workItemId: null }]);
    expect(store.getState().session?.kind).toBe('focus');
  });

  it('given a break offered and a session started meanwhile on another device, when the User starts the break, then the app asks first; yes stops it and starts the break (FR-PO-05)', async () => {
    // Arrange
    const done = session('f', { state: 'completed' });
    const { service, starts, set } = fakeService({ offer: offerAfter(done, 'long-break') });
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().load();
    const theirs = session('theirs', { startedHere: false });
    set(theirs);

    // Act
    const asked = await store.getState().startNext();
    const confirm = store.getState().confirm;
    await store.getState().confirmStop();

    // Assert
    expect(asked).toBe(false);
    expect(confirm).toEqual({ session: theirs, workItemId: null, kind: 'long-break' });
    expect(starts.at(-1)).toEqual({ kind: 'long-break', stopCurrent: true });
    expect(store.getState().session?.kind).toBe('long-break');
  });

  it('given a break offered, when the User skips it, then the offer goes, here only, and nothing starts', async () => {
    // Arrange
    const done = session('f', { state: 'completed' });
    const { service, starts } = fakeService({ offer: offerAfter(done, 'short-break') });
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().load();

    // Act
    await store.getState().skipOffer();
    await store.getState().load();

    // Assert
    expect(service.skipOffer).toHaveBeenCalledWith('f');
    expect(store.getState().offer).toBeNull();
    expect(starts).toEqual([]);
  });

  it('given nothing offered, when the User starts or skips what comes next, then nothing is done', async () => {
    // Arrange
    const { service, starts } = fakeService();
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().load();

    // Act
    const started = await store.getState().startNext();
    await store.getState().skipOffer();

    // Assert
    expect(started).toBe(false);
    expect(starts).toEqual([]);
    expect(service.skipOffer).not.toHaveBeenCalled();
  });

  it('given a session completed on another device, when the sync that brings it finishes, then the offer shows here too', async () => {
    // Arrange
    const sync = new FakeProjectsSync();
    const running = session('s', { startedHere: false });
    const { service, set } = fakeService({ current: running });
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync });
    await store.getState().load();
    set(null);
    service.offer = vi.fn(() => Promise.resolve(offerAfter(running, 'short-break')));

    // Act
    sync.synced(new Date());
    await vi.waitFor(() => {
      expect(store.getState().offer).not.toBeNull();
    });

    // Assert
    expect(store.getState().session).toBeNull();
  });

  it('given an offer shown, when the device signs out, then it is forgotten', async () => {
    // Arrange
    const done = session('f', { state: 'completed' });
    const { service } = fakeService({ offer: offerAfter(done, 'short-break') });
    const store = createPomodoroStore({ pomodoro: () => service, notifier: allowed(), sync: null });
    await store.getState().load();

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState().offer).toBeNull();
  });
});
