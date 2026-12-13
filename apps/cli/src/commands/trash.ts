import {
  EVENT_KIND,
  findTrashEntry,
  IssueProjectNeededError,
  MILESTONE_KIND,
  MosaicError,
  PROJECT_KIND,
  TRASH_LISTED_KINDS,
  trashTimeLeft,
  VaultTrash,
  WORK_ITEM_KIND,
  type SyncEngine,
  type TrashedEvent,
  type TrashedMilestone,
  type TrashEntry,
} from '@mosaic/core';

import { UsageError } from '../output';
import type { Services } from '../services';
import { eventsOver } from './event';
import { notesOver, requireVault, uploaded } from './note';
import { settled, vaultProjectsOver, type ProjectKindOption } from './project';
import { openSync, type OpenedSync } from './sync';

type Warn = (code: string, message: string) => void;

/** What the Trash is to an agent device: none of its business (the System Requirements Document's §7). */
const ACTION = 'use the Trash';

/**
 * `mosaic trash list --json`'s shape (UC-51 step 1, FR-TR-02): kept within a major version (NFR-24). Paths only, never a
 * file's content.
 */
export interface TrashReport {
  /** The latest deleted first, then by path. */
  entries: TrashReportEntry[];
}

/** What an entry of a project deleted (UC-31) says of it: its kind, key, and the work items deleted with it. */
export interface TrashReportProject {
  kind: ProjectKindOption;
  key: string;
  workItems: number;
}

/**
 * What an entry of a task or an issue deleted on its own (UC-33, UC-62) says of it: the project it was in, while this
 * device holds it; whether restoring a task puts it in the Inbox, its project being gone (UC-51 AF-02); and for an
 * issue, whether its issue project is in the Trash, restored with it (AF-04), or gone for good, so `mosaic trash
 * restore` needs `--project` (AF-05).
 */
export interface TrashReportTask {
  project: { id: string; key: string; name: string } | null;
  inbox: boolean;
  issue: boolean;
  withProject: boolean;
  needsProject: boolean;
}

export interface TrashReportEntry {
  /** What `mosaic trash restore` takes: the item's, a folder's for a folder deleted with its contents, a project's. */
  id: string;
  /** `note`, `drawing`, `attachment`, `folder`, `project` or `work-item`. */
  kind: string;
  /** Where it was in the vault folder, `/`-separated; a project's name; a task's title. */
  path: string;
  /** When it was deleted, ISO 8601. */
  trashedAt: string;
  /** When it is due to be purged, 30 days later (FR-TR-06), ISO 8601. */
  purgeAt: string;
  /** The days left until the purge day by this computer's calendar: 0 on that day, and once it is due. */
  daysLeft: number;
  /** Whether its 30 days have passed: the next purge removes it. */
  expired: boolean;
  /** The files restored with it, itself included for a file, by their paths when deleted, sorted. */
  files: string[];
  /** The folders restored with it, a folder's own among them, sorted. */
  folders: string[];
  /** Set for a project deleted with its board (kind `project`). */
  project?: TrashReportProject;
  /** Set for a task deleted on its own (kind `work-item`). */
  task?: TrashReportTask;
  /** Set for an event (kind `event`, UC-41): its first day and time on this computer's clock, and whether it repeats. */
  event?: TrashedEvent;
  /**
   * Set for a milestone deleted on its own (kind `milestone`, UC-65 AF-02): the issue project it was in, while this device
   * holds it; whether that project is in the Trash, restored with it (UC-51 AF-04), or gone for good, so `mosaic trash
   * restore` needs `--project` (AF-05). `path` is its title.
   */
  milestone?: TrashedMilestone;
}

