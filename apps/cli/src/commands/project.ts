import {
  AgentKeyStore,
  Comments,
  heldInWords,
  inboxIdentity,
  ItemHistory,
  joinProjectWorkItems,
  Milestones,
  MosaicError,
  ProjectNotFoundError,
  TakenAwayProjectsRecord,
  Projects,
  ProjectViews,
  recordStoreLastViews,
  VaultInbox,
  VaultKeyStore,
  VaultLockedError,
  WorkItems,
  type DeleteProject,
  type Project,
  type ProjectDeletion,
  type ProjectKind,
  storedSigningDevice,
  type SyncEngine,
} from '@mosaic/core';

import { UsageError } from '../output';
import type { Terminal } from '../platform/terminal';
import type { Services } from '../services';
import { keptFiles } from './kept-remote';
import { requireVault, uploaded } from './note';
import { openSync, type OpenedSync } from './sync';

type Warn = (code: string, message: string) => void;

/** A project's kind as the command line names it. */
export type ProjectKindOption = 'normal' | 'issue';

export const PROJECT_KIND_OPTIONS: readonly ProjectKindOption[] = ['normal', 'issue'];

const KINDS: Readonly<Record<ProjectKindOption, ProjectKind>> = { normal: 'Normal', issue: 'Issue' };

/** A project in `mosaic project … --json`: kept within a major version (NFR-24). */
export interface ProjectReport {
  /** Its identifier, which its columns, views and work items name. */
  id: string;
  kind: ProjectKindOption;
  name: string;
  /** The key that addresses it and its issues (`app#12`). */
  key: string;
  /** Whether it is the vault's Inbox. */
  inbox: boolean;
  /** Its work items out of the Trash not done or closed (FR-PJ-09). */
  openWorkItems: number;
}

