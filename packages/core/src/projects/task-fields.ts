import { MosaicError } from '../errors';
import { AmbiguousIdError, type IdMatch } from '../id-prefix';

// A task's fields as the User gives them (UC-32 step 2, FR-TK-01 to FR-TK-07), checked before it is saved (step 3):
// each refusal names the field it is about, so the app says it under that field and the CLI says why.

/** The longest title, in characters (FR-TK-01). */
export const MAX_TASK_TITLE_LENGTH = 200;

/** The fields of a task a refusal can be about. */
export type TaskField =
  | 'title'
  | 'description'
  | 'startDate'
  | 'dueDate'
  | 'dueTime'
  | 'tags'
  | 'estimate'
  | 'links'
  | 'subtasks'
  | 'project'
  | 'recurrence'
  | 'milestone';

/** A task's field was refused: `field` says which. */
export class TaskFieldError extends MosaicError {
  constructor(
    code: string,
    message: string,
    readonly field: TaskField,
  ) {
    super(code, message);
  }
}

/** AF-01: the title is empty. */
export class TaskTitleRequiredError extends TaskFieldError {
  constructor() {
    super('task-title-required', 'A task needs a title.', 'title');
  }
}

/** AF-01: the title is longer than 200 characters. */
export class TaskTitleTooLongError extends TaskFieldError {
  constructor() {
    super(
      'task-title-too-long',
      `A task's title has at most ${String(MAX_TASK_TITLE_LENGTH)} characters: put the rest in its description.`,
      'title',
    );
  }
}

/** A start or due date is not a day of the calendar written YYYY-MM-DD. */
export class TaskDateInvalidError extends TaskFieldError {
  constructor(field: 'startDate' | 'dueDate') {
    super('task-date-invalid', 'A date is a day of the calendar, written YYYY-MM-DD.', field);
  }
}

/** The due time is not a time of the day written HH:MM. */
export class TaskTimeInvalidError extends TaskFieldError {
  constructor() {
    super('task-time-invalid', 'A time is written HH:MM, from 00:00 to 23:59.', 'dueTime');
  }
}

/** AF-02: a due time was set without a due date. */
export class TaskDueDateRequiredError extends TaskFieldError {
  constructor() {
    super('task-due-date-required', 'A due time needs a due date: set the date it is due.', 'dueDate');
  }
}

/** UC-42: a work item without a due date is on no day of the calendar, so it moves to none. */
export class TaskNotDueError extends TaskFieldError {
  constructor() {
    super('task-not-due', 'The task has no due date: set one to put it on the calendar.', 'dueDate');
  }
}

/** AF-05: the start date is after the due date. */
export class TaskStartAfterDueError extends TaskFieldError {
  constructor() {
    super(
      'task-start-after-due',
      'The start date is after the due date: start on the due date or before.',
      'startDate',
    );
  }
}

/** AF-03: the estimate is below 1, or not a whole number of sessions. */
export class TaskEstimateInvalidError extends TaskFieldError {
  constructor() {
    super('task-estimate-invalid', 'The estimate is a whole number of Pomodoro sessions, at least 1.', 'estimate');
  }
}

/** A subtask has no text (§4.11 Subtask.Text). */
export class SubtaskTextRequiredError extends TaskFieldError {
  constructor() {
    super('subtask-text-required', 'A subtask needs some text.', 'subtasks');
  }
}

/**
 * AF-04: a note the task links to does not exist; `path` is the note asked for, which the app offers to create (UC-18).
 */
export class LinkedNoteNotFoundError extends TaskFieldError {
  constructor(readonly path: string) {
    super('linked-note-not-found', 'There is no such note: create it, or link another one.', 'links');
  }
}

/** A task goes to a normal project or the Inbox (FR-TK-01): an issue project holds issues (UC-61 AF-06). */
export class TaskProjectNotNormalError extends TaskFieldError {
  constructor() {
    super(
      'task-project-not-normal',
      'An issue project holds issues, not tasks: pick a normal project or the Inbox.',
      'project',
    );
  }
}

/** An issue moves to another issue project only (FR-IS-06): a normal project holds tasks (FR-TK-08). */
export class IssueProjectNotIssueError extends TaskFieldError {
  constructor() {
    super(
      'issue-project-not-issue',
      'A normal project holds tasks, not issues: an issue moves to another issue project.',
      'project',
    );
  }
}

/**
 * UC-51 AF-05: the issue's issue project is gone for good, so it is restored into an issue project picked (FR-TR-03),
 * never the Inbox.
 */
export class IssueProjectNeededError extends TaskFieldError {
  constructor() {
    super(
      'issue-project-needed',
      'Its issue project is gone for good: pick an issue project to restore it into.',
      'project',
    );
  }
}

/** UC-51 AF-05: the issue's issue project is gone for good, and the vault has no other issue project to take it. */
export class NoIssueProjectError extends TaskFieldError {
  constructor() {
    super(
      'no-issue-project',
      'Its issue project is gone for good, and there is no other issue project to restore it into: create one first.',
      'project',
    );
  }
}

/**
 * UC-51 AF-04: the issue's issue project is in the Trash, and comes back with it (VaultTrash.restore): the work items
 * alone never restore it, as that would put it in the Inbox.
 */
export class IssueProjectInTrashError extends TaskFieldError {
  constructor() {
    super('issue-project-in-trash', 'Its issue project is in the Trash: restore it from the Trash with it.', 'project');
  }
}

/** No project was picked, and the vault has no Inbox on this device yet (FR-PJ-03): it comes with the next sync. */
export class TaskInboxNotFoundError extends TaskFieldError {
  constructor() {
    super('task-inbox-not-found', 'The vault has no Inbox on this device yet: sync, or pick a project.', 'project');
  }
}

