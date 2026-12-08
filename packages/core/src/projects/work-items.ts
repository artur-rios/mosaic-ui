import { AgentDeviceRefusedError } from '../accounts/errors';
import { isNotePath } from '../notes/entry-names';
import { systemClock, type Clock } from '../platform/clock';
import type { VaultStore } from '../storage/vault-store';
import type { ItemChangeInput } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import { randomUuid } from '../vault/content-keys';
import { AGENT_CANNOT_LINK_NOTES, AGENT_TASKS_IN_ITS_PROJECTS } from '../vault/project-content-keys';
import type { BoardWorkItems, ColumnWorkItem, SettledBoard } from './board-columns';
import type { HeldWorkItems, ProjectWorkItems, WorkItemsTarget } from './project-deletion';
import { ProjectNotFoundError } from './project-names';
import { changeRecord, DELETION_MARK, WORK_ITEM_KIND } from './project-records';
import type { BoardColumn, Project, ProjectBoard } from './projects';
import {
  checkTaskFields,
  LinkedNoteNotFoundError,
  TaskInboxNotFoundError,
  TaskProjectNotNormalError,
  type TaskFieldsInput,
} from './task-fields';
import { readWorkItemRecord, writeWorkItemRecord, type Subtask, type WorkItemRecord } from './work-item-records';

/** A task to create (UC-32 step 2): its details, the notes it links to and its project. */
export interface CreateTask extends TaskFieldsInput {
  /** The project's key or identifier: a normal project, or the Inbox when absent (FR-TK-01). */
  project?: string;
  /** The notes it links to (FR-TK-06), each by its path in the vault, `.md` or not. */
  links?: readonly string[];
}

/** A link from a task to a note (FR-TK-06): the note's item, and where it is in the vault now; null while it is not. */
export interface TaskLink {
  noteId: string;
  path: string | null;
}

/** A task as the boards and the CLI show it (§4.11). */
export interface Task {
  id: string;
  projectId: string;
  /** The column it shows in: the one it names, or where that one went when it was removed (UC-30). */
  columnId: string;
  position: number;
  title: string;
  description: string | null;
  /** YYYY-MM-DD, a day of the calendar in no time zone. */
  startDate: string | null;
  dueDate: string | null;
  /** HH:MM on the due date. */
  dueTime: string | null;
  tags: string[];
  estimate: number | null;
  /** Whether it is done: in its board's last column (FR-TK-11). */
  done: boolean;
  completedAt: number | null;
  createdAt: number;
  /** By the note's path, the missing ones last. */
  links: TaskLink[];
  subtasks: Subtask[];
}

/** A column of a board with its tasks, first to last. */
export interface TaskColumn extends BoardColumn {
  tasks: Task[];
}

/** A project's board with its tasks in their columns (UC-32 to UC-34). */
export interface TaskBoard extends Omit<ProjectBoard, 'columns'> {
  columns: TaskColumn[];
}

/** What the work items need of the projects: listing them and their boards (Projects). */
export interface WorkItemProjects {
  list(): Promise<Project[]>;
  get(keyOrId: string): Promise<Project | null>;
  board(keyOrId: string): Promise<ProjectBoard | null>;
  settledColumns(projectId: string): Promise<SettledBoard>;
}

export interface WorkItemsOptions {
  items: () => Promise<{
    ofKind(kind: string): Promise<LocalItem[]>;
    itemAt(path: string): Promise<string | null>;
    files(): Promise<{ path: string; itemId: string }[]>;
  }>;
  /** What saves the work items: the SyncEngine. */
  sync: { save(change: ItemChangeInput): Promise<LocalItem> };
  /** The vault's projects, which hold the work items: they ask the work items back through `board` and `project`. */
  projects: () => WorkItemProjects;
  /** Refuses an agent device what it may not do (§7): ProjectContentKeys. */
  keys: { requireFullDevice(refusal: string): Promise<void> };
  /** The vault folder, where linked notes are: a note another app wrote becomes an item so a task can name it. */
  vault?: () => Promise<VaultStore>;
  clock?: Clock;
  newId?: () => string;
}

