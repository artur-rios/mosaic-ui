import {
  AGENT_CANNOT_DELETE_MILESTONES,
  type Milestone,
  type Milestones,
  type Project,
  type Projects,
  ProjectNotFoundError,
} from '@mosaic/core';

import { UsageError } from '../output';
import type { Services } from '../services';
import { uploaded } from './note';
import { pulled, settled, vaultProjectsOver } from './project';
import { openSync, type OpenedSync } from './sync';
import { descriptionOf, refuseAgent, requireKeys } from './task';

type Warn = (code: string, message: string) => void;

/** A milestone as `mosaic milestone … --json` gives it (UC-65, FR-IS-07, FR-IS-10): kept within a major version (NFR-24). */
export interface MilestoneReport {
  id: string;
  /** The issue project it belongs to. */
  project: { id: string; key: string; name: string };
  /** Unique in its project, ignoring case: numbered, `Beta 2`, when two devices gave two milestones one title (FR-PJ-13). */
  title: string;
  /** Markdown; null without one. */
  description: string | null;
  /** YYYY-MM-DD, a day of the calendar as written, in no time zone; null without one. */
  dueDate: string | null;
  /** Whether it is closed. */
  closed: boolean;
  /** When it was closed, ISO 8601; null while it is open. */
  closedAt: string | null;
  /**
   * Its issues out of the Trash: how many are closed, of how many (FR-IS-10). `total` 0 is "No issues" (AF-04).
   */
  progress: { closed: number; total: number };
}

/** `mosaic milestone list --json`'s shape (UC-65 step 1). */
export interface MilestonesReport {
  project: { id: string; key: string; name: string };
  /** Open ones first, by due date, those without one last, then by title; then the closed ones, the same way. */
  milestones: MilestoneReport[];
}

