import { useEffect } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { PomodoroState } from '../stores/pomodoro-store';
import type { TodayState } from '../stores/today-store';
import { FocusButton, FocusOnButton, FocusPanel } from './FocusSession';
import { FOCUS_HISTORY_PATH, POMODORO_SETTINGS_PATH } from './paths';

export interface PomodoroScreenProps {
  pomodoro: StoreApi<PomodoroState>;
  /** Today's lists, whose work items the view offers to focus on. */
  today: StoreApi<TodayState>;
}

/**
 * The Pomodoro view (UC-45, FR-TD-08: the dashboard links to it): the session on, with its countdown, and what this
 * device is told of its own; Focus, for a session on its own (FR-PO-01); and today's work items, due and planned, each with
 * ▶ for a session for it (FR-PO-02); Pause, Resume and Stop on the session on (UC-46); once one is completed, the break
 * or the next focus session offered, to start or skip (UC-47); and the links to the focus history (UC-48) and the Pomodoro
 * settings (UC-49).
 */
export function PomodoroScreen({ pomodoro, today }: PomodoroScreenProps) {
  const available = useStore(pomodoro, (state) => state.available);
  const load = useStore(pomodoro, (state) => state.load);
  const view = useStore(today, (state) => state.view);
  const loadToday = useStore(today, (state) => state.load);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (today.getState().view === null) {
      void loadToday();
    }
  }, [today, loadToday]);

  if (!available) {
    return (
      <section className="pomodoro" aria-labelledby="pomodoro-heading">
        <h1 id="pomodoro-heading">Pomodoro</h1>
        <p className="state-note">Pomodoro needs the vault: sign in and unlock it first.</p>
      </section>
    );
  }
  const tasks = view === null ? [] : [...view.due, ...view.planned].map(({ task, project }) => ({ task, project }));
  return (
    <section className="pomodoro" aria-labelledby="pomodoro-heading">
      <div className="pomodoro-heading">
        <h1 id="pomodoro-heading">Pomodoro</h1>
        <FocusButton store={pomodoro} main />
      </div>
      <FocusPanel store={pomodoro} main />
      <section aria-labelledby="pomodoro-tasks-heading" className="today-section">
        <h2 id="pomodoro-tasks-heading">Focus on a work item for today</h2>
        {view === null ? null : tasks.length === 0 ? (
          <p className="state-note">Nothing is due or planned today.</p>
        ) : (
          <ul className="today-tasks">
            {tasks.map(({ task, project }) => (
              <li key={task.id} className="today-task">
                <span>
                  <span className="today-task-title">{task.title}</span>
                  <span className="today-task-meta">{project.name}</span>
                </span>
                <FocusOnButton store={pomodoro} task={task} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <p>
        <Link to={FOCUS_HISTORY_PATH}>Focus history</Link>: how much focus time went where, by day, project and work
        item.
      </p>
      <p>
        <Link to={POMODORO_SETTINGS_PATH}>Pomodoro settings</Link>: the focus and break lengths, and the sessions before
        a long break.
      </p>
    </section>
  );
}