/** `mosaic project create --json`'s shape: kept within a major version (NFR-24). */
export interface ProjectCreatedReport {
  project: ProjectReport;
  /** Its board: the view it is shown through and its columns, first to last. */
  board: { view: string; columns: string[] };
  /** Whether it was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

/** `mosaic project list --json`'s shape: kept within a major version (NFR-24). */
export interface ProjectsReport {
  /** The projects, the Inbox first, then by name ignoring case. */
  projects: ProjectReport[];
}

/** `mosaic project rename --json`'s shape: kept within a major version (NFR-24). */
export interface ProjectRenamedReport {
  /** The project under its name and key now. */
  project: ProjectReport;
  /** Its name and key before; the old key no longer addresses it. */
  previous: { name: string; key: string };
  /** Whether the change was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

export interface RenameProjectOptions {
  /** The project's key now. */
  project: string;
  /** Its new name, given with --name. */
  name?: string;
  /** Its new key, given with --key. */
  key?: string;
}

export interface CreateProjectOptions {
  kind: ProjectKindOption;
  name: string;
  /** The key given with --key; the one suggested from the name when absent. */
  key?: string;
}

/** `mosaic project delete --json`'s shape (UC-31): kept within a major version (NFR-24). */
export interface ProjectDeletedReport {
  /** The project as it was: in the Trash now, its name and key free. */
  project: ProjectReport;
  /** When it went to the Trash, ISO 8601: it is purged 30 days later. */
  trashedAt: string;
  /** Its work items (tasks or issues) and milestones out of the Trash when it was deleted. */
  held: { workItems: number; milestones: number };
  /** The project they moved to: the Inbox, or another issue project; null when they went with it, or there were none. */
  movedTo: ProjectReport | null;
  /** Whether the deletion was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

export interface DeleteProjectOptions {
  /** The project's key now. */
  project: string;
  /** --tasks: where a normal project's tasks go: the Inbox, or the Trash with it. */
  tasks?: 'inbox' | 'trash';
  /** --issues: where an issue project's issues and milestones go: another issue project, by its key, or the Trash. */
  issues?: string;
  /** Delete without asking (FR-CL-10). */
  yes?: boolean;
  /** False with --no-input: nobody is asked, so the options are needed. */
  input: boolean;
}

/** The person asked answered no, or not one of the answers offered: nothing was deleted. */
export class ProjectDeletionCancelledError extends MosaicError {
  constructor() {
    super('project-deletion-cancelled', 'Nothing was deleted.');
  }
}

const TRASH = 'trash';

function reportOf(project: Project): ProjectReport {
  return {
    id: project.id,
    kind: project.kind === 'Issue' ? 'issue' : 'normal',
    name: project.name,
    key: project.key,
    inbox: project.inbox,
    openWorkItems: project.openWorkItems,
  };
}

/**
 * The vault's projects and their work items over the CLI's records and sync: the work items plug into the projects'
 * boards and deletions (UC-32), and find linked notes in the vault folder.
 */
export function vaultProjectsOver({ engine, items, contentKeys, folder, storage }: OpenedSync): {
  projects: Projects;
  workItems: WorkItems;
  comments: Comments;
  milestones: Milestones;
  views: ProjectViews;
  history: ItemHistory;
} {
  // Every change made here is an entry of its item's history, signed by this device (FR-HI-01).
  const history = new ItemHistory({
    items: () => Promise.resolve(items),
    sync: engine,
    device: () => storedSigningDevice(storage),
  });
  const workItems: WorkItems = new WorkItems({
    items: () => Promise.resolve(items),
    sync: engine,
    keys: contentKeys,
    projects: () => projects,
    vault: () => Promise.resolve(folder.vault),
    history,
    milestones: () => milestones,
  });
  // The issue projects' milestones (UC-65): moved and trashed with their project's issues when it is deleted (FR-PJ-10).
  const milestones: Milestones = new Milestones({
    items: () => Promise.resolve(items),
    sync: engine,
    keys: contentKeys,
    projects: () => projects,
    workItems: () => workItems,
    history,
  });
  // The projects' views (UC-66): this CLI remembers the view each project was last shown in, as a device does.
  const views: ProjectViews = new ProjectViews({
    items: () => Promise.resolve(items),
    sync: engine,
    keys: contentKeys,
    projects: () => projects,
    workItems: () => workItems,
    lastViews: recordStoreLastViews(() => Promise.resolve(folder.store)),
    history,
  });
  const projects: Projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys: contentKeys,
    workItems: workItems.board,
    projectWorkItems: joinProjectWorkItems(workItems.project, milestones.project),
    views,
    history,
    // A project a full device took from this agent device is refused, saying why (UC-60 step 5, FR-CL-12).
    takenAway: () => new TakenAwayProjectsRecord(() => Promise.resolve(folder.store)).list(),
  });
  // The issues' threads (UC-64): each comment this device's, its writer named from the device list.
  const comments = new Comments({
    items: () => Promise.resolve(items),
    sync: engine,
    keys: contentKeys,
    device: () => storedSigningDevice(storage),
    devices: (deviceId) => engine.deviceOf(deviceId),
    history,
  });
  return { projects, workItems, comments, milestones, views, history };
}

/** The vault's projects over the CLI's records and sync, with their work items. */
export function projectsOver(opened: OpenedSync): Projects {
  return vaultProjectsOver(opened).projects;
}

/**
 * Syncs once before the projects are read, so they are the vault's as every device left them. Unreachable, they are read
 * as this device last synced them, a warning saying so without naming any project.
 */
export async function pulled(engine: SyncEngine, warn: Warn): Promise<void> {
  const stale = 'the projects are as this device last synced them.';
  const done = await engine.sync();
  if (done.state.status === 'offline') {
    warn('projects-out-of-date', `The server cannot be reached: ${stale}`);
  } else if (done.state.status !== 'synced') {
    warn('projects-out-of-date', `The sync did not finish: ${stale}`);
  }
}

/**
 * Settles, on a full device, the names and keys two devices gave two projects offline (Projects.settle), and uploads
 * the change, so every device addresses one project by each key. An agent device leaves them to the full devices.
 */
export async function settled(opened: OpenedSync, projects: Projects): Promise<void> {
  if ((await new VaultKeyStore(opened.storage).load()) === null) {
    return;
  }
  if ((await projects.settle()) > 0) {
    // A change that cannot go up now waits for the next sync: the list is right on this device meanwhile.
    await opened.engine.sync();
  }
}

