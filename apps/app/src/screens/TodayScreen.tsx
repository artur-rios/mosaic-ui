import type { DueTask, PinnedNote, RecentNote } from '@mosaic/core';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { HomeState } from '../stores/home-store';
import type { TodayState } from '../stores/today-store';
import { DeviceStatus, HomeScreen } from './HomeScreen';
import { DRAWINGS_PATH, PROJECTS_PATH, projectTaskPathOf } from './paths';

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

/**
 * A task due today or overdue (UC-38 step 2): its title, its project and when it is due, the overdue marked in words for
 * every reader, the whole a link to its board with it open.
 */
function DueItem({ due }: { due: DueTask }) {
  const { task, project, overdue } = due;
  const when = `due ${dueOf(due)}`;
  return (
    <li className={overdue ? 'today-task today-task-overdue' : 'today-task'}>
      <Link
        to={projectTaskPathOf(project.key, task.id)}
        aria-label={[task.title, project.name, ...(overdue ? ['overdue'] : []), when].join(', ')}
      >
        <span className="today-task-title">{task.title}</span>
        <span className="today-task-meta">{[project.name, ...(overdue ? ['Overdue'] : []), when].join(' · ')}</span>
      </Link>
    </li>
  );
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
        <p>{empty}</p>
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
}

/**
 * The Today dashboard (UC-38, FR-TD-01): what the app opens on once the vault is unlocked. Each part is a headed region
 * of its own, so the use cases after it add theirs beside the others:
 *
 * - due today and overdue (FR-TD-02); the work items planned for today come after it with UC-39, which also offers to
 *   plan one on a clear day (AF-01), and the open issues of milestones due with UC-61 and UC-65;
 * - today's events (FR-TD-06) go after those, with UC-41 and UC-43;
 * - the notes, pinned and recent, and a new note (FR-TD-07);
 * - the links (FR-TD-08), where UC-40 adds the calendar and UC-45 the Pomodoro view, and the Focus button goes beside
 *   the heading (FR-TD-09);
 * - this device's version, server and data.
 *
 * The lists are read when it opens, after each sync, and again when the day changes while it is open (AF-03): at the
 * local midnight, and whenever the page shows again or takes the focus. A locked vault shows the home screen as before.
 */
export function TodayScreen({ store, home, version, onOpenNote, onNewNote }: TodayScreenProps) {
  const available = useStore(store, (state) => state.available);
  const view = useStore(store, (state) => state.view);
  const loadProblem = useStore(store, (state) => state.loadProblem);
  const load = useStore(store, (state) => state.load);
  const checkDay = useStore(store, (state) => state.checkDay);
  const watchDay = useStore(store, (state) => state.watchDay);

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

  if (!available || loadProblem?.kind === 'locked') {
    return <HomeScreen version={version} store={home} />;
  }
  return (
    <section className="today" aria-labelledby="today-heading">
      <h1 id="today-heading">Today</h1>
      {view === null ? (
        loadProblem === null ? (
          <p role="status" aria-label="Today">
            Reading today’s lists…
          </p>
        ) : (
          <p role="alert">Today’s lists cannot be read right now. Try again.</p>
        )
      ) : (
        <>
          <p className="today-date">{formatDay(view.date)}</p>
          <section aria-labelledby="today-due-heading" className="today-section">
            <h2 id="today-due-heading">Due today and overdue</h2>
            {view.due.length === 0 ? (
              <p>Nothing is due: the day is clear.</p>
            ) : (
              <ul className="today-tasks">
                {view.due.map((due) => (
                  <DueItem key={due.task.id} due={due} />
                ))}
              </ul>
            )}
          </section>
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
            <Link to={PROJECTS_PATH}>Boards</Link>
            <Link to={DRAWINGS_PATH}>Drawings</Link>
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