/** A work item's record as this device holds it, out of the Trash. */
interface Held {
  item: LocalItem;
  record: WorkItemRecord;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** By position in the column, then by id (§4.11 WorkItem.Position). */
function byPosition(a: Held, b: Held): number {
  return a.record.position - b.record.position || byText(a.item.itemId, b.item.itemId);
}

/** The path of the note a link names: without a leading slash, with `.md` when it has none. */
export function linkedNotePath(given: string): string {
  const path = given.trim().replace(/^\/+/u, '');
  return isNotePath(path) ? path : `${path}.md`;
}

/**
 * The vault's work items (UC-32; issues with UC-61): each a record of its project (work-item-records.ts), encrypted with
 * the project's content key. It creates tasks, in the chosen normal project or the Inbox, at the end of the board's
 * first column (FR-TK-01 to FR-TK-07), lists them in their boards, and answers the projects through the seams they ask
 * work items through: `board` (UC-30's BoardWorkItems) and `project` (UC-31's ProjectWorkItems).
 */
export class WorkItems {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private creating: Promise<unknown> = Promise.resolve();

  /** The boards' work items as their columns need them (UC-30): what Projects takes as `workItems`. */
  readonly board: BoardWorkItems;

  /** The projects' work items as deleting a project needs them (UC-31): what Projects takes as `projectWorkItems`. */
  readonly project: ProjectWorkItems;

  constructor(private readonly options: WorkItemsOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
    this.board = {
      of: (projectId) => this.columnItems(projectId),
      move: (projectId, ids, columnId, board) => this.moveInBoard(projectId, ids, columnId, board.lastColumnId),
      // AF-04 of UC-30, which column is last changing: the tasks done and reopened by it, and the issues closed and
      // reopened, come with UC-34, UC-36 and UC-63. Until then nothing changes, and a task keeps its state where it is.
      lastColumnChanged: () => Promise.resolve(),
    };
    this.project = {
      held: (projectId) => this.heldBy(projectId),
      move: (projectId, to) => this.moveToProject(projectId, to),
      trash: (projectId, trashedAt) => this.trashWith(projectId, trashedAt),
      trashedWith: (projectId, trashedAt) => this.trashedWith(projectId, trashedAt),
      open: () => this.openCounts(),
    };
  }

  /**
   * Creates a task (UC-32 step 3): its details checked, each refusal the TaskFieldError of its field (AF-01 to AF-03,
   * AF-05); its project the normal project `project` names (ProjectNotFoundError without one; TaskProjectNotNormalError
   * for an issue project), or the Inbox; its links to notes there now (LinkedNoteNotFoundError naming the first missing,
   * which the app offers to create, AF-04). It goes after the last work item of the project's first column, encrypted
   * with the project's content key, and syncs. An agent device creates tasks in its projects only, which are all it
   * holds: without a project, in the Inbox only when it is one of them; and links no note, which it cannot read
   * (AgentDeviceRefusedError). One at a time, so two never take one place.
   */
  createTask(input: CreateTask): Promise<Task> {
    const next = this.creating.then(
      () => this.createNow(input),
      () => this.createNow(input),
    );
    this.creating = next.catch(() => undefined);
    return next;
  }

