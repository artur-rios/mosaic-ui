import {
  isMosaicError,
  LinkedNoteNotFoundError,
  linkedNotePath,
  TaskFieldError,
  VaultLockedError,
  type CreateTask,
  type Milestones,
  type Notes,
  type Project,
  type Projects,
  type Task,
  type TaskField,
  type TaskMilestone,
  type WorkItems,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** Why a task was not created: what to say, under the field it is about, or of the form (null). */
export interface TaskFormProblem {
  field: TaskField | null;
  message: string;
}

/** Where a task, or an issue, was created (UC-32 step 3, UC-61): its project and the column it is in. */
export interface PlacedTask {
  kind: Task['kind'];
  projectId: string;
  projectName: string;
  projectKey: string;
  columnName: string;
}

export interface TaskState {
  /** Whether tasks can be created here: not without a vault to sync, until UC-54. */
  available: boolean;
  /** Whether a task is being created. */
  creating: boolean;
  /** Why the last task was not created (AF-01 to AF-05). */
  problem: TaskFormProblem | null;
  /** The path of a linked note that does not exist, offered for creation (AF-04); null when none is. */
  missingNote: string | null;
  /**
   * The projects a work item can go to (step 2, FR-TK-01): those out of the Trash, the Inbox first; a task in a normal
   * one, an issue in an issue project (UC-61); null unread.
   */
  choices: Project[] | null;
  /** Where the last task created went; null before, and once the form is opened again or closed. */
  placed: PlacedTask | null;
  /**
   * The milestones an issue can be given in the issue project picked (UC-65, FR-IS-08): its open ones, by due date and
   * title; null unread, and for a normal project.
   */
  milestoneChoices: TaskMilestone[] | null;
  /** Reads the projects a task can go to. */
  loadChoices: () => Promise<void>;
  /** Reads the milestones of the issue project `projectId`; none for a normal project or none picked. */
  loadMilestones: (projectId: string | null) => Promise<void>;
  /**
   * Creates the work item `input` (UC-32 steps 2 and 3, UC-61 steps 1 and 2): in the project `input.project` names, by
   * key or identifier, or the Inbox when it names none, a task in a normal project and an issue, a draft numbered on its
   * first sync, in an issue project; answers it, or null when refused, saying why.
   */
  create: (input: CreateTask) => Promise<Task | null>;
  /** Creates the note offered (AF-04) at its path, then the task `input` again, linking it; null when refused. */
  createMissingNote: (input: CreateTask) => Promise<Task | null>;
  /** The form was opened, closed or changed: its refusal, and where the last task went, are no longer said. */
  clear: () => void;
}

/**
 * The kinds of project a work item can be created in, by this form and by a checklist line (UC-37): the normal ones, the
 * Inbox among them, where it is a task, and the issue projects, where it is an issue (UC-61).
 */
export const TASK_PROJECT_KINDS: readonly Project['kind'][] = ['Normal', 'Issue'];

export interface TaskStoreOptions {
  workItems: (() => WorkItems) | null;
  notes: (() => Notes) | null;
  /** The projects, to pick the task's from (FR-TK-01); none to pick from without them. */
  projects?: (() => Projects) | null;
  /** The issue projects' milestones, to pick an issue's from (UC-65); none to pick from without them. */
  milestones?: (() => Milestones) | null;
  /** A task was created: what shows tasks reads them again. */
  onCreated?: (task: Task) => void;
  /** A note was created for a link (AF-04): the notes' tree shows it. */
  onNoteCreated?: () => void;
}

const CREATING = {
  locked: "The vault's keys are not on this device: unlock the vault to create a task.",
  unavailable: 'The task cannot be created right now. Try again.',
};

function problemOf(error: unknown): TaskFormProblem {
  if (error instanceof TaskFieldError) {
    return { field: error.field, message: error.message };
  }
  if (error instanceof VaultLockedError) {
    return { field: null, message: CREATING.locked };
  }
  return { field: null, message: isMosaicError(error) ? error.message : CREATING.unavailable };
}

/**
 * Creating a task (UC-32), or an issue (UC-61): the form on a project's board creates it in that project; the
 * dashboard's, for no project, in the Inbox, unless another is picked. One at a time; each refusal said under its field, and a linked note that
 * does not exist offered for creation (AF-04).
 */
export function createTaskStore({
  workItems,
  notes,
  projects = null,
  milestones = null,
  onCreated,
  onNoteCreated,
}: TaskStoreOptions): StoreApi<TaskState> {
  // The milestones read last: one read for a project picked before may not show for the one picked since.
  let milestoneReadings = 0;
  const store = createStore<TaskState>()((set, get) => {
    async function creating(work: () => Promise<Task>): Promise<Task | null> {
      if (get().creating) {
        return null;
      }
      set({ creating: true, problem: null, missingNote: null, placed: null });
      try {
        const task = await work();
        set({ placed: await placedOf(task) });
        onCreated?.(task);
        return task;
      } catch (error) {
        set({
          problem: problemOf(error),
          missingNote: error instanceof LinkedNoteNotFoundError ? error.path : null,
        });
        return null;
      } finally {
        set({ creating: false });
      }
    }

    /** Where `task` went, as its board names it; null when its board cannot be read now. */
    async function placedOf(task: Task): Promise<PlacedTask | null> {
      const board = await workItems?.()
        .taskBoard(task.projectId)
        .catch(() => null);
      if (board === null || board === undefined) {
        return null;
      }
      const column = board.columns.find((each) => each.id === task.columnId);
      return {
        kind: task.kind,
        projectId: board.project.id,
        projectName: board.project.name,
        projectKey: board.project.key,
        columnName: column?.name ?? '',
      };
    }

    return {
      available: workItems !== null,
      creating: false,
      problem: null,
      missingNote: null,
      choices: null,
      placed: null,
      milestoneChoices: null,

      async loadMilestones(projectId) {
        const reading = ++milestoneReadings;
        if (milestones === null || projectId === null || projectId === '') {
          set({ milestoneChoices: null });
          return;
        }
        // A normal project has none: the list refuses it, and the form offers no milestone.
        const listed = await milestones()
          .list(projectId)
          .catch(() => null);
        if (reading === milestoneReadings) {
          set({
            milestoneChoices:
              listed?.filter((each) => !each.closed).map(({ id, title, closed }) => ({ id, title, closed })) ?? null,
          });
        }
      },

      async loadChoices() {
        if (projects === null) {
          return;
        }
        try {
          // The list holds no project in the Trash, and puts the Inbox first, then the others by name.
          const listed = await projects().list();
          set({ choices: listed.filter((project) => TASK_PROJECT_KINDS.includes(project.kind)) });
        } catch {
          set({ choices: null });
        }
      },

      create(input) {
        if (workItems === null) {
          return Promise.resolve(null);
        }
        return creating(() => workItems().createWorkItem(input));
      },

      createMissingNote(input) {
        const missing = get().missingNote;
        if (workItems === null || notes === null || missing === null) {
          return Promise.resolve(null);
        }
        return creating(async () => {
          const path = linkedNotePath(missing);
          const at = path.lastIndexOf('/');
          await notes().create({ name: path.slice(at + 1), folder: at === -1 ? '' : path.slice(0, at) });
          onNoteCreated?.();
          return workItems().createWorkItem(input);
        });
      },

      clear() {
        set({ problem: null, missingNote: null, placed: null });
      },
    };
  });
  return store;
}
