import {
  AgentDeviceRefusedError,
  isMosaicError,
  LinkedNoteNotFoundError,
  linkedNotePath,
  TaskFieldError,
  VaultLockedError,
  type CloseReason,
  type EditTask,
  type Milestones,
  type Notes,
  type Project,
  type Projects,
  type Recurrence,
  type Task,
  type TaskMilestone,
  type WorkItems,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';
import type { PlacedTask, TaskFormProblem } from './task-store';

export interface TaskEditState {
  /** Whether tasks can be edited here: not without a vault to sync, until UC-54. */
  available: boolean;
  /** The task open (UC-33 step 1), as last read or saved; null when none is, or it is gone. */
  task: Task | null;
  /** Where the task open is: its project and column; null when unread. */
  place: PlacedTask | null;
  /**
   * The task open's completed focus sessions, counted against its estimate (UC-47 step 3, FR-PO-11); null when unread or
   * when this device cannot count them (no Pomodoro).
   */
  focusCount: number | null;
  /** Whether the task opened is gone: deleted on another device, or never there. */
  gone: boolean;
  /** The task deleted here last, to the Trash: its title; null until one is, and once another is opened. */
  deleted: { title: string } | null;
  /** Whether a change is being saved. */
  saving: boolean;
  /** Why the last change was not saved (AF-01, as UC-32's), under its field, or of the task (null). */
  problem: TaskFormProblem | null;
  /** The path of a note to link that does not exist, offered for creation (as UC-32 AF-04); null when none is. */
  missingNote: string | null;
  /**
   * The projects out of the Trash, the Inbox first, among which the task open moves (step 3): a task to a normal one, an
   * issue to an issue project (UC-62, FR-IS-06); null unread.
   */
  choices: Project[] | null;
  /**
   * The milestones the issue open can be given (UC-65, FR-IS-08): its project's open ones, and its own when closed, which
   * stays; null unread, and for a task.
   */
  milestoneChoices: TaskMilestone[] | null;
  /** Opens the task `id`, and reads the projects it can move to. */
  open: (id: string) => Promise<void>;
  /**
   * Saves `changes` to the task open (step 2), only what they change written, so another device's change to another field
   * stays (AF-02); a project moves it to the end of that board's first column (step 3). Answers the task, or null when
   * refused, saying why.
   */
  save: (changes: EditTask) => Promise<Task | null>;
  /** Creates the note offered at its path, then saves `changes` again, linking it; null when refused. */
  createMissingNote: (changes: EditTask) => Promise<Task | null>;
  /** Adds a subtask with `text` at the end of the checklist (FR-TK-07); answers whether it was added. */
  addSubtask: (text: string) => Promise<boolean>;
  /** Ticks the subtask `subtaskId`, or unticks it. */
  setSubtaskDone: (subtaskId: string, done: boolean) => Promise<boolean>;
  /** Gives the subtask `subtaskId` the text `text`. */
  renameSubtask: (subtaskId: string, text: string) => Promise<boolean>;
  /** Moves the subtask `subtaskId` to `index`, 0 for the first. */
  moveSubtask: (subtaskId: string, index: number) => Promise<boolean>;
  /** Removes the subtask `subtaskId` from the checklist. */
  removeSubtask: (subtaskId: string) => Promise<boolean>;
  /**
   * Makes the task open repeat by `rule` (UC-35), its first due date set from it when it has none (step 3), or, given
   * null, stops it repeating, the task staying (AF-02); a refused rule is said under the field `recurrence` (AF-01).
   * Answers whether it was saved.
   */
  repeat: (rule: Recurrence | null) => Promise<boolean>;
  /**
   * Adds the task open to today, or removes it (UC-39 steps 1 to 3); a refusal is said of the task. Answers whether it was
   * done.
   */
  setPlanned: (planned: boolean) => Promise<boolean>;
  /**
   * Closes the issue open as `reason`, to the end of its board's last column, or changes the reason of a closed one in
   * its place; given null, reopens it to the end of the first column (UC-63, FR-IS-04, FR-IS-05). A refusal is said of
   * the task. Answers whether it was saved.
   */
  setClosed: (reason: CloseReason | null) => Promise<boolean>;
  /** Deletes the task open to the Trash (with UC-50), where it is an entry of its own; answers whether it was. */
  remove: () => Promise<boolean>;
  /** A field changed or the refusal was read: it is no longer said. */
  clearProblem: () => void;
  /** The task was closed, or the board it was opened from left: nothing of it stays. */
  close: () => void;
}

export interface TaskEditStoreOptions {
  workItems: (() => WorkItems) | null;
  notes: (() => Notes) | null;
  /** The projects, to pick the one the task moves to (step 3). */
  projects?: (() => Projects) | null;
  /** The sync, after which the task open is read again, so another device's changes show (AF-02). */
  sync: ProjectsSyncSource | null;
  /** The task changed or moved: what shows tasks reads them again. */
  onChanged?: (task: Task) => void;
  /** The task was deleted: what shows tasks reads them again, and the Trash lists it. */
  onDeleted?: (task: Task) => void;
  /** A note was created for a link: the notes' tree shows it. */
  onNoteCreated?: () => void;
  /** The completed focus sessions of each work item (UC-47): PomodoroSessions.focusCounts; none without Pomodoro. */
  focusCounts?: (() => Promise<ReadonlyMap<string, number>>) | null;
  /** The issue projects' milestones, to pick an issue's from (UC-65); none to pick from without them. */
  milestones?: (() => Milestones) | null;
}

const EDITING = {
  locked: "The vault's keys are not on this device: unlock the vault to change a task.",
  unavailable: 'The task cannot be changed right now. Try again.',
};

/** What a work item's edit refused says (AF-01): under its field, or of the task; a table's cell says the same (UC-67). */
export function taskProblemOf(error: unknown): TaskFormProblem {
  if (error instanceof TaskFieldError) {
    return { field: error.field, message: error.message };
  }
  if (error instanceof VaultLockedError) {
    return { field: null, message: EDITING.locked };
  }
  if (error instanceof AgentDeviceRefusedError) {
    return { field: null, message: error.message };
  }
  return { field: null, message: isMosaicError(error) ? error.message : EDITING.unavailable };
}

/**
 * Editing a task (UC-33), or an issue (UC-62): the work item open from its card, its fields saved, only what changed
 * written; moved to another normal project, an issue to another issue project; its subtasks and links changed; made to repeat or stopped (UC-35); an issue closed and reopened (UC-63); deleted to the Trash. One change at a time, each refusal said under
 * its field (AF-01); read again after every sync, so what another device changed shows (AF-02), and so does its being
 * deleted there.
 */
export function createTaskEditStore({
  workItems,
  notes,
  projects = null,
  sync,
  onChanged,
  onDeleted,
  onNoteCreated,
  focusCounts = null,
  milestones = null,
}: TaskEditStoreOptions): StoreApi<TaskEditState> {
  /** The milestones `task` can be given: its project's open ones, and its own, closed, which stays (UC-65). */
  async function milestonesOf(task: Task): Promise<TaskMilestone[] | null> {
    if (task.kind !== 'Issue' || milestones === null) {
      return null;
    }
    const listed = await milestones()
      .list(task.projectId)
      .catch(() => null);
    return (
      listed
        ?.filter((each) => !each.closed || each.id === task.milestone?.id)
        .map(({ id, title, closed }) => ({ id, title, closed })) ?? null
    );
  }

  // Readings overlap a change being saved: only the latest one started may show, and closing outdates them all.
  let readings = 0;

  /** Where `task` is, as its board names it; null when its board cannot be read now. */
  async function placeOf(task: Task): Promise<PlacedTask | null> {
    const board = await workItems?.()
      .taskBoard(task.projectId)
      .catch(() => null);
    if (board === null || board === undefined) {
      return null;
    }
    return {
      kind: task.kind,
      projectId: board.project.id,
      projectName: board.project.name,
      projectKey: board.project.key,
      columnName: board.columns.find((column) => column.id === task.columnId)?.name ?? '',
    };
  }

  async function read(id: string): Promise<void> {
    if (workItems === null) {
      return;
    }
    const reading = ++readings;
    try {
      const task = await workItems().task(id);
      const place = task === null ? null : await placeOf(task);
      // A device that cannot count them shows the estimate alone.
      const counts = task === null || focusCounts === null ? null : await focusCounts().catch(() => null);
      const milestoneChoices = task === null ? null : await milestonesOf(task);
      if (reading === readings) {
        store.setState(
          task === null
            ? { task: null, place: null, focusCount: null, gone: true, milestoneChoices: null }
            : {
                task,
                place,
                focusCount: counts === null ? null : (counts.get(task.id) ?? 0),
                gone: false,
                milestoneChoices,
              },
        );
      }
    } catch (error) {
      if (reading === readings) {
        store.setState({ problem: taskProblemOf(error) });
      }
    }
  }

  const store = createStore<TaskEditState>()((set, get) => {
    /** Makes the change `work` to the task open, one at a time; answers the task saved, or null when refused. */
    async function changing(work: (service: WorkItems, id: string) => Promise<Task>): Promise<Task | null> {
      const id = get().task?.id;
      if (workItems === null || id === undefined || get().saving) {
        return null;
      }
      set({ saving: true, problem: null, missingNote: null });
      readings += 1;
      try {
        const task = await work(workItems(), id);
        set({ task, place: await placeOf(task), milestoneChoices: await milestonesOf(task) });
        onChanged?.(task);
        return task;
      } catch (error) {
        set({
          problem: taskProblemOf(error),
          missingNote: error instanceof LinkedNoteNotFoundError ? error.path : null,
        });
        return null;
      } finally {
        set({ saving: false });
      }
    }

    return {
      available: workItems !== null,
      task: null,
      place: null,
      focusCount: null,
      gone: false,
      deleted: null,
      saving: false,
      problem: null,
      missingNote: null,
      choices: null,
      milestoneChoices: null,

      async open(id) {
        set({
          task: null,
          place: null,
          focusCount: null,
          gone: false,
          deleted: null,
          problem: null,
          missingNote: null,
          milestoneChoices: null,
        });
        if (projects !== null) {
          // The list holds no project in the Trash, and puts the Inbox first, then the others by name.
          void projects()
            .list()
            .then((listed) => {
              set({ choices: listed });
            })
            .catch(() => {
              set({ choices: null });
            });
        }
        await read(id);
      },

      save(changes) {
        return changing((service, id) => service.editTask(id, changes));
      },

      createMissingNote(changes) {
        const missing = get().missingNote;
        if (notes === null || missing === null) {
          return Promise.resolve(null);
        }
        return changing(async (service, id) => {
          const path = linkedNotePath(missing);
          const at = path.lastIndexOf('/');
          await notes().create({ name: path.slice(at + 1), folder: at === -1 ? '' : path.slice(0, at) });
          onNoteCreated?.();
          return service.editTask(id, changes);
        });
      },

      async addSubtask(text) {
        return (await changing((service, id) => service.addSubtask(id, text))) !== null;
      },

      async setSubtaskDone(subtaskId, done) {
        return (await changing((service, id) => service.setSubtaskDone(id, subtaskId, done))) !== null;
      },

      async renameSubtask(subtaskId, text) {
        return (await changing((service, id) => service.renameSubtask(id, subtaskId, text))) !== null;
      },

      async moveSubtask(subtaskId, index) {
        return (await changing((service, id) => service.moveSubtask(id, subtaskId, index))) !== null;
      },

      async removeSubtask(subtaskId) {
        return (await changing((service, id) => service.removeSubtask(id, subtaskId))) !== null;
      },

      async repeat(rule) {
        return (await changing((service, id) => service.setRecurrence(id, rule))) !== null;
      },

      async setPlanned(planned) {
        return (
          (await changing((service, id) => (planned ? service.planForToday(id) : service.removeFromToday(id)))) !== null
        );
      },

      async setClosed(reason) {
        return (
          (await changing((service, id) =>
            reason === null ? service.reopenIssue(id) : service.closeIssue(id, reason),
          )) !== null
        );
      },

      async remove() {
        const task = get().task;
        if (workItems === null || task === null || get().saving) {
          return false;
        }
        set({ saving: true, problem: null, missingNote: null });
        readings += 1;
        try {
          await workItems().deleteTask(task.id);
          set({ task: null, place: null, deleted: { title: task.title } });
          onDeleted?.(task);
          return true;
        } catch (error) {
          set({ problem: taskProblemOf(error) });
          return false;
        } finally {
          set({ saving: false });
        }
      },

      clearProblem() {
        set({ problem: null, missingNote: null });
      },

      close() {
        readings += 1;
        set({
          task: null,
          place: null,
          focusCount: null,
          gone: false,
          deleted: null,
          problem: null,
          missingNote: null,
          milestoneChoices: null,
        });
      },
    };
  });
  // A finished sync may have brought another device's change to the task open, or its deletion.
  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    const id = store.getState().task?.id;
    if (id !== undefined && !store.getState().saving) {
      void read(id);
    }
  });
  return store;
}
