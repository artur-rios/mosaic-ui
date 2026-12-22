import {
  IssueProjectNotIssueError,
  LinkedNoteNotFoundError,
  MosaicError,
  ProjectNotFoundError,
  type CloseReason,
  type Task,
  type WorkItems,
} from '@mosaic/core';

import type { Services } from '../services';
import { describeError, UsageError } from '../output';
import { uploaded } from './note';
import { settled, vaultProjectsOver } from './project';
import { openSync, SyncOfflineError } from './sync';
import {
  addSubtask,
  AS_ISSUE,
  changeWorkItem,
  deleteTask,
  dueOf,
  DRAFT_ISSUE,
  descriptionOf,
  estimateOf,
  formatTaskShown,
  issueName,
  moveSubtask,
  offerNote,
  overTasks,
  reasonText,
  removeSubtask,
  renameSubtask,
  reported,
  requireKeys,
  setSubtaskDone,
  showTask,
  stateOf,
  taskReportOf,
  titleOf,
  type EditTaskOptions,
  type SubtaskAction,
  type SubtaskChangedReport,
  type SubtaskOptions,
  type TaskProjectReport,
  type TaskReport,
} from './task';

type Warn = (code: string, message: string) => void;

/** `mosaic issue create --json`'s shape (UC-61, FR-CL-08): kept within a major version (NFR-24). */
export interface IssueCreatedReport {
  /** `issue`, or `task` when the project is a normal one, which holds tasks (AF-06). */
  created: 'issue' | 'task';
  /** The work item created; an issue's `reference` is `app#12`, null while it is a draft. */
  workItem: TaskReport;
  /** Whether it is a draft without a number yet, kept with --draft: numbered at the next sync (AF-05). */
  draft: boolean;
  /** Whether it was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

export interface CreateIssueOptions {
  /** <project-key>: the issue project's key. */
  project: string;
  /** --title. */
  title: string;
  /** --description: Markdown. */
  description?: string;
  /** --description-file: a file holding the description. */
  descriptionFile?: string;
  /** --start, YYYY-MM-DD. */
  start?: string;
  /** --due, YYYY-MM-DD. */
  due?: string;
  /** --due-time, HH:MM on the due date (the owner's decision of 2026-12-12, UC-62). */
  dueTime?: string;
  /** --label, repeated. */
  labels?: string[];
  /** --estimate, as given on the command line. */
  estimate?: string;
  /** --note, a note's path, repeated: the notes it links to. */
  notes?: string[];
  /** --subtask, repeated, in order. */
  subtasks?: string[];
  /** --milestone: one of the project's open milestones, by its title, ignoring case, or its id (UC-65, FR-IS-08). */
  milestone?: string;
  /** --draft: offline, or when it cannot be numbered now, the draft is kept without its number. */
  draft: boolean;
  /** False with --no-input: nobody is asked to create a missing note. */
  input: boolean;
}

/** The issue was created but could not be numbered, and was not kept (UC-61 AF-05, FR-CL-08). */
export class IssueNotNumberedError extends MosaicError {
  constructor(reason: string) {
    super(
      'issue-not-numbered',
      `${reason} The issue could not be numbered, and was not kept: try again, or give --draft to keep it as a draft.`,
    );
  }
}

/**
 * `mosaic issue create <project-key>` (UC-61, FR-CL-08): an issue with the title and details given, at the end of its
 * project's board's first column, after one sync so the board is the one every device left; then one sync, which
 * numbers it (FR-SY-23) and uploads it, and it is reported with its reference, `app#12`. Each refusal is a usage error
 * saying why (AF-01, AF-02); a link to a note that does not exist is offered for creation at a terminal, as for tasks.
 * Unreachable, it fails before anything is created, exit 6 (AF-05), unless --draft, which creates the draft, numbered at
 * the next sync, a warning saying so; and an issue the sync could not number is not kept without --draft. In a normal
 * project, a task is created instead, and the report says so (AF-06). An agent device creates issues in its projects.
 */