/** UC-33: the task asked for is not one this device holds out of the Trash. */
export class TaskNotFoundError extends MosaicError {
  constructor() {
    super('task-not-found', 'There is no such task: it was deleted, or its id is not that of a task.');
  }
}

/** UC-33: the start of an id given is the start of more than one task's. */
export class TaskAmbiguousError extends AmbiguousIdError {
  constructor(given: string, matches: readonly IdMatch[]) {
    super(
      'task-ambiguous',
      `${String(matches.length)} tasks have an id starting with “${given}”: give more of it.`,
      matches,
    );
  }
}

/**
 * UC-62: the issue asked for is not one this device holds out of the Trash: no issue has that reference, `app#12`, in
 * that project now, or that id.
 */
export class IssueNotFoundError extends MosaicError {
  constructor() {
    super(
      'issue-not-found',
      'There is no such issue: it was deleted or moved, or it is not an issue. Give it as app#12, or by its id.',
    );
  }
}

/** UC-62: the start of an id given is the start of more than one issue's. */
export class IssueAmbiguousError extends AmbiguousIdError {
  constructor(given: string, matches: readonly IdMatch[]) {
    super(
      'issue-ambiguous',
      `${String(matches.length)} issues have an id starting with “${given}”: give more of it.`,
      matches,
    );
  }
}

/** UC-33: a link to remove is not one the task has. */
export class TaskLinkNotFoundError extends TaskFieldError {
  constructor() {
    super('task-link-not-found', 'The task does not link to that note.', 'links');
  }
}

/** UC-33: a line of the checklist asked for is not one the task has. */
export class SubtaskNotFoundError extends TaskFieldError {
  constructor() {
    super(
      'subtask-not-found',
      'The task has no such subtask: it was removed, or it is not one of its own.',
      'subtasks',
    );
  }
}

/** A task's details as the User gives them (step 2). */
export interface TaskFieldsInput {
  title: string;
  /** Markdown (FR-TK-02). */
  description?: string | null;
  /** YYYY-MM-DD. */
  startDate?: string | null;
  /** YYYY-MM-DD. */
  dueDate?: string | null;
  /** HH:MM, only with a due date (AF-02). */
  dueTime?: string | null;
  tags?: readonly string[];
  /** Pomodoro sessions, at least 1 (AF-03). */
  estimate?: number | null;
  /** The checklist's lines, in order (FR-TK-07). */
  subtasks?: readonly string[];
}

/** A task's details as it stores them. */
export interface TaskFields {
  title: string;
  description: string | null;
  startDate: string | null;
  dueDate: string | null;
  dueTime: string | null;
  /** One for each tag ignoring case, as first written, in the order given. */
  tags: string[];
  estimate: number | null;
  subtasks: string[];
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;

/** Whether `value` is a day of the calendar written YYYY-MM-DD. */
export function isCalendarDate(value: string): boolean {
  const match = DATE.exec(value);
  if (match === null) {
    return false;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Whether `value` is a time of the day written HH:MM. */
export function isTimeOfDay(value: string): boolean {
  return TIME.test(value);
}

function given(value: string | null | undefined): string | null {
  const kept = value?.trim() ?? '';
  return kept === '' ? null : kept;
}

function date(value: string | null | undefined, field: 'startDate' | 'dueDate'): string | null {
  const kept = given(value);
  if (kept !== null && !isCalendarDate(kept)) {
    throw new TaskDateInvalidError(field);
  }
  return kept;
}

/**
 * The details of a task as it is saved (step 3): the title trimmed, required and at most 200 characters (AF-01); a blank
 * description none; dates real days of the calendar, a due time only with a due date (AF-02), and the start not after
 * the due date (AF-05); tags trimmed, empty ones dropped, one for each spelling ignoring case (FR-TK-04); an estimate a
 * whole number of at least 1 (AF-03); every subtask with some text. Refused with the TaskFieldError of its field.
 */
export function checkTaskFields(input: TaskFieldsInput): TaskFields {
  const title = input.title.trim();
  if (title === '') {
    throw new TaskTitleRequiredError();
  }
  // Counted in characters as Unicode counts them (code points), not in UTF-16 units.
  if (Array.from(title).length > MAX_TASK_TITLE_LENGTH) {
    throw new TaskTitleTooLongError();
  }
  const description = input.description == null || input.description.trim() === '' ? null : input.description;
  const startDate = date(input.startDate, 'startDate');
  const dueDate = date(input.dueDate, 'dueDate');
  const dueTime = given(input.dueTime);
  if (dueTime !== null && !isTimeOfDay(dueTime)) {
    throw new TaskTimeInvalidError();
  }
  if (dueTime !== null && dueDate === null) {
    throw new TaskDueDateRequiredError();
  }
  if (startDate !== null && dueDate !== null && startDate > dueDate) {
    throw new TaskStartAfterDueError();
  }
  const estimate = input.estimate ?? null;
  if (estimate !== null && !(Number.isSafeInteger(estimate) && estimate >= 1)) {
    throw new TaskEstimateInvalidError();
  }
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const tag of input.tags ?? []) {
    const kept = tag.trim();
    const folded = kept.normalize('NFC').toLowerCase();
    if (kept !== '' && !seen.has(folded)) {
      seen.add(folded);
      tags.push(kept);
    }
  }
  const subtasks = (input.subtasks ?? []).map((line) => line.trim());
  if (subtasks.some((line) => line === '')) {
    throw new SubtaskTextRequiredError();
  }
  return { title, description, startDate, dueDate, dueTime, tags, estimate, subtasks };
}
