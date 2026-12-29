import {
  heldInWords,
  localDate,
  MAX_BOARD_COLUMNS,
  MIN_BOARD_COLUMNS,
  suggestedMoveTarget,
  type BoardColumn,
  type DeleteProject,
  type Project,
  type ProjectDeletion,
  type Task,
} from '@mosaic/core';
import { useEffect, useId, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { BoardProblem, BoardState, TaskMoved } from '../stores/board-store';
import type { CommentsState } from '../stores/comments-store';
import type { HistoryState } from '../stores/history-store';
import { createTaskEditStore, type TaskEditState } from '../stores/task-edit-store';
import { createTaskStore, type TaskState } from '../stores/task-store';
import { ProjectFormField } from './ProjectFormField';
import { ArrangedItems, placeOfViewMove, ViewBar } from './ProjectViews';
import { HistoryButton } from './HistoryPanel';
import { TaskDetail } from './TaskDetail';
import { TaskCard, TaskForm, type CardMove } from './TaskForm';

const KIND_NAMES = { Normal: 'Normal project', Issue: 'Issue project' } as const;

/** What a board without a task form reads where it went: nothing. */
const NO_TASK_STORE = createTaskStore({ workItems: null, notes: null });
const NO_TASK_EDIT_STORE = createTaskEditStore({ workItems: null, notes: null, sync: null });

/** The kind of data a column carries while dragged: its identifier. */
const DRAGGED_COLUMN = 'application/x-mosaic-column';

/** The kind of data a task's card carries while dragged: the task's identifier (UC-34). */
const DRAGGED_TASK = 'application/x-mosaic-task';

/**
 * What the board says of a task moved (UC-34): where it is, whether that made it done or open again, an issue closed and
 * why (UC-63), and when a repeating task made done is next due, its next occurrence in the first column (UC-36).
 */
function movedText(moved: TaskMoved): string {
  const where = `Moved “${moved.title}” to ${moved.columnName}, ${String(moved.place)} of ${String(moved.of)}.`;
  const next = moved.next === null ? '' : ` Next on ${moved.next.dueDate}.`;
  // An issue closes with its reason (UC-63).
  const done =
    moved.closeReason === null
      ? 'It is done.'
      : `It is closed as ${moved.closeReason === 'NotPlanned' ? 'not planned' : 'completed'}.`;
  if (moved.state === 'reason') {
    return `“${moved.title}” is closed as ${moved.closeReason === 'NotPlanned' ? 'not planned' : 'completed'} now.`;
  }
  return moved.state === 'done'
    ? `${where} ${done}${next}`
    : moved.state === 'reopened'
      ? `${where} It is open again.`
      : where;
}

function workItemsText(count: number): string {
  return count === 0 ? 'No work items.' : `${String(count)} work item${count === 1 ? '' : 's'}.`;
}

function problemText(problem: BoardProblem, projectKey: string): string {
  switch (problem.kind) {
    case 'not-found':
      return `There is no project with the key “${projectKey}”.`;
    case 'locked':
      return "The vault's keys are not on this device: unlock the vault to see its projects.";
    case 'unavailable':
      return 'The board cannot be read right now.';
  }
}

/** Renaming the project (UC-29): its name and key as they are, each refusal said by its field, or of the device. */
function RenameProjectForm({
  store,
  project,
  onDone,
}: {
  store: StoreApi<BoardState>;
  project: Project;
  onDone: () => void;
}) {
  const renaming = useStore(store, (state) => state.renaming);
  const problem = useStore(store, (state) => state.renameProblem);
  const rename = useStore(store, (state) => state.rename);
  const [name, setName] = useState(project.name);
  const [key, setKey] = useState(project.key);

  async function submit() {
    if ((await rename({ name, key })) !== null) {
      onDone();
    }
  }

  return (
    <form
      aria-label="Rename project"
      className="project-form card"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {problem?.field === null ? <p role="alert">{problem.message}</p> : null}
      <ProjectFormField
        label="Name"
        value={name}
        error={problem?.field === 'name' ? problem.message : undefined}
        onChange={setName}
      />
      <ProjectFormField
        label="Key"
        hint="Up to 20 lowercase letters, digits and hyphens: it addresses the project and its issues, which the old key no longer does."
        value={key}
        error={problem?.field === 'key' ? problem.message : undefined}
        onChange={setKey}
      />
      <div className="project-form-actions">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" disabled={renaming}>
          Save
        </button>
      </div>
    </form>
  );
}

/**
 * Deleting the project (UC-31): the question to confirm, and, when it holds work items or milestones, where they go
 * (step 2): a normal project's tasks to the Inbox, suggested, or the Trash with it; an issue project's issues and
 * milestones to another issue project, or the Trash, which is the only way when there is no other (AF-04).
 */
function DeleteProjectDialog({
  store,
  deletion,
  onDeleted,
}: {
  store: StoreApi<BoardState>;
  deletion: ProjectDeletion;
  onDeleted?: (inboxKey: string | null) => void;
}) {
  const deleting = useStore(store, (state) => state.deleting);
  const problem = useStore(store, (state) => state.deleteProblem);
  const deleteProject = useStore(store, (state) => state.deleteProject);
  const cancelDelete = useStore(store, (state) => state.cancelDelete);
  const { project, held, moveTargets } = deletion;
  const holds = held.workItems + held.milestones > 0 ? heldInWords(project.kind, held) : null;
  const canMove = project.kind === 'Normal' || moveTargets.length > 0;
  const [where, setWhere] = useState<'move' | 'trash'>(canMove ? 'move' : 'trash');
  const [moveTo, setMoveTo] = useState(moveTargets[0]?.id ?? '');
  const targetId = useId();

  async function confirm() {
    const choice: DeleteProject =
      holds === null
        ? {}
        : where === 'trash'
          ? { workItems: 'trash' }
          : project.kind === 'Normal'
            ? { workItems: 'move' }
            : { workItems: 'move', moveTo };
    const deleted = await deleteProject(choice);
    if (deleted !== null) {
      onDeleted?.(deleted.inbox);
    }
  }

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="project-delete-title"
      aria-describedby="project-delete-description"
      className="shell-dialog"
    >
      <h2 id="project-delete-title">Delete the project “{project.name}”?</h2>
      <p id="project-delete-description">
        It goes to the Trash with its board for 30 days, and can be restored from there.
      </p>
      {holds === null ? null : canMove ? (
        <fieldset role="radiogroup" aria-label={`The project holds ${holds}`}>
          <legend>The project holds {holds}</legend>
          <label>
            <input
              type="radio"
              name="project-delete-where"
              checked={where === 'move'}
              onChange={() => {
                setWhere('move');
              }}
            />
            {project.kind === 'Normal' ? 'Move them to the Inbox' : 'Move them to another issue project'}
          </label>
          {project.kind === 'Issue' && where === 'move' ? (
            <div className="field">
              <label htmlFor={targetId}>Issue project</label>
              <select
                id={targetId}
                value={moveTo}
                onChange={(event) => {
                  setMoveTo(event.target.value);
                }}
              >
                {moveTargets.map((target) => (
                  <option key={target.id} value={target.id}>
                    {target.name} ({target.key})
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <label>
            <input
              type="radio"
              name="project-delete-where"
              checked={where === 'trash'}
              onChange={() => {
                setWhere('trash');
              }}
            />
            Delete them with it
          </label>
        </fieldset>
      ) : (
        <p>The project holds {holds}: there is no other issue project to move them to, so they are deleted with it.</p>
      )}
      {problem === null ? null : <p role="alert">{problem}</p>}
      <div className="shell-dialog-actions">
        <button type="button" onClick={cancelDelete}>
          Cancel
        </button>
        <button
          type="button"
          className="button-danger"
          disabled={deleting}
          onClick={() => {
            void confirm();
          }}
        >
          Delete
        </button>
      </div>
    </div>
  );
}

/** A column's name in a form, adding one (UC-30 step 1) or renaming one: its refusal said by the field, or as an alert. */
function ColumnNameForm({
  store,
  label,
  submit,
  initial,
  action,
  columnId,
  onSave,
  onDone,
}: {
  store: StoreApi<BoardState>;
  label: string;
  submit: string;
  initial: string;
  action: 'add' | 'rename';
  columnId: string | null;
  onSave: (name: string) => Promise<boolean>;
  onDone: () => void;
}) {
  const changing = useStore(store, (state) => state.changingColumns);
  const columnProblem = useStore(store, (state) => state.columnProblem);
  const problem = columnProblem?.action === action && columnProblem.columnId === columnId ? columnProblem : null;
  const [name, setName] = useState(initial);

  async function save() {
    if (await onSave(name)) {
      onDone();
    }
  }

  return (
    <form
      aria-label={label}
      className="project-form board-column-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {problem?.field === null ? <p role="alert">{problem.message}</p> : null}
      <ProjectFormField
        label="Name"
        value={name}
        error={problem?.field === 'name' ? problem.message : undefined}
        onChange={setName}
      />
      <div className="project-form-actions">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" disabled={changing}>
          {submit}
        </button>
      </div>
    </form>
  );
}

/**
 * Where a removed column's work items go (UC-30 step 3, FR-PJ-08): the board's other columns, the one to its left
 * suggested (the one to its right for the first).
 */
function RemoveColumnForm({
  store,
  column,
  columns,
  onDone,
}: {
  store: StoreApi<BoardState>;
  column: BoardColumn;
  columns: readonly BoardColumn[];
  onDone: () => void;
}) {
  const changing = useStore(store, (state) => state.changingColumns);
  const removeColumn = useStore(store, (state) => state.removeColumn);
  const id = useId();
  const [target, setTarget] = useState(suggestedMoveTarget(columns, column.id) ?? '');

  async function remove() {
    if (await removeColumn(column.id, target)) {
      onDone();
    }
  }

  return (
    <form
      aria-label="Remove column"
      className="project-form board-column-form"
      onSubmit={(event) => {
        event.preventDefault();
        void remove();
      }}
    >
      <div className="field">
        <label htmlFor={id}>
          Move its {String(column.workItems)} work item{column.workItems === 1 ? '' : 's'} to
        </label>
        <select
          id={id}
          value={target}
          onChange={(event) => {
            setTarget(event.target.value);
          }}
        >
          {columns
            .filter((other) => other.id !== column.id)
            .map((other) => (
              <option key={other.id} value={other.id}>
                {other.name}
              </option>
            ))}
        </select>
      </div>
      <div className="project-form-actions">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="button-danger" disabled={changing}>
          Move and remove
        </button>
      </div>
    </form>
  );
}

/**
 * A column of the board (UC-30): its name, which can be dragged onto another column to take its place, and its actions:
 * Rename, Move left and Move right (the keyboard's way to reorder), and Remove, offered while the board has more than 2
 * columns (AF-02), which asks where its work items go when it holds some.
 */
function BoardColumnItem({
  store,
  column,
  columns,
  index,
  before,
  after,
  shown,
  sorted,
  onOpenNote,
  onOpenTask,
  onMoveTask,
  moveHint,
  focus,
  today,
}: {
  store: StoreApi<BoardState>;
  column: BoardColumn;
  columns: readonly BoardColumn[];
  /** Its place among the board's columns, 0 for the first: where a column dropped on it goes. */
  index: number;
  /** The place of the column shown before it, which Move left takes it to; null for the first shown. */
  before: number | null;
  /** The place of the column shown after it, which Move right takes it to; null for the last shown. */
  after: number | null;
  /** The cards the view shows in it (UC-66), filtered and sorted; all of them, in their places, when absent. */
  shown?: readonly Task[];
  /** Whether the view sorts the cards: one dropped on a card then goes to the column's end. */
  sorted: boolean;
  onOpenNote?: (path: string) => void;
  onOpenTask?: (task: Task) => void;
  /** Moves a task by keyboard (UC-34); without it, its cards move by dragging and ticking only. */
  onMoveTask?: (task: Task, move: CardMove) => void;
  /** The id of the board's hint saying how cards move by keyboard. */
  moveHint?: string;
  /** The task whose card takes the focus back, and how many times it was asked to. */
  focus: { taskId: string; count: number } | null;
  /** Today on the device's calendar: what each card offers for today by (UC-39). */
  today: string;
}) {
  const changing = useStore(store, (state) => state.changingColumns);
  const renameColumn = useStore(store, (state) => state.renameColumn);
  const moveColumn = useStore(store, (state) => state.moveColumn);
  const removeColumn = useStore(store, (state) => state.removeColumn);
  const clearColumnProblem = useStore(store, (state) => state.clearColumnProblem);
  const all = useStore(store, (state) => state.tasks.get(column.id));
  const tasks = shown ?? all;
  const moveTask = useStore(store, (state) => state.moveTask);
  const setTaskDone = useStore(store, (state) => state.setTaskDone);
  const movingTask = useStore(store, (state) => state.movingTask);
  const setTaskPlanned = useStore(store, (state) => state.setTaskPlanned);
  const planningTask = useStore(store, (state) => state.planningTask);
  const focusCounts = useStore(store, (state) => state.focusCounts);
  const [form, setForm] = useState<'rename' | 'remove' | null>(null);
  const close = () => {
    clearColumnProblem();
    setForm(null);
  };

  return (
    <li
      aria-label={column.name}
      className="board-column"
      onDragOver={(event) => {
        const types = event.dataTransfer.types;
        if (types.includes(DRAGGED_COLUMN) || types.includes(DRAGGED_TASK)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
        }
      }}
      onDrop={(event) => {
        const dragged = event.dataTransfer.getData(DRAGGED_COLUMN);
        const task = event.dataTransfer.getData(DRAGGED_TASK);
        if (dragged !== '') {
          event.preventDefault();
          if (dragged !== column.id) {
            void moveColumn(dragged, index);
          }
        } else if (task !== '') {
          // Dropped on the column, not on a card: at its end.
          event.preventDefault();
          void moveTask(task, column.id);
        }
      }}
    >
      {form === 'rename' ? (
        <ColumnNameForm
          store={store}
          label="Rename column"
          submit="Save"
          initial={column.name}
          action="rename"
          columnId={column.id}
          onSave={(name) => renameColumn(column.id, name)}
          onDone={close}
        />
      ) : (
        <h2
          className="board-column-name"
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData(DRAGGED_COLUMN, column.id);
            event.dataTransfer.effectAllowed = 'move';
          }}
        >
          {column.name}
        </h2>
      )}
      <div className="board-column-actions">
        <button
          type="button"
          className="button-quiet button-small"
          aria-label={`Rename column ${column.name}`}
          onClick={() => {
            clearColumnProblem();
            setForm('rename');
          }}
        >
          Rename
        </button>
        <button
          type="button"
          className="button-quiet button-small"
          aria-label={`Move ${column.name} left`}
          disabled={changing || before === null}
          onClick={() => {
            if (before !== null) {
              void moveColumn(column.id, before);
            }
          }}
        >
          ←
        </button>
        <button
          type="button"
          className="button-quiet button-small"
          aria-label={`Move ${column.name} right`}
          disabled={changing || after === null}
          onClick={() => {
            if (after !== null) {
              void moveColumn(column.id, after);
            }
          }}
        >
          →
        </button>
        {columns.length > MIN_BOARD_COLUMNS ? (
          <button
            type="button"
            className="button-quiet button-small"
            aria-label={`Remove column ${column.name}`}
            disabled={changing}
            onClick={() => {
              clearColumnProblem();
              if (column.workItems > 0) {
                setForm('remove');
              } else {
                void removeColumn(column.id);
              }
            }}
          >
            Remove
          </button>
        ) : null}
      </div>
      {form === 'remove' ? <RemoveColumnForm store={store} column={column} columns={columns} onDone={close} /> : null}
      {tasks === undefined || tasks.length === 0 ? (
        <p className="state-note board-empty">
          {shown !== undefined && column.workItems > 0
            ? 'No work items in this view.'
            : workItemsText(column.workItems)}
        </p>
      ) : (
        <ul aria-label={`Tasks in ${column.name}`} className="board-cards">
          {tasks.map((task) => (
            <li
              key={task.id}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes(DRAGGED_TASK)) {
                  event.preventDefault();
                  event.stopPropagation();
                  event.dataTransfer.dropEffect = 'move';
                }
              }}
              onDrop={(event) => {
                const dragged = event.dataTransfer.getData(DRAGGED_TASK);
                if (dragged === '') {
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                if (dragged === task.id) {
                  return;
                }
                // A view sorting the cards keeps its order: the card goes to the column's end (UC-66).
                if (sorted) {
                  void moveTask(dragged, column.id);
                  return;
                }
                // Before the card dropped on, or after it when dropped on its lower half, among all the column's
                // cards, a view's filter hiding some.
                const box = event.currentTarget.getBoundingClientRect();
                const below = event.clientY > box.top + box.height / 2;
                const others = (all ?? []).filter((each) => each.id !== dragged);
                void moveTask(dragged, column.id, others.findIndex((each) => each.id === task.id) + (below ? 1 : 0));
              }}
            >
              <TaskCard
                task={task}
                dragType={DRAGGED_TASK}
                busy={movingTask}
                onSetDone={(done) => void setTaskDone(task.id, done)}
                today={today}
                planBusy={planningTask}
                focusDone={focusCounts === null ? null : (focusCounts.get(task.id) ?? 0)}
                onSetPlanned={(planned) => void setTaskPlanned(task.id, planned)}
                {...(focus?.taskId === task.id ? { focusKey: focus.count } : {})}
                {...(moveHint === undefined ? {} : { moveHint })}
                {...(onMoveTask === undefined
                  ? {}
                  : {
                      onMove: (move: CardMove) => {
                        onMoveTask(task, move);
                      },
                    })}
                {...(onOpenNote === undefined ? {} : { onOpenNote })}
                {...(onOpenTask === undefined ? {} : { onOpen: onOpenTask })}
              />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * A project's board (UC-28 step 4): its name, kind and key, and its columns, first to last, through its Board view
 * (FR-VW-02), each with its tasks' cards in their places (UC-32). New task, on a normal project's board, opens the task
 * form, which creates the task at the end of the first column (UC-32); New issue, on an issue project's, the issue form,
 * which creates an issue there, a draft numbered on its first sync (UC-61). Rename in its header renames the project or gives it
 * another key (UC-29); once its key changes, here or on another device, `onKeyChanged` takes the board to its new
 * address, the old key addressing nothing. New column adds a column before the last one, until the board has 8 (UC-30,
 * AF-01), and each column is renamed, moved or removed from its own actions. Delete puts the project in the Trash with
 * its board (UC-31), once confirmed; `onDeleted` then takes the screen to the Inbox's board. The Inbox has no Delete
 * (AF-01). A task's card opens the task (UC-33), to edit, move or delete it; a task that came back on its own, another
 * device's change winning over its deletion here, is said.
 */
export function BoardScreen({
  store,
  taskStore,
  taskEditStore,
  commentsStore,
  projectKey,
  onKeyChanged,
  onDeleted,
  onOpenNote,
  onOpenProject,
  onOpenMilestones,
  openTask = null,
  historyStore,
}: {
  store: StoreApi<BoardState>;
  /** The history panel (UC-69): without it, the board, its views and its tasks offer no History. */
  historyStore?: StoreApi<HistoryState>;
  /** Opens an issue project's milestones (UC-65); without it, the board offers no Milestones. */
  onOpenMilestones?: () => void;
  /** The id of a task to open as the board shows (UC-37: a link to it was followed); none when null. */
  openTask?: string | null;
  /** Creating tasks (UC-32): without it, the board offers no New task. */
  taskStore?: StoreApi<TaskState>;
  /** Editing tasks (UC-33): without it, a task's card opens nothing. */
  taskEditStore?: StoreApi<TaskEditState>;
  /** An issue's thread (UC-64), in its detail: without it, an issue shows no comments. */
  commentsStore?: StoreApi<CommentsState>;
  /** Opens the note at a vault path, linked from a task's card (FR-TK-06). */
  onOpenNote?: (path: string) => void;
  /** Opens the board of the project with a key: the one a task was created in, when it is not this one (UC-32). */
  onOpenProject?: (key: string) => void;
  projectKey: string;
  onKeyChanged?: (key: string) => void;
  onDeleted?: (inboxKey: string | null) => void;
}) {
  const available = useStore(store, (state) => state.available);
  const opened = useStore(store, (state) => state.opened);
  const board = useStore(store, (state) => state.board);
  const problem = useStore(store, (state) => state.problem);
  const open = useStore(store, (state) => state.open);
  const clearRenameProblem = useStore(store, (state) => state.clearRenameProblem);
  const columnProblem = useStore(store, (state) => state.columnProblem);
  const addColumn = useStore(store, (state) => state.addColumn);
  const clearColumnProblem = useStore(store, (state) => state.clearColumnProblem);
  const deletion = useStore(store, (state) => state.deletion);
  const deleteProblem = useStore(store, (state) => state.deleteProblem);
  const askDelete = useStore(store, (state) => state.askDelete);
  const [renaming, setRenaming] = useState(false);
  const [adding, setAdding] = useState(false);
  const [creatingTask, setCreatingTask] = useState(false);
  const placed = useStore(taskStore ?? NO_TASK_STORE, (state) => state.placed);
  const tasksCameBack = useStore(store, (state) => state.tasksCameBack);
  const clearTasksCameBack = useStore(store, (state) => state.clearTasksCameBack);
  const editing = useStore(taskEditStore ?? NO_TASK_EDIT_STORE, (state) => state.task !== null || state.gone);
  const taskMoved = useStore(store, (state) => state.taskMoved);
  const moveProblem = useStore(store, (state) => state.moveProblem);
  const planProblem = useStore(store, (state) => state.planProblem);
  const activeView = useStore(store, (state) => state.activeView);
  const arranged = useStore(store, (state) => state.arranged);
  const movingTask = useStore(store, (state) => state.movingTask);
  const planningTask = useStore(store, (state) => state.planningTask);
  const focusCounts = useStore(store, (state) => state.focusCounts);
  const setTaskDone = useStore(store, (state) => state.setTaskDone);
  const setTaskPlanned = useStore(store, (state) => state.setTaskPlanned);
  // What each card offers for today (UC-39) goes by today on the device's calendar, read at each showing.
  const today = localDate(new Date());
  const [focus, setFocus] = useState<{ taskId: string; count: number } | null>(null);
  const moveHint = useId();

  // A board view's columns and cards as it shows them (UC-66 step 3): those its filter names, each card it matches, in
  // its order; the board whole without a view.
  const boardView = arranged?.type === 'Board' ? arranged : null;
  const shownTasks =
    boardView === null ? null : new Map(boardView.groups.map((group) => [group.key, group.tasks as readonly Task[]]));

  /** Moves `task` by keyboard (UC-34, FR-TK-10), then gives its card the focus back, wherever it went. */
  async function moveByKey(task: Task, move: CardMove, columns: readonly { id: string }[]) {
    const { tasks: all, moveTask } = store.getState();
    const place = placeOfViewMove(columns, shownTasks ?? all, all, task.id, move, boardView?.sorted ?? false);
    if (place !== null && (await moveTask(task.id, place.columnId, place.index))) {
      setFocus((before) => ({ taskId: task.id, count: (before?.count ?? 0) + 1 }));
    }
  }
  const deletedTask = useStore(taskEditStore ?? NO_TASK_EDIT_STORE, (state) => state.deleted);

  // Where a task went is said on the board it was created from only.
  useEffect(() => {
    taskStore?.getState().clear();
  }, [taskStore, projectKey]);

  // A task open, or deleted, is said on the board it was opened from only.
  useEffect(() => {
    taskEditStore?.getState().close();
  }, [taskEditStore, projectKey]);

  // A task a link named opens once the board shows (UC-37), after the one before was closed.
  useEffect(() => {
    if (openTask !== null) {
      void taskEditStore?.getState().open(openTask);
    }
  }, [taskEditStore, projectKey, openTask]);

  useEffect(() => {
    void open(projectKey);
  }, [open, projectKey]);

  // Only the board this address opened follows its key: another one still on screen is about to be replaced.
  const movedTo =
    opened === projectKey && board !== null && board.project.key !== projectKey ? board.project.key : null;
  useEffect(() => {
    if (movedTo !== null) {
      onKeyChanged?.(movedTo);
    }
  }, [movedTo, onKeyChanged]);

  if (!available) {
    return (
      <section aria-labelledby="board-heading">
        <h1 id="board-heading">Board</h1>
        <p>Projects need a vault: sign in to a server and create or unlock it.</p>
      </section>
    );
  }
  if (problem !== null) {
    return (
      <section aria-labelledby="board-heading">
        <h1 id="board-heading">Board</h1>
        <p role="alert">{problemText(problem, projectKey)}</p>
      </section>
    );
  }
  if (board === null) {
    return (
      <p role="status" className="state-note">
        Reading the board…
      </p>
    );
  }
  const { project, view, columns } = board;
  const shownColumns =
    boardView === null
      ? columns
      : columns.filter((column) => boardView.groups.some((group) => group.key === column.id));
  const placeOf = (columnId: string | undefined) =>
    columnId === undefined ? null : columns.findIndex((column) => column.id === columnId);
  const onOpenTask =
    taskEditStore === undefined ? undefined : (task: Task) => void taskEditStore.getState().open(task.id);
  return (
    <section aria-labelledby="board-heading" className="board">
      <h1 id="board-heading">{project.name}</h1>
      <p className="board-project">
        {KIND_NAMES[project.kind]} · {project.key}
      </p>
      {project.kind !== 'Issue' || onOpenMilestones === undefined ? null : (
        <button type="button" onClick={onOpenMilestones}>
          Milestones
        </button>
      )}
      {renaming ? (
        <RenameProjectForm
          store={store}
          project={project}
          onDone={() => {
            clearRenameProblem();
            setRenaming(false);
          }}
        />
      ) : (
        <button
          type="button"
          onClick={() => {
            setRenaming(true);
          }}
        >
          Rename
        </button>
      )}
      {project.inbox ? null : (
        <button
          type="button"
          onClick={() => {
            void askDelete();
          }}
        >
          Delete
        </button>
      )}
      <HistoryButton
        store={historyStore}
        subject={{ kind: 'item', id: project.id, title: project.name }}
        label={`History of the project ${project.name}`}
      />
      {deletion === null ? (
        deleteProblem === null ? null : (
          <p role="alert">{deleteProblem}</p>
        )
      ) : (
        <DeleteProjectDialog key={deletion.project.id} store={store} deletion={deletion} onDeleted={onDeleted} />
      )}
      {taskStore === undefined ? null : creatingTask ? (
        <TaskForm
          store={taskStore}
          project={project.id}
          projectKind={project.kind}
          onDone={() => {
            setCreatingTask(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="button-primary"
          onClick={() => {
            taskStore.getState().clear();
            setCreatingTask(true);
          }}
        >
          {project.kind === 'Issue' ? 'New issue' : 'New task'}
        </button>
      )}
      {placed === null || placed.projectId === project.id ? null : (
        <p role="status" className="board-placed">
          The {placed.kind === 'Issue' ? 'issue' : 'task'} is in {placed.projectName}, column {placed.columnName}.{' '}
          {onOpenProject === undefined ? null : (
            <button
              type="button"
              className="button-quiet"
              onClick={() => {
                taskStore?.getState().clear();
                onOpenProject(placed.projectKey);
              }}
            >
              Open {placed.projectName}
            </button>
          )}
        </p>
      )}
      {deletedTask === null ? null : (
        <p role="status" className="board-placed">
          {`Deleted “${deletedTask.title}”: it is in the Trash for 30 days.`}
        </p>
      )}
      {tasksCameBack.length === 0 ? null : (
        <div role="status" className="board-placed">
          {tasksCameBack.map((came) => (
            <p key={`${came.projectName}/${came.title}`}>
              {`“${came.title}” in ${came.projectName} came back: ${came.by} changed it after it was deleted here.`}
            </p>
          ))}
          <button type="button" className="button-quiet" onClick={clearTasksCameBack}>
            Dismiss
          </button>
        </div>
      )}
      <ViewBar
        store={store}
        project={project}
        columns={columns}
        {...(historyStore === undefined ? {} : { historyStore })}
      />
      {activeView !== null && activeView.type !== 'Board' ? null : columns.length < MAX_BOARD_COLUMNS ? (
        adding ? (
          <ColumnNameForm
            store={store}
            label="New column"
            submit="Add column"
            initial=""
            action="add"
            columnId={null}
            onSave={addColumn}
            onDone={() => {
              clearColumnProblem();
              setAdding(false);
            }}
          />
        ) : (
          <button
            type="button"
            className="button-quiet button-small"
            onClick={() => {
              clearColumnProblem();
              setAdding(true);
            }}
          >
            New column
          </button>
        )
      ) : null}
      {columnProblem !== null && (columnProblem.action === 'move' || columnProblem.action === 'remove') ? (
        <p role="alert">{columnProblem.message}</p>
      ) : null}
      {moveProblem === null ? null : <p role="alert">{moveProblem}</p>}
      {planProblem === null ? null : <p role="alert">{planProblem}</p>}
      {taskMoved === null ? null : (
        <p role="status" className="board-placed">
          {movedText(taskMoved)}
        </p>
      )}
      {activeView !== null && arranged !== null && arranged.type !== 'Board' ? (
        <ArrangedItems
          store={store}
          view={activeView}
          arranged={arranged}
          project={project}
          columns={columns}
          actions={{
            onSetDone: (task, done) => void setTaskDone(task.id, done),
            onSetPlanned: (task, planned) => void setTaskPlanned(task.id, planned),
            busy: movingTask,
            planBusy: planningTask,
            focusCounts,
            today,
            ...(onOpenTask === undefined ? {} : { onOpenTask }),
            ...(onOpenNote === undefined ? {} : { onOpenNote }),
          }}
        />
      ) : (
        <>
          <p id={moveHint} className="visually-hidden">
            {boardView?.sorted === true
              ? 'Alt and the left and right arrow keys move a focused card to the columns beside: this view sorts the cards.'
              : 'Alt and the arrow keys move a focused card: up and down its column, left and right to the columns beside.'}
          </p>
          <ol aria-label={activeView?.name ?? view?.name ?? 'Board'} className="board-columns">
            {shownColumns.map((column, at) => (
              <BoardColumnItem
                key={column.id}
                store={store}
                column={column}
                columns={columns}
                index={placeOf(column.id) ?? at}
                before={placeOf(shownColumns[at - 1]?.id)}
                after={placeOf(shownColumns[at + 1]?.id)}
                sorted={boardView?.sorted ?? false}
                focus={focus}
                today={today}
                moveHint={moveHint}
                onMoveTask={(task, move) => void moveByKey(task, move, shownColumns)}
                {...(shownTasks === null ? {} : { shown: shownTasks.get(column.id) ?? [] })}
                {...(onOpenNote === undefined ? {} : { onOpenNote })}
                {...(onOpenTask === undefined ? {} : { onOpenTask })}
              />
            ))}
          </ol>
        </>
      )}
      {taskEditStore === undefined || !editing ? null : (
        <TaskDetail
          store={taskEditStore}
          {...(commentsStore === undefined ? {} : { commentsStore })}
          {...(historyStore === undefined ? {} : { historyStore })}
          {...(onOpenNote === undefined ? {} : { onOpenNote })}
        />
      )}
    </section>
  );
}
