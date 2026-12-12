import {
  AgentDeviceRefusedError,
  ColumnNameRequiredError,
  ColumnNameTakenError,
  isMosaicError,
  VaultLockedError,
  type CloseReason,
  type DeleteProject,
  type Project,
  type ProjectBoard,
  type ProjectDeletion,
  type Projects,
  type RenameProject,
  type Task,
  type TaskBoard,
  type WorkItems,
  WORK_ITEM_KIND,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { projectProblemOf, type ProjectFormProblem, type ProjectsSyncSource } from './projects-store';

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
  /** For an issue, 'done' is closed, and 'reopened' open again (UC-63). */
  state: 'done' | 'reopened' | null;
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

const NO_TASKS: ReadonlyMap<string, readonly Task[]> = new Map();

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
}: BoardStoreOptions): StoreApi<BoardState> {
  let readings = 0;
  let projectId: string | null = null;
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

  /**
   * Reads the board `keyOrId` and shows it, unless a later read started meanwhile, which shows its own. Answers what it
   * read either way, so a move says where its task went from the board read after it (UC-34), not from one a later read
   * has yet to replace; null when it read nothing.
   */
  async function read(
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
      const read = board === null ? null : { board, tasks: tasksByColumn(tasks) };
      if (reading !== readings) {
        return read;
      }
      projectId = board?.project.id ?? null;
      store.setState(
        read === null
          ? { board: null, tasks: NO_TASKS, focusCounts: null, problem: { kind: 'not-found' } }
          : { board: read.board, tasks: read.tasks, focusCounts: counts, problem: null },
      );
      return read;
    } catch (error) {
      if (reading === readings) {
        store.setState({
          board: null,
          tasks: NO_TASKS,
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
   * Makes the move `work` of the task `taskId` on the board open, one at a time, then reads the board again and says
   * where the task went (UC-34), and the next occurrence a repeating task made done has (UC-36).
   */
  async function moveTaskBy(taskId: string, work: (service: WorkItems) => Promise<Task>): Promise<boolean> {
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
          state: before === null || before.done === task.done ? null : task.done ? 'done' : 'reopened',
          closeReason: task.closeReason,
          next: next === null ? null : { taskId: next.id, dueDate: next.dueDate ?? '' },
        },
      });
      return true;
    } catch (error) {
      store.setState({ moveProblem: moveProblemOf(error), taskMoved: null });
      await read(id);
      return false;
    } finally {
      store.setState({ movingTask: false });
    }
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
      set({
        opened: key,
        board: null,
        tasks: NO_TASKS,
        problem: null,
        renameProblem: null,
        columnProblem: null,
        deletion: null,
        deleteProblem: null,
        taskMoved: null,
        moveProblem: null,
        planProblem: null,
      });
      await read(key);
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
      set({
        opened: null,
        board: null,
        tasks: NO_TASKS,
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
  }));
  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    if (projectId !== null) {
      void read(projectId);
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