/**
 * Makes the vault's Inbox (FR-PJ-03) on this CLI once it holds the vault's keys, unless the vault has it: its project is
 * looked for on the server under the identifier every full device derives from the vault key, and, not found there, in
 * the vault read once, as after the vault key was replaced. Made here, it goes up with the next sync,
 * the way the CLI's other changes do; when the server cannot be asked, it is made here all the same, and merges into
 * the one another device may have made. An agent device makes none.
 */
export async function makeInbox(services: Services, warn: Warn): Promise<void> {
  // The command that unlocked the vault already said where the keys are kept: it is not said twice.
  const opened = await openSync(
    services,
    (code, message) => {
      if (code !== 'key-file') {
        warn(code, message);
      }
    },
    'sync projects',
  );
  try {
    const vault = await new VaultKeyStore(opened.storage).load();
    if (vault === null) {
      return;
    }
    const { projectId } = await inboxIdentity(vault.vaultKey);
    const { sessions } = opened;
    const remote = sessions === null ? undefined : services.vaultRemote?.(sessions);
    if ((await remote?.getItem(projectId).catch(() => null)) != null) {
      return;
    }
    // Not under the identifier derived from today's vault key: read the vault, whose Inbox may have the identifiers of a
    // vault key replaced since (FR-VK-20). Unreachable, it is made here all the same.
    await opened.engine.pull().catch(() => undefined);
    await new VaultInbox({
      keys: opened.contentKeys,
      items: () => Promise.resolve(opened.items),
      sync: opened.engine,
    }).ensure();
  } finally {
    opened.close();
  }
}

/**
 * This CLI now holds the vault's keys (unlocked, recovered, or paired as a full device): the vault gets its Inbox if it
 * has none (FR-PJ-03). The vault stays unlocked whatever happens to the Inbox, which a failure here leaves for the next
 * device that unlocks the vault, a warning saying so.
 */
export async function inboxOnUnlocking(services: Services, warn: Warn): Promise<void> {
  if (keptFiles(services.keeping) === null && (services.sessions === null || services.vaultRemote === null)) {
    // No server to sync the vault through: its Inbox is made where one is.
    return;
  }
  try {
    await makeInbox(services, warn);
  } catch {
    warn('inbox-not-made', 'The vault is unlocked, but its Inbox could not be made on this device now.');
  }
}

/**
 * `mosaic project create` (UC-28, FR-CL-02): a normal or an issue project, its name unique ignoring case and its key
 * valid and unique (AF-01 to AF-03, each a usage error saying why), with its own content key, its columns, its Board view
 * and, for an issue project, its issue counter; then one sync to upload them, the key first. It syncs once before, so the
 * name and key are checked against the projects every device made; unreachable, the project is created here and waits
 * for the next sync (NFR-14), warnings saying so. An agent device is refused (AF-04).
 */
export async function createProject(
  services: Services,
  warn: Warn,
  options: CreateProjectOptions,
): Promise<ProjectCreatedReport> {
  const opened = await openSync(services, warn, 'sync projects');
  try {
    await requireVault(opened.storage, 'create projects');
    await pulled(opened.engine, warn);
    const projects = projectsOver(opened);
    await projects.settle();
    const created = await projects.create({
      kind: KINDS[options.kind],
      name: options.name,
      ...(options.key === undefined ? {} : { key: options.key }),
    });
    const board = await projects.board(created.id);
    return {
      project: reportOf(created),
      board: { view: board?.view?.name ?? 'Board', columns: board?.columns.map((column) => column.name) ?? [] },
      synced: await uploaded(opened.engine, warn, 'created', 'project'),
    };
  } finally {
    opened.close();
  }
}

/**
 * `mosaic project rename` (UC-29, FR-CL-02): the project with the key given gets the name given with --name, the key
 * given with --key, or both (a usage error without either); a name or key refused says why (AF-01, AF-02), a usage error,
 * and so does a key no project has, as the old key is once it changed. It syncs once before, so the name and key are
 * checked against every device's projects, and once after to upload the change; unreachable, the change waits here
 * (NFR-14), warnings saying so without naming the project. An agent device is refused: only a full device renames a
 * project.
 */