  private async createNow(input: CreateTask): Promise<Task> {
    const fields = checkTaskFields(input);
    const full = await this.onFullDevice();
    const links = input.links ?? [];
    if (!full && links.length > 0) {
      throw new AgentDeviceRefusedError(AGENT_CANNOT_LINK_NOTES);
    }
    const project = await this.projectFor(input.project, full);
    const notes = await this.notesFor(links);
    const settled = await this.options.projects().settledColumns(project.id);
    const first = settled.columns[0];
    if (first === undefined) {
      throw new ProjectNotFoundError();
    }
    const at = this.clock.now().getTime();
    const record: WorkItemRecord = {
      kind: 'Task',
      project: project.id,
      column: first.id,
      position: this.endOf(await this.heldIn(project.id), settled, first.id),
      ...fields,
      completedAt: null,
      createdAt: at,
      links: [...new Set(notes)],
      subtasks: fields.subtasks.map((text, position) => ({ id: this.newId(), text, done: false, position })),
    };
    const item = await this.options.sync.save({
      itemId: this.newId(),
      kind: WORK_ITEM_KIND,
      name: WORK_ITEM_KIND,
      contentKeyId: project.contentKeyId,
      body: writeWorkItemRecord(record, at),
    });
    // As read back, so it is what every device reads of it.
    return this.taskOf({ item, record: readWorkItemRecord(item.body) ?? record }, settled, await this.notePaths());
  }

  /**
   * The tasks of the project with the key or identifier `keyOrId`, column by column, first to last, each in its place;
   * of every project when absent, the projects in their order (the Inbox first). ProjectNotFoundError without it.
   */
  async tasks(keyOrId?: string): Promise<Task[]> {
    const projects = this.options.projects();
    let list: Project[];
    if (keyOrId === undefined) {
      list = await projects.list();
    } else {
      const project = await projects.get(keyOrId);
      if (project === null) {
        throw new ProjectNotFoundError();
      }
      list = [project];
    }
    const paths = await this.notePaths();
    const tasks: Task[] = [];
    for (const project of list) {
      const settled = await projects.settledColumns(project.id);
      for (const column of settled.columns) {
        tasks.push(
          ...this.shownIn(await this.heldIn(project.id), settled, column.id).map((held) =>
            this.taskOf(held, settled, paths),
          ),
        );
      }
    }
    return tasks;
  }

  /** The board of the project with the key or identifier `keyOrId` with its tasks in their columns; null without it. */
  async taskBoard(keyOrId: string): Promise<TaskBoard | null> {
    const projects = this.options.projects();
    const board = await projects.board(keyOrId);
    if (board === null) {
      return null;
    }
    const settled = await projects.settledColumns(board.project.id);
    const held = await this.heldIn(board.project.id);
    const paths = await this.notePaths();
    return {
      ...board,
      columns: board.columns.map((column) => ({
        ...column,
        tasks: this.shownIn(held, settled, column.id).map((each) => this.taskOf(each, settled, paths)),
      })),
    };
  }

  /** Whether this is a full device; an agent device is not (§7). */
  private async onFullDevice(): Promise<boolean> {
    try {
      await this.options.keys.requireFullDevice(AGENT_TASKS_IN_ITS_PROJECTS);
      return true;
    } catch (error) {
      if (error instanceof AgentDeviceRefusedError) {
        return false;
      }
      throw error;
    }
  }

  /** The project a new task goes to: the normal project `given` names, or the Inbox (FR-TK-01). */
  private async projectFor(given: string | undefined, full: boolean): Promise<Project> {
    const projects = this.options.projects();
    if (given !== undefined) {
      const project = await projects.get(given);
      if (project === null) {
        throw new ProjectNotFoundError();
      }
      if (project.kind !== 'Normal') {
        throw new TaskProjectNotNormalError();
      }
      return project;
    }
    const inbox = (await projects.list()).find((project) => project.inbox);
    if (inbox === undefined) {
      // An agent device holds the Inbox only when it is one of its projects.
      if (!full) {
        throw new AgentDeviceRefusedError(AGENT_TASKS_IN_ITS_PROJECTS);
      }
      throw new TaskInboxNotFoundError();
    }
    return inbox;
  }

