import type { Events } from '../calendar/events';
import type { DeletedPermanently, Notes } from '../notes/notes';
import type { RestoredFromTrash } from '../notes/organize';
import type { Milestones } from '../projects/milestones';
import type { Projects } from '../projects/projects';
import type { WorkItems } from '../projects/work-items';
import { findTrashEntry, TrashProjectNotNeededError, type TrashEntry } from './trash';

// The vault's one Trash (UC-51, UC-52, FR-TR-02 to FR-TR-04): what the notes deleted (notes, drawings, files, folders,
// UC-50), the projects deleted (UC-31), the tasks deleted on their own (UC-33) and the calendar's events (UC-41), listed
// together, the latest first; an entry is found as findTrashEntry finds one, by its identifier or by where it was (a
// project by its name, a task or an event by its title), and restored or deleted permanently by what keeps it: a project
// by Projects, which restores its columns, views and counter with it, a task or an issue by WorkItems, which finds it
// its place, an event by Events, anything else by Notes. An issue whose issue project is in the Trash brings that project
// back first (UC-51 AF-04); one whose project is gone for good goes into an issue project picked (AF-05). A milestone
// deleted on its own (UC-65) is restored by Milestones, its issue project the same way.

export interface VaultTrashOptions {
  notes: Pick<Notes, 'trashEntries' | 'restore' | 'deletePermanently'>;
  /** The vault's projects; null where there are none (no vault of projects). */
  projects: Pick<Projects, 'trashEntries' | 'restoreFromTrash' | 'deleteFromTrash'> | null;
  /** The vault's work items, whose tasks deleted on their own the Trash holds (UC-33); absent or null without them. */
  workItems?: Pick<WorkItems, 'trashEntries' | 'restoreFromTrash' | 'deleteFromTrash'> | null;
  /** The calendar's events, which the Trash holds when deleted (UC-41 AF-02); absent or null without them. */
  events?: Pick<Events, 'trashEntries' | 'restoreFromTrash' | 'deleteFromTrash'> | null;
  /** The projects' milestones, deleted on their own (UC-65 AF-02); absent or null without them. */
  milestones?: Pick<Milestones, 'trashEntries' | 'restoreFromTrash' | 'deleteFromTrash'> | null;
}

/** The undo mark of a restoring `options` asks for (UC-69): none for one the User asked for in the Trash. */
function undoneBy({ undoes }: RestoreOptions): { undoes?: string } {
  return undoes === undefined ? {} : { undoes };
}