export async function renameProject(
  services: Services,
  warn: Warn,
  options: RenameProjectOptions,
): Promise<ProjectRenamedReport> {
  if (options.name === undefined && options.key === undefined) {
    throw new UsageError('Pass --name, --key or both.');
  }
  const opened = await openSync(services, warn, 'sync projects');
  try {
    await requireVault(opened.storage, 'rename projects');
    await pulled(opened.engine, warn);
    const projects = projectsOver(opened);
    await projects.settle();
    const previous = await projects.get(options.project);
    if (previous === null) {
      throw new ProjectNotFoundError();
    }
    const renamed = await projects.rename(previous.id, {
      ...(options.name === undefined ? {} : { name: options.name }),
      ...(options.key === undefined ? {} : { key: options.key }),
    });
    return {
      project: reportOf(renamed),
      previous: { name: previous.name, key: previous.key },
      synced: await uploaded(opened.engine, warn, 'renamed', 'project'),
    };
  } finally {
    opened.close();
  }
}

/** Whether a person can be asked: a terminal, and not --no-input. */
function canAsk(terminal: Terminal, input: boolean): boolean {
  return input && terminal.interactive;
}

/**
 * Where a deleted project's work items go (UC-31 step 2, FR-PJ-10), from --tasks or --issues, or asked at a terminal:
 * nothing to choose when it holds none (AF-02); an issue project's move to another issue project, offered only when one
 * exists (AF-04). Without the option and nobody to ask, a usage error naming it; an answer not offered cancels.
 */
export async function deletionChoice(
  deletion: ProjectDeletion,
  options: Pick<DeleteProjectOptions, 'tasks' | 'issues' | 'input'>,
  terminal: Terminal,
): Promise<DeleteProject> {
  const { project, held, moveTargets } = deletion;
  if (project.kind === 'Normal' && options.issues !== undefined) {
    throw new UsageError("--issues is for an issue project's issues and milestones: pass --tasks.");
  }
  if (project.kind === 'Issue' && options.tasks !== undefined) {
    throw new UsageError("--tasks is for a normal project's tasks: pass --issues.");
  }
  if (held.workItems + held.milestones === 0) {
    return {};
  }
  const given = project.kind === 'Normal' ? options.tasks : options.issues;
  if (given !== undefined) {
    return choiceOf(given);
  }
  const holds = `The project holds ${heldInWords(project.kind, held)}`;
  const none = ', and there is no other issue project to move them to';
  if (!canAsk(terminal, options.input)) {
    throw new UsageError(
      project.kind === 'Normal'
        ? `${holds}: pass --tasks inbox or --tasks trash.`
        : moveTargets.length > 0
          ? `${holds}: pass --issues with the key of another issue project, or --issues trash.`
          : `${holds}${none}: pass --issues trash.`,
    );
  }
  const question =
    project.kind === 'Normal'
      ? `${holds}. Move them to the Inbox, or delete them with it? [inbox/trash] `
      : moveTargets.length > 0
        ? `${holds}. Move them to another issue project (${moveTargets.map((each) => each.key).join(', ')}), or delete them with it? [<key>/trash] `
        : `${holds}${none}. Delete them with it? [trash] `;
  const answer = (await terminal.ask(question)).trim();
  if (answer.toLowerCase() === TRASH) {
    return { workItems: 'trash' };
  }
  if (project.kind === 'Normal' && answer.toLowerCase() === 'inbox') {
    return { workItems: 'move' };
  }
  if (project.kind === 'Issue' && moveTargets.some((each) => each.key === answer)) {
    return { workItems: 'move', moveTo: answer };
  }
  throw new ProjectDeletionCancelledError();
}

/** What --tasks or --issues says: the Trash, else a move (to the Inbox for --tasks, to that key for --issues). */
function choiceOf(given: string): DeleteProject {
  if (given === TRASH) {
    return { workItems: 'trash' };
  }
  return given === 'inbox' ? { workItems: 'move' } : { workItems: 'move', moveTo: given };
}

/**
 * `mosaic project delete` (UC-31, FR-CL-02): the project with the key given goes to the Trash with its board's columns,
 * its views and its issue counter, after one sync so it is the vault's as every device left it, once a person at a
 * terminal confirmed it, or with --yes; its tasks go to the Inbox or the Trash (--tasks), an issue project's issues and
 * milestones to another issue project or the Trash (--issues), asked at a terminal when it holds some (step 2). Then one
 * sync uploads it; unreachable, it waits here (NFR-14), warnings naming no project. The Inbox is refused (AF-01), and so
 * is an agent device (AF-05).
 */
