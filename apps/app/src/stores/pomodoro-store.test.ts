import {
  AgentDeviceRefusedError,
  SessionRunningError,
  TaskNotFoundError,
  VaultLockedError,
  type PomodoroSession,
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

function fakeService(options: { current?: PomodoroSession | null; notice?: SupersededNotice | null } = {}) {
  let current = options.current ?? null;
  let notice = options.notice ?? null;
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
        workItem: input.workItemId == null ? null : { id: input.workItemId, title: 'Write the report' },
      });
      return Promise.resolve({ session: current, stopped });
    }),
    settle: vi.fn(() => Promise.resolve([])),
    superseded: vi.fn(() => Promise.resolve(notice)),
    dismissSuperseded: vi.fn(() => {
      notice = null;
      return Promise.resolve();
    }),
  };
  return { service, starts, set: (next: PomodoroSession | null) => (current = next) };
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
    expect(store.getState().confirm).toEqual({ session: running, workItemId: 'task-1' });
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
