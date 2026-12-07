import {
  AgentKeyStore,
  inboxIdentity,
  Projects,
  VaultInbox,
  VaultKeyStore,
  VaultLockedError,
  type Project,
  type ProjectKind,
  type SyncEngine,
} from '@mosaic/core';

import type { Services } from '../services';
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
  /** Its work items not done: none until work items exist (UC-32). */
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

export interface CreateProjectOptions {
  kind: ProjectKindOption;
  name: string;
  /** The key given with --key; the one suggested from the name when absent. */
  key?: string;
}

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

function projectsOver({ engine, items, contentKeys }: OpenedSync): Projects {
  return new Projects({ items: () => Promise.resolve(items), sync: engine, keys: contentKeys });
}

/**
 * Syncs once before the projects are read, so they are the vault's as every device left them. Unreachable, they are read
 * as this device last synced them, a warning saying so without naming any project.
 */
async function pulled(engine: SyncEngine, warn: Warn): Promise<void> {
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
async function settled(opened: OpenedSync, projects: Projects): Promise<void> {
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
    const remote = services.vaultRemote?.(opened.sessions);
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
  if (services.sessions === null || services.vaultRemote === null) {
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
