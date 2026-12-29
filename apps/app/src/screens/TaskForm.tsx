import {
  describeRecurrence,
  issueReference,
  todayOffer,
  type CreateTask,
  type Project,
  type Recurrence,
  type Task,
  type TaskField,
  type TaskMilestone,
} from '@mosaic/core';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { TaskState } from '../stores/task-store';

/** What a draft issue says in place of its number (UC-61 step 4, FR-IS-03): it is numbered on its first sync. */
export const DRAFT_ISSUE = 'Draft — no number yet';

/** An issue's number as its card and its detail show it (FR-IS-03): `#12`, or that it is a draft; null for a task. */
export function issueNumberText(task: Pick<Task, 'kind' | 'number'>): string | null {
  if (task.kind !== 'Issue') {
    return null;
  }
  return task.number === null ? DRAFT_ISSUE : `#${String(task.number)}`;
}

/** An issue's state as its card and its detail show it (UC-63): "Open", "Closed — completed", "Closed — not planned". */
export function issueStateText(task: Pick<Task, 'done' | 'closeReason'>): string {
  if (!task.done) {
    return 'Open';
  }
  return task.closeReason === 'NotPlanned' ? 'Closed — not planned' : 'Closed — completed';
}

/** An issue's reference across projects, as the dashboard shows it (FR-IS-03): `app#12`, or that it is a draft. */
export function issueReferenceText(task: Pick<Task, 'kind' | 'number'>, projectKey: string): string | null {
  if (task.kind !== 'Issue') {
    return null;
  }
  return task.number === null ? DRAFT_ISSUE : issueReference(projectKey, task.number);
}

