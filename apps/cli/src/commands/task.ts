import {
  AGENT_CANNOT_DELETE_WORK_ITEMS,
  AGENT_CANNOT_LINK_NOTES,
  AgentDeviceRefusedError,
  AgentKeyStore,
  checklistLineAt,
  ChecklistLineNotFoundError,
  ColumnNotFoundError,
  describeRecurrence,
  INTERVAL_UNITS,
  issueReference,
  linkChecklistLineInNote,
  LinkedNoteNotFoundError,
  linkedNotePath,
  MosaicError,
  ProjectNotFoundError,
  sameColumnName,
  SubtaskNotFoundError,
  taskOfChecklistLine,
  VaultKeyStore,
  VaultLockedError,
  WEEKDAYS,
  WorkItems,
  type CloseReason,
  type EditTask,
  type IntervalUnit,
  type Project,
  type Projects,
  type Recurrence,
  type Task,
  type TaskBoard,
  type Weekday,
} from '@mosaic/core';

import { UsageError } from '../output';
import type { Services } from '../services';
import { pomodoroOver, settledSessions } from './focus';
import { findNote, notesOver, requireVault, uploaded } from './note';
import { pulled, settled, vaultProjectsOver } from './project';
import { openSync, type OpenedSync } from './sync';

type Warn = (code: string, message: string) => void;

/** A task in `mosaic task … --json` (UC-32): kept within a major version (NFR-24). */
export interface TaskReport {
  id: string;
  /** The project it is in. */
  project: { id: string; key: string; name: string };
  /** The column of the project's board it shows in. */
  column: { id: string; name: string };
  /** Its place in the column, the first lowest. */
  position: number;
  title: string;
  /** Markdown; null without one. */
  description: string | null;
  /** YYYY-MM-DD, a day of the calendar as written, in no time zone; null without one. */
  startDate: string | null;
  dueDate: string | null;
  /** HH:MM on the due date; null without one. */
  dueTime: string | null;
  /** As written, one for each spelling ignoring case. */
  tags: string[];
  /** Pomodoro sessions; null without one. */
  estimate: number | null;
  /** Whether it is done, a task, or closed, an issue: in its board's last column. */
  done: boolean;
  /** The notes it links to, by item, and where each is in the vault now: null while it is not there. */
  links: { noteId: string; path: string | null }[];
  /** Its checklist, in order: `mosaic task subtask` takes a line's number in it, 1 for the first, or its id. */
  subtasks: { id: string; text: string; done: boolean }[];
  /**
   * How it repeats (UC-35), as the task keeps it: `{kind: "Schedule", weekdays: ["mon", …]}`, `{kind: "Schedule",
   * dayOfMonth}`, `{kind: "Schedule", interval, intervalUnit: "days" | "weeks" | "months"}`, every N months with
   * `anchorDay`, the day of the month it keeps (UC-36), or `{kind: "AfterCompletion", daysAfterCompletion}`; null when it
   * does not repeat.
   */
  recurrence: Recurrence | null;
  /**
   * The day it was added to today for (UC-39), YYYY-MM-DD on the calendar of the device that planned it; null when it is
   * not planned. `mosaic today add` and `remove` change it.
   */
  plannedFor: string | null;
  /** A task of a normal project, or an issue of an issue project (UC-61). */
  kind: 'Task' | 'Issue';
  /** An issue's number in its project (FR-IS-03); null for a draft not numbered yet, and for a task. */
  number: number | null;
  /** An issue's reference across projects, `app#12` (FR-IS-03); null for a draft and for a task. */
  reference: string | null;
  /**
   * Why an issue is closed (UC-63, FR-IS-04): `Completed` or `NotPlanned` while it is closed, in the last column; null
   * while it is open, and for a task.
   */
  closeReason: CloseReason | null;
  /**
   * An issue's milestone (UC-65, FR-IS-08): its id, its title, and whether it is closed; null without one, and for a
   * task. A milestone deleted, or of another project, is none.
   */
  milestone: { id: string; title: string; closed: boolean } | null;
}