/** `mosaic milestone create`, `edit`, `close` and `reopen --json`'s shape (UC-65 steps 2 and 3). */
export interface MilestoneChangedReport {
  milestone: MilestoneReport;
  action: 'created' | 'edited' | 'closed' | 'reopened';
  /** Whether it changed; false when it was so already: closed, open, or with those fields. */
  changed: boolean;
  /** Whether it was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

/** `mosaic milestone delete --json`'s shape (UC-65 AF-02). */
export interface MilestoneDeletedReport {
  /** The milestone as it was: in the Trash now, for 30 days. */
  milestone: MilestoneReport;
  /** When it was deleted, ISO 8601. */
  trashedAt: string;
  /** How many issues it was cleared from: restored, it does not go back on them. */
  issues: number;
  synced: boolean;
}

/** `mosaic milestone create`'s and `edit`'s fields as given on the command line. */
export interface MilestoneFields {
  /** --title. */
  title?: string;
  /** --description: Markdown; blank for none. */
  description?: string;
  /** --description-file: a file holding the description. */
  descriptionFile?: string;
  /** --due, YYYY-MM-DD; null with --no-due. */
  due?: string | null;
}

function projectOf(project: Project): { id: string; key: string; name: string } {
  return { id: project.id, key: project.key, name: project.name };
}

export function milestoneReport(milestone: Milestone, project: Project): MilestoneReport {
  return {
    id: milestone.id,
    project: projectOf(project),
    title: milestone.title,
    description: milestone.description,
    dueDate: milestone.dueDate,
    closed: milestone.closed,
    closedAt: milestone.closedAt === null ? null : new Date(milestone.closedAt).toISOString(),
    progress: { ...milestone.progress },
  };
}

interface OverMilestones {
  opened: OpenedSync;
  projects: Projects;
  milestones: Milestones;
  /** The project `key` names, or ProjectNotFoundError. */
  project: (key: string) => Promise<Project>;
}

/**
 * Runs `work` over the vault's projects and milestones after one sync, so they are the ones every device left;
 * unreachable, as this device last synced them, a warning saying so. An agent device holds its projects' milestones.
 */
async function overMilestones<T>(
  services: Services,
  warn: Warn,
  work: (vault: OverMilestones) => Promise<T>,
  before?: (opened: OpenedSync) => Promise<void>,
): Promise<T> {
  const opened = await openSync(services, warn, 'sync milestones');
  try {
    await requireKeys(opened);
    await before?.(opened);
    await pulled(opened.engine, warn);
    const { projects, milestones } = vaultProjectsOver(opened);
    await settled(opened, projects);
    const project = async (key: string) => {
      const found = await projects.get(key);
      if (found === null) {
        throw new ProjectNotFoundError();
      }
      return found;
    };
    return await work({ opened, projects, milestones, project });
  } finally {
    opened.close();
  }
}

/**
 * `mosaic milestone list <project-key>` (UC-65 step 1, FR-IS-10): the issue project's milestones after one sync, each
 * with its state, its due date and its progress, the closed issues of all of its issues out of the Trash; none is "No
 * issues" (AF-04). A normal project has none: refused, naming why.
 */
export function listMilestones(
  services: Services,
  warn: Warn,
  options: { project: string },
): Promise<MilestonesReport> {
  return overMilestones(services, warn, async ({ milestones, project }) => {
    const listed = await milestones.list(options.project);
    const owner = await project(options.project);
    return { project: projectOf(owner), milestones: listed.map((each) => milestoneReport(each, owner)) };
  });
}

/**
 * `mosaic milestone create <project-key>` (UC-65 step 2, FR-IS-07): a milestone of the issue project, open, with the
 * title, description and due date given, after one sync, then one sync to upload it. A title missing, over 200
 * characters, or another milestone's of the project ignoring case is a usage error saying why (AF-01). An agent device
 * creates milestones in its projects (AF-03).
 */
export async function createMilestone(
  services: Services,
  warn: Warn,
  options: MilestoneFields & { project: string; title: string },
): Promise<MilestoneChangedReport> {
  const description = await descriptionOf(services, options);
  return overMilestones(services, warn, async ({ opened, milestones, project }) => {
    const made = await milestones.create(options.project, {
      title: options.title,
      ...(description === undefined ? {} : { description }),
      ...(options.due === undefined ? {} : { dueDate: options.due }),
    });
    const synced = await uploaded(opened.engine, warn, 'created', 'milestone');
    return {
      milestone: milestoneReport((await milestones.get(made.id)) ?? made, await project(made.projectId)),
      action: 'created',
      changed: true,
      synced,
    };
  });
}

/** Whether a milestone's fields differ. */
function differs(before: Milestone, after: Milestone): boolean {
  return (
    before.title !== after.title ||
    before.description !== after.description ||
    before.dueDate !== after.dueDate ||
    before.closed !== after.closed
  );
}

/**
 * `mosaic milestone edit <project-key> <milestone>` (UC-65 step 2): the milestone, by its title ignoring case or its id,
 * given what the options say, after one sync, then one sync to upload it; only what is given changes. Refusals are
 * usage errors, as when creating (AF-01).
 */
export async function editMilestone(
  services: Services,
  warn: Warn,
  options: MilestoneFields & { project: string; milestone: string },
): Promise<MilestoneChangedReport> {
  const description = await descriptionOf(services, options);
  const changes = {
    ...(options.title === undefined ? {} : { title: options.title }),
    ...(description === undefined ? {} : { description }),
    ...(options.due === undefined ? {} : { dueDate: options.due }),
  };
  if (Object.keys(changes).length === 0) {
    throw new UsageError('Nothing to change: give what changes, such as --title, --description or --due.');
  }
  return changing(services, warn, options, 'edited', (milestones, id) => milestones.edit(id, changes));
}

/**
 * Changes the milestone `options` names with `change`, after one sync, then one sync to upload it when it changed, and
 * reports it as it is now.
 */
function changing(
  services: Services,
  warn: Warn,
  options: { project: string; milestone: string },
  action: MilestoneChangedReport['action'],
  change: (milestones: Milestones, id: string) => Promise<Milestone>,
): Promise<MilestoneChangedReport> {
  return overMilestones(services, warn, async ({ opened, milestones, project }) => {
    const before = await milestones.find(options.project, options.milestone);
    const after = await change(milestones, before.id);
    const changed = differs(before, after);
    const synced = changed ? await uploaded(opened.engine, warn, 'saved', 'milestone') : true;
    return {
      milestone: milestoneReport((await milestones.get(after.id)) ?? after, await project(after.projectId)),
      action,
      changed,
      synced,
    };
  });
}

/**
 * `mosaic milestone close <project-key> <milestone>` (UC-65 step 3, FR-IS-09): the milestone closed, whether or not it
 * has open issues, which stay as they are; closed already, nothing changes.
 */
export function closeMilestone(
  services: Services,
  warn: Warn,
  options: { project: string; milestone: string },
): Promise<MilestoneChangedReport> {
  return changing(services, warn, options, 'closed', (milestones, id) => milestones.close(id));
}

/** `mosaic milestone reopen <project-key> <milestone>` (UC-65 step 3): the milestone open again; open, nothing changes. */
export function reopenMilestone(
  services: Services,
  warn: Warn,
  options: { project: string; milestone: string },
): Promise<MilestoneChangedReport> {
  return changing(services, warn, options, 'reopened', (milestones, id) => milestones.reopen(id));
}

/**
 * `mosaic milestone delete <project-key> <milestone>` (UC-65 AF-02, FR-IS-11): the milestone moved to the Trash for 30
 * days and cleared from its issues, each a change in its history, after one sync, then one sync to upload it. Restored,
 * it does not go back on them. An agent device is refused before anything is read, naming the rule, exit 8 (AF-03).
 */
export function deleteMilestone(
  services: Services,
  warn: Warn,
  options: { project: string; milestone: string },
): Promise<MilestoneDeletedReport> {
  return overMilestones(
    services,
    warn,
    async ({ opened, milestones, project }) => {
      const found = await milestones.find(options.project, options.milestone);
      const owner = await project(found.projectId);
      const deleted = await milestones.delete(found.id);
      return {
        milestone: milestoneReport(deleted.milestone, owner),
        trashedAt: deleted.trashedAt.toISOString(),
        issues: deleted.issues,
        synced: await uploaded(opened.engine, warn, 'deleted', 'milestone'),
      };
    },
    (opened) => refuseAgent(opened, AGENT_CANNOT_DELETE_MILESTONES),
  );
}

/** A milestone's progress in words: `2 of 5 issues closed`, or `No issues` (AF-04). */
export function progressText({ closed, total }: { closed: number; total: number }): string {
  return total === 0 ? 'No issues' : `${String(closed)} of ${String(total)} issue${total === 1 ? '' : 's'} closed`;
}

/** How much of a milestone's id the list shows: what `<milestone>` takes besides its title. */
const SHORT_ID = 8;

export function formatMilestones(report: MilestonesReport): string {
  const { project } = report;
  if (report.milestones.length === 0) {
    return `${project.name} (key ${project.key}) has no milestones: create one with \`mosaic milestone create ${project.key} --title <title>\`.`;
  }
  const rows = report.milestones.map((each) => [
    each.id.slice(0, SHORT_ID),
    each.closed ? 'closed' : 'open',
    each.dueDate === null ? 'no due date' : `due ${each.dueDate}`,
    progressText(each.progress),
  ]);
  const widths = (rows[0] ?? []).map((_, column) => Math.max(...rows.map((row) => (row[column] ?? '').length)));
  return [
    `Milestones of ${project.name} (key ${project.key}):`,
    ...report.milestones.map((each, index) => {
      const cells = (rows[index] ?? []).map((cell, column) => cell.padEnd(widths[column] ?? 0));
      return `  ${cells.join('  ')}  ${each.title}`;
    }),
  ].join('\n');
}

export function formatMilestoneChanged(report: MilestoneChangedReport): string {
  const { milestone } = report;
  const name = `the milestone ${milestone.title}`;
  const upload = report.synced ? ', and uploaded it.' : '.';
  const where = `${milestone.project.name} (key ${milestone.project.key})`;
  switch (report.action) {
    case 'created':
      return `Created ${name} in ${where}${upload}`;
    case 'edited':
      return report.changed
        ? `Changed ${name} in ${where}${upload}`
        : `The milestone ${milestone.title} is so already.`;
    case 'closed':
      return report.changed
        ? `Closed ${name}, ${progressText(milestone.progress)}${upload}`
        : `The milestone ${milestone.title} is closed already.`;
    case 'reopened':
      return report.changed ? `Reopened ${name}${upload}` : `The milestone ${milestone.title} is open already.`;
  }
}

export function formatMilestoneDeleted(report: MilestoneDeletedReport): string {
  const cleared =
    report.issues === 0
      ? ''
      : `, and cleared it from ${String(report.issues)} issue${report.issues === 1 ? '' : 's'}, which it does not go back on when restored`;
  const done = `Moved the milestone ${report.milestone.title} to the Trash${cleared}`;
  return report.synced ? `${done}; uploaded the change.` : `${done}.`;
}