function byLatest(a: TrashEntry, b: TrashEntry): number {
  return b.trashedAt.getTime() - a.trashedAt.getTime() || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/**
 * How an entry is restored (UC-51): `project`, the issue project an issue or a milestone whose own is gone for good goes
 * into (AF-05).
 */
export interface RestoreOptions {
  project?: string;
  /** An undo's restoring (UC-69): the history entry it undoes, the deletion, which the item's restoring entry names. */
  undoes?: string;
}

/** The Trash of the vault, its notes' and its projects' entries together (UC-51 step 1). */
export class VaultTrash {
  constructor(private readonly options: VaultTrashOptions) {}

  /** Every entry of the Trash, a folder or a project with what went with it as one, the latest deleted first. */
  async trashEntries(): Promise<TrashEntry[]> {
    const notes = await this.options.notes.trashEntries();
    const projects = (await this.options.projects?.trashEntries()) ?? [];
    const tasks = (await this.options.workItems?.trashEntries()) ?? [];
    const events = (await this.options.events?.trashEntries()) ?? [];
    const milestones = (await this.options.milestones?.trashEntries()) ?? [];
    return [...notes, ...projects, ...tasks, ...events, ...milestones].sort(byLatest);
  }

  /**
   * Restores what `given` names, its identifier or where it was, in any case (UC-51 steps 2 and 3): a project under its
   * name and key, numbered when another project took them since; an issue with its issue project when that is in the
   * Trash (AF-04), or into the issue project `options.project` names when its own is gone for good (AF-05), refused as
   * WorkItems.restoreFromTrash says; else as Notes.restore does. The refusals are findTrashEntry's, and
   * TrashProjectNotNeededError for a project picked for an entry that goes back where it was.
   */
  async restore(given: string, options: RestoreOptions = {}): Promise<RestoredFromTrash> {
    const entry = findTrashEntry(await this.trashEntries(), given);
    if (options.project !== undefined && entry.task?.needsProject !== true && entry.milestone?.needsProject !== true) {
      throw new TrashProjectNotNeededError();
    }
    const milestones = this.options.milestones ?? null;
    if (entry.milestone !== undefined && milestones !== null) {
      const own = entry.milestone.project;
      const projectRestored = entry.milestone.withProject && own !== null && this.options.projects !== null;
      if (projectRestored) {
        await this.options.projects?.restoreFromTrash(own.id);
      }
      const restored = await milestones.restoreFromTrash(entry.id, options.project, undoneBy(options));
      const { project } = restored;
      return {
        id: entry.id,
        kind: entry.kind,
        from: entry.path,
        path: restored.milestone.title,
        trashedAt: restored.trashedAt,
        files: [],
        folders: [],
        renamed: [],
        milestone: {
          project: { id: project.id, name: project.name, key: project.key },
          projectRestored,
          moved: restored.moved,
        },
      };
    }
    const events = this.options.events ?? null;
    if (entry.event !== undefined && events !== null) {
      const { trashedAt } = await events.restoreFromTrash(entry.id);
      return {
        id: entry.id,
        kind: entry.kind,
        from: entry.path,
        path: entry.path,
        trashedAt,
        files: [],
        folders: [],
        renamed: [],
        event: entry.event,
      };
    }
    const workItems = this.options.workItems ?? null;
    if (entry.task !== undefined && workItems !== null) {
      const own = entry.task.project;
      const projectRestored = entry.task.withProject && own !== null && this.options.projects !== null;
      if (projectRestored) {
        await this.options.projects?.restoreFromTrash(own.id);
      }
      const restored = await workItems.restoreFromTrash(entry.id, options.project, undoneBy(options));
      const { project } = restored;
      return {
        id: entry.id,
        kind: entry.kind,
        from: entry.path,
        path: restored.task.title,
        trashedAt: restored.trashedAt,
        files: [],
        folders: [],
        renamed: [],
        task: {
          project: { id: project.id, name: project.name, key: project.key },
          column: restored.column,
          inbox: restored.inbox,
          issue: entry.task.issue,
          projectRestored,
          moved: restored.moved,
        },
      };
    }
    if (entry.project === undefined || this.options.projects === null) {
      return this.options.notes.restore(entry.id);
    }
    const { project, from, trashedAt } = await this.options.projects.restoreFromTrash(entry.id, undoneBy(options));
    return {
      id: entry.id,
      kind: entry.kind,
      from: from.name,
      path: project.name,
      trashedAt,
      files: [],
      folders: [],
      renamed: [],
      project: { kind: project.kind, key: project.key, fromKey: from.key },
    };
  }

  /** Deletes what `given` names permanently (UC-52 step 2), a project with every record of its entry. */
  async deletePermanently(given: string): Promise<DeletedPermanently> {
    return this.deleteEntry(findTrashEntry(await this.trashEntries(), given, 'delete'));
  }

  /** Empties the Trash (UC-52): every entry deleted permanently, as `deletePermanently` does each. */
  async emptyTrash(): Promise<DeletedPermanently[]> {
    const deleted: DeletedPermanently[] = [];
    for (const entry of await this.trashEntries()) {
      deleted.push(await this.deleteEntry(entry));
    }
    return deleted;
  }

  private deleteEntry(entry: TrashEntry): Promise<DeletedPermanently> {
    const events = this.options.events ?? null;
    if (entry.event !== undefined && events !== null) {
      return events.deleteFromTrash(entry.id);
    }
    const workItems = this.options.workItems ?? null;
    if (entry.task !== undefined && workItems !== null) {
      return workItems.deleteFromTrash(entry.id);
    }
    const milestones = this.options.milestones ?? null;
    if (entry.milestone !== undefined && milestones !== null) {
      return milestones.deleteFromTrash(entry.id);
    }
    return entry.project === undefined || this.options.projects === null
      ? this.options.notes.deletePermanently(entry.id)
      : this.options.projects.deleteFromTrash(entry.id);
  }
}