/** `mosaic task create --json`'s shape: kept within a major version (NFR-24). */
export interface TaskCreatedReport {
  task: TaskReport;
  /** Whether it was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

/** `mosaic task from-line --json`'s shape (UC-37): kept within a major version (NFR-24). */
export interface TaskFromLineReport {
  /** The task made of the line, linking back to its note. */
  task: TaskReport;
  /** The note and the line, 1 for the first, as given. */
  note: { path: string; line: number };
  /** Whether the line now links to the task; false when the note changed meanwhile and the line is gone or ambiguous. */
  rewritten: boolean;
  /** Whether the line was longer than a title holds: its first 200 characters are the title, the rest the description. */
  split: boolean;
  /** Whether the task and the note were uploaded; false when they wait on this device for the next sync. */
  synced: boolean;
}

/** `mosaic task list --json`'s shape: kept within a major version (NFR-24). */
export interface TasksReport {
  /** The tasks project by project (the Inbox first), column by column, each in its place. */
  tasks: TaskReport[];
}

/** `mosaic task show --json`'s shape (UC-33 step 1): kept within a major version (NFR-24). */
export interface TaskShownReport {
  task: TaskReport;
  /**
   * Its completed focus sessions (UC-47 step 3, FR-PO-11), counted against its estimate; null on an agent device, which
   * holds no Pomodoro (§7).
   */
  focusSessions: number | null;
}

/** A project as a task's report names it. */
export interface TaskProjectReport {
  id: string;
  key: string;
  name: string;
}

/** `mosaic task edit --json`'s shape (UC-33): kept within a major version (NFR-24). */
export interface TaskChangedReport {
  task: TaskReport;
  /** The project it left when --project moved it (step 3); null when it stayed. */
  movedFrom: TaskProjectReport | null;
  /** Whether it was uploaded; false when the change waits on this device for the next sync. */
  synced: boolean;
}

/** What `mosaic task subtask` did. */
export type SubtaskAction = 'added' | 'checked' | 'unchecked' | 'renamed' | 'moved' | 'removed';

/** `mosaic task subtask … --json`'s shape (UC-33 step 1, FR-TK-07): kept within a major version (NFR-24). */
export interface SubtaskChangedReport {
  task: TaskReport;
  action: SubtaskAction;
  /**
   * The line changed: its id and its number in the checklist now, 1 for the first; a removed one's when it was there; and
   * for one moved, the number it had before.
   */
  subtask: { id: string; number: number; from?: number };
  synced: boolean;
}

/** What `mosaic task move`, `done` and `reopen` did. */
export type TaskMoveAction = 'moved' | 'done' | 'reopened';

/** `mosaic task move`, `done` and `reopen --json`'s shape (UC-34): kept within a major version (NFR-24). */
export interface TaskMovedReport {
  /** The task as it is now: its column, and whether it is done, in the last column. */
  task: TaskReport;
  action: TaskMoveAction;
  /** Whether it moved or its done state changed; false when it was there, or so, already. */
  changed: boolean;
  /** Where it was: its column, its place in it, 1 for the first, and whether it was done. */
  from: { column: { id: string; name: string }; place: number; done: boolean };
  /** Its place in its column now, 1 for the first, of how many the column holds. */
  place: number;
  of: number;
  /**
   * A repeating task made done here (UC-36 step 3): its next occurrence, open in its board's first column, and its due
   * date; the one it has already when it was made before (AF-01). Null otherwise.
   */
  next: { task: TaskReport; dueDate: string } | null;
  synced: boolean;
}

/** `mosaic task repeat --json`'s shape (UC-35): kept within a major version (NFR-24). */
export interface TaskRepeatedReport {
  /** The task as it is now, with its rule. */
  task: TaskReport;
  /** Whether it was made to repeat, or stopped repeating (--stop). */
  action: 'repeating' | 'stopped';
  /** Whether its rule changed; false when it had that rule, or none, already. */
  changed: boolean;
  /** The first due date the rule set, the task having none (step 3); null when it kept its own, or none was set. */
  dueDateSet: string | null;
  synced: boolean;
}

/** `mosaic task reschedule --json`'s shape (UC-42): kept within a major version (NFR-24). */
export interface TaskRescheduledReport {
  /** The task as it is now: its due date the day given, its due time kept, its start date moved as far. */
  task: TaskReport;
  /** The due date it had, YYYY-MM-DD. */
  from: string;
  /** Whether it moved; false when it was due that day already. */
  changed: boolean;
  synced: boolean;
}

/** `mosaic task delete --json`'s shape (UC-33 with UC-50): kept within a major version (NFR-24). */
export interface TaskDeletedReport {
  /** The task as it was. */
  task: TaskReport;
  /** When it went to the Trash, ISO 8601. */
  trashedAt: string;
  synced: boolean;
}

export interface CreateTaskOptions {
  title: string;
  /** --project: the project's key; the Inbox when absent. */
  project?: string;
  /** --description: Markdown. */
  description?: string;
  /** --description-file: a file holding the description. */
  descriptionFile?: string;
  /** --start, YYYY-MM-DD. */
  start?: string;
  /** --due, YYYY-MM-DD. */
  due?: string;
  /** --due-time, HH:MM. */
  dueTime?: string;
  /** --tag, repeated. */
  tags?: string[];
  /** --estimate, as given on the command line. */
  estimate?: string;
  /** --link, a note's path, repeated. */
  links?: string[];
  /** --subtask, repeated, in order. */
  subtasks?: string[];
  /** False with --no-input: nobody is asked to create a missing note. */
  input: boolean;
}

/** `mosaic task from-line`'s note, by its path, the line, as given, and the project. */
export interface TaskFromLineOptions {
  /** The note: its path in the vault folder, `.md` optional, in any case. */
  note: string;
  /** The line's number in the note, 1 for the first, as given on the command line. */
  line: string;
  /** --project: the key of the normal project the task goes in; the Inbox when absent. */
  project?: string;
}

export interface ListTasksOptions {
  /** --project: the project's key; every project's tasks when absent. */
  project?: string;
}

/** `mosaic task edit`'s options: the task, by its id or the start of it, and its changes. */
export interface EditTaskOptions {
  task: string;
  /** --title. */
  title?: string;
  /** --description: Markdown, blank for none. */
  description?: string;
  /** --description-file: a file holding the description. */
  descriptionFile?: string;
  /** --start, YYYY-MM-DD; null with --no-start. */
  start?: string | null;
  /** --due, YYYY-MM-DD; null with --no-due. */
  due?: string | null;
  /** --due-time, HH:MM; null with --no-due-time. */
  dueTime?: string | null;
  /** --estimate, as given on the command line; null with --no-estimate. */
  estimate?: string | null;
  /** --add-tag, repeated. */
  addTags?: string[];
  /** --remove-tag, repeated. */
  removeTags?: string[];
  /** --link, a note's path, repeated. */
  links?: string[];
  /** --unlink, a linked note's path or id, repeated. */
  unlinks?: string[];
  /** --project: the key of the project it moves to: a normal project for a task, an issue project for an issue. */
  project?: string;
  /** --milestone, an issue's milestone by its title or id (UC-65, FR-IS-08); null with --no-milestone. */
  milestone?: string | null;
  /** False with --no-input: nobody is asked to create a missing note. */
  input: boolean;
}

/** `mosaic task move`'s task, by its id or the start of it, and where it goes. */
export interface MoveTaskOptions {
  task: string;
  /** --column: the name of a column of its board, ignoring case; its own when absent. */
  column?: string;
  /** --to: its place in the column, 1 for the first, as given; the end when absent. */
  to?: string;
}

/** `mosaic task repeat`'s task, by its id or the start of it, and its rule: exactly one of the ways, or --stop. */
export interface RepeatTaskOptions {
  task: string;
  /** --weekdays: days of the week, separated by commas, as mon or Monday, in any case. */
  weekdays?: string;
  /** --day-of-month: 1 to 31, as given. */
  dayOfMonth?: string;
  /** --every: how many --unit, as given. */
  every?: string;
  /** --unit: days, weeks or months, with --every. */
  unit?: string;
  /** --after-completion: how many days after it is completed, as given. */
  afterCompletion?: string;
  /** --stop: it stops repeating. */
  stop?: boolean;
}

/** `mosaic task subtask`'s task, by its id or the start of it, and the line, by its number or its id. */
export interface SubtaskOptions {
  task: string;
  subtask: string;
}

/** The person asked to create a missing note answered no (AF-04): nothing was created. */
export class TaskCreationCancelledError extends MosaicError {
  constructor() {
    super('task-creation-cancelled', 'Nothing was created.');
  }
}

/**
 * How a command names the work item its argument gives (FR-CL-05): `mosaic task …` a task by its id or the start of it
 * (UC-33), `mosaic issue …` an issue by its reference, `app#12`, or its id (UC-62); and what its warnings call it.
 */
export interface Addressing {
  find: (workItems: WorkItems, given: string) => Promise<Task>;
  noun: 'task' | 'issue';
}

/** A task, by its id or the start of it (UC-33). */
export const AS_TASK: Addressing = { find: (workItems, given) => workItems.findTask(given), noun: 'task' };

/** An issue, by its reference, `app#12`, or its id or the start of it, as a draft's (UC-62). */
export const AS_ISSUE: Addressing = { find: (workItems, given) => workItems.findIssue(given), noun: 'issue' };

/** Refuses a CLI holding no keys of the vault: neither the vault's nor an agent device's. */
export async function requireKeys(opened: OpenedSync): Promise<void> {
  const { storage } = opened;
  if ((await new VaultKeyStore(storage).load()) === null && (await new AgentKeyStore(storage).load()) === null) {
    throw new VaultLockedError();
  }
}

/** `task` of `project` as `--json` gives it, its column named from `board`. */
export function taskReportOf(task: Task, project: Project, board: TaskBoard | null): TaskReport {
  const column = board?.columns.find((each) => each.id === task.columnId);
  return {
    id: task.id,
    project: { id: project.id, key: project.key, name: project.name },
    column: { id: task.columnId, name: column?.name ?? '' },
    position: task.position,
    title: task.title,
    description: task.description,
    startDate: task.startDate,
    dueDate: task.dueDate,
    dueTime: task.dueTime,
    tags: task.tags,
    estimate: task.estimate,
    done: task.done,
    links: task.links,
    subtasks: task.subtasks.map(({ id, text, done }) => ({ id, text, done })),
    recurrence: task.recurrence,
    plannedFor: task.plannedFor,
    kind: task.kind,
    number: task.number,
    reference: task.number === null ? null : issueReference(project.key, task.number),
    closeReason: task.closeReason,
    milestone: task.milestone === null ? null : { ...task.milestone },
  };
}

/** The description given with --description or read from --description-file (a usage error with both). */
export async function descriptionOf(
  services: Services,
  options: { description?: string; descriptionFile?: string },
): Promise<string | undefined> {
  if (options.description !== undefined && options.descriptionFile !== undefined) {
    throw new UsageError('Give the description with either --description or --description-file, not both.');
  }
  if (options.descriptionFile === undefined) {
    return options.description;
  }
  return new TextDecoder().decode(await services.noteInput.readFile(options.descriptionFile));
}

/** The note `given` names, made at its path (UC-18) once the person at the terminal agreed (AF-04). */
export async function offerNote(
  services: Services,
  opened: OpenedSync,
  options: { input: boolean },
  missing: LinkedNoteNotFoundError,
): Promise<void> {
  if (!(options.input && services.terminal.interactive)) {
    throw new MosaicError(
      missing.code,
      `There is no note ${missing.path}: create it with \`mosaic note create\`, or run this at a terminal to be asked.`,
    );
  }
  const answer = await services.terminal.ask(`There is no note ${missing.path}. Create it? [y/N] `);
  if (!/^y(es)?$/iu.test(answer.trim())) {
    throw new TaskCreationCancelledError();
  }
  const path = linkedNotePath(missing.path);
  const at = path.lastIndexOf('/');
  await notesOver(opened.folder, opened.engine, opened.items).create({
    name: path.slice(at + 1),
    folder: at === -1 ? '' : path.slice(0, at),
  });
}

/**
 * `mosaic task create` (UC-32, FR-CL-02): a task with the title given and any details, in the normal project --project
 * names or the Inbox, at the end of its board's first column, after one sync so the board is the one every device left;
 * then one sync to upload it. Each refusal is a usage error saying why (AF-01 to AF-03, AF-05); a link to a note that
 * does not exist offers, at a terminal, to create it (AF-04). Unreachable, the task is created here and waits for the
 * next sync (NFR-14), warnings saying so without naming it. An agent device creates tasks in its projects only, and
 * links no note: refused otherwise.
 */
export async function createTask(
  services: Services,
  warn: Warn,
  options: CreateTaskOptions,
): Promise<TaskCreatedReport> {
  const description = await descriptionOf(services, options);
  const opened = await openSync(services, warn, 'sync tasks');
  try {
    await requireKeys(opened);
    await pulled(opened.engine, warn);
    const { projects, workItems } = vaultProjectsOver(opened);
    await settled(opened, projects);
    const input = {
      title: options.title,
      ...(options.project === undefined ? {} : { project: options.project }),
      ...(description === undefined ? {} : { description }),
      ...(options.start === undefined ? {} : { startDate: options.start }),
      ...(options.due === undefined ? {} : { dueDate: options.due }),
      ...(options.dueTime === undefined ? {} : { dueTime: options.dueTime }),
      ...(options.estimate === undefined ? {} : { estimate: estimateOf(options.estimate) }),
      tags: options.tags ?? [],
      links: options.links ?? [],
      subtasks: options.subtasks ?? [],
    };
    let task: Task | null = null;
    while (task === null) {
      try {
        task = await workItems.createTask(input);
      } catch (error) {
        if (!(error instanceof LinkedNoteNotFoundError)) {
          throw error;
        }
        await offerNote(services, opened, options, error);
      }
    }
    return {
      task: await reported(projects, workItems, task),
      synced: await uploaded(opened.engine, warn, 'created', 'task'),
    };
  } finally {
    opened.close();
  }
}

/** A line's number as given: a whole number from 1; a usage error otherwise. */
function lineNumberOf(given: string): number {
  if (!/^\d+$/u.test(given.trim()) || Number(given) < 1) {
    throw new UsageError('<line> is the line’s number in the note: 1 for the first.');
  }
  return Number(given);
}

/**
 * `mosaic task from-line` (UC-37, FR-TK-17): the unticked checklist line `<line>` of the note `<note>` becomes a task, in
 * the normal project --project names or the Inbox, at the end of its board's first column, titled with the line's text
 * (past 200 characters, its first 200, the rest the description, AF-01) and linking back to the note; then the line is
 * rewritten as a link to it and the note saved (step 4), and one sync uploads both. The line is read as this device holds
 * the note, before the sync that settles the boards: when that sync brought another device's change to the note, the
 * line is found again by its text, and when it is gone or ambiguous the note is left as it is, the task made all the
 * same. Any other line is a usage error (exit 2), and so is a note not there. An agent device keeps no notes: it is
 * refused before anything is read (§7, exit 8).
 */
export async function taskFromLine(
  services: Services,
  warn: Warn,
  options: TaskFromLineOptions,
): Promise<TaskFromLineReport> {
  const number = lineNumberOf(options.line);
  const opened = await openSync(services, warn, 'sync tasks');
  try {
    await requireVault(opened.storage, 'turn checklist lines into tasks');
    const path = await findNote(opened.folder.vault, options.note, opened.items);
    const notes = notesOver(opened.folder, opened.engine, opened.items);
    const line = checklistLineAt((await notes.open(path)).document.text, number - 1);
    if (line === null) {
      throw new ChecklistLineNotFoundError(
        `Line ${String(number)} of ${path} is not an unticked checklist line with text, such as “- [ ] Buy paint”.`,
      );
    }
    await pulled(opened.engine, warn);
    const { projects, workItems } = vaultProjectsOver(opened);
    await settled(opened, projects);
    const proposed = taskOfChecklistLine(line.text);
    // In an issue project, an issue (UC-37 step 3, UC-61), numbered by the sync that uploads it.
    const task = await workItems.createWorkItem({
      title: proposed.title,
      description: proposed.description,
      ...(options.project === undefined ? {} : { project: options.project }),
      links: [path],
    });
    const rewritten = await linkChecklistLineInNote(notes, path, line, task.id);
    const synced = await uploaded(opened.engine, warn, 'created', task.kind === 'Issue' ? 'issue' : 'task');
    return {
      // As the sync left it: an issue numbered.
      task: await reported(projects, workItems, (await workItems.task(task.id)) ?? task),
      note: { path, line: number },
      rewritten,
      split: proposed.split,
      synced,
    };
  } finally {
    opened.close();
  }
}

/**
 * Opens the CLI's sync for a task command, after one sync and the projects settled, so the boards are the ones every
 * device left; `work` runs over the vault's work items, and the sync is closed after it.
 */
export async function overTasks<T>(
  services: Services,
  warn: Warn,
  work: (tasks: { opened: OpenedSync; projects: Projects; workItems: WorkItems }) => Promise<T>,
  before?: (opened: OpenedSync) => Promise<void>,
): Promise<T> {
  const opened = await openSync(services, warn, 'sync tasks');
  try {
    await requireKeys(opened);
    await before?.(opened);
    await pulled(opened.engine, warn);
    const { projects, workItems } = vaultProjectsOver(opened);
    await settled(opened, projects);
    return await work({ opened, projects, workItems });
  } finally {
    opened.close();
  }
}

/** Refuses an agent device `refusal` before anything is read: it holds no vault key (§7). */
export async function refuseAgent(opened: OpenedSync, refusal: string): Promise<void> {
  if ((await new VaultKeyStore(opened.storage).load()) === null) {
    throw new AgentDeviceRefusedError(refusal);
  }
}

/**
 * `mosaic task show` (UC-33 step 1): the task `<task>` names, by its id or the start of it, with every detail, after one
 * sync; unreachable, as this device last synced it, a warning saying so. TaskNotFoundError and TaskAmbiguousError are
 * usage errors.
 */
export async function showTask(
  services: Services,
  warn: Warn,
  options: { task: string },
  as: Addressing = AS_TASK,
): Promise<TaskShownReport> {
  return overTasks(services, warn, async ({ opened, projects, workItems }) => {
    const task = await as.find(workItems, options.task);
    const sessions = pomodoroOver(opened);
    // A session whose end has passed counts once completed (UC-47 AF-01); an agent device holds no Pomodoro (§7).
    const counts = await settledSessions(opened, sessions, warn)
      .then(() => sessions.focusCounts())
      .catch((error: unknown) => {
        if (error instanceof AgentDeviceRefusedError) {
          return null;
        }
        throw error;
      });
    return {
      task: await reported(projects, workItems, task),
      focusSessions: counts === null ? null : (counts.get(task.id) ?? 0),
    };
  });
}

/** The changes `options` asks for, as WorkItems.editTask takes them; a usage error when it asks for none. */
async function changesOf(services: Services, options: EditTaskOptions): Promise<EditTask> {
  const description = await descriptionOf(services, options);
  const changes: EditTask = {
    ...(options.title === undefined ? {} : { title: options.title }),
    ...(description === undefined ? {} : { description }),
    ...(options.start === undefined ? {} : { startDate: options.start }),
    ...(options.due === undefined ? {} : { dueDate: options.due }),
    ...(options.dueTime === undefined ? {} : { dueTime: options.dueTime }),
    ...(options.estimate === undefined
      ? {}
      : { estimate: options.estimate === null ? null : estimateOf(options.estimate) }),
    ...((options.addTags ?? []).length === 0 ? {} : { addTags: options.addTags }),
    ...((options.removeTags ?? []).length === 0 ? {} : { removeTags: options.removeTags }),
    ...((options.links ?? []).length === 0 ? {} : { addLinks: options.links }),
    ...((options.unlinks ?? []).length === 0 ? {} : { removeLinks: options.unlinks }),
    ...(options.project === undefined ? {} : { project: options.project }),
    ...(options.milestone === undefined ? {} : { milestone: options.milestone }),
  };
  if (Object.keys(changes).length === 0) {
    throw new UsageError('Nothing to change: give what changes, such as --title, --due or --project.');
  }
  return changes;
}

/**
 * `mosaic task edit` (UC-33, FR-CL-02): the task `<task>` names, by its id or the start of it, changed as the options
 * say, after one sync, then one sync to upload it: only what changes is written, so another device's change to another
 * field is kept (AF-02). --project moves it to the end of that normal project's first column (step 3). Each refusal is a
 * usage error saying why (AF-01); a link to a note that does not exist offers, at a terminal, to create it (UC-32 AF-04).
 * Unreachable, it is changed here and waits for the next sync (NFR-14). An agent device edits its projects' tasks, moves
 * them between its projects only, and links and unlinks no note.
 */
export async function editTask(services: Services, warn: Warn, options: EditTaskOptions): Promise<TaskChangedReport> {
  const { after, movedFrom, synced } = await changeWorkItem(services, warn, options, AS_TASK);
  return { task: after, movedFrom, synced };
}

/** What `mosaic task edit` and `mosaic issue edit` changed: the work item before and after, and where it moved from. */
export interface WorkItemChange {
  before: TaskReport;
  after: TaskReport;
  /** The project it left when --project moved it; null when it stayed. */
  movedFrom: TaskProjectReport | null;
  /** Whether it was uploaded; false when the change waits on this device for the next sync. */
  synced: boolean;
}

/**
 * Changes the work item `options.task` names, as `as` finds it, as the options say (UC-33, UC-62): `mosaic task edit`'s
 * and `mosaic issue edit`'s work.
 */
export async function changeWorkItem(
  services: Services,
  warn: Warn,
  options: EditTaskOptions,
  as: Addressing,
): Promise<WorkItemChange> {
  const changes = await changesOf(services, options);
  const linking = (changes.addLinks?.length ?? 0) + (changes.removeLinks?.length ?? 0) > 0;
  return overTasks(
    services,
    warn,
    async ({ opened, projects, workItems }) => {
      const before = await as.find(workItems, options.task);
      const beforeReport = await reported(projects, workItems, before);
      let task: Task | null = null;
      while (task === null) {
        try {
          task = await workItems.editTask(before.id, changes);
        } catch (error) {
          if (!(error instanceof LinkedNoteNotFoundError)) {
            throw error;
          }
          await offerNote(services, opened, options, error);
        }
      }
      const from = task.projectId === before.projectId ? null : await projects.get(before.projectId);
      const synced = await uploaded(opened.engine, warn, from === null ? 'saved' : 'moved', as.noun);
      // As the sync left it: an issue moved is numbered in its new project by it (UC-62 step 3).
      const after = (await workItems.task(task.id)) ?? task;
      return {
        before: beforeReport,
        after: await reported(projects, workItems, after),
        movedFrom: from === null ? null : { id: from.id, key: from.key, name: from.name },
        synced,
      };
    },
    linking ? (opened) => refuseAgent(opened, AGENT_CANNOT_LINK_NOTES) : undefined,
  );
}

/** The line of `task`'s checklist `given` names: its number, 1 for the first, or its id or the start of it. */
function subtaskOf(task: Task, given: string): Task['subtasks'][number] {
  const wanted = given.trim().toLowerCase();
  if (/^\d+$/u.test(wanted)) {
    const line = task.subtasks[Number(wanted) - 1];
    if (line === undefined) {
      throw new SubtaskNotFoundError();
    }
    return line;
  }
  const found = task.subtasks.filter((line) => line.id.toLowerCase().startsWith(wanted));
  const [only] = found;
  if (wanted === '' || only === undefined || found.length > 1) {
    throw new SubtaskNotFoundError();
  }
  return only;
}

/** A place in the checklist given with --at or --to: 1 to `last`, a usage error otherwise. */
function placeOf(given: string, last: number, option: string): number {
  const place = /^\s*\d+\s*$/u.test(given) ? Number(given) : Number.NaN;
  if (!(place >= 1 && place <= last)) {
    throw new UsageError(`${option} is a place in the checklist: 1 for the first, up to ${String(last)}.`);
  }
  return place;
}

/** Changes the checklist of the task `options.task` names with `change`, then reports the line `action` changed. */
async function changeSubtask(
  services: Services,
  warn: Warn,
  taskGiven: string,
  action: SubtaskAction,
  change: (workItems: WorkItems, task: Task) => Promise<{ changed: Task; id: string; number?: number }>,
  as: Addressing,
): Promise<SubtaskChangedReport> {
  return overTasks(services, warn, async ({ opened, projects, workItems }) => {
    const task = await as.find(workItems, taskGiven);
    const { changed, id, number } = await change(workItems, task);
    const place = (of: Task) => of.subtasks.findIndex((line) => line.id === id) + 1;
    const synced = await uploaded(opened.engine, warn, 'saved', as.noun);
    // As the sync left it: a draft issue is numbered by it.
    const after = (await workItems.task(changed.id)) ?? changed;
    return {
      task: await reported(projects, workItems, after),
      action,
      subtask: { id, number: number ?? place(changed), ...(action === 'moved' ? { from: place(task) } : {}) },
      synced,
    };
  });
}

/**
 * `mosaic task subtask add` (UC-33 step 1, FR-TK-07): a line with `text`, unticked, at --at, 1 for the first, or last;
 * then one sync.
 */
export function addSubtask(
  services: Services,
  warn: Warn,
  options: { task: string; text: string; at?: string },
  as: Addressing = AS_TASK,
): Promise<SubtaskChangedReport> {
  return changeSubtask(
    services,
    warn,
    options.task,
    'added',
    async (workItems, task) => {
      const at = options.at === undefined ? undefined : placeOf(options.at, task.subtasks.length + 1, '--at') - 1;
      const changed = await workItems.addSubtask(task.id, options.text, at);
      const line = changed.subtasks.find((each) => !task.subtasks.some((old) => old.id === each.id));
      return { changed, id: line?.id ?? '' };
    },
    as,
  );
}

/** `mosaic task subtask check` and `uncheck` (UC-33 step 1): the line ticked, or unticked; then one sync. */
export function setSubtaskDone(
  services: Services,
  warn: Warn,
  options: SubtaskOptions & { done: boolean },
  as: Addressing = AS_TASK,
): Promise<SubtaskChangedReport> {
  return changeSubtask(
    services,
    warn,
    options.task,
    options.done ? 'checked' : 'unchecked',
    async (workItems, task) => {
      const line = subtaskOf(task, options.subtask);
      return { changed: await workItems.setSubtaskDone(task.id, line.id, options.done), id: line.id };
    },
    as,
  );
}

/** `mosaic task subtask rename` (UC-33 step 1): the line given the text `text`; then one sync. */
export function renameSubtask(
  services: Services,
  warn: Warn,
  options: SubtaskOptions & { text: string },
  as: Addressing = AS_TASK,
): Promise<SubtaskChangedReport> {
  return changeSubtask(
    services,
    warn,
    options.task,
    'renamed',
    async (workItems, task) => {
      const line = subtaskOf(task, options.subtask);
      return { changed: await workItems.renameSubtask(task.id, line.id, options.text), id: line.id };
    },
    as,
  );
}

/** `mosaic task subtask move` (UC-33 step 1): the line moved to --to, 1 for the first; then one sync. */
export function moveSubtask(
  services: Services,
  warn: Warn,
  options: SubtaskOptions & { to: string },
  as: Addressing = AS_TASK,
): Promise<SubtaskChangedReport> {
  return changeSubtask(
    services,
    warn,
    options.task,
    'moved',
    async (workItems, task) => {
      const line = subtaskOf(task, options.subtask);
      const to = placeOf(options.to, task.subtasks.length, '--to');
      return { changed: await workItems.moveSubtask(task.id, line.id, to - 1), id: line.id };
    },
    as,
  );
}

/** `mosaic task subtask remove` (UC-33 step 1): the line removed from the checklist; then one sync. */
export function removeSubtask(
  services: Services,
  warn: Warn,
  options: SubtaskOptions,
  as: Addressing = AS_TASK,
): Promise<SubtaskChangedReport> {
  return changeSubtask(
    services,
    warn,
    options.task,
    'removed',
    async (workItems, task) => {
      const line = subtaskOf(task, options.subtask);
      const number = task.subtasks.findIndex((each) => each.id === line.id) + 1;
      return { changed: await workItems.removeSubtask(task.id, line.id), id: line.id, number };
    },
    as,
  );
}

/**
 * `mosaic task delete` (UC-33 with UC-50, FR-TR-01): the task `<task>` names, by its id or the start of it, moved to the
 * Trash on its own, after one sync, then one sync to upload it; `mosaic trash restore` brings it back. Unreachable, it
 * waits here for the next sync. An agent device deletes nothing: refused.
 */
export async function deleteTask(
  services: Services,
  warn: Warn,
  options: { task: string },
  as: Addressing = AS_TASK,
): Promise<TaskDeletedReport> {
  return overTasks(
    services,
    warn,
    async ({ opened, projects, workItems }) => {
      const found = await as.find(workItems, options.task);
      const report = await reported(projects, workItems, found);
      const { trashedAt } = await workItems.deleteTask(found.id);
      return {
        task: report,
        trashedAt: trashedAt.toISOString(),
        synced: await uploaded(opened.engine, warn, 'deleted', as.noun),
      };
    },
    (opened) => refuseAgent(opened, AGENT_CANNOT_DELETE_WORK_ITEMS),
  );
}

/** Where `task` is on `board`: its column and its place in it, 1 for the first, of how many the column holds. */
function placeOn(
  board: TaskBoard | null,
  task: Task,
): { column: { id: string; name: string }; place: number; of: number } {
  const column = board?.columns.find((each) => each.id === task.columnId);
  return {
    column: { id: task.columnId, name: column?.name ?? '' },
    place: (column?.tasks.findIndex((each) => each.id === task.id) ?? -1) + 1,
    of: column?.tasks.length ?? 0,
  };
}

/**
 * Moves the task `taskGiven` names with `move`, after one sync, then one sync to upload it, and reports where it went,
 * and, when that made a repeating task done, its next occurrence (UC-36). An agent device moves its projects' tasks:
 * nothing is refused before the task is looked for (§7).
 */
async function movingTask(
  services: Services,
  warn: Warn,
  taskGiven: string,
  action: TaskMoveAction,
  move: (workItems: WorkItems, task: Task, board: TaskBoard | null) => Promise<Task>,
): Promise<TaskMovedReport> {
  return overTasks(services, warn, async ({ opened, projects, workItems }) => {
    const before = await workItems.findTask(taskGiven);
    const board = await workItems.taskBoard(before.projectId);
    const from = placeOn(board, before);
    const task = await move(workItems, before, board);
    const now = placeOn(await workItems.taskBoard(task.projectId), task);
    const next = task.done && !before.done ? await workItems.nextOccurrenceOf(task.id) : null;
    return {
      task: await reported(projects, workItems, task),
      action,
      changed: task.columnId !== before.columnId || task.position !== before.position || task.done !== before.done,
      from: { column: from.column, place: from.place, done: before.done },
      place: now.place,
      of: now.of,
      next: next === null ? null : { task: await reported(projects, workItems, next), dueDate: next.dueDate ?? '' },
      synced: await uploaded(opened.engine, warn, 'moved', 'task'),
    };
  });
}

/**
 * `mosaic task move` (UC-34 steps 2 and 3, FR-TK-10): the task `<task>` names moved to the column --column names in its
 * board, ignoring case, its own when absent, at the place --to gives, 1 for the first, the end when absent. In the last
 * column it is done, in any other open (FR-TK-11, FR-TK-12). A usage error with neither option, for a place the column
 * does not have, and for a column its board does not have.
 */
export function moveTask(services: Services, warn: Warn, options: MoveTaskOptions): Promise<TaskMovedReport> {
  if (options.column === undefined && options.to === undefined) {
    return Promise.reject(new UsageError('Nothing to move: give --column, --to, or both.'));
  }
  return movingTask(services, warn, options.task, 'moved', (workItems, task, board) => {
    const column =
      options.column === undefined
        ? board?.columns.find((each) => each.id === task.columnId)
        : board?.columns.find((each) => sameColumnName(each.name, (options.column ?? '').trim()));
    if (column === undefined) {
      throw new ColumnNotFoundError();
    }
    const others = column.tasks.filter((each) => each.id !== task.id).length;
    const index = options.to === undefined ? undefined : placeIn(options.to, others + 1) - 1;
    return workItems.moveTask(task.id, { column: column.id, ...(index === undefined ? {} : { index }) });
  });
}

/** A place in a column given with --to: 1 to `last`, a usage error otherwise. */
function placeIn(given: string, last: number): number {
  const place = /^\s*\d+\s*$/u.test(given) ? Number(given) : Number.NaN;
  if (!(place >= 1 && place <= last)) {
    throw new UsageError(`--to is a place in the column: 1 for the first, up to ${String(last)}.`);
  }
  return place;
}

/**
 * `mosaic task done` (UC-34 AF-01, UC-36, FR-TK-11, FR-TK-15): the task ticked, to the end of its board's last column; a
 * repeating one gets its next occurrence in the first column, which the report names, one at a time (AF-01).
 */
export function completeTask(services: Services, warn: Warn, options: { task: string }): Promise<TaskMovedReport> {
  return movingTask(services, warn, options.task, 'done', (workItems, task) => workItems.completeTask(task.id));
}

/** `mosaic task reopen` (UC-34 AF-02, FR-TK-12): the task unticked, out of the last column to the end of the first. */
export function reopenTask(services: Services, warn: Warn, options: { task: string }): Promise<TaskMovedReport> {
  return movingTask(services, warn, options.task, 'reopened', (workItems, task) => workItems.reopenTask(task.id));
}

const WEEKDAY_NAMES: Readonly<Record<string, Weekday>> = {
  monday: 'mon',
  tuesday: 'tue',
  wednesday: 'wed',
  thursday: 'thu',
  friday: 'fri',
  saturday: 'sat',
  sunday: 'sun',
};

/** The days of the week --weekdays gives, separated by commas, as mon or Monday in any case; empty ones left out. */
function weekdaysOf(given: string): Weekday[] {
  const days: Weekday[] = [];
  for (const each of given.split(',')) {
    const word = each.trim().toLowerCase();
    if (word === '') {
      continue;
    }
    const day = WEEKDAYS.includes(word as Weekday) ? (word as Weekday) : WEEKDAY_NAMES[word];
    if (day === undefined) {
      throw new UsageError('Days of the week are mon, tue, wed, thu, fri, sat and sun, separated by commas.');
    }
    days.push(day);
  }
  return days;
}

/**
 * The rule `options` gives, or null for --stop: a usage error unless exactly one way is given, --unit only and always
 * with --every. Numbers that are not whole are NaN, which the rule refuses saying why (AF-01).
 */
function ruleOf(options: RepeatTaskOptions): Recurrence | null {
  const given = [
    options.weekdays !== undefined,
    options.dayOfMonth !== undefined,
    options.every !== undefined,
    options.afterCompletion !== undefined,
    options.stop === true,
  ].filter(Boolean).length;
  if (options.unit !== undefined && options.every === undefined) {
    throw new UsageError('--unit goes with --every.');
  }
  if (given === 0) {
    throw new UsageError(
      'Say how the task repeats: give --weekdays, --day-of-month, --every with --unit, --after-completion, or --stop.',
    );
  }
  if (given > 1) {
    throw new UsageError('Give one of --weekdays, --day-of-month, --every, --after-completion and --stop, not more.');
  }
  if (options.weekdays !== undefined) {
    return { kind: 'Schedule', weekdays: weekdaysOf(options.weekdays) };
  }
  if (options.dayOfMonth !== undefined) {
    return { kind: 'Schedule', dayOfMonth: wholeOf(options.dayOfMonth) };
  }
  if (options.every !== undefined) {
    if (options.unit === undefined) {
      throw new UsageError('--every needs --unit: days, weeks or months.');
    }
    const unit = options.unit.trim().toLowerCase();
    if (!INTERVAL_UNITS.includes(unit as IntervalUnit)) {
      throw new UsageError('--unit is days, weeks or months.');
    }
    return { kind: 'Schedule', interval: wholeOf(options.every), intervalUnit: unit as IntervalUnit };
  }
  if (options.afterCompletion !== undefined) {
    return { kind: 'AfterCompletion', daysAfterCompletion: wholeOf(options.afterCompletion) };
  }
  return null;
}

/** A whole number as given, or NaN, which the rule refuses saying why. */
function wholeOf(given: string): number {
  return /^\s*-?\d+\s*$/u.test(given) ? Number(given) : Number.NaN;
}

/**
 * `mosaic task repeat` (UC-35, FR-TK-13, FR-TK-14, FR-TK-16): the task `<task>` names made to repeat by the rule the
 * options give, or stopped with --stop, after one sync, then one sync to upload it. A task without a due date gets the
 * first day the rule allows from today, by this computer's calendar (step 3); one with a due date keeps it. Stopped, the
 * task and its due date stay (AF-02). A usage error unless exactly one way is given; each refusal of the rule says why
 * (AF-01). An agent device makes its projects' tasks repeat, as it edits them (§7).
 */
export async function repeatTask(
  services: Services,
  warn: Warn,
  options: RepeatTaskOptions,
): Promise<TaskRepeatedReport> {
  const rule = ruleOf(options);
  return overTasks(services, warn, async ({ opened, projects, workItems }) => {
    const before = await workItems.findTask(options.task);
    const task = await workItems.setRecurrence(before.id, rule);
    const changed = JSON.stringify(task.recurrence) !== JSON.stringify(before.recurrence);
    return {
      task: await reported(projects, workItems, task),
      action: rule === null ? 'stopped' : 'repeating',
      changed,
      dueDateSet: before.dueDate === null && task.dueDate !== null ? task.dueDate : null,
      synced: await uploaded(opened.engine, warn, 'saved', 'task'),
    };
  });
}

/**
 * `mosaic task reschedule` (UC-42, FR-CA-07, FR-CL-02): the task `<task>` names moved to the day `<date>`, as a drag on
 * the calendar moves it, after one sync, then one sync to upload it: its due date that day, its due time kept, its start
 * date moved by as many days. A repeating task's occurrence moves alone, its rule unchanged, and its next occurrence
 * keeps to the schedule (AF-02); `mosaic task edit --due` moves the whole series instead. A day that is not one, and a
 * task without a due date, are usage errors. An agent device moves its projects' tasks, as it edits them (§7).
 */
export async function rescheduleTask(
  services: Services,
  warn: Warn,
  options: { task: string; date: string },
): Promise<TaskRescheduledReport> {
  return overTasks(services, warn, async ({ opened, projects, workItems }) => {
    const before = await workItems.findTask(options.task);
    const task = await workItems.rescheduleTask(before.id, options.date.trim());
    return {
      task: await reported(projects, workItems, task),
      from: before.dueDate ?? '',
      changed: task.dueDate !== before.dueDate,
      synced: await uploaded(opened.engine, warn, 'moved', 'task'),
    };
  });
}

/** The estimate as given: a whole number, or NaN, which the task refuses saying why (AF-03). */
export function estimateOf(given: string): number {
  return /^\s*-?\d+\s*$/u.test(given) ? Number(given) : Number.NaN;
}

/** `task` as `--json` reports it, with its project and column. */
export async function reported(projects: Projects, workItems: WorkItems, task: Task): Promise<TaskReport> {
  const project = await projectOrNone(projects, task.projectId);
  return taskReportOf(task, project, await workItems.taskBoard(project.id));
}

/**
 * `mosaic task list` (UC-32): the tasks of the project --project names, or of every project, column by column, after one
 * sync; unreachable, as this device last synced them, a warning saying so. An agent device lists its projects' tasks.
 */
export async function listTasks(services: Services, warn: Warn, options: ListTasksOptions): Promise<TasksReport> {
  const opened = await openSync(services, warn, 'sync tasks');
  try {
    await requireKeys(opened);
    await pulled(opened.engine, warn);
    const { projects, workItems } = vaultProjectsOver(opened);
    await settled(opened, projects);
    const listed =
      options.project === undefined ? await projects.list() : [await projectOrNone(projects, options.project)];
    const tasks: TaskReport[] = [];
    for (const project of listed) {
      const board = await workItems.taskBoard(project.id);
      for (const column of board?.columns ?? []) {
        tasks.push(...column.tasks.map((task) => taskReportOf(task, project, board)));
      }
    }
    return { tasks };
  } finally {
    opened.close();
  }
}

async function projectOrNone(projects: Projects, key: string): Promise<Project> {
  const project = await projects.get(key);
  if (project === null) {
    throw new ProjectNotFoundError();
  }
  return project;
}

export function formatTaskCreated(report: TaskCreatedReport): string {
  const { project, column } = report.task;
  const done = `Created the task in ${project.name} (key ${project.key}), column ${column.name}`;
  return report.synced ? `${done}, and uploaded it.` : `${done}.`;
}

export function formatTaskFromLine(report: TaskFromLineReport): string {
  const { project, column, kind, reference } = report.task;
  const made =
    kind === 'Issue' ? (reference === null ? `the issue (${DRAFT_ISSUE})` : `issue ${reference}`) : 'the task';
  const done = `Created ${made} in ${project.name} (key ${project.key}), column ${column.name}`;
  const line = `Line ${String(report.note.line)} of ${report.note.path}`;
  return [
    report.synced ? `${done}, and uploaded it.` : `${done}.`,
    ...(report.split
      ? ['The line is longer than 200 characters: its first 200 are the title, and the rest the description.']
      : []),
    report.rewritten
      ? `${line} now links to it.`
      : `${line} changed meanwhile, so it was not rewritten: the note is as it was.`,
  ].join('\n');
}

export function formatTasks(report: TasksReport): string {
  if (report.tasks.length === 0) {
    return 'No tasks: create one with `mosaic task create <title>`.';
  }
  const rows = report.tasks.map((task) => [
    task.id.slice(0, SHORT_ID),
    task.project.key,
    task.column.name,
    dueOf(task) ?? '-',
  ]);
  const widths = [0, 1, 2, 3].map((column) => Math.max(...rows.map((row) => (row[column] ?? '').length)));
  return report.tasks
    .map((task, index) => {
      const cells = (rows[index] ?? []).map((cell, column) => cell.padEnd(widths[column] ?? 0));
      return `${cells.join('  ')}  ${titleOf(task)}${stateOf(task)}`;
    })
    .join('\n');
}

/** What a draft issue says in place of its number (UC-61 step 4, FR-IS-03). */
export const DRAFT_ISSUE = 'Draft — no number yet';

/** An issue as the CLI names it in what it says: `issue app#12`, or the draft, which has no number yet. */
export function issueName(issue: Pick<TaskReport, 'reference'>): string {
  return issue.reference === null ? `the issue (${DRAFT_ISSUE})` : `issue ${issue.reference}`;
}

/** `issueName` at the start of a sentence. */
function issueNameFirst(issue: Pick<TaskReport, 'reference'>): string {
  const name = issueName(issue);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

/** A close reason in words (UC-63): "completed", "not planned". */
export function reasonText(reason: CloseReason | null): string {
  return reason === 'NotPlanned' ? 'not planned' : 'completed';
}

/** An issue's state in words (UC-63): "Open", "Closed — completed", "Closed — not planned". */
export function issueStateText(issue: Pick<TaskReport, 'done' | 'closeReason'>): string {
  return issue.done ? `Closed — ${reasonText(issue.closeReason)}` : 'Open';
}

/** What a list says after a work item's title: a task done, an issue closed and why; nothing while open. */
export function stateOf(task: TaskReport): string {
  if (!task.done) {
    return '';
  }
  return task.kind === 'Issue' ? ` (${issueStateText(task).toLowerCase()})` : ' (done)';
}

/** A work item's title as the lists show it: an issue's after its reference, `app#12`, or saying it is a draft. */
export function titleOf(task: TaskReport): string {
  if (task.kind !== 'Issue') {
    return task.title;
  }
  return task.reference === null ? `${task.title} (${DRAFT_ISSUE})` : `${task.reference} ${task.title}`;
}

/** How much of a task's id `mosaic task list` shows: what `<task>` takes, as long as no other task's starts the same. */
const SHORT_ID = 8;

/** A task's due date and time, as the lists show them; null without one. */
export function dueOf(task: TaskReport): string | null {
  return task.dueDate === null ? null : [task.dueDate, task.dueTime].filter((part) => part !== null).join(' ');
}

function sessions(count: number): string {
  return `${String(count)} session${count === 1 ? '' : 's'}`;
}

export function formatTaskShown({ task, focusSessions }: TaskShownReport): string {
  const due = dueOf(task);
  const lines = [
    `${task.title}${task.done && task.kind !== 'Issue' ? ' (done)' : ''}`,
    ...(task.kind === 'Issue' ? [`Issue ${task.reference ?? DRAFT_ISSUE}`, issueStateText(task)] : []),
    `Id ${task.id}`,
    `Project ${task.project.name} (key ${task.project.key}), column ${task.column.name}`,
    ...(task.startDate === null ? [] : [`Starts ${task.startDate}`]),
    ...(due === null ? [] : [`Due ${due}`]),
    ...(task.recurrence === null ? [] : [`Repeats ${ruleText(task.recurrence)}`]),
    ...(task.plannedFor === null ? [] : [`Planned for ${task.plannedFor}`]),
    ...(task.tags.length === 0 ? [] : [`${task.kind === 'Issue' ? 'Labels' : 'Tags'} ${task.tags.join(', ')}`]),
    ...(task.milestone === null
      ? []
      : [`Milestone ${task.milestone.title}${task.milestone.closed ? ' (closed)' : ''}`]),
    ...(task.estimate === null
      ? []
      : [
          focusSessions === null
            ? `Estimate ${sessions(task.estimate)}`
            : `Estimate ${String(focusSessions)} of ${sessions(task.estimate)}`,
        ]),
    ...(task.links.length === 0
      ? []
      : [
          `Linked notes ${task.links
            .map((link) =>
              link.path === null ? `a note not in the vault (${link.noteId})` : link.path.replace(/\.md$/u, ''),
            )
            .join(', ')}`,
        ]),
    ...(task.subtasks.length === 0
      ? []
      : [
          'Subtasks',
          ...task.subtasks.map((line, index) => `  ${String(index + 1)}. [${line.done ? 'x' : ' '}] ${line.text}`),
        ]),
  ];
  return task.description === null ? lines.join('\n') : [...lines, '', task.description].join('\n');
}

export function formatTaskChanged(report: TaskChangedReport): string {
  const { project, column } = report.task;
  const upload = report.synced ? ', and uploaded it.' : '.';
  if (report.movedFrom !== null) {
    const from = report.movedFrom;
    return `Moved the task from ${from.name} (key ${from.key}) to ${project.name} (key ${project.key}), column ${column.name}${upload}`;
  }
  return `Changed the task in ${project.name} (key ${project.key}), column ${column.name}${upload}`;
}

const SUBTASK_DONE: Readonly<Record<SubtaskAction, string>> = {
  added: 'Added subtask {n} to the task',
  checked: 'Ticked subtask {n} of the task',
  unchecked: 'Unticked subtask {n} of the task',
  renamed: 'Renamed subtask {n} of the task',
  moved: 'Moved subtask {from} of the task to {n}',
  removed: 'Removed subtask {n} from the task',
};

export function formatSubtaskChanged(report: SubtaskChangedReport): string {
  const done = SUBTASK_DONE[report.action]
    .replace('{n}', String(report.subtask.number))
    .replace('{from}', String(report.subtask.from ?? report.subtask.number));
  return `${done}${report.synced ? ', and uploaded it.' : '.'}`;
}

export function formatTaskMoved(report: TaskMovedReport): string {
  const said = movedText(report);
  return report.next === null ? said : `${said} Next on ${report.next.dueDate}.`;
}

function movedText(report: TaskMovedReport): string {
  if (report.task.kind === 'Issue') {
    return issueMovedText(report);
  }
  const column = report.task.column.name;
  const upload = report.synced ? ', and uploaded it.' : '.';
  if (report.action === 'done') {
    return report.changed ? `Marked the task done, in ${column}${upload}` : `The task is done already, in ${column}.`;
  }
  if (report.action === 'reopened') {
    return report.changed ? `Reopened the task, in ${column}${upload}` : `The task is open already, in ${column}.`;
  }
  const place = `${column}, place ${String(report.place)} of ${String(report.of)}`;
  if (!report.changed) {
    return `The task is in ${place}, already.`;
  }
  const state = report.task.done === report.from.done ? '' : report.task.done ? ': it is done' : ': it is open again';
  return `Moved the task to ${place}${state}${upload}`;
}

/**
 * What `mosaic task done`, `reopen` and `move` say of an issue (UC-63 AF-01, AF-02): done is closing it, as completed
 * unless closed already, and a move into the last column closes it, out of it reopens it.
 */
function issueMovedText(report: TaskMovedReport): string {
  const { task } = report;
  const column = task.column.name;
  const upload = report.synced ? ', and uploaded it.' : '.';
  const reason = reasonText(task.closeReason);
  if (report.action === 'done') {
    return report.changed
      ? `Closed ${issueName(task)} as ${reason}, in ${column}${upload}`
      : `${issueNameFirst(task)} is closed already, as ${reason}, in ${column}.`;
  }
  if (report.action === 'reopened') {
    return report.changed
      ? `Reopened ${issueName(task)}, in ${column}${upload}`
      : `${issueNameFirst(task)} is open already, in ${column}.`;
  }
  const place = `${column}, place ${String(report.place)} of ${String(report.of)}`;
  if (!report.changed) {
    return `${issueNameFirst(task)} is in ${place}, already.`;
  }
  const state = task.done === report.from.done ? '' : task.done ? `: it is closed as ${reason}` : ': it is open again';
  return `Moved ${issueName(task)} to ${place}${state}${upload}`;
}

/** A rule in words within a sentence: "every week on Monday", "3 days after completion". */
function ruleText(rule: Recurrence): string {
  const said = describeRecurrence(rule);
  return `${said.charAt(0).toLowerCase()}${said.slice(1)}`;
}

export function formatTaskRepeated(report: TaskRepeatedReport): string {
  const upload = report.synced ? ', and uploaded it.' : '.';
  const rule = report.task.recurrence;
  if (report.action === 'stopped' || rule === null) {
    return report.changed ? `Stopped the task repeating${upload} The task itself stays.` : 'The task does not repeat.';
  }
  if (!report.changed) {
    return `The task repeats ${ruleText(rule)} already.`;
  }
  const due = report.dueDateSet === null ? '' : ` It is due ${report.dueDateSet}.`;
  return `Made the task repeat ${ruleText(rule)}${upload}${due}`;
}

export function formatTaskRescheduled(report: TaskRescheduledReport): string {
  const { task } = report;
  const day = `${task.dueDate ?? ''}${task.dueTime === null ? '' : ` at ${task.dueTime}`}`;
  if (!report.changed) {
    return `The task is due ${task.dueDate ?? ''} already.`;
  }
  const start = task.startDate === null ? '' : ` Its start date moved with it, to ${task.startDate}.`;
  const rule =
    task.recurrence === null ? '' : ` Only this occurrence moved: the task still repeats ${ruleText(task.recurrence)}.`;
  return `Moved the task to ${day}${report.synced ? ', and uploaded it.' : '.'}${start}${rule}`;
}

export function formatTaskDeleted(report: TaskDeletedReport): string {
  const done = `Deleted the task to the Trash${report.synced ? ', and uploaded it' : ''}.`;
  return `${done} Restore it with \`mosaic trash restore ${report.task.id}\`.`;
}
