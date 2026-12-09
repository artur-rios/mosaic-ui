import { Today } from '@mosaic/core';

import type { Services } from '../services';
import { notesOver } from './note';
import { pulled, settled, vaultProjectsOver } from './project';
import { openSync } from './sync';
import { requireKeys } from './task';

type Warn = (code: string, message: string) => void;

/** A task in `mosaic today --json` (UC-38): kept within a major version (NFR-24). */
export interface TodayTaskReport {
  id: string;
  title: string;
  /** The project it is in. */
  project: { id: string; key: string; name: string };
  /** YYYY-MM-DD, a day of the calendar as written, in no time zone: today or before. */
  dueDate: string;
  /** HH:MM on the due date; null without one. */
  dueTime: string | null;
  /** Whether its due date is before today. */
  overdue: boolean;
}

/** A note among the recent ones in `mosaic today --json`. */
export interface TodayRecentNoteReport {
  itemId: string;
  /** Its path in the vault folder. */
  path: string;
  /** Its name without `.md`. */
  title: string;
  /** When it last changed, on any device, ISO 8601 in UTC. */
  changedAt: string;
}

/** A pinned note in `mosaic today --json`. */
export interface TodayPinnedNoteReport {
  itemId: string;
  path: string;
  title: string;
}

/**
 * `mosaic today --json`'s shape (UC-38 AF-04): kept within a major version (NFR-24). A key per section of the
 * dashboard, so the use cases after it add theirs: `planned` (UC-39), `events` (UC-41, UC-43), the issues of
 * milestones due (UC-61, UC-65).
 */
export interface TodayReport {
  /** Today, YYYY-MM-DD, on this computer's calendar: the day the lists are for. */
  date: string;
  /** The open tasks due today or overdue, from every project, overdue first, the oldest first. */
  due: TodayTaskReport[];
  /** The 8 notes changed most recently on any device, newest first, the pinned ones left out; null on an agent device. */
  recentNotes: TodayRecentNoteReport[] | null;
  /** The pinned notes, by title; null on an agent device, which reads no notes. */
  pinnedNotes: TodayPinnedNoteReport[] | null;
}

/**
 * `mosaic today` (UC-38 AF-04): the Today dashboard's lists, as the app shows them, after one sync; unreachable, as this
 * device last synced them, a warning saying so. An agent device lists its projects' due tasks, and no notes (§7): its
 * notes sections are null.
 */
export async function today(services: Services, warn: Warn): Promise<TodayReport> {
  const opened = await openSync(services, warn, 'sync');
  try {
    await requireKeys(opened);
    await pulled(opened.engine, warn);
    const { projects, workItems } = vaultProjectsOver(opened);
    await settled(opened, projects);
    const notes = notesOver(opened.folder, opened.engine, opened.items);
    const view = await new Today({ workItems: () => workItems, notes: () => notes, keys: opened.contentKeys }).read();
    return {
      date: view.date,
      due: view.due.map(({ task, project, overdue }) => ({
        id: task.id,
        title: task.title,
        project: { id: project.id, key: project.key, name: project.name },
        dueDate: task.dueDate ?? view.date,
        dueTime: task.dueTime,
        overdue,
      })),
      recentNotes:
        view.recentNotes?.map(({ itemId, path, title, changedAt }) => ({
          itemId,
          path,
          title,
          changedAt: changedAt.toISOString(),
        })) ?? null,
      pinnedNotes: view.pinnedNotes?.map(({ itemId, path, title }) => ({ itemId, path, title })) ?? null,
    };
  } finally {
    opened.close();
  }
}

// The CLI speaks English: its dates read the same on every computer. Today is a day of the calendar, in no time zone.
const DAY = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: 'UTC' });

/** How much of a task's id the list shows: what `<task>` takes, as `mosaic task list` shows it. */
const SHORT_ID = 8;

function dueRows(due: readonly TodayTaskReport[]): string[] {
  if (due.length === 0) {
    return ['  Nothing is due: the day is clear.'];
  }
  const rows = due.map((task) => [
    task.id.slice(0, SHORT_ID),
    task.overdue ? 'overdue' : '',
    [task.dueDate, task.dueTime].filter((part) => part !== null).join(' '),
    task.project.key,
  ]);
  const widths = [0, 1, 2, 3].map((column) => Math.max(...rows.map((row) => (row[column] ?? '').length)));
  return due.map((task, index) => {
    const cells = (rows[index] ?? []).map((cell, column) => cell.padEnd(widths[column] ?? 0));
    return `  ${cells.join('  ')}  ${task.title}`;
  });
}

function noteRows(notes: readonly { path: string }[]): string[] {
  return notes.length === 0 ? ['  None.'] : notes.map((note) => `  ${note.path}`);
}

export function formatToday(report: TodayReport): string {
  const lines = [
    `Today: ${DAY.format(new Date(`${report.date}T12:00:00.000Z`))}`,
    '',
    'Due today and overdue:',
    ...dueRows(report.due),
  ];
  if (report.recentNotes === null || report.pinnedNotes === null) {
    lines.push('', 'Notes are not available on an agent device.');
  } else {
    lines.push(
      '',
      'Pinned notes:',
      ...noteRows(report.pinnedNotes),
      '',
      'Recent notes:',
      ...noteRows(report.recentNotes),
    );
  }
  return lines.join('\n');
}