export async function createIssue(
  services: Services,
  warn: Warn,
  options: CreateIssueOptions,
): Promise<IssueCreatedReport> {
  const description = await descriptionOf(services, options);
  const opened = await openSync(services, warn, 'create issues');
  try {
    await requireKeys(opened);
    const first = await opened.engine.sync();
    if (first.state.status === 'offline') {
      if (!options.draft) {
        throw new SyncOfflineError(first.state.pending);
      }
      warn('projects-out-of-date', 'The server cannot be reached: the projects are as this device last synced them.');
    } else if (first.state.status !== 'synced') {
      warn('projects-out-of-date', 'The sync did not finish: the projects are as this device last synced them.');
    }
    const { projects, workItems } = vaultProjectsOver(opened);
    await settled(opened, projects);
    const input = {
      project: options.project,
      title: options.title,
      ...(description === undefined ? {} : { description }),
      ...(options.start === undefined ? {} : { startDate: options.start }),
      ...(options.due === undefined ? {} : { dueDate: options.due }),
      ...(options.dueTime === undefined ? {} : { dueTime: options.dueTime }),
      ...(options.estimate === undefined ? {} : { estimate: estimateOf(options.estimate) }),
      tags: options.labels ?? [],
      links: options.notes ?? [],
      subtasks: options.subtasks ?? [],
      ...(options.milestone === undefined ? {} : { milestone: options.milestone }),
    };
    let made: Task | null = null;
    while (made === null) {
      try {
        made = await workItems.createIssue(input);
      } catch (error) {
        if (!(error instanceof LinkedNoteNotFoundError)) {
          throw error;
        }
        await offerNote(services, opened, options, error);
      }
    }
    if (made.kind === 'Task') {
      return {
        created: 'task',
        workItem: await reported(projects, workItems, made),
        draft: false,
        synced: await uploaded(opened.engine, warn, 'created', 'task'),
      };
    }
    const id = made.id;
    let reason: string | null = null;
    let synced = false;
    try {
      const done = await opened.engine.sync();
      synced = done.state.status === 'synced' && done.pending === 0;
      if (done.state.status === 'offline') {
        reason = 'The server cannot be reached.';
      } else if (done.state.status !== 'synced') {
        reason = 'The sync did not finish.';
      }
    } catch (error) {
      reason = describeError(error).message;
    }
    const issue = (await workItems.task(id)) ?? made;
    if (issue.number === null) {
      if (!options.draft) {
        await workItems.discardDraft(id);
        // What the discarding left to delete goes now, when it can: the history uploaded before the numbering failed.
        await opened.engine.sync().catch(() => undefined);
        throw reason === 'The server cannot be reached.'
          ? new SyncOfflineError(0)
          : new IssueNotNumberedError(reason ?? 'The project’s issue counter could not be read.');
      }
      warn(
        'issue-draft',
        `${reason ?? 'The issue could not be numbered.'} It is a draft with no number yet, numbered and uploaded at the next sync (\`mosaic sync\`).`,
      );
      return { created: 'issue', workItem: await reported(projects, workItems, issue), draft: true, synced: false };
    }
    if (!synced) {
      warn('sync-pending', 'The sync did not finish: the issue waits on this device and uploads at the next sync.');
    }
    return { created: 'issue', workItem: await reported(projects, workItems, issue), draft: false, synced };
  } finally {
    opened.close();
  }
}

export function formatIssueCreated(report: IssueCreatedReport): string {
  const { project, column, reference } = report.workItem;
  if (report.created === 'task') {
    const done = `${project.name} (key ${project.key}) is a normal project, which holds tasks: created a task in column ${column.name} instead`;
    return report.synced ? `${done}, and uploaded it.` : `${done}.`;
  }
  if (report.draft || reference === null) {
    return `Created the issue in ${project.name} (key ${project.key}), column ${column.name}: ${DRAFT_ISSUE}.`;
  }
  const done = `Created issue ${reference} in ${project.name}, column ${column.name}`;
  return report.synced ? `${done}, and uploaded it.` : `${done}.`;
}

