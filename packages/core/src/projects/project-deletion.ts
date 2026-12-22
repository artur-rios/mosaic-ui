import { MosaicError } from '../errors';
import type { ProjectKind } from './project-records';

// Deleting a project (UC-31, FR-PJ-10, FR-TR-01): what it holds, the question asked about it, where its work items go,
// and how a project's records settle in and out of the Trash once devices that changed it offline sync (FR-SY-27).

/** AF-01: the Inbox is never deleted (FR-PJ-03). */
export class InboxNotDeletableError extends MosaicError {
  constructor() {
    super('inbox-not-deletable', 'The Inbox cannot be deleted.');
  }
}

/** What a project holds that deleting it asks about (step 2): its work items and, an issue project's, its milestones. */
export interface HeldWorkItems {
  /** Its tasks (a normal project) or issues (an issue project) out of the Trash. */
  workItems: number;
  /** Its milestones out of the Trash: none for a normal project. */
  milestones: number;
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

/** `held` in words, by the project's kind: "3 tasks", "4 issues and 1 milestone". */
export function heldInWords(kind: ProjectKind, held: HeldWorkItems): string {
  if (kind === 'Normal') {
    return plural(held.workItems, 'task');
  }
  const parts = [
    ...(held.workItems > 0 ? [plural(held.workItems, 'issue')] : []),
    ...(held.milestones > 0 ? [plural(held.milestones, 'milestone')] : []),
  ];
  return parts.join(' and ');
}

/**
 * Step 2 not answered: the project holds work items or milestones, and the deletion did not say whether they move or go
 * to the Trash with it. AF-04 when an issue project has no other issue project to move them to.
 */
export class ProjectWorkItemsChoiceRequiredError extends MosaicError {
  constructor(
    readonly kind: ProjectKind,
    readonly held: HeldWorkItems,
    moveOffered = true,
  ) {
    const holds = `The project holds ${heldInWords(kind, held)}`;
    super(
      'project-work-items-choice-required',
      kind === 'Normal'
        ? `${holds}: move them to the Inbox, or delete them with it.`
        : moveOffered
          ? `${holds}: move them to another issue project, or delete them with it.`
          : `${holds}: there is no other issue project to move them to, so delete them with it.`,
    );
  }
}

/** The project an issue project's issues and milestones were to move to is not another issue project of the vault. */
export class ProjectMoveTargetInvalidError extends MosaicError {
  constructor() {
    super(
      'project-move-target-invalid',
      "An issue project's issues and milestones move to another issue project: give its key.",
    );
  }
}

/** AF-04: the issue project's issues and milestones were to move, and no other issue project exists. */
export class NoOtherIssueProjectError extends MosaicError {
  constructor() {
    super(
      'no-other-issue-project',
      'There is no other issue project to move the issues and milestones to: delete them with the project.',
    );
  }
}

/** Where a deleted project's work items move (step 3): a project's first column, the last being where done ones are. */
export interface WorkItemsTarget {
  projectId: string;
  /** The content key they are encrypted with there (FR-VK-15). */
  contentKeyId: string;
  firstColumnId: string;
  lastColumnId: string;
}

/**
 * A project's work items and milestones, as deleting it needs them (UC-31): the seam tasks (UC-32), issues (UC-61) and
 * milestones (UC-65) plug into, through ProjectsOptions.projectWorkItems. Until they exist, a project holds none
 * (NO_PROJECT_WORK_ITEMS), and is deleted without the question (AF-02).
 */
export interface ProjectWorkItems {
  /** What the project holds out of the Trash (step 2). */
  held(projectId: string): Promise<HeldWorkItems>;
  /**
   * Moves every work item and milestone of the project out of the Trash into `to` (step 3): a normal project's open
   * tasks into the Inbox's first column and its done ones into its last, still done; an issue project's issues and milestones into another issue project, the issues in
   * its first column, numbered there at their next sync (FR-IS-06), each saved under that project's content key.
   * Called before the project goes to the Trash.
   */
  move(projectId: string, to: WorkItemsTarget): Promise<void>;
  /**
   * Puts every work item and milestone of the project out of the Trash in it at `trashedAt`, the project's deletion time
   * (step 3), so they are listed with it, restored with it and deleted permanently with it.
   */
  trash(projectId: string, trashedAt: Date): Promise<void>;
  /** The item ids of the project's work items and milestones in the Trash since `trashedAt`: those deleted with it. */
  trashedWith(projectId: string, trashedAt: Date): Promise<string[]>;
  /** How many work items of each project out of the Trash are not done or closed, by project id (FR-PJ-09). */
  open(): Promise<ReadonlyMap<string, number>>;
  /**
   * Saves what two devices' changes to the projects' milestones settle on (UC-65: their numbered titles), on a full
   * device, after the projects settle: how many records it changed. Absent: nothing to settle.
   */
  settle?(): Promise<number>;
}

/**
 * The work items and the milestones of the projects as one (UC-65): what each holds is added up, each moves, goes to the
 * Trash and settles in turn, the work items first, and the items deleted with a project are both's.
 */
export function joinProjectWorkItems(...parts: readonly ProjectWorkItems[]): ProjectWorkItems {
  return {
    held: async (projectId) => {
      const held = { workItems: 0, milestones: 0 };
      for (const part of parts) {
        const each = await part.held(projectId);
        held.workItems += each.workItems;
        held.milestones += each.milestones;
      }
      return held;
    },
    move: async (projectId, to) => {
      for (const part of parts) {
        await part.move(projectId, to);
      }
    },
    trash: async (projectId, trashedAt) => {
      for (const part of parts) {
        await part.trash(projectId, trashedAt);
      }
    },
    trashedWith: async (projectId, trashedAt) => {
      const ids: string[] = [];
      for (const part of parts) {
        ids.push(...(await part.trashedWith(projectId, trashedAt)));
      }
      return ids;
    },
    open: async () => {
      const counts = new Map<string, number>();
      for (const part of parts) {
        for (const [projectId, count] of await part.open()) {
          counts.set(projectId, (counts.get(projectId) ?? 0) + count);
        }
      }
      return counts;
    },
    settle: async () => {
      let changed = 0;
      for (const part of parts) {
        changed += (await part.settle?.()) ?? 0;
      }
      return changed;
    },
  };
}

/** A vault without work items: what Projects holds when none are plugged in (WorkItems plugs in tasks, UC-32). */
export const NO_PROJECT_WORK_ITEMS: ProjectWorkItems = {
  held: () => Promise.resolve({ workItems: 0, milestones: 0 }),
  move: () => Promise.resolve(),
  trash: () => Promise.resolve(),
  trashedWith: () => Promise.resolve([]),
  open: () => Promise.resolve(new Map()),
};

/** A record of a project's group as settling the Trash reads it: when it is in the Trash, and its deletion mark. */
export interface GroupRecord {
  itemId: string;
  trashedAt: number | null;
  deletedAt: number | null;
}

/** A project's records: its own, its columns', views' and issue counter's, and its work items' and milestones'. */
export interface TrashGroup {
  project: GroupRecord & { inbox: boolean };
  members: GroupRecord[];
  /** Its work items and milestones: none when left out. */
  workItems?: GroupRecord[];
}

/**
 * What settling a project's records in and out of the Trash does (settleTrashGroup): restore those in the Trash
 * (`project` too when the project's own record is among them), or put members in the Trash with the project, at `at`.
 */
export type GroupSettling =
  | { action: 'restore'; project: boolean; at: number | null; ids: string[] }
  | { action: 'trash'; at: number; ids: string[] };

/**
 * How a project's records settle in and out of the Trash, from what this device holds of them alone, so that the project
 * is in the Trash whole or out of it whole (UC-31, FR-SY-27). A deletion puts each record in the Trash at the project's
 * deletion time T with T as its mark (project-records.ts); it reaches other devices one record at a time, in any order.
 *
 * - The Inbox is never in the Trash (FR-PJ-03): any of its own records there comes out. Its work items and milestones
 *   are deleted on their own (UC-50), never with it, so they stay where they are.
 * - The project out of the Trash with its mark T, and members in the Trash at T: a change to the project won over its
 *   deletion (FR-SY-27). The members come back with it.
 * - The project in the Trash at T, and a member out of it with the mark T: a change to that member won over the
 *   deletion. The whole project comes back.
 * - The project in the Trash at T, and a member out of it without that mark: either the deletion has not reached it yet,
 *   or another device added it offline. It joins the project in the Trash at T, as the deletion does.
 *
 * Before the whole deletion arrived, a device never brings anything back: the project out of the Trash has not got the
 * mark yet, and a member out of it has not either. Null when nothing is to change.
 */
export function settleTrashGroup({ project, members: own, workItems = [] }: TrashGroup): GroupSettling | null {
  if (project.inbox) {
    const ids = [project, ...own].filter((record) => record.trashedAt !== null).map((record) => record.itemId);
    return ids.length === 0 ? null : { action: 'restore', project: project.trashedAt !== null, at: null, ids };
  }
  const members = [...own, ...workItems];
  if (project.trashedAt === null) {
    const at = project.deletedAt;
    const ids = members.filter((member) => at !== null && member.trashedAt === at).map((member) => member.itemId);
    return ids.length === 0 ? null : { action: 'restore', project: false, at, ids };
  }
  const at = project.trashedAt;
  const out = members.filter((member) => member.trashedAt === null);
  if (out.some((member) => member.deletedAt === at)) {
    const ids = members.filter((member) => member.trashedAt === at).map((member) => member.itemId);
    return { action: 'restore', project: true, at, ids: [project.itemId, ...ids] };
  }
  return out.length === 0 ? null : { action: 'trash', at, ids: out.map((member) => member.itemId) };
}
