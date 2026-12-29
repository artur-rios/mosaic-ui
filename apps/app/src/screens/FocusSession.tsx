import { isActive, remainingMs, type PomodoroSession, type SessionOffer } from '@mosaic/core';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { PomodoroState } from '../stores/pomodoro-store';

// A Pomodoro session on screen (UC-45), shared by the Today dashboard and the Pomodoro view: Focus and ▶, which start one
// in one press (FR-TD-09); the session on with its countdown, computed from its end time on this device's clock each
// second (FR-PO-03), and its Pause, Resume and Stop (UC-46); the question asked when one is on already (AF-01); and what
// this device is told of its own session stopped by a later start on another device (the owner's decision of
// 2026-12-10). Once a session is completed (UC-47), what comes next: a break after a focus session, with the work item's
// count against its estimate, or the next focus session after a break, to start or skip.

/** The time left, `m:ss`, the seconds rounded up, so it reads 0:00 only once the end has come. */
export function formatLeft(ms: number): string {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
}

// The app speaks English; a time of day reads the same way on every device, in its own time zone.
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** The time now, again every second while shown. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

/**
 * Focus (UC-45 step 1, FR-PO-01): a session on its own, in one press. `main` where it is what the screen is for: its
 * primary button, while no session is on or offered.
 */
export function FocusButton({ store, main = false }: { store: StoreApi<PomodoroState>; main?: boolean }) {
  const primary = useStore(store, (state) => main && state.session === null && state.offer === null);
  const starting = useStore(store, (state) => state.starting);
  const start = useStore(store, (state) => state.start);
  return (
    <button
      type="button"
      className={primary ? 'focus-start button-primary' : 'focus-start'}
      disabled={starting}
      onClick={() => void start(null)}
    >
      Focus
    </button>
  );
}

/** ▶ on a work item (UC-45 step 1, FR-PO-02): a session for it, in one press. */
export function FocusOnButton({
  store,
  task,
}: {
  store: StoreApi<PomodoroState>;
  task: { id: string; title: string };
}) {
  const starting = useStore(store, (state) => state.starting);
  const start = useStore(store, (state) => state.start);
  return (
    <button
      type="button"
      className="focus-on"
      aria-label={`Focus on: ${task.title}`}
      title={`Focus on “${task.title}”`}
      disabled={starting}
      onClick={() => void start(task.id)}
    >
      ▶
    </button>
  );
}

/** What a session is: the break it is (UC-47), or what a focus session is for, its work item; null for one on its own. */
function forWhat(session: PomodoroSession): string | null {
  if (session.kind !== 'focus') {
    return session.kind === 'short-break' ? 'Short break' : 'Long break';
  }
  return session.workItem === null ? null : `On “${session.workItem.title ?? 'a task not on this device'}”`;
}

/** How the end of `session` reads: a focus session's or a break's. */
function endedText(session: PomodoroSession): string {
  return `${session.kind === 'focus' ? 'The focus session' : 'The break'} ended at ${TIME.format(session.endsAt)}.`;
}

/**
 * Pause, or Resume once paused, and Stop, on the session on (UC-46 steps 1 to 3); a session whose end has passed has
 * neither. Pause and Resume are one button whose name follows the session, so the focus stays on it: while a change is
 * under way they are marked unavailable rather than disabled, which would take the focus away, and the store ignores
 * them.
 */
function SessionActions({ store, paused }: { store: StoreApi<PomodoroState>; paused: boolean }) {
  const changing = useStore(store, (state) => state.changing);
  const pause = useStore(store, (state) => state.pause);
  const resume = useStore(store, (state) => state.resume);
  const stop = useStore(store, (state) => state.stop);
  return (
    <div className="focus-actions">
      <button type="button" aria-disabled={changing} onClick={() => void (paused ? resume() : pause())}>
        {paused ? 'Resume' : 'Pause'}
      </button>
      <button type="button" aria-disabled={changing} onClick={() => void stop()}>
        Stop
      </button>
    </div>
  );
}

/** The session on: its countdown and end, or when it ended, and the work item it is for; Pause, Resume and Stop. */
function SessionShown({ session, store }: { session: PomodoroSession; store: StoreApi<PomodoroState> }) {
  const now = useNow();
  const left = remainingMs(session, now);
  const what = forWhat(session);
  let status;
  if (session.state === 'paused') {
    status = (
      <p>
        Paused,{' '}
        <span role="timer" aria-label="Time left" className="focus-left">
          {formatLeft(left)}
        </span>{' '}
        left.
      </p>
    );
  } else if (isActive(session, now)) {
    status = (
      <p>
        <span role="timer" aria-label="Time left" className="focus-left">
          {formatLeft(left)}
        </span>{' '}
        left, until {TIME.format(session.endsAt)}
      </p>
    );
  } else {
    status = <p>{endedText(session)}</p>;
  }
  return (
    <div className="focus-session">
      {status}
      {what === null ? null : <p className="focus-for">{what}</p>}
      {isActive(session, now) ? <SessionActions store={store} paused={session.state === 'paused'} /> : null}
    </div>
  );
}

/**
 * Asks whether to stop the session on before another starts (AF-01), naming it and its time left; Keep it, or Escape,
 * answers no and changes nothing, and has the focus first, as stopping a session cannot be undone.
 */