/** `mosaic trash restore --json`'s shape (UC-51 steps 2 and 3): kept within a major version (NFR-24). */
export interface TrashRestoredReport {
  id: string;
  kind: string;
  /** Where it was deleted from, and where it is now: a numbered name when its own was taken since (AF-01). */
  from: string;
  path: string;
  /** Every file and folder that came back with it, by its path now, sorted. */
  files: string[];
  folders: string[];
  /** The files that came back with a numbered name because theirs was taken (AF-01). */
  renamed: { from: string; to: string }[];
  /**
   * Set for a project (UC-31): its kind, its key now and its key when deleted; `from` and `path` are its names, numbered
   * when another project took them since.
   */
  project?: { kind: ProjectKindOption; key: string; fromKey: string };
  /**
   * Set for a task or an issue (UC-33, UC-62): the project and column it is in now, and whether that is the Inbox
   * because a task's own project is gone (AF-02); for an issue, whether its issue project came back with it (AF-04) or
   * it went into the one `--project` named (AF-05), and its reference now, `app#12`, null while it is a draft, and for a
   * task. `from` and `path` are its title.
   */
  task?: {
    project: { id: string; key: string; name: string };
    column: string;
    inbox: boolean;
    issue: boolean;
    projectRestored: boolean;
    moved: boolean;
    reference: string | null;
  };
  /** Set for an event (UC-41): its first day and time, and whether it repeats; `from` and `path` are its title. */
  event?: TrashedEvent;
  /**
   * Set for a milestone (UC-65): the issue project it is in now, whether that came back with it from the Trash (AF-04),
   * and whether it went into the one `--project` named, its own gone for good (AF-05). `from` is its title when deleted,
   * `path` its title now, numbered when another milestone of the project took it since. It is on none of its issues.
   */
  milestone?: { project: { id: string; key: string; name: string }; projectRestored: boolean; moved: boolean };
  /** Whether the sync after it uploaded the restoring; else it waits on this device for the next one. */
  synced: boolean;
}

/** `mosaic trash delete --json`'s shape (UC-52, FR-TR-04): kept within a major version (NFR-24). */
export interface TrashDeletedReport {
  id: string;
  kind: string;
  /** Where it was deleted from. */
  path: string;
  /** Every file and folder deleted permanently with it, by its path, sorted. */
  files: string[];
  folders: string[];
  /**
   * Whether the sync after it sent the deletion, so every device deletes it at its next sync; else it waits on this
   * device for the next one (AF-01), out of the Trash here meanwhile.
   */
  synced: boolean;
  /** The paths of the items another device restored before the deletion reached the server: back, not deleted. */
  restoredElsewhere: string[];
}

/** `mosaic trash empty --json`'s shape (UC-52): kept within a major version (NFR-24). */
export interface TrashEmptiedReport {
  /** The entries deleted permanently, as `mosaic trash list` listed them. */
  entries: { id: string; kind: string; path: string }[];
  synced: boolean;
  restoredElsewhere: string[];
}

export interface DeleteFromTrashOptions {
  entry: string;
  /** Delete without asking (FR-CL-10). */
  yes?: boolean;
  /** False with --no-input: nobody is asked, so --yes is needed. */
  input: boolean;
}

/**
 * An issue whose issue project is gone for good is restored into another (UC-51 AF-05): the CLI never asks for it, so
 * it fails naming the option (FR-CL-10).
 */
export class IssueProjectOptionNeededError extends MosaicError {
  constructor() {
    super(
      'issue-project-needed',
      'Its issue project is gone for good: pass --project <issue-project-key> to restore it into another issue project.',
    );
  }
}

/** The person asked answered no: nothing was deleted. */
export class TrashDeletionCancelledError extends MosaicError {
  constructor() {
    super('trash-deletion-cancelled', 'Nothing was deleted.');
  }
}

/**
 * Asks `question` at a terminal (FR-CL-10): deleting permanently cannot be undone on any device. Without a terminal, or
 * with --no-input, fails naming --yes; an answer other than yes cancels.
 */
async function confirm(services: Services, input: boolean, question: string, what: string): Promise<void> {
  if (!input || !services.terminal.interactive) {
    throw new UsageError(`${what} asks you to confirm. Pass --yes to delete without asking.`);
  }
  const answer = await services.terminal.ask(`${question} [y/N] `);
  if (!/^y(es)?$/iu.test(answer.trim())) {
    throw new TrashDeletionCancelledError();
  }
}

