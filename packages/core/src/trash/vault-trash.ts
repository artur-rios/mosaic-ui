import type { Events } from '../calendar/events';
import type { DeletedPermanently, Notes } from '../notes/notes';
import type { RestoredFromTrash } from '../notes/organize';
import type { Projects } from '../projects/projects';
import type { WorkItems } from '../projects/work-items';
import { findTrashEntry, type TrashEntry } from './trash';

// The vault's one Trash (UC-51, UC-52, FR-TR-02 to FR-TR-04): what the notes deleted (notes, drawings, files, folders,
// UC-50), the projects deleted (UC-31), the tasks deleted on their own (UC-33) and the calendar's events (UC-41), listed
// together, the latest first; an entry is found as findTrashEntry finds one, by its identifier or by where it was (a
// project by its name, a task or an event by its title), and restored or deleted permanently by what keeps it: a project
// by Projects, which restores its columns, views and counter with it, a task by WorkItems, which finds it its place, an
// event by Events, anything else by Notes.

export interface VaultTrashOptions {
  notes: Pick<Notes, 'trashEntries' | 'restore' | 'deletePermanently'>;
  /** The vault's projects; null where there are none (no vault of projects). */
  projects: Pick<Projects, 'trashEntries' | 'restoreFromTrash' | 'deleteFromTrash'> | null;
  /** The vault's work items, whose tasks deleted on their own the Trash holds (UC-33); absent or null without them. */
  workItems?: Pick<WorkItems, 'trashEntries' | 'restoreFromTrash' | 'deleteFromTrash'> | null;
  /** The calendar's events, which the Trash holds when deleted (UC-41 AF-02); absent or null without them. */
  events?: Pick<Events, 'trashEntries' | 'restoreFromTrash' | 'deleteFromTrash'> | null;
}

function byLatest(a: TrashEntry, b: TrashEntry): number {
  return b.trashedAt.getTime() - a.trashedAt.getTime() || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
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
    return [...notes, ...projects, ...tasks, ...events].sort(byLatest);
  }

  /**
   * Restores what `given` names, its identifier or where it was, in any case (UC-51 steps 2 and 3): a project under its
   * name and key, numbered when another project took them since, else as Notes.restore does. The refusals are
   * findTrashEntry's.
   */
  async restore(given: string): Promise<RestoredFromTrash> {
    const entry = findTrashEntry(await this.trashEntries(), given);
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
      const restored = await workItems.restoreFromTrash(entry.id);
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
        },
      };
    }
    if (entry.project === undefined || this.options.projects === null) {
      return this.options.notes.restore(entry.id);
    }
    const { project, from, trashedAt } = await this.options.projects.restoreFromTrash(entry.id);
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
    return entry.project === undefined || this.options.projects === null
      ? this.options.notes.deletePermanently(entry.id)
      : this.options.projects.deleteFromTrash(entry.id);
  }
}