  /**
   * The item ids of the notes at `paths` (FR-TK-06): a note another app wrote there becomes an item, as a pin's does
   * (UC-24), so the link can name it. LinkedNoteNotFoundError for the first that is not in the vault (AF-04).
   */
  private async notesFor(paths: readonly string[]): Promise<string[]> {
    if (paths.length === 0) {
      return [];
    }
    const vault = await this.options.vault?.();
    const items = await this.options.items();
    const ids: string[] = [];
    for (const given of paths) {
      const path = linkedNotePath(given);
      if (vault === undefined || given.trim() === '' || (await vault.stat(path)) === null) {
        throw new LinkedNoteNotFoundError(given.trim());
      }
      ids.push(
        (await items.itemAt(path)) ??
          (await this.options.sync.save({ kind: 'note', name: path, body: await vault.read(path) })).itemId,
      );
    }
    return ids;
  }

  /** Where each note in the vault folder is, by its item id. */
  private async notePaths(): Promise<Map<string, string>> {
    const files = await (await this.options.items()).files();
    return new Map(files.filter(({ path }) => isNotePath(path)).map(({ path, itemId }) => [itemId, path]));
  }

  /** The work items out of the Trash this version reads, of every project. */
  private async held(): Promise<Held[]> {
    const held: Held[] = [];
    for (const item of await (await this.options.items()).ofKind(WORK_ITEM_KIND)) {
      const record = item.trashedAt === null && item.deleting !== true ? readWorkItemRecord(item.body) : null;
      if (record !== null) {
        held.push({ item, record });
      }
    }
    return held;
  }

  /** The work items of the project `projectId` out of the Trash. */
  private async heldIn(projectId: string): Promise<Held[]> {
    return (await this.held()).filter(({ record }) => record.project === projectId);
  }

  /** Those of `held` that show in the column `columnId` of `settled`, in their order. */
  private shownIn(held: readonly Held[], settled: SettledBoard, columnId: string): Held[] {
    return held.filter(({ record }) => settled.columnOf(record.column) === columnId).sort(byPosition);
  }

  /** The position after the last of `held` showing in the column `columnId`: 0 in an empty one. */
  private endOf(held: readonly Held[], settled: SettledBoard, columnId: string): number {
    const shown = this.shownIn(held, settled, columnId);
    return shown.length === 0 ? 0 : Math.max(...shown.map(({ record }) => record.position)) + 1;
  }

  private taskOf({ item, record }: Held, settled: SettledBoard, paths: ReadonlyMap<string, string>): Task {
    const links = record.links
      .map((noteId) => ({ noteId, path: paths.get(noteId) ?? null }))
      .sort((a, b) =>
        a.path === null || b.path === null ? Number(a.path === null) - Number(b.path === null) : byText(a.path, b.path),
      );
    return {
      id: item.itemId,
      projectId: record.project,
      columnId: settled.columnOf(record.column) ?? record.column,
      position: record.position,
      title: record.title,
      description: record.description,
      startDate: record.startDate,
      dueDate: record.dueDate,
      dueTime: record.dueTime,
      tags: record.tags,
      estimate: record.estimate,
      done: record.completedAt !== null,
      completedAt: record.completedAt,
      createdAt: record.createdAt,
      links,
      subtasks: record.subtasks,
    };
  }

  /** Saves `changes` to the work item `held`, as it was read, at this device's time: ItemChangedError when changed since. */
  private async change(held: Held, changes: Record<string, unknown>, extra: Partial<ItemChangeInput> = {}) {
    const { item } = held;
    await this.options.sync.save({
      itemId: item.itemId,
      kind: item.kind,
      name: item.name,
      contentKeyId: item.contentKeyId,
      body: changeRecord(item.body, changes, this.clock.now().getTime()),
      expectedBody: item.body,
      ...extra,
    });
  }

  // UC-30's seam ------------------------------------------------------------------------------------------------------

  private async columnItems(projectId: string): Promise<ColumnWorkItem[]> {
    return (await this.heldIn(projectId)).map(({ item, record }) => ({ id: item.itemId, columnId: record.column }));
  }