/** An input of the task form, labelled, saying its own refusal, which assistive technology reads with it. */
export function TaskInput({
  label,
  type = 'text',
  hint,
  value,
  error,
  onChange,
}: {
  label: string;
  type?: 'text' | 'date' | 'time' | 'textarea';
  hint?: string;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const described = [...(error === undefined ? [] : [`${id}-error`]), ...(hint === undefined ? [] : [`${id}-hint`])];
  const shared = {
    id,
    value,
    'aria-invalid': error === undefined ? undefined : true,
    'aria-describedby': described.length === 0 ? undefined : described.join(' '),
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {type === 'textarea' ? (
        <textarea
          {...shared}
          rows={3}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      ) : (
        <input
          {...shared}
          type={type}
          autoComplete="off"
          inputMode={label === 'Estimate' ? 'numeric' : undefined}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      )}
      {error === undefined ? null : (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/**
 * The project the task goes to (step 2, FR-TK-01): the normal projects out of the Trash, the Inbox first, as `choices`
 * lists them; until they are read, the one picked alone.
 */
export function ProjectPicker({
  choices,
  value,
  error,
  onChange,
}: {
  choices: readonly Project[] | null;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>Project</label>
      <select
        id={id}
        value={value}
        disabled={choices === null}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : `${id}-error`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {choices === null ? (
          <option value={value}>Reading the projects…</option>
        ) : (
          choices.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name} ({project.key})
            </option>
          ))
        )}
      </select>
      {error === undefined ? null : (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}

/** A milestone as the pickers name it (UC-65): its title, said closed when it is. */
export function milestoneText(milestone: Pick<TaskMilestone, 'title' | 'closed'>): string {
  return milestone.closed ? `${milestone.title} (closed)` : milestone.title;
}

/**
 * An issue's milestone (UC-65, FR-IS-08): none, or one of its project's milestones `choices` lists, its open ones and its
 * own when closed; until they are read, or with `disabled` and `hint` saying why, the one picked alone.
 */
export function MilestonePicker({
  choices,
  value,
  error,
  disabled = false,
  hint,
  onChange,
}: {
  choices: readonly TaskMilestone[] | null;
  value: string;
  error: string | undefined;
  disabled?: boolean;
  hint?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const described = [...(error === undefined ? [] : [`${id}-error`]), ...(hint === undefined ? [] : [`${id}-hint`])];
  return (
    <div className="field">
      <label htmlFor={id}>Milestone</label>
      <select
        id={id}
        value={value}
        disabled={disabled || choices === null}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={described.length === 0 ? undefined : described.join(' ')}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        <option value="">No milestone</option>
        {(choices ?? []).map((milestone) => (
          <option key={milestone.id} value={milestone.id}>
            {milestoneText(milestone)}
          </option>
        ))}
      </select>
      {error === undefined ? null : (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/** The lines of a text area, each trimmed, the empty ones left out. */
export function linesOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** The estimate as typed: none when empty, a whole number, or NaN, which the task refuses saying why (AF-03). */
export function estimateOf(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') {
    return null;
  }
  return /^-?\d+$/u.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/**
 * The task form (UC-32 step 2): a title and any details, and the project it goes to, picked among the projects out of
 * the Trash: `project`, an identifier, at first, or the Inbox when it names none, as the dashboard's. In an issue
 * project, picked or given, it is the issue form (UC-61 step 1): New issue, its tags its labels, its due time as a
 * task's (UC-62); `projectKind`, the kind of `project`, says which it is while the projects are read. Each refusal
 * is said under its field (AF-01 to AF-03, AF-05; UC-61 AF-01, AF-02); a linked note that does not exist is offered for
 * creation (AF-04). `onDone` closes it: with the work item once created, with null when cancelled. `initial` fills it
 * in, as a checklist line turned into a task does (UC-37), and `notice` says something of it above the fields.
 */
export function TaskForm({
  store,
  project,
  projectKind,
  initial,
  notice,
  onDone,
}: {
  store: StoreApi<TaskState>;
  project?: string;
  projectKind?: Project['kind'];
  initial?: { title?: string; description?: string; links?: readonly string[] };
  notice?: string | null;
  onDone: (task: Task | null) => void;
}) {
  const creating = useStore(store, (state) => state.creating);
  const problem = useStore(store, (state) => state.problem);
  const missingNote = useStore(store, (state) => state.missingNote);
  const create = useStore(store, (state) => state.create);
  const createMissingNote = useStore(store, (state) => state.createMissingNote);
  const clear = useStore(store, (state) => state.clear);
  const choices = useStore(store, (state) => state.choices);
  const loadChoices = useStore(store, (state) => state.loadChoices);
  const milestoneChoices = useStore(store, (state) => state.milestoneChoices);
  const loadMilestones = useStore(store, (state) => state.loadMilestones);
  const [picked, setPicked] = useState(project ?? '');
  const [milestone, setMilestone] = useState('');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [startDate, setStartDate] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [dueTime, setDueTime] = useState('');
  const [tags, setTags] = useState('');
  const [estimate, setEstimate] = useState('');
  const [links, setLinks] = useState((initial?.links ?? []).join('\n'));
  const [subtasks, setSubtasks] = useState('');

  useEffect(() => {
    void loadChoices();
  }, [loadChoices]);
  // For no project, the Inbox, once the projects are read; one picked that is no longer a choice gives way to it too.
  const inbox = choices?.find((choice) => choice.inbox)?.id ?? '';
  const shown = choices === null || choices.some((choice) => choice.id === picked) ? picked : inbox;
  const issue = (choices === null ? projectKind : choices.find((choice) => choice.id === shown)?.kind) === 'Issue';
  const noun = issue ? 'issue' : 'task';
  // An issue's milestone is one of its project's (UC-65): read again as another project is picked.
  useEffect(() => {
    void loadMilestones(issue ? shown : null);
  }, [loadMilestones, issue, shown]);
  // One picked in another project before is not offered here.
  const pickedMilestone = milestoneChoices?.some((choice) => choice.id === milestone) === true ? milestone : '';

  const input = (): CreateTask => ({
    ...(shown === '' ? {} : { project: shown }),
    title,
    description,
    startDate: startDate === '' ? null : startDate,
    dueDate: dueDate === '' ? null : dueDate,
    dueTime: dueTime === '' ? null : dueTime,
    tags: tags.split(','),
    estimate: estimateOf(estimate),
    links: linesOf(links),
    subtasks: linesOf(subtasks),
    ...(issue && pickedMilestone !== '' ? { milestone: pickedMilestone } : {}),
  });
  const errorOf = (field: TaskField) => (problem?.field === field ? problem.message : undefined);

  async function finish(created: Promise<Task | null>) {
    const task = await created;
    if (task !== null) {
      onDone(task);
    }
  }

  return (
    <form
      aria-label={issue ? 'New issue' : 'New task'}
      className="task-form card"
      onSubmit={(event) => {
        event.preventDefault();
        void finish(create(input()));
      }}
    >
      {notice === undefined || notice === null ? null : <p className="task-form-notice">{notice}</p>}
      {problem?.field === null ? <p role="alert">{problem.message}</p> : null}
      <TaskInput label="Title" value={title} error={errorOf('title')} onChange={setTitle} />
      <ProjectPicker choices={choices} value={shown} error={errorOf('project')} onChange={setPicked} />
      <TaskInput
        label="Description"
        type="textarea"
        hint="Markdown."
        value={description}
        error={errorOf('description')}
        onChange={setDescription}
      />
      <TaskInput
        label="Start date"
        type="date"
        value={startDate}
        error={errorOf('startDate')}
        onChange={setStartDate}
      />
      <TaskInput label="Due date" type="date" value={dueDate} error={errorOf('dueDate')} onChange={setDueDate} />
      <TaskInput label="Due time" type="time" value={dueTime} error={errorOf('dueTime')} onChange={setDueTime} />
      <TaskInput
        label={issue ? 'Labels' : 'Tags'}
        hint="Separated by commas."
        value={tags}
        error={errorOf('tags')}
        onChange={setTags}
      />
      {issue ? (
        <MilestonePicker
          choices={milestoneChoices}
          value={pickedMilestone}
          error={errorOf('milestone')}
          onChange={setMilestone}
        />
      ) : null}
      <TaskInput
        label="Estimate"
        hint="Pomodoro sessions."
        value={estimate}
        error={errorOf('estimate')}
        onChange={setEstimate}
      />
      <TaskInput
        label="Linked notes"
        type="textarea"
        hint="A note's path in the vault on each line, such as House/Plumbers."
        value={links}
        error={errorOf('links')}
        onChange={(value) => {
          clear();
          setLinks(value);
        }}
      />
      {missingNote === null ? null : (
        <button type="button" disabled={creating} onClick={() => void finish(createMissingNote(input()))}>
          Create the note {missingNote}
        </button>
      )}
      <TaskInput
        label="Subtasks"
        type="textarea"
        hint="One on each line."
        value={subtasks}
        error={errorOf('subtasks')}
        onChange={setSubtasks}
      />
      <div className="project-form-actions">
        <button
          type="button"
          onClick={() => {
            clear();
            onDone(null);
          }}
        >
          Cancel
        </button>
        <button type="submit" disabled={creating}>
          {`Create ${noun}`}
        </button>
      </div>
    </form>
  );
}

/** A task's link as its card shows it: the note's path without `.md`, or that it is not in the vault now. */
export function linkText(path: string | null): string {
  return path === null ? 'A note not in the vault' : path.replace(/\.md$/u, '');
}

/** A task's rule in words within a sentence: "every week on Monday", "3 days after completion" (UC-35). */
export function repeatText(rule: Recurrence): string {
  const said = describeRecurrence(rule);
  return `${said.charAt(0).toLowerCase()}${said.slice(1)}`;
}

/**
 * A task's estimate as its card says it: "2 sessions", or with its completed focus sessions counted against it (UC-47
 * step 3, FR-PO-11), "1 of 2 sessions", above it once past it (AF-03).
 */
export function estimateText(estimate: number, done: number | null): string {
  const sessions = `${String(estimate)} session${estimate === 1 ? '' : 's'}`;
  return done === null ? sessions : `${String(done)} of ${sessions}`;
}

/** A way a card moves by keyboard (UC-34, FR-TK-10): up or down its column, or to the column on either side. */
export type CardMove = 'up' | 'down' | 'left' | 'right';

const CARD_MOVES: Readonly<Record<string, CardMove>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

/** The keys that move a focused card, as `aria-keyshortcuts` names them. */
const CARD_MOVE_KEYS = 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight';

/**
 * A task's card on its board (UC-32): its title, and what it has of its due date and time, a sign that it repeats named
 * by its rule (UC-35), tags, estimate with the focus sessions done against it (UC-47), subtasks done, and linked notes, each opened by `onOpenNote` when given (FR-TK-06). Its title opens the task with `onOpen`,
 * when given (UC-33 step 1). A done task's card shows it, ticked, and a tick moves it with `onSetDone` (UC-34 AF-01,
 * AF-02). An issue's has no tick: it says whether it is open or closed and why, and Close (as *completed*) or Reopen moves
 * it with `onSetDone` (UC-63). Given `dragType`, it is dragged carrying its id as that type; given `onMove`, Alt and an arrow key move it
 * from the focused card (FR-TK-10), which `moveHint`, the id of the board's one hint, says. Each new `focusKey` puts the
 * focus back on it, after a move took it elsewhere.
 */
const SHORT_DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** A day of the calendar as the plans and the suggestions say it (UC-39): "Dec 7". */
export function shortDay(date: string): string {
  return SHORT_DAY.format(new Date(`${date}T12:00:00.000Z`));
}

/** How a task's plan reads (UC-39): "Planned for today", or the day it was planned for when it is another. */
export function plannedText(plannedFor: string, today: string): string {
  return plannedFor === today ? 'Planned for today' : `Planned ${shortDay(plannedFor)}`;
}

/**
 * A card's compact today action (UC-39 step 1, FR-TD-04, FR-TD-05): an open task neither planned nor due today or
 * overdue is added to today; a planned one says so and is removed. None for a done task (AF-02) or one due today or
 * overdue (AF-01). A button of its own, reached by keyboard after the card's title.
 */
function TodayAction({
  task,
  today,
  busy,
  onSetPlanned,
}: {
  task: Task;
  today: string;
  busy: boolean;
  onSetPlanned: (planned: boolean) => void;
}) {
  const offer = todayOffer(task, today);
  if (offer === null) {
    return null;
  }
  return (
    <p className="task-card-today">
      {offer === 'remove' && task.plannedFor !== null ? <span>{plannedText(task.plannedFor, today)}</span> : null}
      <button
        type="button"
        className="button-quiet button-small"
        aria-label={offer === 'add' ? `Add to today: ${task.title}` : `Remove from today: ${task.title}`}
        title={offer === 'add' ? 'Add to today' : 'Remove from today'}
        disabled={busy}
        onClick={() => {
          onSetPlanned(offer === 'add');
        }}
      >
        {offer === 'add' ? '+ Today' : 'Remove'}
      </button>
    </p>
  );
}

export function TaskCard({
  task,
  onOpenNote,
  onOpen,
  onSetDone,
  onMove,
  dragType,
  focusKey,
  moveHint,
  busy = false,
  today,
  onSetPlanned,
  planBusy = false,
  focusDone = null,
}: {
  task: Task;
  onOpenNote?: (path: string) => void;
  onOpen?: (task: Task) => void;
  onSetDone?: (done: boolean) => void;
  onMove?: (move: CardMove) => void;
  dragType?: string;
  focusKey?: number;
  moveHint?: string;
  busy?: boolean;
  /** Today on the device's calendar, YYYY-MM-DD: what the today action is offered by (UC-39). */
  today?: string;
  /** Adds the task to today, or removes it (UC-39); without it, the card offers neither. */
  onSetPlanned?: (planned: boolean) => void;
  /** Whether a plan is being changed: the today action waits. */
  planBusy?: boolean;
  /** Its completed focus sessions, said against its estimate (UC-47 step 3); null when unknown here. */
  focusDone?: number | null;
}) {
  const due = task.dueDate === null ? null : [task.dueDate, task.dueTime].filter((part) => part !== null).join(' ');
  const done = task.subtasks.filter((subtask) => subtask.done).length;
  const title = useRef<HTMLButtonElement>(null);
  const tick = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusKey !== undefined) {
      (title.current ?? tick.current)?.focus();
    }
  }, [focusKey]);

  function keyDown(event: KeyboardEvent) {
    const move = CARD_MOVES[event.key];
    if (onMove === undefined || move === undefined || !event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    event.preventDefault();
    onMove(move);
  }

  return (
    <article
      aria-label={task.title}
      className={task.done ? 'task-card task-card-done' : 'task-card'}
      draggable={dragType === undefined ? undefined : true}
      onDragStart={
        dragType === undefined
          ? undefined
          : (event) => {
              event.dataTransfer.setData(dragType, task.id);
              event.dataTransfer.effectAllowed = 'move';
            }
      }
      onKeyDown={keyDown}
    >
      <h3 className="task-card-title">
        {task.kind === 'Issue' && task.number !== null ? (
          <span className="task-card-number">{issueNumberText(task)}</span>
        ) : null}
        {/* An issue has no Done box: it is closed and reopened (UC-63). */}
        {onSetDone === undefined || task.kind === 'Issue' ? null : (
          <input
            ref={tick}
            type="checkbox"
            className="task-card-done-box"
            aria-label={`Done: ${task.title}`}
            checked={task.done}
            disabled={busy}
            onChange={(event) => {
              onSetDone(event.target.checked);
            }}
          />
        )}
        {onOpen === undefined ? (
          task.title
        ) : (
          <button
            ref={title}
            type="button"
            className="task-card-open"
            aria-keyshortcuts={onMove === undefined ? undefined : CARD_MOVE_KEYS}
            aria-describedby={onMove === undefined ? undefined : moveHint}
            onClick={() => {
              onOpen(task);
            }}
          >
            {task.title}
          </button>
        )}
      </h3>
      {task.kind === 'Issue' && task.number === null ? <p className="task-card-detail">{DRAFT_ISSUE}</p> : null}
      {task.kind === 'Issue' ? (
        <p className="task-card-state">
          <span>{issueStateText(task)}</span>
          {onSetDone === undefined ? null : (
            <button
              type="button"
              className="button-quiet button-small"
              disabled={busy}
              aria-label={task.done ? `Reopen “${task.title}”` : `Close “${task.title}” as completed`}
              onClick={() => {
                onSetDone(!task.done);
              }}
            >
              {task.done ? 'Reopen' : 'Close'}
            </button>
          )}
        </p>
      ) : null}
      {due === null ? null : <p className="task-card-detail">Due {due}</p>}
      {task.milestone === null ? null : (
        <p className="task-card-detail">{`Milestone ${milestoneText(task.milestone)}`}</p>
      )}
      {today === undefined || onSetPlanned === undefined ? null : (
        <TodayAction task={task} today={today} busy={planBusy} onSetPlanned={onSetPlanned} />
      )}
      {task.recurrence === null ? null : (
        <p className="task-card-detail">
          <span
            role="img"
            className="task-card-repeat"
            aria-label={`Repeats ${repeatText(task.recurrence)}`}
            title={`Repeats ${repeatText(task.recurrence)}`}
          >
            ↻
          </span>
        </p>
      )}
      {task.tags.length === 0 ? null : (
        <ul aria-label="Tags" className="task-card-tags">
          {task.tags.map((tag) => (
            <li key={tag}>{tag}</li>
          ))}
        </ul>
      )}
      {task.estimate === null ? null : <p className="task-card-detail">{estimateText(task.estimate, focusDone)}</p>}
      {task.subtasks.length === 0 ? null : (
        <p className="task-card-detail">{`${String(done)}/${String(task.subtasks.length)} subtasks`}</p>
      )}
      {task.links.length === 0 ? null : (
        <ul aria-label="Linked notes" className="task-card-links">
          {task.links.map((link) => (
            <li key={link.noteId}>
              {link.path === null || onOpenNote === undefined ? (
                linkText(link.path)
              ) : (
                <button
                  type="button"
                  className="task-card-link"
                  onClick={() => {
                    if (link.path !== null) {
                      onOpenNote(link.path);
                    }
                  }}
                >
                  {linkText(link.path)}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