/** `mosaic issue show --json`'s shape (UC-62 step 1): kept within a major version (NFR-24). */
export interface IssueShownReport {
  /** The issue, as `mosaic task list` gives a work item: its `reference` is `app#12`, null while it is a draft. */
  issue: TaskReport;
  /** Its completed focus sessions (UC-47); null on an agent device, which holds no Pomodoro (§7). */
  focusSessions: number | null;
}

/** A project an issue left, and the reference it had there, `app#12`; null for a draft, which had none yet. */
export interface IssueProjectReport extends TaskProjectReport {
  reference: string | null;
}

/** `mosaic issue edit --json`'s shape (UC-62): kept within a major version (NFR-24). */
export interface IssueChangedReport {
  /** The issue as it is now: moved, it is a draft there until a sync numbers it, `reference` null meanwhile. */
  issue: TaskReport;
  /** The project it left when --project moved it (step 3), with its reference there, never given again; null when it stayed. */
  movedFrom: IssueProjectReport | null;
  /** Whether it was uploaded; false when the change waits on this device for the next sync. */
  synced: boolean;
}

/** `mosaic issue subtask … --json`'s shape (UC-62 step 1): `mosaic task subtask`'s, the work item under `issue`. */
export interface IssueSubtaskChangedReport extends Omit<SubtaskChangedReport, 'task'> {
  issue: TaskReport;
}

/** `mosaic issue edit`'s options: the issue, by its reference, `app#12`, or its id, and its changes. */
export interface EditIssueOptions extends Omit<EditTaskOptions, 'task' | 'addTags' | 'removeTags'> {
  issue: string;
  /** --add-label, repeated. */
  addLabels?: string[];
  /** --remove-label, repeated, ignoring case. */
  removeLabels?: string[];
}

/**
 * `mosaic issue show` (UC-62 step 1): the issue `<issue>` names, by its reference, `app#12`, or by its id or the start of
 * it, as a draft is, with every detail, after one sync; unreachable, as this device last synced it, a warning saying so.
 * IssueNotFoundError and IssueAmbiguousError are usage errors.
 */
export async function showIssue(services: Services, warn: Warn, options: { issue: string }): Promise<IssueShownReport> {
  const { task, focusSessions } = await showTask(services, warn, { task: options.issue }, AS_ISSUE);
  return { issue: task, focusSessions };
}

/**
 * `mosaic issue edit` (UC-62, FR-CL-02): the issue `<issue>` names changed as the options say, as `mosaic task edit`
 * changes a task, after one sync, then one sync to upload it: only what changes is written, so another device's change
 * to another field is kept (AF-03). Labels are added and removed ignoring case (FR-IS-02). --project moves it to the end
 * of that issue project's first column (step 3), a draft there, which that sync numbers; its old reference is reported,
 * and never given again. Each refusal is a usage error saying why (AF-01); a normal project too
 * (`issue-project-not-issue`). Unreachable, it is changed here and waits for the next sync, a moved issue a draft until
 * then (NFR-14). An agent device edits its projects' issues, and moving one to a project it was not given is refused,
 * naming the rule (AF-04, exit 8).
 */
export async function editIssue(
  services: Services,
  warn: Warn,
  options: EditIssueOptions,
): Promise<IssueChangedReport> {
  const { issue, addLabels, removeLabels, ...rest } = options;
  const { before, after, movedFrom, synced } = await changeWorkItem(
    services,
    warn,
    {
      ...rest,
      task: issue,
      ...(addLabels === undefined ? {} : { addTags: addLabels }),
      ...(removeLabels === undefined ? {} : { removeTags: removeLabels }),
    },
    AS_ISSUE,
  );
  return { issue: after, movedFrom: movedFrom === null ? null : { ...movedFrom, reference: before.reference }, synced };
}

function issueSubtask(report: SubtaskChangedReport): IssueSubtaskChangedReport {
  const { task, ...rest } = report;
  return { issue: task, ...rest };
}

