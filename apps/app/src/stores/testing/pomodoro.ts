// Pause, Resume and Stop (UC-46) over a test's session on, as PomodoroSessions does them, and no session ending (UC-47):
// what the Pomodoro screens are tested with. Imported by tests only.
import { SessionNotOnError, type PomodoroSession } from '@mosaic/core';

import type { PomodoroService } from '../pomodoro-store';

/**
 * The session changes of a fake Pomodoro service whose session on `read` answers and `write` replaces: a pause keeps the
 * time left, a resume ends that long after now, a stop leaves none on.
 */
export function sessionChanges(
  read: () => PomodoroSession | null,
  write: (next: PomodoroSession | null) => void,
): Pick<PomodoroService, 'pause' | 'resume' | 'stop'> {
  const on = (sessionId?: string) => {
    const current = read();
    if (current === null || (sessionId !== undefined && current.id !== sessionId)) {
      throw new SessionNotOnError(sessionId !== undefined);
    }
    return current;
  };
  const changed = (next: PomodoroSession | null, answer: PomodoroSession) => {
    write(next);
    return answer;
  };
  return {
    // Each answers a promise, refused with SessionNotOnError when no session is on.
    pause: (sessionId) =>
      Promise.resolve().then(() => {
        const paused = { ...on(sessionId), state: 'paused' as const, pausedAt: new Date() };
        return changed(paused, paused);
      }),
    resume: (sessionId) =>
      Promise.resolve().then(() => {
        const current = on(sessionId);
        const left = current.endsAt.getTime() - (current.pausedAt ?? new Date()).getTime();
        const resumed = { ...current, state: 'running' as const, pausedAt: null, endsAt: new Date(Date.now() + left) };
        return changed(resumed, resumed);
      }),
    stop: (sessionId) =>
      Promise.resolve().then(() => changed(null, { ...on(sessionId), state: 'stopped' as const, pausedAt: null })),
  };
}

/** The completion and offer of a fake Pomodoro service where no session ends (UC-47): nothing completed, nothing offered. */
export function noneFinished(): Pick<PomodoroService, 'complete' | 'offer' | 'skipOffer'> {
  return {
    complete: () => Promise.resolve([]),
    offer: () => Promise.resolve(null),
    skipOffer: () => Promise.resolve(),
  };
}