export async function deleteProject(
  services: Services,
  warn: Warn,
  options: DeleteProjectOptions,
): Promise<ProjectDeletedReport> {
  const opened = await openSync(services, warn, 'sync projects');
  try {
    await requireVault(opened.storage, 'delete projects');
    await pulled(opened.engine, warn);
    const projects = projectsOver(opened);
    await projects.settle();
    const deletion = await projects.deletion(options.project);
    const choice = await deletionChoice(deletion, options, services.terminal);
    if (options.yes !== true) {
      if (!canAsk(services.terminal, options.input)) {
        throw new UsageError('Deleting a project asks you to confirm. Pass --yes to delete it without asking.');
      }
      const { name, key } = deletion.project;
      const answer = await services.terminal.ask(
        `Delete the project ${name} (key ${key})? It goes to the Trash with its board for 30 days. [y/N] `,
      );
      if (!/^y(es)?$/iu.test(answer.trim())) {
        throw new ProjectDeletionCancelledError();
      }
    }
    const deleted = await projects.delete(deletion.project.id, choice);
    return {
      project: reportOf(deleted.project),
      trashedAt: deleted.trashedAt.toISOString(),
      held: deleted.held,
      movedTo: deleted.movedTo === null ? null : reportOf(deleted.movedTo),
      synced: await uploaded(opened.engine, warn, 'deleted', 'project'),
    };
  } finally {
    opened.close();
  }
}

/**
 * `mosaic project list` (UC-28 step 1, FR-PJ-09): the projects with their kind, key and open work items, after one
 * sync; unreachable, as this device last synced them, a warning saying so. An agent device lists its projects.
 */
export async function listProjects(services: Services, warn: Warn): Promise<ProjectsReport> {
  const opened = await openSync(services, warn, 'sync projects');
  try {
    const { storage } = opened;
    if ((await new VaultKeyStore(storage).load()) === null && (await new AgentKeyStore(storage).load()) === null) {
      throw new VaultLockedError();
    }
    await pulled(opened.engine, warn);
    const projects = projectsOver(opened);
    await settled(opened, projects);
    return { projects: (await projects.list()).map(reportOf) };
  } finally {
    opened.close();
  }
}

function inWords(names: readonly string[]): string {
  if (names.length <= 1) {
    return names.join('');
  }
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
}

export function formatProjectCreated(report: ProjectCreatedReport): string {
  const { project, board } = report;
  const done = `Created the ${project.kind} project ${project.name} (key ${project.key}), with the columns ${inWords(board.columns)}`;
  return report.synced ? `${done}, and uploaded it.` : `${done}.`;
}

export function formatProjectRenamed(report: ProjectRenamedReport): string {
  const { project, previous } = report;
  const done = `Renamed the project ${previous.name} (key ${previous.key}) to ${project.name} (key ${project.key})`;
  return report.synced ? `${done}, and uploaded it.` : `${done}.`;
}

export function formatProjectDeleted(report: ProjectDeletedReport): string {
  const { project, held, movedTo } = report;
  const holds = held.workItems + held.milestones === 0 ? null : heldInWords(KINDS[project.kind], held);
  const went =
    holds === null
      ? ''
      : movedTo === null
        ? `, its ${holds} with it`
        : `, its ${holds} moved to ${movedTo.name} (key ${movedTo.key})`;
  return `Deleted the project ${project.name} (key ${project.key}) to the Trash${went}${report.synced ? ', and uploaded the change' : ''}.`;
}

function openWorkItems(count: number): string {
  return `${String(count)} open work item${count === 1 ? '' : 's'}`;
}

export function formatProjects(report: ProjectsReport): string {
  if (report.projects.length === 0) {
    return 'The vault has no project: create one with `mosaic project create --kind normal <name>`.';
  }
  const rows = report.projects.map((project) => [project.key, project.kind, openWorkItems(project.openWorkItems)]);
  const widths = [0, 1, 2].map((column) => Math.max(...rows.map((row) => (row[column] ?? '').length)));
  return report.projects
    .map((project, index) => {
      const cells = (rows[index] ?? []).map((cell, column) => cell.padEnd(widths[column] ?? 0));
      return `${cells.join('  ')}  ${project.name}`;
    })
    .join('\n');
}
