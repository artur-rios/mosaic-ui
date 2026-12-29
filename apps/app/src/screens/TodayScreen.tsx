import type { DueMilestone, DueTask, PinnedNote, PlannedTask, RecentNote, SuggestedTask } from '@mosaic/core';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { HomeState } from '../stores/home-store';
import type { PomodoroState } from '../stores/pomodoro-store';
import type { TaskState } from '../stores/task-store';
import type { TodayState } from '../stores/today-store';
import { FocusButton, FocusOnButton, FocusPanel } from './FocusSession';
import { DeviceStatus, HomeScreen } from './HomeScreen';
import { progressText } from './MilestonesScreen';
import {
  CALENDAR_PATH,
  DRAWINGS_PATH,
  milestonesPathOf,
  POMODORO_PATH,
  PROJECTS_PATH,
  projectTaskPathOf,
} from './paths';
import { issueReferenceText, shortDay, TaskForm } from './TaskForm';

// The app speaks English: its dates read the same on every device. Today's date is a day of the calendar, in no time
// zone, so it is written at noon UTC and read back in UTC.
const DAY = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: 'UTC' });

function formatDay(date: string): string {
  return DAY.format(new Date(`${date}T12:00:00.000Z`));
}

/** When a task is due, as its card says it: the date, and the time when it has one. */
function dueOf({ task }: DueTask): string {
  return [task.dueDate, task.dueTime].filter((part) => part !== null).join(' ');
}

/** Where a work item is, as the lists say it: its project's name, and an issue's reference, `app#12` (UC-61). */
function whereOf(task: DueTask['task'], project: DueTask['project']): string[] {
  const reference = issueReferenceText(task, project.key);
  return reference === null ? [project.name] : [project.name, reference];
}

/**
 * The dashboard's New task (UC-32 step 1, UC-61 step 1): the task form for no project, the Inbox's, whose project picker
 * makes it the issue form when an issue project is picked. Once created, it says where the work item went, with a link
 * to that board.
 */
function NewWorkItem({ store, onOpenProject }: { store: StoreApi<TaskState>; onOpenProject?: (key: string) => void }) {
  const [creating, setCreating] = useState(false);
  const placed = useStore(store, (state) => state.placed);
  if (creating) {
    return (
      <TaskForm
        store={store}
        onDone={() => {
          setCreating(false);
        }}
      />
    );
  }
  return (
    <div className="today-new-work-item">
      <button
        type="button"
        className="button-primary"
        onClick={() => {
          store.getState().clear();
          setCreating(true);
        }}
      >
        New task
      </button>
      {placed === null ? null : (
        <p role="status">
          The {placed.kind === 'Issue' ? 'issue' : 'task'} is in {placed.projectName}, column {placed.columnName}.{' '}
          {onOpenProject === undefined ? null : (
            <button
              type="button"
              className="button-quiet"
              onClick={() => {
                store.getState().clear();
                onOpenProject(placed.projectKey);
              }}
            >
              Open {placed.projectName}
            </button>
          )}
        </p>
      )}
    </div>
  );
}

/**
 * A task due today or overdue (UC-38 step 2): its title, its project and when it is due, the overdue marked in words for
 * every reader, the whole a link to its board with it open.
 */
function DueItem({ due, pomodoro }: { due: DueTask; pomodoro: StoreApi<PomodoroState> | undefined }) {
  const { task, project, overdue } = due;
  const when = `due ${dueOf(due)}`;
  const where = whereOf(task, project);
  return (
    <li className={overdue ? 'today-task today-task-overdue' : 'today-task'}>
      <Link
        to={projectTaskPathOf(project.key, task.id)}
        aria-label={[task.title, ...where, ...(overdue ? ['overdue'] : []), when].join(', ')}
      >
        <span className="today-task-title">{task.title}</span>
        <span className="today-task-meta">{[...where, ...(overdue ? ['Overdue'] : []), when].join(' · ')}</span>
      </Link>
      {pomodoro === undefined ? null : <FocusOnButton store={pomodoro} task={task} />}
    </li>
  );
}