  /** `held` in the order their board shows them: by the column they show in, first to last, then by position. */
  private inBoardOrder(held: readonly Held[], settled: SettledBoard): Held[] {
    const order = new Map(settled.columns.map((column, index) => [column.id, index]));
    const place = ({ record }: Held) => order.get(settled.columnOf(record.column) ?? '') ?? Infinity;
    return [...held].sort((a, b) => place(a) - place(b) || byPosition(a, b));
  }

  /**
   * Moves the work items `ids` of the project to the end of the column `columnId`, keeping their order (UC-30 step 3,
   * settling a removed column): a task entering the last column `lastColumnId` is done from now, and one out of it is
   * open again (FR-TK-11, FR-TK-12, §4.11 CompletedAt), as UC-34 will move a card.
   */
  private async moveInBoard(projectId: string, ids: readonly string[], columnId: string, lastColumnId: string) {
    const held = await this.heldIn(projectId);
    const settled = await this.options.projects().settledColumns(projectId);
    const staying = held.filter(({ item }) => !ids.includes(item.itemId));
    let position = this.endOf(staying, settled, columnId);
    const now = this.clock.now().getTime();
    for (const each of this.inBoardOrder(
      held.filter(({ item }) => ids.includes(item.itemId)),
      settled,
    )) {
      const completedAt = columnId === lastColumnId ? (each.record.completedAt ?? now) : null;
      await this.change(each, { column: columnId, position, completedAt });
      position += 1;
    }
  }

  // UC-31's seam ------------------------------------------------------------------------------------------------------

  private async heldBy(projectId: string): Promise<HeldWorkItems> {
    return { workItems: (await this.heldIn(projectId)).length, milestones: 0 };
  }

  /**
   * Moves the project's work items to `to` (UC-31 step 3): the tasks to the end of the Inbox's first column, in the
   * order the deleted board showed them, each saved under the Inbox's content key (FR-VK-15) and open there, as it is out
   * of the last column (FR-TK-12).
   */
  private async moveToProject(projectId: string, to: WorkItemsTarget): Promise<void> {
    const projects = this.options.projects();
    const from = await projects.settledColumns(projectId);
    const target = await projects.settledColumns(to.projectId);
    let position = this.endOf(await this.heldIn(to.projectId), target, to.firstColumnId);
    for (const each of this.inBoardOrder(await this.heldIn(projectId), from)) {
      const completedAt = to.firstColumnId === to.lastColumnId ? each.record.completedAt : null;
      await this.change(
        each,
        { project: to.projectId, column: to.firstColumnId, position, completedAt },
        { contentKeyId: to.contentKeyId },
      );
      position += 1;
    }
  }

  /** Puts the project's work items in the Trash with it, at its time and marked with it (UC-31 step 3). */
  private async trashWith(projectId: string, trashedAt: Date): Promise<void> {
    const at = trashedAt.getTime();
    for (const each of await this.heldIn(projectId)) {
      await this.options.sync.save({
        itemId: each.item.itemId,
        kind: each.item.kind,
        name: each.item.name,
        contentKeyId: each.item.contentKeyId,
        body: changeRecord(each.item.body, { [DELETION_MARK]: at }, at),
        trashedAt,
        expectedBody: each.item.body,
      });
    }
  }

  private async trashedWith(projectId: string, trashedAt: Date): Promise<string[]> {
    const at = trashedAt.getTime();
    return (await (await this.options.items()).ofKind(WORK_ITEM_KIND))
      .filter((item) => item.deleting !== true && item.trashedAt?.getTime() === at)
      .filter((item) => readWorkItemRecord(item.body)?.project === projectId)
      .map((item) => item.itemId);
  }

  private async openCounts(): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const { record } of await this.held()) {
      if (record.completedAt === null) {
        counts.set(record.project, (counts.get(record.project) ?? 0) + 1);
      }
    }
    return counts;
  }
}
