import {
  AgentKeyStore,
  LinkedNoteNotFoundError,
  linkedNotePath,
  MosaicError,
  ProjectNotFoundError,
  VaultKeyStore,
  VaultLockedError,
  WorkItems,
  type Project,
  type Projects,
  type Task,
  type TaskBoard,
} from '@mosaic/core';

import { UsageError } from '../output';
import type { Services } from '../services';
import { notesOver, uploaded } from './note';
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
  /** Whether it is done: in its board's last column. */
  done: boolean;
  /** The notes it links to, by item, and where each is in the vault now: null while it is not there. */
  links: { noteId: string; path: string | null }[];
  /** Its checklist, in order. */
  subtasks: { text: string; done: boolean }[];
}

/** `mosaic task create --json`'s shape: kept within a major version (NFR-24). */
export interface TaskCreatedReport {
  task: TaskReport;
  /** Whether it was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

/** `mosaic task list --json`'s shape: kept within a major version (NFR-24). */
export interface TasksReport {
  /** The tasks project by project (the Inbox first), column by column, each in its place. */
  tasks: TaskReport[];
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

export interface ListTasksOptions {
  /** --project: the project's key; every project's tasks when absent. */
  project?: string;
}

/** The person asked to create a missing note answered no (AF-04): nothing was created. */
export class TaskCreationCancelledError extends MosaicError {
  constructor() {
    super('task-creation-cancelled', 'Nothing was created.');
  }
}

/** Refuses a CLI holding no keys of the vault: neither the vault's nor an agent device's. */
async function requireKeys(opened: OpenedSync): Promise<void> {
  const { storage } = opened;
  if ((await new VaultKeyStore(storage).load()) === null && (await new AgentKeyStore(storage).load()) === null) {
    throw new VaultLockedError();
  }
}

function reportOf(task: Task, project: Project, board: TaskBoard | null): TaskReport {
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
    subtasks: task.subtasks.map(({ text, done }) => ({ text, done })),
  };
}

/** The description given with --description or read from --description-file (a usage error with both). */
async function descriptionOf(services: Services, options: CreateTaskOptions): Promise<string | undefined> {
  if (options.description !== undefined && options.descriptionFile !== undefined) {
    throw new UsageError('Give the description with either --description or --description-file, not both.');
  }
  if (options.descriptionFile === undefined) {
    return options.description;
  }
  return new TextDecoder().decode(await services.noteInput.readFile(options.descriptionFile));
}

/** The note `given` names, made at its path (UC-18) once the person at the terminal agreed (AF-04). */
async function offerNote(
  services: Services,
  opened: OpenedSync,
  options: CreateTaskOptions,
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

/** The estimate as given: a whole number, or NaN, which the task refuses saying why (AF-03). */
function estimateOf(given: string): number {
  return /^\s*-?\d+\s*$/u.test(given) ? Number(given) : Number.NaN;
}

async function reported(projects: Projects, workItems: WorkItems, task: Task): Promise<TaskReport> {
  const project = await projectOrNone(projects, task.projectId);
  return reportOf(task, project, await workItems.taskBoard(project.id));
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
        tasks.push(...column.tasks.map((task) => reportOf(task, project, board)));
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

export function formatTasks(report: TasksReport): string {
  if (report.tasks.length === 0) {
    return 'No tasks: create one with `mosaic task create <title>`.';
  }
  const rows = report.tasks.map((task) => [
    task.project.key,
    task.column.name,
    task.dueDate === null ? '-' : [task.dueDate, task.dueTime].filter((part) => part !== null).join(' '),
  ]);
  const widths = [0, 1, 2].map((column) => Math.max(...rows.map((row) => (row[column] ?? '').length)));
  return report.tasks
    .map((task, index) => {
      const cells = (rows[index] ?? []).map((cell, column) => cell.padEnd(widths[column] ?? 0));
      return `${cells.join('  ')}  ${task.title}${task.done ? ' (done)' : ''}`;
    })
    .join('\n');
}