/** `mosaic issue subtask add` (UC-62 step 1): `mosaic task subtask add` for an issue. */
export async function addIssueSubtask(
  services: Services,
  warn: Warn,
  options: { issue: string; text: string; at?: string },
): Promise<IssueSubtaskChangedReport> {
  const { issue, ...rest } = options;
  return issueSubtask(await addSubtask(services, warn, { ...rest, task: issue }, AS_ISSUE));
}

/** `mosaic issue subtask check` and `uncheck` (UC-62 step 1): the line ticked, or unticked. */
export async function setIssueSubtaskDone(
  services: Services,
  warn: Warn,
  options: Omit<SubtaskOptions, 'task'> & { issue: string; done: boolean },
): Promise<IssueSubtaskChangedReport> {
  const { issue, ...rest } = options;
  return issueSubtask(await setSubtaskDone(services, warn, { ...rest, task: issue }, AS_ISSUE));
}

/** `mosaic issue subtask rename` (UC-62 step 1): the line given another text. */
export async function renameIssueSubtask(
  services: Services,
  warn: Warn,
  options: Omit<SubtaskOptions, 'task'> & { issue: string; text: string },
): Promise<IssueSubtaskChangedReport> {
  const { issue, ...rest } = options;
  return issueSubtask(await renameSubtask(services, warn, { ...rest, task: issue }, AS_ISSUE));
}

/** `mosaic issue subtask move` (UC-62 step 1): the line moved to --to, 1 for the first. */
export async function moveIssueSubtask(
  services: Services,
  warn: Warn,
  options: Omit<SubtaskOptions, 'task'> & { issue: string; to: string },
): Promise<IssueSubtaskChangedReport> {
  const { issue, ...rest } = options;
  return issueSubtask(await moveSubtask(services, warn, { ...rest, task: issue }, AS_ISSUE));
}

/** `mosaic issue subtask remove` (UC-62 step 1): the line removed from the checklist. */
export async function removeIssueSubtask(
  services: Services,
  warn: Warn,
  options: Omit<SubtaskOptions, 'task'> & { issue: string },
): Promise<IssueSubtaskChangedReport> {
  const { issue, ...rest } = options;
  return issueSubtask(await removeSubtask(services, warn, { ...rest, task: issue }, AS_ISSUE));
}

export function formatIssueShown(report: IssueShownReport): string {
  return formatTaskShown({ task: report.issue, focusSessions: report.focusSessions });
}

export function formatIssueChanged(report: IssueChangedReport): string {
  const { project, column, reference } = report.issue;
  const upload = report.synced ? ', and uploaded it.' : '.';
  const from = report.movedFrom;
  if (from === null) {
    return `Changed ${issueName(report.issue)} in ${project.name} (key ${project.key}), column ${column.name}${upload}`;
  }
  const moved = `Moved ${from.reference === null ? `the issue (${DRAFT_ISSUE})` : `issue ${from.reference}`} from ${from.name} (key ${from.key}) to ${project.name} (key ${project.key}), column ${column.name}`;
  return reference === null
    ? `${moved}: it is a draft there with no number yet, numbered and uploaded at the next sync (\`mosaic sync\`).`
    : `${moved}: it is ${reference} now${upload}`;
}

const ISSUE_SUBTASK_DONE: Readonly<Record<SubtaskAction, string>> = {
  added: 'Added subtask {n} to {issue}',
  checked: 'Ticked subtask {n} of {issue}',
  unchecked: 'Unticked subtask {n} of {issue}',
  renamed: 'Renamed subtask {n} of {issue}',
  moved: 'Moved subtask {from} of {issue} to {n}',
  removed: 'Removed subtask {n} from {issue}',
};

export function formatIssueSubtaskChanged(report: IssueSubtaskChangedReport): string {
  const done = ISSUE_SUBTASK_DONE[report.action]
    .replace('{n}', String(report.subtask.number))
    .replace('{from}', String(report.subtask.from ?? report.subtask.number))
    .replace('{issue}', issueName(report.issue));
  return `${done}${report.synced ? ', and uploaded it.' : '.'}`;
}

