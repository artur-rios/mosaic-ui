import { Today, VaultKeyStore, type Project } from '@mosaic/core';

import type { Services } from '../services';
import { progressText } from './milestone';
import { focusLine, focusSessionReport, pomodoroOver, settledSessions, type FocusSessionReport } from './focus';
import { notesOver, uploaded } from './note';
import { pulled, settled, vaultProjectsOver } from './project';
import { openSync, type OpenedSync } from './sync';
import { overTasks, reported, requireKeys, type TaskReport } from './task';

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

/** A task planned for today in `mosaic today --json` (UC-39): kept within a major version (NFR-24). */
export interface TodayPlannedReport {
  id: string;
  title: string;
  project: { id: string; key: string; name: string };
  /** The day it was added to today for, YYYY-MM-DD: today, or an earlier day. */
  plannedFor: string;
  /** Whether it was planned on an earlier day than today. */
  earlier: boolean;
}

/** A task suggested for today in `mosaic today --json` (UC-39): kept within a major version (NFR-24). */
export interface TodaySuggestionReport {
  id: string;
  title: string;
  project: { id: string; key: string; name: string };
  /** Why: its start date has come (`started`), or it is due within the next 7 days (`due`). */
  reason: 'started' | 'due';
  /** Its start date when started, its due date when due: YYYY-MM-DD. */
  date: string;
}

/**
 * An open milestone due today or overdue in `mosaic today --json` (UC-65, FR-TD-02), with its open issues not due by
 * their own date, those being in `due` already: kept within a major version (NFR-24).
 */