/**
 * Syncs once to send the deletions, collecting the items another device's restoring won over (UC-52): by their paths, a
 * project by its name, among `entries`, those deleted.
 */
async function sentDeletions(
  engine: SyncEngine,
  warn: Warn,
  entries: readonly TrashEntry[],
): Promise<{ synced: boolean; restoredElsewhere: string[] }> {
  const restoredElsewhere: string[] = [];
  const stop = engine.onDeletionRefused((refusal) => {
    const name =
      refusal.kind === PROJECT_KIND
        ? entries.find((entry) => entry.project !== undefined && entry.id === refusal.itemId)?.path
        : refusal.kind === WORK_ITEM_KIND || refusal.kind === EVENT_KIND || refusal.kind === MILESTONE_KIND
          ? entries.find((entry) => entry.id === refusal.itemId)?.path
          : TRASH_LISTED_KINDS.has(refusal.kind)
            ? refusal.name
            : undefined;
    if (name !== undefined && !restoredElsewhere.includes(name)) {
      restoredElsewhere.push(name);
    }
  });
  try {
    return { synced: await uploaded(engine, warn, 'deleted', 'file'), restoredElsewhere };
  } finally {
    stop();
  }
}

export interface ListTrashOptions {
  /** Now, for the days left; the computer's clock by default. */
  now?: () => Date;
  /** The time zone the days are counted in; this computer's by default. */
  timeZone?: string;
}

/**
 * The vault's Trash on this CLI: the notes' entries, the projects', the tasks', the events' and the milestones'
 * (VaultTrash).
 */
export function trashOver(
  opened: OpenedSync,
  {
    projects,
    workItems,
    milestones,
  }: Pick<ReturnType<typeof vaultProjectsOver>, 'projects' | 'workItems' | 'milestones'> = vaultProjectsOver(opened),
): VaultTrash {
  return new VaultTrash({
    notes: notesOver(opened.folder, opened.engine, opened.items),
    projects,
    workItems,
    events: eventsOver(opened),
    milestones,
  });
}

function projectKindOf(kind: 'Normal' | 'Issue'): ProjectKindOption {
  return kind === 'Issue' ? 'issue' : 'normal';
}

/** Syncs once before the Trash is read, so it holds what other devices deleted and restored; warns when it could not. */
async function pulled(engine: SyncEngine, warn: Warn): Promise<void> {
  const stale = 'the Trash is as this device last synced it.';
  const done = await engine.sync();
  if (done.state.status === 'offline') {
    warn('trash-out-of-date', `The server cannot be reached: ${stale}`);
  } else if (done.state.status !== 'synced') {
    warn('trash-out-of-date', `The sync did not finish: ${stale}`);
  }
}

/**
 * `mosaic trash list` (UC-51 step 1, FR-TR-02, FR-CL-02): after one sync, every note, drawing, attachment, folder and
 * project in the Trash, a folder with what was deleted with it as one entry, a project with its board, with when it was
 * deleted and the days left before the purge. An agent device is refused.
 */
export async function listTrash(services: Services, warn: Warn, options: ListTrashOptions = {}): Promise<TrashReport> {
  const opened = await openSync(services, warn, 'sync the Trash', { scan: true });
  try {
    await requireVault(opened.storage, ACTION);
    await pulled(opened.engine, warn);
    // A project another device changed before its deletion reached it comes back whole first (UC-31, FR-SY-27).
    await settled(opened, vaultProjectsOver(opened).projects);
    const now = (options.now ?? (() => new Date()))();
    const entries = await trashOver(opened).trashEntries();
    return {
      entries: entries.map((entry) => {
        const left = trashTimeLeft(entry.trashedAt, now, options.timeZone);
        return {
          id: entry.id,
          kind: entry.kind,
          path: entry.path,
          trashedAt: entry.trashedAt.toISOString(),
          purgeAt: left.purgeAt.toISOString(),
          daysLeft: left.daysLeft,
          expired: left.expired,
          files: entry.files,
          folders: entry.folders,
          ...(entry.project === undefined
            ? {}
            : {
                project: {
                  kind: projectKindOf(entry.project.kind),
                  key: entry.project.key,
                  workItems: entry.project.workItems,
                },
              }),
          ...(entry.task === undefined ? {} : { task: entry.task }),
          ...(entry.event === undefined ? {} : { event: entry.event }),
          ...(entry.milestone === undefined ? {} : { milestone: entry.milestone }),
        };
      }),
    };
  } finally {
    opened.close();
  }
}