/** `mosaic issue close` and `mosaic issue reopen --json`'s shape (UC-63): kept within a major version (NFR-24). */
export interface IssueStateReport {
  /** The issue as it is now: `done` while closed, with its `closeReason`, `Completed` or `NotPlanned`, and its column. */
  issue: TaskReport;
  /** `closed`: closed, or its reason changed (`mosaic issue close`); `reopened` (`mosaic issue reopen`). */
  action: 'closed' | 'reopened';
  /** Whether it changed; false when it was closed with that reason, or open, already. */
  changed: boolean;
  /** Where it was, and its reason then: null while it was open. */
  from: { column: { id: string; name: string }; closeReason: CloseReason | null };
  /** Whether it was uploaded; false when the change waits on this device for the next sync. */
  synced: boolean;
}

/**
 * Changes the state of the issue `given` names with `change`, after one sync, then one sync to upload it, and reports
 * what it is now and what it was (UC-63). An agent device closes and reopens its projects' issues: nothing is refused
 * before the issue is looked for (§7).
 */
function changingState(
  services: Services,
  warn: Warn,
  given: string,
  action: IssueStateReport['action'],
  change: (workItems: WorkItems, id: string) => Promise<Task>,
): Promise<IssueStateReport> {
  return overTasks(services, warn, async ({ opened, projects, workItems }) => {
    const before = await workItems.findIssue(given);
    const from = await reported(projects, workItems, before);
    const after = await change(workItems, before.id);
    const changed =
      after.columnId !== before.columnId ||
      after.position !== before.position ||
      after.done !== before.done ||
      after.closeReason !== before.closeReason;
    const synced = await uploaded(opened.engine, warn, 'saved', 'issue');
    // As the sync left it: a draft is numbered by it.
    const now = (await workItems.task(after.id)) ?? after;
    return {
      issue: await reported(projects, workItems, now),
      action,
      changed,
      from: { column: from.column, closeReason: before.closeReason },
      synced,
    };
  });
}

/**
 * `mosaic issue close` (UC-63 steps 1 and 2, AF-01, FR-IS-04): the issue `<issue>` names closed as completed, or as not
 * planned with --not-planned: an open one to the end of its board's last column, closed from now with the reason; a
 * closed one keeps its place and takes the reason given, which is how its reason is changed. Closed with that reason
 * already, nothing changes. IssueNotFoundError and IssueAmbiguousError are usage errors. Unreachable, it is closed here
 * and waits for the next sync (NFR-14). An agent device closes its projects' issues.
 */
export function closeIssue(
  services: Services,
  warn: Warn,
  options: { issue: string; notPlanned: boolean },
): Promise<IssueStateReport> {
  const reason: CloseReason = options.notPlanned ? 'NotPlanned' : 'Completed';
  return changingState(services, warn, options.issue, 'closed', (workItems, id) => workItems.closeIssue(id, reason));
}

/**
 * `mosaic issue reopen` (UC-63 step 3, FR-IS-05): the issue `<issue>` names reopened, out of the last column to the end
 * of its board's first, its reason cleared, its reference kept; open already, nothing changes. An agent device reopens
 * its projects' issues.
 */
export function reopenIssue(services: Services, warn: Warn, options: { issue: string }): Promise<IssueStateReport> {
  return changingState(services, warn, options.issue, 'reopened', (workItems, id) => workItems.reopenIssue(id));
}