function StopQuestion({
  session,
  onConfirm,
  onCancel,
}: {
  session: PomodoroSession;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    keep.current?.focus();
  }, []);
  const focusing = session.kind === 'focus';
  const what = session.workItem === null ? '' : ` on “${session.workItem.title ?? 'a task'}”`;
  const left = session.state === 'paused' ? 'paused' : `${formatLeft(remainingMs(session, new Date()))} left`;
  const on = focusing
    ? `A focus session is on${what}`
    : `A ${session.kind === 'short-break' ? 'short' : 'long'} break is on`;
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      className="shell-dialog focus-question"
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <h3 id={`${id}-title`}>{focusing ? 'Stop the focus session on?' : 'Stop the break on?'}</h3>
      <p id={`${id}-description`}>
        {focusing
          ? `${on}, ${left}. Stopping it ends it here and on every device; it does not count as done.`
          : `${on}, ${left}. Stopping it ends it here and on every device.`}
      </p>
      <div className="shell-dialog-actions">
        <button ref={keep} type="button" onClick={onCancel}>
          Keep it
        </button>
        <button type="button" className={focusing ? 'button-danger' : 'button-primary'} onClick={onConfirm}>
          Stop it and start
        </button>
      </div>
    </div>
  );
}

/** What comes next of `offer` (UC-47 step 4): the break, with why a long one, or the next focus session (AF-02). */
function nextText({ next, minutes, focusSessions }: SessionOffer): string {
  if (next === 'focus') {
    return 'Time for the next focus session.';
  }
  return next === 'short-break'
    ? `Time for a ${String(minutes)}-minute short break.`
    : `Time for a ${String(minutes)}-minute long break: ${String(focusSessions)} focus sessions done today.`;
}

/** A work item's count against its estimate (step 3, AF-03): "1 of 2 sessions", above it once past it. */
function countText(title: string | null, { done, estimate }: NonNullable<SessionOffer['count']>): string {
  const name = `“${title ?? 'a task not on this device'}”`;
  return estimate === null
    ? `${name}: ${String(done)} session${done === 1 ? '' : 's'} done.`
    : `${name}: ${String(done)} of ${String(estimate)} session${estimate === 1 ? '' : 's'}.`;
}

/**
 * What comes next once a session is completed (UC-47 step 4): when it ended, said as a status, the work item's count
 * against its estimate after a focus session for one (step 3, AF-03), and the break or the next focus session offered,
 * which the User starts or skips.
 */
function OfferShown({ offer, store, main }: { offer: SessionOffer; store: StoreApi<PomodoroState>; main: boolean }) {
  const starting = useStore(store, (state) => state.starting);
  const startNext = useStore(store, (state) => state.startNext);
  const skipOffer = useStore(store, (state) => state.skipOffer);
  const { after, count } = offer;
  return (
    <div className="focus-offer">
      <p role="status">{endedText(after)}</p>
      {count === null || after.workItem === null ? null : (
        <p className="focus-for">{countText(after.workItem.title, count)}</p>
      )}
      <p>{nextText(offer)}</p>
      <div className="focus-actions">
        <button
          type="button"
          className={main ? 'button-primary' : undefined}
          disabled={starting}
          onClick={() => void startNext()}
        >
          {offer.next === 'focus' ? 'Start focusing' : 'Start the break'}
        </button>
        <button type="button" onClick={() => void skipOffer()}>
          Skip
        </button>
      </div>
    </div>
  );
}

/**
 * The Pomodoro session on this device (UC-45): what this device is told of its own session stopped by a later start
 * elsewhere, until dismissed; the session on, or what comes next once one is completed (UC-47), or none, with Pause,
 * Resume and Stop (UC-46); why a start or a change did
 * not happen; that the end will not ring here when notifications are not allowed (AF-03); and the question asked when
 * one is on already (AF-01). `main` where the session is what the screen is for: starting what comes next is then its
 * primary button.
 */
export function FocusPanel({ store, main = false }: { store: StoreApi<PomodoroState>; main?: boolean }) {
  const session = useStore(store, (state) => state.session);
  const offer = useStore(store, (state) => state.offer);
  const notice = useStore(store, (state) => state.notice);
  const confirm = useStore(store, (state) => state.confirm);
  const startProblem = useStore(store, (state) => state.startProblem);
  const changeProblem = useStore(store, (state) => state.changeProblem);
  const notificationsOff = useStore(store, (state) => state.notificationsOff);
  const confirmStop = useStore(store, (state) => state.confirmStop);
  const cancelStop = useStore(store, (state) => state.cancelStop);
  const dismissNotice = useStore(store, (state) => state.dismissNotice);
  return (
    <div className="focus-panel card">
      {notice === null ? null : (
        <p role="status" className="focus-notice">
          {`Your focus session was stopped: a session started later on ${notice.by.deviceName}.`}{' '}
          <button type="button" className="button-quiet" onClick={() => void dismissNotice()}>
            Dismiss
          </button>
        </p>
      )}
      {session !== null ? (
        <SessionShown session={session} store={store} />
      ) : offer !== null ? (
        <OfferShown offer={offer} store={store} main={main} />
      ) : (
        <p className="state-note">No focus session is on.</p>
      )}
      {startProblem === null ? null : <p role="alert">{startProblem}</p>}
      {changeProblem === null ? null : <p role="alert">{changeProblem}</p>}
      {notificationsOff && session !== null ? (
        <p className="focus-notifications-off">
          Notifications are not allowed on this device: its end will not ring here. The countdown shows anyway.
        </p>
      ) : null}
      {confirm === null ? null : (
        <StopQuestion session={confirm.session} onConfirm={() => void confirmStop()} onCancel={cancelStop} />
      )}
    </div>
  );
}