export interface TodayMilestoneReport {
  id: string;
  title: string;
  /** The issue project it belongs to. */
  project: { id: string; key: string; name: string };
  /** YYYY-MM-DD: today or before. */
  dueDate: string;
  /** Whether its due date is before today. */
  overdue: boolean;
  /** Its issues out of the Trash: how many are closed, of how many. */
  progress: { closed: number; total: number };
  /** Its open issues not due by their own date: `reference` is `app#12`, null for a draft. */
  issues: { id: string; title: string; reference: string | null }[];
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
 * dashboard, so the use cases after it add theirs: `focus` (UC-45), `events` (UC-41, UC-43), `milestones` (UC-65).
 */
export interface TodayReport {
  /** Today, YYYY-MM-DD, on this computer's calendar: the day the lists are for. */
  date: string;
  /** The open tasks due today or overdue, from every project, overdue first, the oldest first. */
  due: TodayTaskReport[];
  /**
   * The open tasks planned for today or an earlier day (UC-39), the oldest plan first, then by title; one due today or
   * overdue is in `due` only.
   */
  planned: TodayPlannedReport[];
  /**
   * Open tasks to add to today (UC-39), 8 at most: those started, the latest start first, then those due within 7 days,
   * the soonest first; neither planned nor due.
   */
  suggestions: TodaySuggestionReport[];
  /** The 8 notes changed most recently on any device, newest first, the pinned ones left out; null on an agent device. */
  recentNotes: TodayRecentNoteReport[] | null;
  /** The pinned notes, by title; null on an agent device, which reads no notes. */
  pinnedNotes: TodayPinnedNoteReport[] | null;
  /**
   * The Pomodoro session on (UC-45), as `mosaic focus` gives it; null when there is none, a session whose end has passed
   * being marked completed first (UC-47), and on an agent device, which has no Pomodoro.
   */
  focus: FocusSessionReport | null;
  /**
   * The open milestones due today or overdue (UC-65, FR-TD-02), the oldest due date first, then by project name and
   * title, each with its open issues; a milestone with none left is not listed, nor a closed one. An agent device lists
   * its projects'.
   */
  milestones: TodayMilestoneReport[];
}

/** A project as the dashboard's lists name it. */
function projectOf(project: Project): { id: string; key: string; name: string } {
  return { id: project.id, key: project.key, name: project.name };
}

/** The session on for the dashboard (UC-45), settled first; null on an agent device, which has no Pomodoro (§7). */
async function focusOf(opened: OpenedSync, warn: Warn): Promise<FocusSessionReport | null> {
  if ((await new VaultKeyStore(opened.storage).load()) === null) {
    return null;
  }
  const sessions = pomodoroOver(opened);
  await settledSessions(opened, sessions, warn);
  const session = await sessions.current();
  return session === null ? null : focusSessionReport(session);
}

/**
 * `mosaic today` (UC-38 AF-04, UC-39): the Today dashboard's lists, as the app shows them, after one sync; unreachable,
 * as this device last synced them, a warning saying so. An agent device lists its projects' tasks, and no notes (§7):
 * its notes sections are null.
 */
export async function today(services: Services, warn: Warn): Promise<TodayReport> {
  const opened = await openSync(services, warn, 'sync', { scan: true });
  try {
    await requireKeys(opened);
    await pulled(opened.engine, warn);
    const { projects, workItems, milestones } = vaultProjectsOver(opened);
    await settled(opened, projects);
    const notes = notesOver(opened.folder, opened.engine, opened.items);
    const view = await new Today({
      workItems: () => workItems,
      notes: () => notes,
      keys: opened.contentKeys,
      milestones: () => milestones,
    }).read();
    const focus = await focusOf(opened, warn);
    return {
      date: view.date,
      due: view.due.map(({ task, project, overdue }) => ({
        id: task.id,
        title: task.title,
        project: projectOf(project),
        dueDate: task.dueDate ?? view.date,
        dueTime: task.dueTime,
        overdue,
      })),
      planned: view.planned.map(({ task, project, earlier }) => ({
        id: task.id,
        title: task.title,
        project: projectOf(project),
        plannedFor: task.plannedFor ?? view.date,
        earlier,
      })),
      suggestions: view.suggestions.map(({ task, project, reason, date }) => ({
        id: task.id,
        title: task.title,
        project: projectOf(project),
        reason,
        date,
      })),
      recentNotes:
        view.recentNotes?.map(({ itemId, path, title, changedAt }) => ({
          itemId,
          path,
          title,
          changedAt: changedAt.toISOString(),
        })) ?? null,
      pinnedNotes: view.pinnedNotes?.map(({ itemId, path, title }) => ({ itemId, path, title })) ?? null,
      focus,
      milestones: view.milestones.map(({ milestone, project, overdue, issues }) => ({
        id: milestone.id,
        title: milestone.title,
        project: projectOf(project),
        dueDate: milestone.dueDate ?? view.date,
        overdue,
        progress: { ...milestone.progress },
        issues: issues.map((issue) => ({
          id: issue.id,
          title: issue.title,
          reference: issue.number === null ? null : `${project.key}#${String(issue.number)}`,
        })),
      })),
    };
  } finally {
    opened.close();
  }
}

/** `mosaic today add` and `remove`'s `--json` (UC-39): kept within a major version (NFR-24). */
export interface TodayChangedReport {
  /** The task, its plan in `plannedFor`: today's date once added, null once removed. */
  task: TaskReport;
  action: 'added' | 'removed';
  /** Whether it was uploaded; false when the change waits on this device for the next sync. */
  synced: boolean;
}

/**
 * `mosaic today add` (UC-39 steps 1 and 2, FR-TD-04): the task `<task>` names, by its id or the start of it, added to
 * today, its plan recording today on this computer's calendar, after one sync, then one sync to upload it. A done task
 * (AF-02), one due today or overdue (AF-01, listed already) and one planned already are refused, each a usage error
 * saying why. An agent device plans its projects' tasks, as it edits them (§7).
 */
export function addToToday(services: Services, warn: Warn, options: { task: string }): Promise<TodayChangedReport> {
  return overTasks(services, warn, async ({ opened, projects, workItems }) => {
    const found = await workItems.findTask(options.task);
    const task = await workItems.planForToday(found.id);
    return {
      task: await reported(projects, workItems, task),
      action: 'added',
      synced: await uploaded(opened.engine, warn, 'saved', 'task'),
    };
  });
}

/**
 * `mosaic today remove` (UC-39 step 3, FR-TD-05): the plan of the task `<task>` names deleted, whatever day it was for,
 * after one sync, then one sync to upload it. A task not planned is refused, a usage error saying so.
 */
export function removeFromToday(
  services: Services,
  warn: Warn,
  options: { task: string },
): Promise<TodayChangedReport> {
  return overTasks(services, warn, async ({ opened, projects, workItems }) => {
    const found = await workItems.findTask(options.task);
    const task = await workItems.removeFromToday(found.id);
    return {
      task: await reported(projects, workItems, task),
      action: 'removed',
      synced: await uploaded(opened.engine, warn, 'saved', 'task'),
    };
  });
}

export function formatTodayChanged(report: TodayChangedReport): string {
  const done = report.action === 'added' ? 'Added the task to today' : 'Removed the task from today';
  return `${done}${report.synced ? ', and uploaded it.' : '.'}`;
}

// The CLI speaks English: its dates read the same on every computer. Today is a day of the calendar, in no time zone.
const DAY = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: 'UTC' });