export function formatIssueState(report: IssueStateReport): string {
  const { issue } = report;
  const name = issueName(issue);
  const first = `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  const upload = report.synced ? ', and uploaded it.' : '.';
  const column = issue.column.name;
  if (report.action === 'reopened') {
    return report.changed ? `Reopened ${name}, in ${column}${upload}` : `${first} is open already, in ${column}.`;
  }
  const reason = reasonText(issue.closeReason);
  if (!report.changed) {
    return `${first} is closed as ${reason} already, in ${column}.`;
  }
  if (report.from.closeReason !== null && report.from.column.id === issue.column.id) {
    return `${first} is closed as ${reason} now, no longer as ${reasonText(report.from.closeReason)}${upload}`;
  }
  return `Closed ${name} as ${reason}, in ${column}${upload}`;
}

/** `mosaic issue list`'s options: an issue project, every one when absent, and which issues, the open ones by default. */
export interface ListIssuesOptions {
  project?: string;
  /** open, closed or all. */
  state?: string;
}

/** `mosaic issue list --json`'s shape (FR-CL-02, UC-70): each issue as `mosaic issue show` gives it. */
export interface IssuesReport {
  issues: TaskReport[];
}

const ISSUE_STATES = ['open', 'closed', 'all'] as const;

/**
 * `mosaic issue list` (FR-CL-02, UC-70): the issues of the issue project --project names, or of every issue project,
 * board column by column, the open ones unless --state says closed or all, after one sync; unreachable, as this device
 * last synced them, a warning saying so. A normal project holds tasks: it is refused. An agent device lists its
 * projects' issues.
 */
export async function listIssues(services: Services, warn: Warn, options: ListIssuesOptions): Promise<IssuesReport> {
  const state = (options.state ?? 'open').trim().toLowerCase();
  if (!(ISSUE_STATES as readonly string[]).includes(state)) {
    throw new UsageError('--state must be open, closed or all.');
  }
  return overTasks(services, warn, async ({ projects, workItems }) => {
    let listed = (await projects.list()).filter((project) => project.kind === 'Issue');
    if (options.project !== undefined) {
      const project = await projects.get(options.project);
      if (project === null) {
        throw new ProjectNotFoundError();
      }
      if (project.kind !== 'Issue') {
        throw new IssueProjectNotIssueError();
      }
      listed = [project];
    }
    const issues: TaskReport[] = [];
    for (const project of listed) {
      const board = await workItems.taskBoard(project.id);
      for (const column of board?.columns ?? []) {
        for (const task of column.tasks) {
          const issue = taskReportOf(task, project, board);
          if (issue.kind === 'Issue' && (state === 'all' || issue.done === (state === 'closed'))) {
            issues.push(issue);
          }
        }
      }
    }
    return { issues };
  });
}

export function formatIssues(report: IssuesReport): string {
  if (report.issues.length === 0) {
    return 'No issues: create one with `mosaic issue create <project> --title <title>`.';
  }
  const rows = report.issues.map((issue) => [
    issue.reference ?? issue.id.slice(0, 8),
    issue.column.name,
    dueOf(issue) ?? '-',
  ]);
  const widths = [0, 1, 2].map((column) => Math.max(...rows.map((row) => (row[column] ?? '').length)));
  return report.issues
    .map((issue, index) => {
      const cells = (rows[index] ?? []).map((cell, column) => cell.padEnd(widths[column] ?? 0));
      const title = issue.reference === null ? titleOf(issue) : issue.title;
      return `${cells.join('  ')}  ${title}${stateOf(issue)}`;
    })
    .join('\n');
}

/** `mosaic issue delete --json`'s shape (UC-50, FR-CL-02). */
export interface IssueDeletedReport {
  /** The issue as it was. */
  issue: TaskReport;
  /** When it went to the Trash, ISO 8601. */
  trashedAt: string;
  synced: boolean;
}

/**
 * `mosaic issue delete` (UC-50, FR-CL-02, UC-70): the issue `<issue>` names, by its reference, `app#12`, or its id, to
 * the Trash, as `mosaic task delete` does a task, after one sync, then one sync to upload it; its number is never given
 * again. No confirmation: the Trash is the undo. An agent device deletes no work item: it is refused.
 */
export async function deleteIssue(
  services: Services,
  warn: Warn,
  options: { issue: string },
): Promise<IssueDeletedReport> {
  const { task, trashedAt, synced } = await deleteTask(services, warn, { task: options.issue }, AS_ISSUE);
  return { issue: task, trashedAt, synced };
}

export function formatIssueDeleted(report: IssueDeletedReport): string {
  const done = `Moved ${issueName(report.issue)} to the Trash`;
  return report.synced ? `${done}, and uploaded it.` : `${done}; it uploads at the next sync.`;
}