/**
 * An open milestone due today or overdue (UC-65, FR-TD-02): its title, a link to its project's milestones, with its
 * project, the overdue marked in words, its due date and progress; then its open issues not due by their own date, each
 * a link to its board with it open.
 */
function MilestoneItem({ due }: { due: DueMilestone }) {
  const { milestone, project, overdue, issues } = due;
  const parts = [
    project.name,
    ...(overdue ? ['Overdue'] : []),
    `due ${milestone.dueDate ?? ''}`,
    progressText(milestone.progress),
  ];
  return (
    <li className={overdue ? 'today-milestone today-task-overdue' : 'today-milestone'}>
      <Link to={milestonesPathOf(project.key)} aria-label={[`Milestone ${milestone.title}`, ...parts].join(', ')}>
        <span className="today-task-title">{milestone.title}</span>
        <span className="today-task-meta">{parts.join(' · ')}</span>
      </Link>
      <ul aria-label={`Open issues of ${milestone.title}`} className="today-tasks">
        {issues.map((issue) => {
          const reference = issueReferenceText(issue, project.key);
          return (
            <li key={issue.id} className="today-task">
              <Link
                to={projectTaskPathOf(project.key, issue.id)}
                aria-label={[issue.title, ...(reference === null ? [] : [reference])].join(', ')}
              >
                <span className="today-task-title">{issue.title}</span>
                {reference === null ? null : <span className="today-task-meta">{reference}</span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </li>
  );
}

/**
 * A task listed with its project and what it says of it (UC-39), the whole a link to its board with it open, and the
 * action that adds it to today or removes it.
 */
function PlanItem({
  task,
  project,
  said,
  action,
  busy,
  onAction,
  pomodoro,
}: {
  task: PlannedTask['task'];
  project: PlannedTask['project'];
  said: string | null;
  action: 'Add to today' | 'Remove from today';
  busy: boolean;
  onAction: () => void;
  /** Where ▶ starts a session for it (UC-45); absent where it has none. */
  pomodoro?: StoreApi<PomodoroState> | undefined;
}) {
  const parts = [...whereOf(task, project), ...(said === null ? [] : [said])];
  return (
    <li className="today-task">
      <Link to={projectTaskPathOf(project.key, task.id)} aria-label={[task.title, ...parts].join(', ')}>
        <span className="today-task-title">{task.title}</span>
        <span className="today-task-meta">{parts.join(' · ')}</span>
      </Link>
      <button
        type="button"
        className="today-task-plan button-quiet"
        aria-label={`${action}: ${task.title}`}
        disabled={busy}
        onClick={onAction}
      >
        {action}
      </button>
      {pomodoro === undefined ? null : <FocusOnButton store={pomodoro} task={task} />}
    </li>
  );
}

/** What a planned task says: the day it was planned on, when earlier than today. */
function plannedSaid({ task, earlier }: PlannedTask): string | null {
  return earlier && task.plannedFor !== null ? `planned ${shortDay(task.plannedFor)}` : null;
}

/** Why a task is suggested: its start date came, or it is due soon. */
function suggestedSaid({ reason, date }: SuggestedTask): string {
  return `${reason === 'started' ? 'started' : 'due'} ${shortDay(date)}`;
}

/** The folder a note is in, for telling two notes of one title apart; empty at the top of the vault. */
function folderOf(path: string): string {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
}

function NoteList({
  id,
  title,
  notes,
  empty,
  onOpen,
}: {
  id: string;
  title: string;
  notes: readonly (PinnedNote | RecentNote)[];
  empty: string;
  onOpen: (path: string) => void;
}) {
  return (
    <section aria-labelledby={id} className="today-notes-list">
      <h3 id={id}>{title}</h3>
      {notes.length === 0 ? (
        <p className="state-note">{empty}</p>
      ) : (
        <ul>
          {notes.map((note) => (
            <li key={note.itemId}>
              <button
                type="button"
                className="today-note"
                onClick={() => {
                  onOpen(note.path);
                }}
              >
                {note.title}
              </button>
              {folderOf(note.path) === '' ? null : <span className="today-note-folder">{folderOf(note.path)}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export interface TodayScreenProps {
  store: StoreApi<TodayState>;
  /** This device's status, which the dashboard keeps in a section of its own. */
  home: StoreApi<HomeState>;
  version: string;
  /** Opens a note in the notes area. */
  onOpenNote: (path: string) => void;
  /** Starts a new note in the notes area (FR-TD-07). */
  onNewNote: () => void;
  /** Pomodoro (UC-45): Focus, ▶ on the work items due and planned, and the session on; absent where there is none. */
  pomodoro?: StoreApi<PomodoroState>;
  /** Creating a task or an issue (UC-32, UC-61): the dashboard's New task; absent, it offers none. */
  tasks?: StoreApi<TaskState>;
  /** Opens the board of the project with a key: the one a work item was just created in. */
  onOpenProject?: (key: string) => void;
}

/**
 * The Today dashboard (UC-38, FR-TD-01): what the app opens on once the vault is unlocked. Each part is a headed region
 * of its own, so the use cases after it add theirs beside the others:
 *
 * - New task (UC-32, UC-61 step 1), which makes an issue in an issue project picked;
 * - due today and overdue (FR-TD-02), saying the day is clear when nothing is due or planned (AF-01), an issue with its
 *   reference, `app#12` (UC-61);
 * - planned for today (UC-39, FR-TD-03): the open work items planned for today or an earlier day, each removed from
 *   today in one action (FR-TD-05); and the suggestions, open tasks started or due soon, each added to today in one
 *   action (FR-TD-04), which is what a clear day offers (AF-01);
 * - the open milestones due today or overdue (UC-65, FR-TD-02), each with its open issues not due by their own date,
 *   those being in the due list already; a milestone with none left is not listed;
 * - today's events (FR-TD-06) go after those, with UC-41 and UC-43;
 * - the notes, pinned and recent, and a new note (FR-TD-07);
 * - the session on (UC-45), with Focus beside the heading and ▶ on each work item listed (FR-TD-09): due, planned
 *   and suggested;
 * - the links (FR-TD-08): the calendar (UC-40), the boards, the drawings and the Pomodoro view (UC-45);
 * - this device's version, server and data.
 *
 * The lists are read when it opens, after each sync, and again when the day changes while it is open (AF-03): at the
 * local midnight, and whenever the page shows again or takes the focus. A locked vault shows the home screen as before.
 */
export function TodayScreen({
  store,
  home,
  version,
  onOpenNote,
  onNewNote,
  pomodoro,
  tasks,
  onOpenProject,
}: TodayScreenProps) {
  const available = useStore(store, (state) => state.available);
  const view = useStore(store, (state) => state.view);
  const loadProblem = useStore(store, (state) => state.loadProblem);
  const load = useStore(store, (state) => state.load);
  const checkDay = useStore(store, (state) => state.checkDay);
  const watchDay = useStore(store, (state) => state.watchDay);
  const planning = useStore(store, (state) => state.planning);
  const planProblem = useStore(store, (state) => state.planProblem);
  const setPlanned = useStore(store, (state) => state.setPlanned);

  useEffect(() => {
    void load();
    const stop = watchDay();
    const check = () => {
      if (document.visibilityState === 'visible') {
        checkDay();
      }
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [load, watchDay, checkDay]);
  useEffect(() => {
    void pomodoro?.getState().load();
  }, [pomodoro]);

  if (!available || loadProblem?.kind === 'locked') {
    return <HomeScreen version={version} store={home} />;
  }
  return (
    <section className="today" aria-labelledby="today-heading">
      <div className="today-heading">
        <h1 id="today-heading">Today</h1>
        {pomodoro === undefined || view === null ? null : <FocusButton store={pomodoro} />}
      </div>
      {view === null ? (
        loadProblem === null ? (
          <p role="status" aria-label="Today" className="state-note">
            Reading today’s lists…
          </p>
        ) : (
          <p role="alert">Today’s lists cannot be read right now. Try again.</p>
        )
      ) : (
        <>
          <p className="today-date">{formatDay(view.date)}</p>
          {tasks === undefined ? null : (
            <NewWorkItem store={tasks} {...(onOpenProject === undefined ? {} : { onOpenProject })} />
          )}
          {pomodoro === undefined ? null : (
            <section aria-labelledby="today-focus-heading" className="today-section">
              <h2 id="today-focus-heading">Focus session</h2>
              <FocusPanel store={pomodoro} />
            </section>
          )}
          <section aria-labelledby="today-due-heading" className="today-section">
            <h2 id="today-due-heading">Due today and overdue</h2>
            {view.due.length === 0 ? (
              <p className="state-note">
                {view.planned.length === 0 ? 'Nothing is due or planned: the day is clear.' : 'Nothing is due.'}
              </p>
            ) : (
              <ul className="today-tasks">
                {view.due.map((due) => (
                  <DueItem key={due.task.id} due={due} pomodoro={pomodoro} />
                ))}
              </ul>
            )}
          </section>
          {planProblem === null ? null : <p role="alert">{planProblem}</p>}
          {view.planned.length === 0 ? null : (
            <section aria-labelledby="today-planned-heading" className="today-section">
              <h2 id="today-planned-heading">Planned for today</h2>
              <ul className="today-tasks">
                {view.planned.map((planned) => (
                  <PlanItem
                    key={planned.task.id}
                    task={planned.task}
                    project={planned.project}
                    said={plannedSaid(planned)}
                    action="Remove from today"
                    busy={planning !== null}
                    onAction={() => void setPlanned(planned.task.id, false)}
                    pomodoro={pomodoro}
                  />
                ))}
              </ul>
            </section>
          )}
          {view.suggestions.length === 0 ? null : (
            <section aria-labelledby="today-suggestions-heading" className="today-section">
              <h2 id="today-suggestions-heading">Suggestions</h2>
              <ul className="today-tasks">
                {view.suggestions.map((suggested) => (
                  <PlanItem
                    key={suggested.task.id}
                    task={suggested.task}
                    project={suggested.project}
                    said={suggestedSaid(suggested)}
                    action="Add to today"
                    busy={planning !== null}
                    onAction={() => void setPlanned(suggested.task.id, true)}
                    pomodoro={pomodoro}
                  />
                ))}
              </ul>
            </section>
          )}
          {view.milestones.length === 0 ? null : (
            <section aria-labelledby="today-milestones-heading" className="today-section">
              <h2 id="today-milestones-heading">Milestones due</h2>
              <ul className="today-milestones">
                {view.milestones.map((due) => (
                  <MilestoneItem key={due.milestone.id} due={due} />
                ))}
              </ul>
            </section>
          )}
          {view.recentNotes === null || view.pinnedNotes === null ? null : (
            <section aria-labelledby="today-notes-heading" className="today-section">
              <h2 id="today-notes-heading">Notes</h2>
              <button type="button" onClick={onNewNote}>
                New note
              </button>
              <NoteList
                id="today-pinned-heading"
                title="Pinned notes"
                notes={view.pinnedNotes}
                empty="No pinned notes."
                onOpen={onOpenNote}
              />
              <NoteList
                id="today-recent-heading"
                title="Recent notes"
                notes={view.recentNotes}
                empty="No notes yet."
                onOpen={onOpenNote}
              />
            </section>
          )}
          <nav aria-label="Go to" className="today-links">
            <Link to={CALENDAR_PATH}>Calendar</Link>
            <Link to={PROJECTS_PATH}>Boards</Link>
            <Link to={DRAWINGS_PATH}>Drawings</Link>
            {pomodoro === undefined ? null : <Link to={POMODORO_PATH}>Pomodoro</Link>}
          </nav>
        </>
      )}
      <section aria-labelledby="today-device-heading" className="today-section today-device">
        <h2 id="today-device-heading">This device</h2>
        <DeviceStatus version={version} store={home} />
      </section>
    </section>
  );
}