/**
 * `mosaic trash restore` (UC-51 steps 2 and 3, FR-TR-03, FR-CL-02): the entry `entry` names, by its identifier or where
 * it was, back in the vault folder, its folders made again, a folder with everything deleted with it, a file whose name
 * is taken with a numbered one (AF-01), a project with its board, under a numbered name or key when another project took
 * them since (UC-31), a task or an issue to its place; an issue whose issue project is in the Trash with that project
 * (AF-04), one whose project is gone for good into the issue project `project` names (AF-05), which it fails without,
 * naming --project (FR-CL-10). Then one sync uploads it, numbering such an issue there, and every device moves it back.
 * An agent device is refused.
 */
export async function restoreFromTrash(
  services: Services,
  warn: Warn,
  options: { entry: string; project?: string },
): Promise<TrashRestoredReport> {
  const opened = await openSync(services, warn, 'sync the Trash', { scan: true });
  try {
    await requireVault(opened.storage, ACTION);
    const restored = await trashOver(opened)
      .restore(options.entry, options.project === undefined ? {} : { project: options.project })
      .catch((error: unknown) => {
        throw error instanceof IssueProjectNeededError ? new IssueProjectOptionNeededError() : error;
      });
    const subject =
      restored.project !== undefined
        ? 'project'
        : restored.task !== undefined
          ? 'task'
          : restored.event !== undefined
            ? 'event'
            : restored.milestone !== undefined
              ? 'milestone'
              : restored.kind === 'folder'
                ? 'folder'
                : 'note';
    const synced = await uploaded(opened.engine, warn, 'restored', subject);
    let task: TrashRestoredReport['task'];
    if (restored.task !== undefined) {
      // The sync just now numbered an issue restored into another issue project (AF-05): its reference says so.
      const now = restored.task.issue ? await vaultProjectsOver(opened).workItems.task(restored.id) : null;
      const number = now?.number ?? null;
      task = { ...restored.task, reference: number === null ? null : `${restored.task.project.key}#${String(number)}` };
    }
    return {
      id: restored.id,
      kind: restored.kind,
      from: restored.from,
      path: restored.path,
      files: restored.files,
      folders: restored.folders,
      renamed: restored.renamed,
      ...(task === undefined ? {} : { task }),
      ...(restored.project === undefined
        ? {}
        : {
            project: {
              kind: projectKindOf(restored.project.kind),
              key: restored.project.key,
              fromKey: restored.project.fromKey,
            },
          }),
      ...(restored.event === undefined ? {} : { event: restored.event }),
      ...(restored.milestone === undefined
        ? {}
        : {
            milestone: {
              project: {
                id: restored.milestone.project.id,
                key: restored.milestone.project.key,
                name: restored.milestone.project.name,
              },
              projectRestored: restored.milestone.projectRestored,
              moved: restored.milestone.moved,
            },
          }),
      synced,
    };
  } finally {
    opened.close();
  }
}

/**
 * `mosaic trash delete` (UC-52, FR-TR-04, FR-CL-02): the entry `entry` names, by its identifier or where it was, deleted
 * permanently once a person at a terminal confirmed it, or with --yes: a folder with everything deleted with it, a project
 * with its board. It
 * leaves the Trash here at once; one sync sends the deletion, and every device deletes it at its next sync. Offline it
 * waits on this device (AF-01). An item another device restored first comes back instead, and the report says so. An
 * agent device is refused (AF-03).
 */
