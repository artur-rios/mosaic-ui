import {
  AgentDeviceRefusedError,
  arrangeView,
  ColumnNameRequiredError,
  ColumnNameTakenError,
  isMosaicError,
  VaultLockedError,
  ViewFieldError,
  type ArrangedView,
  type CloseReason,
  type DeleteProject,
  type EditTask,
  type EditView,
  type Milestones,
  type Project,
  type ProjectBoard,
  type ProjectDeletion,
  type Projects,
  type ProjectView,
  type ProjectViews,
  type RenameProject,
  type RoadmapPlace,
  type TableField,
  type Task,
  type TaskBoard,
  type ViewField,
  type WorkItems,
  WORK_ITEM_KIND,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { projectProblemOf, type ProjectFormProblem, type ProjectsSyncSource } from './projects-store';
import { taskProblemOf } from './task-edit-store';
import { milestoneProblemOf } from './milestones-store';

/**
 * A task that came back on its own (UC-33): deleted here while another device changed it, the change winning (FR-SY-27),
 * or deleted permanently there while this device's change waited, kept as a new task (FR-SY-28).
 */
export interface TaskCameBack {
  title: string;
  projectName: string;
  /** The device whose change brought it back. */
  by: string;
}

/**
 * A task moved on the board (UC-34), as the screen says it: the column it is in now, its place there, 1 for the first, of
 * how many, whether it became done ('done'), was reopened ('reopened') or kept its state (null), an issue's close reason
 * now (UC-63), and, a repeating task made done, its next occurrence in the first column and its due date (UC-36); null
 * otherwise.
 */
export interface TaskMoved {
  taskId: string;
  title: string;
  columnName: string;
  place: number;
  of: number;
  /** For an issue, 'done' is closed, and 'reopened' open again (UC-63); 'reason', a closed issue's reason changed. */
  state: 'done' | 'reopened' | 'reason' | null;
  /** Why an issue is closed now: closed as *completed* by a move into the last column (AF-01); null when open, and for a task. */
  closeReason: CloseReason | null;
  next: { taskId: string; dueDate: string } | null;
}

/** Why a board is not shown, in the terms the screen speaks. */
export type BoardProblem = { kind: 'not-found' } | { kind: 'locked' } | { kind: 'unavailable' };

/** A change of a board's columns (UC-30). */
export type ColumnAction = 'add' | 'rename' | 'move' | 'remove';

/**
 * Why a change of the board's columns was refused (UC-30 AF-01 to AF-03): the change, the column it was of (null for
 * adding one), and what to say, by the field it is about (the name), or of the board.
 */
export interface ColumnProblem {
  action: ColumnAction;
  columnId: string | null;
  field: 'name' | null;
  message: string;
}

/** A change of a project's views (UC-66). */
export type ViewAction = 'add' | 'rename' | 'type' | 'edit' | 'delete';

/**
 * Why a change of the project's views was refused (UC-66 AF-01 to AF-03): the change, the view it was of (null for
 * adding one), and what to say, by the field it is about, or of the views.
 */
export interface ViewProblem {
  action: ViewAction;
  viewId: string | null;
  field: ViewField | null;
  message: string;
}

/**
 * What a table's cell saves (UC-67 step 3): the work item's fields, the very edit its detail makes (UC-33, UC-62); the
 * column it moves to, the very move the board makes (UC-34), to the end of that column; a task ticked or unticked, as a
 * list's Done box does (UC-34 AF-01, AF-02); or an issue closed with its reason, or reopened (null), as its detail does
 * (UC-63).
 */
export type CellChange = { changes: EditTask } | { column: string } | { done: boolean } | { close: CloseReason | null };

/** Why a table's cell was not saved (UC-67 AF-01): the work item, the field of the cell's column, and what to say. */
export interface CellProblem {
  taskId: string;
  field: TableField;
  message: string;
}

/**
 * A milestone an issue project's views and table offer (UC-65, UC-66): its title, and whether it is closed; and its due
 * date, where a roadmap draws its marker (UC-68), or null.
 */
export interface MilestoneOption {
  id: string;
  title: string;
  closed: boolean;
  dueDate: string | null;
}

/** The dates a roadmap gives a work item (UC-68): each given is set, null clearing it; each absent one stays. */
export interface ItemDates {
  startDate?: string | null;
  dueDate?: string | null;
}

/** Why a roadmap's change of dates was refused (UC-68): the work item's or milestone's id, and what to say. */
export interface RoadmapProblem {
  id: string;
  message: string;
}

export interface BoardState {
  /** Whether there are projects here: not without a vault to sync, until UC-54. */
  available: boolean;
  /** The key the board was last opened by; null before. */
  opened: string | null;
  /** The board open, once read; null before, or when it is not shown. */
  board: ProjectBoard | null;
  /** The board's tasks by the column they show in, each column's in their places (UC-32); none before it is read. */
  tasks: ReadonlyMap<string, readonly Task[]>;
  /**
   * The completed focus sessions of each task, by its id, counted against its estimate (UC-47 step 3, FR-PO-11); null
   * when this device cannot count them (no Pomodoro).
   */
  focusCounts: ReadonlyMap<string, number> | null;
  problem: BoardProblem | null;
  /** Whether the open project is being renamed. */
  renaming: boolean;
  /** Why the open project was not renamed (UC-29 AF-01, AF-02), by its field, or of the device. */
  renameProblem: ProjectFormProblem | null;
  /**
   * Opens the board of the project with the key `key` (UC-28 step 4). The board open stays on screen while it is read
   * again when its project has that key now, as once it was given it.
   */
  open: (key: string) => Promise<void>;
  /** Reads the board open again, as after a task was created on it (UC-32). */
  refresh: () => Promise<void>;
  /**
   * Renames the open project, gives it another key, or both (UC-29), then reads its board again; answers the project, or
   * null when refused, saying why.
   */
  rename: (changes: RenameProject) => Promise<Project | null>;
  /** The rename was given up: its refusal is no longer said. */
  clearRenameProblem: () => void;
  /** Whether a change of the board's columns is being saved. */
  changingColumns: boolean;
  /** Why the last change of the board's columns was refused. */
  columnProblem: ColumnProblem | null;
  /** Adds a column named `name` before the last one (UC-30 step 1, FR-PJ-05); answers whether it was added. */
  addColumn: (name: string) => Promise<boolean>;
  /** Renames the column `columnId` (step 1, FR-PJ-06); answers whether it was renamed. */
  renameColumn: (columnId: string, name: string) => Promise<boolean>;
  /** Moves the column `columnId` to `index`, 0 for the first (step 1, FR-PJ-07); answers whether it moved. */
  moveColumn: (columnId: string, index: number) => Promise<boolean>;
  /**
   * Removes the column `columnId`, its work items moved first to `moveTo`, or the column to its left (right for the
   * first) when absent (step 3, FR-PJ-08); answers whether it was removed.
   */
  removeColumn: (columnId: string, moveTo?: string) => Promise<boolean>;
  /** The change was given up: its refusal is no longer said. */
  clearColumnProblem: () => void;
  /** What deleting the open project asks (UC-31 step 2): what it holds and where that can go; null when not asked. */
  deletion: ProjectDeletion | null;
  /** Whether the open project is being deleted. */
  deleting: boolean;
  /** Why the open project cannot be deleted, or was not (AF-01, AF-05). */
  deleteProblem: string | null;
  /** Asks to delete the open project (step 1): reads what it holds, or says why it cannot be deleted. */
  askDelete: () => Promise<void>;
  /**
   * Deletes the open project to the Trash, its work items going as `choice` says (steps 2 and 3); answers the Inbox's
   * key, whose board opens next (null without an Inbox here yet), or null when refused, saying why.
   */
  deleteProject: (choice: DeleteProject) => Promise<{ inbox: string | null } | null>;
  /** The deletion was given up (AF-03): nothing changed, and nothing of it is said. */
  cancelDelete: () => void;
  /** Whether a task is being moved (UC-34). */
  movingTask: boolean;
  /** The task moved last, where it went (UC-34); null before, and once another board opens. */
  taskMoved: TaskMoved | null;
  /** Why the last move of a task was not made. */
  moveProblem: string | null;
  /**
   * Moves the task `taskId` to the column `columnId` of the board open, at `index` among its other tasks, 0 for the
   * first, or the end when absent (UC-34 steps 2 and 3, FR-TK-10): done in the last column, open in any other. Answers
   * whether it moved; refused, it says why.
   */
  moveTask: (taskId: string, columnId: string, index?: number) => Promise<boolean>;
  /**
   * Ticks the task `taskId`, to the end of the last column, or unticks it, to the end of the first (AF-01, AF-02); an
   * issue so is closed as *completed* from its card, or reopened (UC-63).
   */
  setTaskDone: (taskId: string, done: boolean) => Promise<boolean>;
  /** Whether a task is being added to today or removed from it (UC-39). */
  planningTask: boolean;
  /** Why the last change of a task's plan was not made. */
  planProblem: string | null;
  /**
   * Adds the task `taskId` to today from its card, or removes it (UC-39 steps 1 to 3), then reads the board again;
   * answers whether it was done, saying why not.
   */
  setTaskPlanned: (taskId: string, planned: boolean) => Promise<boolean>;
  /** The tasks that came back on their own since the notice was last dismissed, each once (UC-33). */
  tasksCameBack: TaskCameBack[];
  /** The notice of the tasks that came back was dismissed. */
  clearTasksCameBack: () => void;
  /** The project's views, first to last (UC-66 step 1); none before the board is read, or without views here. */
  views: readonly ProjectView[];
  /**
   * The view shown (UC-66 steps 1 and 3): the one picked here, or the one the project opens on, the one last shown on
   * this device or its first (FR-VW-08); null before it is read, or without views here, the board then shown whole.
   */
  activeView: ProjectView | null;
  /** The board's work items as the view shown arranges them (step 3, FR-TK-09); null without a view. */
  arranged: ArrangedView<Task> | null;
  /**
   * An issue project's milestones, which a view's filter offers (FR-VW-05) and a table's milestone cell its open ones
   * (UC-67); none for a normal project.
   */
  milestoneOptions: readonly MilestoneOption[];
  /** Whether a change of the project's views is being saved. */
  changingView: boolean;
  /** Why the last change of the project's views was refused. */
  viewProblem: ViewProblem | null;
  /** Shows the view `viewId`, the one the project opens on here next (FR-VW-08). */
  showView: (viewId: string) => Promise<void>;
  /** Adds a view named `name` of `type` and shows it (step 2); answers whether it was added, saying why not (AF-01, AF-03). */
  addView: (name: string, type: string) => Promise<boolean>;
  /** Renames the view `viewId` (step 4, AF-03); answers whether it was renamed. */
  renameView: (viewId: string, name: string) => Promise<boolean>;
  /** Gives the view `viewId` another type, its filters, sorting and grouping kept (step 4, FR-VW-04). */
  setViewType: (viewId: string, type: string) => Promise<boolean>;
  /** Sets the view `viewId`'s filters, sorting, grouping or table fields (step 3, FR-VW-05); answers whether it saved them. */
  editView: (viewId: string, changes: EditView) => Promise<boolean>;
  /** Deletes the view `viewId` (step 4), the project showing the one it opens on next; refused at its last (AF-02). */
  deleteView: (viewId: string) => Promise<boolean>;
  /** The change was given up: its refusal is no longer said. */
  clearViewProblem: () => void;
  /** Whether a table's cell is being saved (UC-67). */
  savingCell: boolean;
  /** Why the last cell saved was refused (AF-01); null when it was saved, and once another is edited. */
  cellProblem: CellProblem | null;
  /**
   * Saves the cell of the work item `taskId` in the column of `field` (UC-67 steps 2 and 3): `change` made as its detail
   * edits it, or as the board moves it, a task moved into the last column done and an issue closed (UC-34, UC-63), then
   * reads the board again. One at a time; answers whether it was saved, a refusal said of the cell (AF-01), the work
   * item keeping its old value.
   */
  editCell: (taskId: string, field: TableField, change: CellChange) => Promise<boolean>;
  /** A refused cell's value was edited again, or given up: its refusal is no longer said. */
  clearCellProblem: () => void;
  /** Whether a roadmap's change of dates is being saved, or waits to be (UC-68). */
  savingDates: boolean;
  /** Why the last change of dates on the roadmap was refused; null when it was saved. */
  roadmapProblem: RoadmapProblem | null;
  /**
   * Gives the work item `taskId` the dates `dates` from the roadmap (UC-68 steps 2 and 3): the very edit its detail and a
   * table's cell make (UC-33, UC-62, UC-67), so the fields are checked, its history recorded and a repeating task's rule
   * kept to its due date, the due time kept; then reads the board again. Changes asked while one is saved wait for it, in
   * turn. Answers whether it was saved, a refusal said, the work item keeping its old dates.
   */
  setItemDates: (taskId: string, dates: ItemDates) => Promise<boolean>;
  /** Gives the milestone `milestoneId` the due date `dueDate` from its marker (UC-68 step 2): its own edit (UC-65). */
  setMilestoneDue: (milestoneId: string, dueDate: string) => Promise<boolean>;
  /** Where the roadmap shown was left on this device, its zoom and first day (UC-68 AF-02); null for none, or no roadmap. */
  roadmapPlace: RoadmapPlace | null;
  /** Keeps on this device where the roadmap `viewId` was left (AF-02); one it cannot keep is left all the same. */
  keepRoadmapPlace: (viewId: string, place: RoadmapPlace) => Promise<void>;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface BoardStoreOptions {
  projects: (() => Projects) | null;
  /** The projects' tasks (UC-32): a board shows none without them. */
  workItems?: (() => WorkItems) | null;
  sync: ProjectsSyncSource | null;
  /** A task was added to today or removed from it here (UC-39): the dashboard reads its lists again. */
  onPlanned?: () => void;
  /** The completed focus sessions of each work item (UC-47): PomodoroSessions.focusCounts; none without Pomodoro. */
  focusCounts?: (() => Promise<ReadonlyMap<string, number>>) | null;
  /** The projects' views (UC-66): without them, a board is shown whole, as its Board view. */
  views?: (() => ProjectViews) | null;
  /** The issue projects' milestones (UC-65), which a view's filter offers by title. */
  milestones?: (() => Milestones) | null;
  /**
   * A work item was changed from a table's cell (UC-67) or on a roadmap (UC-68): what else shows it reads it again, as
   * after its detail.
   */
  onTaskChanged?: (task: Task) => void;
  /** A milestone's due date was changed on a roadmap (UC-68): what shows milestones reads them again. */
  onMilestoneChanged?: () => void;
}

const RENAMING = {
  locked: "The vault's keys are not on this device: unlock the vault to rename a project.",
  unavailable: 'The project cannot be renamed right now. Try again.',
};

const DELETING = {
  locked: "The vault's keys are not on this device: unlock the vault to delete a project.",
  unavailable: 'The project cannot be deleted right now. Try again.',
};

/** What to say of `error`, a refusal of deleting a project. */
function deleteProblemOf(error: unknown): string {
  if (error instanceof VaultLockedError) {
    return DELETING.locked;
  }
  return isMosaicError(error) ? error.message : DELETING.unavailable;
}

const CHANGING_COLUMNS = {
  locked: "The vault's keys are not on this device: unlock the vault to change the board's columns.",
  unavailable: "The board's columns cannot be changed right now. Try again.",
};

/** What to say of `error`, a refusal of a change of `action` to the column `columnId` (null when adding one). */
function columnProblemOf(error: unknown, action: ColumnAction, columnId: string | null): ColumnProblem {
  const at = { action, columnId };
  if (error instanceof ColumnNameRequiredError || error instanceof ColumnNameTakenError) {
    return { ...at, field: 'name', message: error.message };
  }
  if (error instanceof AgentDeviceRefusedError) {
    return { ...at, field: null, message: error.message };
  }
  if (error instanceof VaultLockedError) {
    return { ...at, field: null, message: CHANGING_COLUMNS.locked };
  }
  return { ...at, field: null, message: isMosaicError(error) ? error.message : CHANGING_COLUMNS.unavailable };
}

const MOVING = {
  locked: "The vault's keys are not on this device: unlock the vault to move a task.",
  unavailable: 'The task cannot be moved right now. Try again.',
};

/** What to say of `error`, a refusal of moving a task. */
function moveProblemOf(error: unknown): string {
  if (error instanceof VaultLockedError) {
    return MOVING.locked;
  }
  return isMosaicError(error) ? error.message : MOVING.unavailable;
}

const PLANNING = {
  locked: "The vault's keys are not on this device: unlock the vault to plan a task.",
  unavailable: 'The task cannot be planned right now. Try again.',
};

/** What to say of `error`, a refusal of adding a task to today or removing it. */
function planProblemOf(error: unknown): string {
  if (error instanceof VaultLockedError) {
    return PLANNING.locked;
  }
  return isMosaicError(error) ? error.message : PLANNING.unavailable;
}

const CHANGING_VIEWS = {
  locked: "The vault's keys are not on this device: unlock the vault to change the project's views.",
  unavailable: "The project's views cannot be changed right now. Try again.",
};

/** What to say of `error`, a refusal of a change of `action` to the view `viewId` (null when adding one). */
function viewProblemOf(error: unknown, action: ViewAction, viewId: string | null): ViewProblem {
  const at = { action, viewId };
  if (error instanceof ViewFieldError) {
    return { ...at, field: error.field, message: error.message };
  }
  if (error instanceof VaultLockedError) {
    return { ...at, field: null, message: CHANGING_VIEWS.locked };
  }
  return { ...at, field: null, message: isMosaicError(error) ? error.message : CHANGING_VIEWS.unavailable };
}

const NO_TASKS: ReadonlyMap<string, readonly Task[]> = new Map();

/** What a board shows of its views before they are read, or without them. */
const NO_VIEWS = { views: [], activeView: null, arranged: null, milestoneOptions: [], roadmapPlace: null } as const;

interface ViewsRead {
  views: readonly ProjectView[];
  activeView: ProjectView | null;
  arranged: ArrangedView<Task> | null;
  milestoneOptions: readonly MilestoneOption[];
  roadmapPlace: RoadmapPlace | null;
}

/** The tasks of `board` by the column they show in. */
function tasksByColumn(board: TaskBoard | null): ReadonlyMap<string, readonly Task[]> {
  return board === null ? NO_TASKS : new Map(board.columns.map((column) => [column.id, column.tasks]));
}

/**
 * A project's board on screen (UC-28 step 4): its columns, first to last, through its Board view, renaming its project
 * (UC-29), adding, renaming, moving and removing its columns (UC-30), deleting it to the Trash (UC-31), and its tasks'
 * cards in their columns (UC-32). Read again whenever a sync finished, by the project's identifier, so a board stays open when its project is
 * given another key on another device or settled under a numbered one, and shows the columns other devices changed.
 */
export function createBoardStore({
  projects,
  workItems = null,
  sync,
  onPlanned,
  focusCounts = null,
  views = null,
  milestones = null,
  onTaskChanged,
  onMilestoneChanged,
}: BoardStoreOptions): StoreApi<BoardState> {
  let readings = 0;
  let projectId: string | null = null;
  // The key of the board being opened, until its first read ends: a sync finishing meanwhile reads it again.
  let opening: string | null = null;
  // The view picked on this board; null until one is, the project then showing the one it opens on here (FR-VW-08).
  let viewId: string | null = null;

  /**
   * The views of `project`, the one shown (the one picked while it is still there, else the one the project opens on),
   * the work items of `tasks` as it arranges them, and the milestones its filter offers; none without views here, or
   * when they cannot be read, the board then shown whole.
   */
  async function readViews(project: Project, tasks: TaskBoard | null): Promise<ViewsRead> {
    if (views === null) {
      return NO_VIEWS;
    }
    try {
      const listed = await views().list(project.id);
      const activeView = listed.find((view) => view.id === viewId) ?? (await views().opening(project.id));
      const milestoneOptions =
        project.kind === 'Issue' && milestones !== null
          ? (await milestones().list(project.id)).map(({ id, title, closed, dueDate }) => ({
              id,
              title,
              closed,
              dueDate,
            }))
          : [];
      // Where a roadmap was left is this device's own setting: one it cannot read opens where it would at first.
      const roadmapPlace =
        activeView?.type === 'Roadmap'
          ? await views()
              .roadmapPlace(activeView.id)
              .catch(() => null)
          : null;
      return {
        views: listed,
        activeView,
        arranged: activeView === null || tasks === null ? null : arrangeView(activeView, tasks, project.kind),
        milestoneOptions,
        roadmapPlace,
      };
    } catch {
      return NO_VIEWS;
    }
  }
  // The tasks heard coming back on their own, by the device that changed them, until the sync that brought them finished.
  const heard = new Map<string, string>();

  /** Says which tasks the changes heard brought back: those out of the Trash now, each once, with their project. */
  async function sayTasksCameBack(): Promise<void> {
    if (workItems === null || projects === null || heard.size === 0) {
      return;
    }
    const records = [...heard];
    heard.clear();
    const came: TaskCameBack[] = [];
    for (const [itemId, by] of records) {
      const task = await workItems()
        .task(itemId)
        .catch(() => null);
      const project =
        task === null
          ? null
          : await projects()
              .get(task.projectId)
              .catch(() => null);
      if (task !== null && project !== null) {
        came.push({ title: task.title, projectName: project.name, by });
      }
    }
    if (came.length > 0) {
      store.setState((state) => ({
        tasksCameBack: [
          ...state.tasksCameBack.filter((each) => !came.some((one) => one.title === each.title)),
          ...came,
        ],
      }));
    }
  }

  /** The read started last, which shows the board once it ends: one started before it shows nothing. */
  let lastRead: Promise<unknown> = Promise.resolve();

  /**
   * Reads the board `keyOrId` and shows it, unless a later read started meanwhile, which shows its own. Answers what it
   * read either way, so a move says where its task went from the board read after it (UC-34), not from one a later read
   * has yet to replace; null when it read nothing.
   */
  function read(keyOrId: string): Promise<{ board: ProjectBoard; tasks: ReadonlyMap<string, readonly Task[]> } | null> {
    const reading = readOnce(keyOrId);
    lastRead = reading;
    return reading;
  }

  /**
   * Waits until the reads started so far end, the board shown by the last of them. A change read after it may find a
   * later read, such as a sync's, started meanwhile: what the board shows once that change ends is then that read's.
   */
  async function readsShown(): Promise<void> {
    let waited: Promise<unknown>;
    do {
      waited = lastRead;
      await waited;
    } while (waited !== lastRead);
  }

  async function readOnce(
    keyOrId: string,
  ): Promise<{ board: ProjectBoard; tasks: ReadonlyMap<string, readonly Task[]> } | null> {
    if (projects === null) {
      return null;
    }
    const reading = ++readings;
    try {
      const board = await projects().board(keyOrId);
      const tasks = board === null || workItems === null ? null : await workItems().taskBoard(board.project.id);
      // A device that cannot count them shows the estimates alone.
      const counts = focusCounts === null ? null : await focusCounts().catch(() => null);
      const shown = board === null ? NO_VIEWS : await readViews(board.project, tasks);
      const read = board === null ? null : { board, tasks: tasksByColumn(tasks) };
      if (reading !== readings) {
        return read;
      }
      projectId = board?.project.id ?? null;
      viewId = shown.activeView?.id ?? null;
      store.setState(
        read === null
          ? { board: null, tasks: NO_TASKS, focusCounts: null, problem: { kind: 'not-found' }, ...NO_VIEWS }
          : { board: read.board, tasks: read.tasks, focusCounts: counts, problem: null, ...shown },
      );
      return read;
    } catch (error) {
      if (reading === readings) {
        store.setState({
          board: null,
          tasks: NO_TASKS,
          ...NO_VIEWS,
          problem: error instanceof VaultLockedError ? { kind: 'locked' } : { kind: 'unavailable' },
        });
      }
      return null;
    }
  }

  /** The column changes asked for, each made once the one before it ends. */
  let columnChanges: Promise<unknown> = Promise.resolve();

  /**
   * Makes the change `work` of `action` to the board open, once the changes asked for before it end, then reads the
   * board again. A change asked for while another is being made waits for it, not dropped: the board shows a change
   * before its save ends, and a column dragged meanwhile must still move. A change is made on the board it was asked
   * on even if another board is open by then, which is left as it is: neither read again nor told of a refusal.
   */
  function changeColumns(
    action: ColumnAction,
    columnId: string | null,
    work: (service: Projects, id: string) => Promise<unknown>,
  ): Promise<boolean> {
    const id = projectId;
    if (projects === null || id === null) {
      return Promise.resolve(false);
    }
    const service = projects;
    store.setState({ changingColumns: true, columnProblem: null });
    const change = columnChanges.then(async () => {
      try {
        await work(service(), id);
        return true;
      } catch (error) {
        if (projectId === id) {
          store.setState({ columnProblem: columnProblemOf(error, action, columnId) });
        }
        return false;
      } finally {
        if (projectId === id) {
          await read(id);
        }
      }
    });
    columnChanges = change;
    void change.finally(() => {
      if (columnChanges === change) {
        store.setState({ changingColumns: false });
      }
    });
    return change;
  }

  /**
   * Makes the change `work` of `action` to the view `id` of the board open (null when adding one), then reads the board
   * again, showing the view `work` answers, or the one the project opens on when it answers null; refused, says why.
   */
  async function changeView(
    action: ViewAction,
    id: string | null,
    work: (service: ProjectViews, project: string) => Promise<string | null>,
  ): Promise<boolean> {
    const project = projectId;
    if (views === null || project === null || store.getState().changingView) {
      return false;
    }
    store.setState({ changingView: true, viewProblem: null });
    try {
      const shown = await work(views(), project);
      if (projectId === project) {
        viewId = shown;
      }
      return true;
    } catch (error) {
      if (projectId === project) {
        store.setState({ viewProblem: viewProblemOf(error, action, id) });
      }
      return false;
    } finally {
      store.setState({ changingView: false });
      if (projectId === project) {
        await read(project);
      }
    }
  }

  /**
   * Makes the move `work` of the task `taskId` on the board open, one at a time, then reads the board again and says
   * where the task went (UC-34), and the next occurrence a repeating task made done has (UC-36).
   */
  async function moveTaskBy(
    taskId: string,
    work: (service: WorkItems) => Promise<Task>,
    refused: (error: unknown) => void = (error) => {
      store.setState({ moveProblem: moveProblemOf(error) });
    },
  ): Promise<boolean> {
    const id = projectId;
    if (workItems === null || id === null || store.getState().movingTask) {
      return false;
    }
    store.setState({ movingTask: true, moveProblem: null });
    try {
      const before = await workItems().task(taskId);
      const task = await work(workItems());
      const next = task.done && before?.done === false ? await workItems().nextOccurrenceOf(taskId) : null;
      // What this read found, not the store's state: a later read (a sync coming in) may have started meanwhile, and
      // until it ends the store still shows the board from before the move.
      const { board, tasks } = (await read(id)) ?? store.getState();
      const column = tasks.get(task.columnId) ?? [];
      store.setState({
        taskMoved: {
          taskId,
          title: task.title,
          columnName: board?.columns.find((each) => each.id === task.columnId)?.name ?? '',
          place: column.findIndex((each) => each.id === taskId) + 1,
          of: column.length,
          state:
            before === null
              ? null
              : before.done !== task.done
                ? task.done
                  ? 'done'
                  : 'reopened'
                : task.done && before.closeReason !== task.closeReason
                  ? 'reason'
                  : null,
          closeReason: task.closeReason,
          next: next === null ? null : { taskId: next.id, dueDate: next.dueDate ?? '' },
        },
      });
      return true;
    } catch (error) {
      store.setState({ taskMoved: null });
      refused(error);
      await read(id);
      return false;
    } finally {
      store.setState({ movingTask: false });
    }
  }

  /** The roadmap's changes of dates asked for, each made once the one before it ends (UC-68). */
  let dateChanges: Promise<unknown> = Promise.resolve();
  let datesWaiting = 0;

  /**
   * Makes the roadmap's change `work` of the work item or milestone `id` on the board open, once the changes asked for
   * before it end, then reads the board again; refused, says why with `problemOf`. A key held down asks for several
   * changes while one is saved: each is made, none dropped. A change is made on the board it was asked on even if
   * another is open by then, which is left as it is.
   */
  function changeDates(
    id: string,
    work: () => Promise<unknown>,
    problemOf: (error: unknown) => string,
  ): Promise<boolean> {
    const project = projectId;
    if (project === null) {
      return Promise.resolve(false);
    }
    datesWaiting += 1;
    store.setState({ savingDates: true });
    const change = dateChanges.then(async () => {
      if (projectId === project) {
        store.setState({ roadmapProblem: null });
      }
      try {
        await work();
        return true;
      } catch (error) {
        if (projectId === project) {
          store.setState({ roadmapProblem: { id, message: problemOf(error) } });
        }
        return false;
      } finally {
        if (projectId === project) {
          // Once it ends, the board shows the change: no read it superseded, as a sync's started meanwhile could make it.
          await read(project);
          await readsShown();
        }
        datesWaiting -= 1;
        if (datesWaiting === 0) {
          store.setState({ savingDates: false });
        }
      }
    });
    dateChanges = change;
    return change;
  }

  const store = createStore<BoardState>()((set, get) => ({
    available: projects !== null,
    opened: null,
    board: null,
    tasks: NO_TASKS,
    focusCounts: null,
    problem: null,
    renaming: false,
    renameProblem: null,

    async open(key) {
      const shown = get().board;
      if (shown?.project.key === key) {
        set({ opened: key });
        await read(shown.project.id);
        return;
      }
      projectId = null;
      viewId = null;
      set({
        opened: key,
        board: null,
        tasks: NO_TASKS,
        ...NO_VIEWS,
        viewProblem: null,
        problem: null,
        renameProblem: null,
        columnProblem: null,
        deletion: null,
        deleteProblem: null,
        taskMoved: null,
        moveProblem: null,
        planProblem: null,
        cellProblem: null,
        roadmapProblem: null,
      });
      opening = key;
      try {
        await read(key);
      } finally {
        if (opening === key) {
          opening = null;
        }
      }
      // A sync that finished during that read read the board again: the board shows that read once it ends.
      await readsShown();
    },

    async refresh() {
      if (projectId !== null) {
        await read(projectId);
      }
    },

    async rename(changes) {
      const id = projectId;
      if (projects === null || id === null || get().renaming) {
        return null;
      }
      set({ renaming: true, renameProblem: null });
      try {
        return await projects().rename(id, changes);
      } catch (error) {
        set({ renameProblem: projectProblemOf(error, RENAMING) });
        return null;
      } finally {
        set({ renaming: false });
        await read(id);
      }
    },

    clearRenameProblem() {
      set({ renameProblem: null });
    },

    changingColumns: false,
    columnProblem: null,

    addColumn(name) {
      return changeColumns('add', null, (service, id) => service.addColumn(id, name));
    },

    renameColumn(columnId, name) {
      return changeColumns('rename', columnId, (service, id) => service.renameColumn(id, columnId, name));
    },

    moveColumn(columnId, index) {
      return changeColumns('move', columnId, (service, id) => service.moveColumn(id, columnId, index));
    },

    removeColumn(columnId, moveTo) {
      return changeColumns('remove', columnId, (service, id) =>
        service.removeColumn(id, columnId, moveTo === undefined ? {} : { moveTo }),
      );
    },

    clearColumnProblem() {
      set({ columnProblem: null });
    },

    deletion: null,
    deleting: false,
    deleteProblem: null,

    async askDelete() {
      const id = projectId;
      if (projects === null || id === null) {
        return;
      }
      set({ deletion: null, deleteProblem: null });
      try {
        const deletion = await projects().deletion(id);
        if (projectId === id) {
          set({ deletion });
        }
      } catch (error) {
        set({ deleteProblem: deleteProblemOf(error) });
      }
    },

    async deleteProject(choice) {
      const id = projectId;
      if (projects === null || id === null || get().deleting) {
        return null;
      }
      set({ deleting: true, deleteProblem: null });
      try {
        await projects().delete(id, choice);
        const inbox = (await projects().list()).find((project) => project.inbox);
        set({ deletion: null });
        return { inbox: inbox?.key ?? null };
      } catch (error) {
        set({ deleteProblem: deleteProblemOf(error) });
        return null;
      } finally {
        set({ deleting: false });
      }
    },

    cancelDelete() {
      set({ deletion: null, deleteProblem: null });
    },

    forget() {
      readings += 1;
      projectId = null;
      opening = null;
      viewId = null;
      set({
        opened: null,
        board: null,
        tasks: NO_TASKS,
        ...NO_VIEWS,
        changingView: false,
        viewProblem: null,
        focusCounts: null,
        problem: null,
        renaming: false,
        renameProblem: null,
        changingColumns: false,
        columnProblem: null,
        deletion: null,
        deleting: false,
        deleteProblem: null,
        movingTask: false,
        taskMoved: null,
        moveProblem: null,
        planningTask: false,
        planProblem: null,
        savingCell: false,
        cellProblem: null,
        roadmapProblem: null,
        tasksCameBack: [],
      });
      heard.clear();
    },

    movingTask: false,
    taskMoved: null,
    moveProblem: null,

    moveTask(taskId, columnId, index) {
      return moveTaskBy(taskId, (service) =>
        service.moveTask(taskId, { column: columnId, ...(index === undefined ? {} : { index }) }),
      );
    },

    setTaskDone(taskId, done) {
      return moveTaskBy(taskId, (service) => (done ? service.completeTask(taskId) : service.reopenTask(taskId)));
    },

    planningTask: false,
    planProblem: null,

    async setTaskPlanned(taskId, planned) {
      const id = projectId;
      if (workItems === null || id === null || get().planningTask) {
        return false;
      }
      set({ planningTask: true, planProblem: null });
      try {
        await (planned ? workItems().planForToday(taskId) : workItems().removeFromToday(taskId));
        onPlanned?.();
        return true;
      } catch (error) {
        set({ planProblem: planProblemOf(error) });
        return false;
      } finally {
        set({ planningTask: false });
        if (projectId === id) {
          await read(id);
        }
      }
    },

    tasksCameBack: [],

    clearTasksCameBack() {
      set({ tasksCameBack: [] });
    },

    ...NO_VIEWS,
    changingView: false,
    viewProblem: null,

    async showView(id) {
      const project = projectId;
      if (views === null || project === null) {
        return;
      }
      viewId = id;
      set({ viewProblem: null });
      // Which view was shown last is this device's own setting: one it cannot keep is shown all the same.
      await views()
        .use(id)
        .catch(() => undefined);
      if (projectId === project) {
        await read(project);
      }
    },

    addView(name, type) {
      return changeView('add', null, async (service, project) => {
        const added = await service.add(project, { name, type });
        await service.use(added.id).catch(() => undefined);
        return added.id;
      });
    },

    renameView(id, name) {
      return changeView('rename', id, async (service) => (await service.rename(id, name)).id);
    },

    setViewType(id, type) {
      return changeView('type', id, async (service) => (await service.setType(id, type)).id);
    },

    editView(id, changes) {
      return changeView('edit', id, async (service) => (await service.edit(id, changes)).id);
    },

    deleteView(id) {
      return changeView('delete', id, async (service) => {
        await service.delete(id);
        return viewId === id ? null : viewId;
      });
    },

    clearViewProblem() {
      set({ viewProblem: null });
    },

    savingCell: false,
    cellProblem: null,

    async editCell(taskId, field, change) {
      const id = projectId;
      if (workItems === null || id === null || get().savingCell) {
        return false;
      }
      const service = workItems;
      set({ savingCell: true, cellProblem: null });
      const refused = (message: string) => {
        if (projectId === id) {
          set({ cellProblem: { taskId, field, message } });
        }
      };
      try {
        if (!('changes' in change)) {
          // The board's move, or a list's tick, or the detail's closing, said as the board says a move; its refusal is
          // the cell's.
          return await moveTaskBy(
            taskId,
            async (each) => {
              const moved = await ('column' in change
                ? each.moveTask(taskId, { column: change.column })
                : 'done' in change
                  ? change.done
                    ? each.completeTask(taskId)
                    : each.reopenTask(taskId)
                  : change.close === null
                    ? each.reopenIssue(taskId)
                    : each.closeIssue(taskId, change.close));
              onTaskChanged?.(moved);
              return moved;
            },
            (error) => {
              refused(moveProblemOf(error));
            },
          );
        }
        try {
          const task = await service().editTask(taskId, change.changes);
          onTaskChanged?.(task);
          return true;
        } catch (error) {
          refused(taskProblemOf(error).message);
          return false;
        } finally {
          if (projectId === id) {
            await read(id);
          }
        }
      } finally {
        set({ savingCell: false });
      }
    },

    clearCellProblem() {
      set({ cellProblem: null });
    },

    savingDates: false,
    roadmapProblem: null,

    setItemDates(taskId, dates) {
      if (workItems === null) {
        return Promise.resolve(false);
      }
      const service = workItems;
      return changeDates(
        taskId,
        async () => {
          const task = await service().editTask(taskId, dates);
          onTaskChanged?.(task);
        },
        (error) => taskProblemOf(error).message,
      );
    },

    setMilestoneDue(milestoneId, dueDate) {
      if (milestones === null) {
        return Promise.resolve(false);
      }
      const service = milestones;
      return changeDates(
        milestoneId,
        async () => {
          await service().edit(milestoneId, { dueDate });
          onMilestoneChanged?.();
        },
        (error) => milestoneProblemOf(error),
      );
    },

    async keepRoadmapPlace(id, place) {
      // Where a roadmap was left is this device's own setting: one it cannot keep is left all the same.
      await views?.()
        .keepRoadmapPlace(id, place)
        .catch(() => undefined);
    },
  }));
  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    // A board still being opened too: its first read may have read its work items before the sync saved its changes.
    const shown = projectId ?? opening;
    if (shown !== null) {
      void read(shown);
    }
    void sayTasksCameBack();
  });
  // A task heard coming back on its own; one that came back with its project the projects list says (UC-31).
  sync?.onRemoteChange?.((change) => {
    if (change.kind === WORK_ITEM_KIND && change.cameBack && change.withProject !== true) {
      heard.set(change.itemId, change.by);
    }
  });
  return store;
}