/** How much of a task's id the list shows: what `<task>` takes, as `mosaic task list` shows it. */
const SHORT_ID = 8;

/** A list of tasks, each its row's cells, aligned in columns, then its title. */
function taskRows(tasks: readonly { title: string }[], rows: readonly string[][]): string[] {
  const widths = (rows[0] ?? []).map((_, column) => Math.max(...rows.map((row) => (row[column] ?? '').length)));
  return tasks.map((task, index) => {
    const cells = (rows[index] ?? []).map((cell, column) => cell.padEnd(widths[column] ?? 0));
    return `  ${cells.join('  ')}  ${task.title}`;
  });
}

function dueRows(report: TodayReport): string[] {
  const { due } = report;
  if (due.length === 0) {
    return [report.planned.length === 0 ? '  Nothing is due or planned: the day is clear.' : '  Nothing is due.'];
  }
  return taskRows(
    due,
    due.map((task) => [
      task.id.slice(0, SHORT_ID),
      task.overdue ? 'overdue' : '',
      [task.dueDate, task.dueTime].filter((part) => part !== null).join(' '),
      task.project.key,
    ]),
  );
}

function noteRows(notes: readonly { path: string }[]): string[] {
  return notes.length === 0 ? ['  None.'] : notes.map((note) => `  ${note.path}`);
}

export function formatToday(report: TodayReport): string {
  const lines = [
    `Today: ${DAY.format(new Date(`${report.date}T12:00:00.000Z`))}`,
    ...(report.focus === null ? [] : [focusLine(report.focus)]),
    '',
    'Due today and overdue:',
    ...dueRows(report),
  ];
  if (report.planned.length > 0) {
    lines.push(
      '',
      'Planned for today:',
      ...taskRows(
        report.planned,
        report.planned.map((task) => [
          task.id.slice(0, SHORT_ID),
          task.earlier ? `planned ${task.plannedFor}` : '',
          task.project.key,
        ]),
      ),
    );
  }
  if (report.suggestions.length > 0) {
    lines.push(
      '',
      'Suggestions (add one with `mosaic today add <task>`):',
      ...taskRows(
        report.suggestions,
        report.suggestions.map((task) => [
          task.id.slice(0, SHORT_ID),
          `${task.reason === 'started' ? 'started' : 'due'} ${task.date}`,
          task.project.key,
        ]),
      ),
    );
  }
  if (report.milestones.length > 0) {
    lines.push('', 'Milestones due today and overdue:');
    for (const milestone of report.milestones) {
      const due = `${milestone.overdue ? 'overdue, ' : ''}due ${milestone.dueDate}`;
      lines.push(
        `  ${milestone.title} (${milestone.project.key}, ${due}, ${progressText(milestone.progress)})`,
        ...milestone.issues.map((issue) => `    ${issue.reference ?? issue.id.slice(0, SHORT_ID)}  ${issue.title}`),
      );
    }
  }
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