export async function deleteFromTrash(
  services: Services,
  warn: Warn,
  options: DeleteFromTrashOptions,
): Promise<TrashDeletedReport> {
  const opened = await openSync(services, warn, 'sync the Trash', { scan: true });
  try {
    await requireVault(opened.storage, ACTION);
    const trash = trashOver(opened);
    const entry = findTrashEntry(await trash.trashEntries(), options.entry, 'delete');
    if (options.yes !== true) {
      const what =
        entry.project !== undefined
          ? `the project ${entry.path}`
          : entry.task !== undefined
            ? `the task ${entry.path}`
            : entry.event !== undefined
              ? `the event ${entry.path}`
              : entry.milestone !== undefined
                ? `the milestone ${entry.path}`
                : entry.kind === 'folder'
                  ? `the folder ${entry.path}`
                  : entry.path;
      const goes =
        entry.project !== undefined
          ? 'Its board goes with it. '
          : entry.kind === 'folder'
            ? 'Everything deleted with it goes too. '
            : '';
      await confirm(
        services,
        options.input,
        `Delete ${what} permanently? ${goes}It is deleted from every device, and cannot be restored.`,
        `Deleting ${what} permanently`,
      );
    }
    await trash.deletePermanently(entry.id);
    return {
      id: entry.id,
      kind: entry.kind,
      path: entry.path,
      files: entry.files,
      folders: entry.folders,
      ...(await sentDeletions(opened.engine, warn, [entry])),
    };
  } finally {
    opened.close();
  }
}

/**
 * `mosaic trash empty` (UC-52, FR-CL-02): every entry of the Trash deleted permanently, once a person at a terminal
 * confirmed it, or with --yes; then one sync sends the deletions. An empty Trash asks nothing. An agent device is
 * refused (AF-03).
 */
export async function emptyTrash(
  services: Services,
  warn: Warn,
  options: Omit<DeleteFromTrashOptions, 'entry'>,
): Promise<TrashEmptiedReport> {
  const opened = await openSync(services, warn, 'sync the Trash', { scan: true });
  try {
    await requireVault(opened.storage, ACTION);
    const trash = trashOver(opened);
    const entries: TrashEntry[] = await trash.trashEntries();
    if (entries.length === 0) {
      return { entries: [], synced: true, restoredElsewhere: [] };
    }
    if (options.yes !== true) {
      await confirm(
        services,
        options.input,
        `Empty the Trash? The ${plural(entries.length, 'item')} in it ${entries.length === 1 ? 'is' : 'are'} deleted from every device, and cannot be restored.`,
        'Emptying the Trash',
      );
    }
    const emptied = await trash.emptyTrash();
    return {
      entries: emptied.map(({ entry }) => ({ id: entry.id, kind: entry.kind, path: entry.path })),
      ...(await sentDeletions(opened.engine, warn, entries)),
    };
  } finally {
    opened.close();
  }
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

/** What a folder entry holds besides itself: its files and the folders in it, as words; empty when nothing. */
function inside(files: readonly string[], folders: readonly string[]): string {
  return [
    ...(files.length > 0 ? [plural(files.length, 'file')] : []),
    ...(folders.length > 1 ? [plural(folders.length - 1, 'folder')] : []),
  ].join(' and ');
}

/** The day `at` falls on in `timeZone`, `YYYY-MM-DD`. */
function dayOf(at: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

function timeLeft(entry: TrashReportEntry): string {
  if (entry.expired) {
    return 'purged soon';
  }
  // The purge runs once a day (UC-53), so an entry whose 30 days end today may go only tomorrow: its last day.
  return entry.daysLeft === 0 ? 'last day' : `${plural(entry.daysLeft, 'day')} left`;
}

export function formatTrash(report: TrashReport, timeZone?: string): string {
  if (report.entries.length === 0) {
    return 'The Trash is empty.';
  }
  const lines = report.entries.map((entry) => {
    const holds =
      entry.project !== undefined
        ? entry.project.workItems > 0
          ? plural(entry.project.workItems, 'work item')
          : ''
        : entry.kind === 'folder'
          ? inside(entry.files, entry.folders)
          : '';
    const kind =
      entry.project !== undefined
        ? `${entry.project.kind} project ${entry.project.key}`
        : entry.task !== undefined
          ? taskKindOf(entry.task)
          : entry.event !== undefined
            ? eventKindOf(entry.event)
            : entry.milestone !== undefined
              ? milestoneKindOf(entry.milestone)
              : entry.kind;
    const what = holds === '' ? kind : `${kind}, with ${holds}`;
    return `${entry.path} (${what}), deleted ${dayOf(new Date(entry.trashedAt), timeZone)}, ${timeLeft(entry)}. Id ${entry.id}`;
  });
  return [...lines, '', 'Restore one with `mosaic trash restore <path or id>`.'].join('\n');
}

/** An event's entry in words: its first day, its time, and whether it repeats (UC-41). */
function eventKindOf(event: TrashedEvent): string {
  const when = event.time === null ? `event on ${event.date}, all day` : `event on ${event.date} at ${event.time}`;
  return event.repeats ? `${when}, repeating` : when;
}

/**
 * A milestone's entry in words: the issue project it was in, and where restoring puts it when that is not there: with
 * its project from the Trash (UC-51 AF-04), or into the one --project names (AF-05).
 */
function milestoneKindOf(milestone: TrashedMilestone): string {
  const project =
    milestone.project === null ? 'milestone' : `milestone of ${milestone.project.name}, key ${milestone.project.key}`;
  if (milestone.needsProject) {
    return `${project}, its issue project gone: restore it with --project <issue-project-key>`;
  }
  return milestone.withProject ? `${project}, restored with its project` : project;
}

/**
 * A task's or an issue's entry in words: the project it was in, and where restoring puts it when that is gone: a task
 * in the Inbox (AF-02), an issue with its project from the Trash (AF-04) or into the one --project names (AF-05).
 */
function taskKindOf(task: TrashReportTask): string {
  const noun = task.issue ? 'issue' : 'task';
  const project = task.project === null ? noun : `${noun} in ${task.project.name}, key ${task.project.key}`;
  if (task.needsProject) {
    return `${project}, its issue project gone: restore it with --project <issue-project-key>`;
  }
  if (task.withProject) {
    return `${project}, restored with its project`;
  }
  return task.inbox ? `${project}, restored to the Inbox` : project;
}

export function formatTrashRestored(report: TrashRestoredReport): string {
  const uploadedIt = report.synced ? ' and uploaded the change' : '';
  if (report.event !== undefined) {
    return `Restored the event ${report.path}${uploadedIt}: it is back on the calendar.`;
  }
  if (report.milestone !== undefined) {
    const { project, projectRestored, moved } = report.milestone;
    const named = report.path === report.from ? '' : ` as ${report.path}, another milestone having its title now`;
    const why = moved ? ', as its issue project is gone' : projectRestored ? ', with its project from the Trash' : '';
    const uploadedChange = report.synced ? ', and uploaded the change' : '';
    return `Restored the milestone ${report.from} to ${project.name} (key ${project.key})${named}${why}${uploadedChange}; it is on none of the issues it was cleared from.`;
  }
  if (report.task?.issue === true) {
    const { project, column, projectRestored, moved, reference } = report.task;
    const where = `to ${project.name} (key ${project.key}), column ${column}`;
    const uploadedChange = report.synced ? ', and uploaded the change' : '';
    if (moved) {
      const now =
        reference === null
          ? 'it is a draft there with no number yet, numbered at the next sync (`mosaic sync`)'
          : `it is ${reference} there now`;
      return `Restored the issue ${report.path} ${where}, as its issue project is gone: ${now}${uploadedChange}.`;
    }
    const named = reference === null ? '' : `, ${reference},`;
    return `Restored the issue ${report.path}${named} ${where}${projectRestored ? ', with its project from the Trash' : ''}${uploadedChange}.`;
  }
  if (report.task !== undefined) {
    const { project, column, inbox } = report.task;
    const done = `Restored the task ${report.path} to ${inbox ? 'the ' : ''}${project.name} (key ${project.key}), column ${column}`;
    return `${done}${report.synced ? ', and uploaded the change' : ''}${inbox ? ': its project is gone.' : '.'}`;
  }
  if (report.project !== undefined) {
    const before = `the project ${report.from} (key ${report.project.fromKey})`;
    return report.path === report.from && report.project.key === report.project.fromKey
      ? `Restored ${before}${uploadedIt}.`
      : `Restored ${before} as ${report.path} (key ${report.project.key})${uploadedIt}: another project has its name or key now.`;
  }
  if (report.kind !== 'folder') {
    return report.path === report.from
      ? `Restored ${report.path}${uploadedIt}.`
      : `Restored ${report.from} as ${report.path}${uploadedIt}: a file named ${report.from} is there now.`;
  }
  const holds = inside(report.files, report.folders);
  const done =
    holds === ''
      ? `Restored the folder ${report.path}${uploadedIt}.`
      : `Restored the folder ${report.path} with ${holds} in it${report.synced ? ', and uploaded the change' : ''}.`;
  return [
    done,
    ...report.renamed.map((each) => `${each.from} came back as ${each.to}: a file of that name is there now.`),
  ].join(' ');
}

/** The items another device restored before the deletion reached the server, in words; empty when none. */
function restoredElsewhereOf(paths: readonly string[]): string {
  if (paths.length === 0) {
    return '';
  }
  const which = paths.length === 1 ? (paths[0] ?? '') : `${plural(paths.length, 'item')} (${paths.join(', ')})`;
  return `${which} ${paths.length === 1 ? 'was' : 'were'} restored on another device before the deletion reached the server: ${paths.length === 1 ? 'it is' : 'they are'} back, and ${paths.length === 1 ? 'was' : 'were'} not deleted.`;
}

export function formatTrashDeleted(report: TrashDeletedReport): string {
  if (report.restoredElsewhere.length > 0 && report.kind !== 'folder') {
    return restoredElsewhereOf(report.restoredElsewhere);
  }
  const holds = report.kind === 'folder' ? inside(report.files, report.folders) : '';
  const what =
    report.kind === PROJECT_KIND
      ? `the project ${report.path}`
      : report.kind === WORK_ITEM_KIND
        ? `the task ${report.path}`
        : report.kind === EVENT_KIND
          ? `the event ${report.path}`
          : report.kind === MILESTONE_KIND
            ? `the milestone ${report.path}`
            : report.kind !== 'folder'
              ? report.path
              : holds === ''
                ? `the folder ${report.path}`
                : `the folder ${report.path} with ${holds} in it`;
  const where = report.synced ? ', on every device.' : '; the other devices delete it once this one syncs.';
  return [
    `Deleted ${what} permanently${report.synced ? '' : ' here'}${where}`,
    restoredElsewhereOf(report.restoredElsewhere),
  ]
    .filter((line) => line !== '')
    .join(' ');
}

export function formatTrashEmptied(report: TrashEmptiedReport): string {
  if (report.entries.length === 0) {
    return 'The Trash is already empty.';
  }
  const count = plural(report.entries.length, 'item');
  const done = report.synced
    ? `Emptied the Trash: ${count} deleted permanently, on every device.`
    : `Emptied the Trash: ${count} deleted permanently here; the other devices delete ${report.entries.length === 1 ? 'it' : 'them'} once this one syncs.`;
  return [done, restoredElsewhereOf(report.restoredElsewhere)].filter((line) => line !== '').join(' ');
}
