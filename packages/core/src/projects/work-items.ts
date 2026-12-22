import { AgentDeviceRefusedError } from '../accounts/errors';
import { matchingIds, type IdMatch } from '../id-prefix';
import { isNotePath } from '../notes/entry-names';
import type { DeletedPermanently } from '../notes/notes';
import { systemClock, type Clock } from '../platform/clock';
import type { VaultStore } from '../storage/vault-store';
import type { FocusItem } from '../pomodoro/focus-history';
import { HistoryNothingToUndoError, HistoryProjectGoneError } from '../history/history-errors';
import { canonicalJson, TRASHED_AT_CHANGE } from '../history/history-records';
import { NO_HISTORY, type HistoryRecorder } from '../history/item-history';
import { readFieldRecord } from '../sync/field-merge';
import { ItemChangedError, type ItemChangeInput, type PermanentDeletion } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import {
  TrashEntryInProjectError,
  TrashEntryNotFoundError,
  TrashProjectNotNeededError,
  type TrashEntry,
} from '../trash/trash';
import { randomUuid } from '../vault/content-keys';
import {
  AGENT_CANNOT_DELETE_WORK_ITEMS,
  AGENT_CANNOT_LINK_NOTES,
  AGENT_CANNOT_USE_TRASH,
  AGENT_ISSUES_IN_ITS_PROJECTS,
  AGENT_NOT_ITS_PROJECT,
  AGENT_TASKS_IN_ITS_PROJECTS,
  AGENT_TASKS_MOVE_IN_ITS_PROJECTS,
} from '../vault/project-content-keys';
import {
  ColumnNotFoundError,
  placeColumn,
  type BoardWorkItems,
  type ColumnWorkItem,
  type LastColumnChange,
  type SettledBoard,
} from './board-columns';
import {
  MilestoneNotFoundError,
  TaskMilestoneNotIssueError,
  type MilestoneRef,
  type Milestones,
  type TaskMilestone,
} from './milestones';
import type { HeldWorkItems, ProjectWorkItems, WorkItemsTarget } from './project-deletion';
import { ProjectNotFoundError } from './project-names';
import {
  anchoredOn,
  checkRecurrence,
  daysBetween,
  firstOccurrence,
  followingDueDate,
  IssueCannotRepeatError,
  localDate,
  shiftDate,
  type Recurrence,
} from './recurrence';
import { changeRecord, deletedWithProject, DELETION_MARK, readProjectRecord, WORK_ITEM_KIND } from './project-records';
import type { BoardColumn, Project, ProjectBoard } from './projects';
import {
  checkTaskFields,
  isCalendarDate,
  IssueAmbiguousError,
  IssueNotFoundError,
  IssueProjectInTrashError,
  IssueProjectNeededError,
  IssueProjectNotIssueError,
  LinkedNoteNotFoundError,
  NoIssueProjectError,
  SubtaskNotFoundError,
  SubtaskTextRequiredError,
  TaskAmbiguousError,
  TaskDateInvalidError,
  TaskInboxNotFoundError,
  TaskLinkNotFoundError,
  TaskNotDueError,
  TaskNotFoundError,
  TaskProjectNotNormalError,
  type TaskFieldsInput,
} from './task-fields';
import { TaskAlreadyDueError, TaskAlreadyPlannedError, TaskDoneError, TaskNotPlannedError } from './today-plans';
import {
  foldTag,
  linkField,
  readWorkItemRecord,
  CLOSE_REASONS,
  removeSubtask,
  subtaskChanges,
  subtaskFields,
  tagField,
  workItemValues,
  writeWorkItemRecord,
  type CloseReason,
  type Subtask,
  type WorkItemKind,
  type WorkItemRecord,
} from './work-item-records';

/** A task to create (UC-32 step 2): its details, the notes it links to and its project. */
export interface CreateTask extends TaskFieldsInput {
  /** The project's key or identifier: a normal project, or the Inbox when absent (FR-TK-01). */
  project?: string;
  /** The notes it links to (FR-TK-06), each by its path in the vault, `.md` or not. */
  links?: readonly string[];
  /**
   * An issue's milestone (UC-65, FR-IS-08): an open milestone of its project, by its id or its title ignoring case; none
   * when absent or null. A task has none (TaskMilestoneNotIssueError).
   */
  milestone?: string | null;
}

/**
 * An issue to create (UC-61 step 1, FR-IS-01, FR-IS-02): a task's details, its due time included (the owner's decision of
 * 2026-12-12, UC-62), but a repeat, the notes it links to, and its issue project, by key or identifier, which it is
 * required to name. The labels are its tags, and its milestone one of its project's (UC-65).
 */
export interface CreateIssue extends Omit<CreateTask, 'project'> {
  project: string;
}

/**
 * Changes to a task (UC-33 steps 1 and 2): each field given is set, null clearing it, and each absent one stays as it is,
 * so only what the User changed is written and another device's change to another field survives the merge (AF-02).
 */
export interface EditTask {
  title?: string;
  /** Markdown (FR-TK-02); null or blank for none. */
  description?: string | null;
  /** YYYY-MM-DD, not after the due date. */
  startDate?: string | null;
  dueDate?: string | null;
  /** HH:MM, only with a due date. */
  dueTime?: string | null;
  /** Pomodoro sessions, at least 1. */
  estimate?: number | null;
  /** Tags to add, as written; one the task has in another case takes this spelling (FR-TK-04). */
  addTags?: readonly string[];
  /** Tags to remove, compared ignoring case; one the task does not have is nothing to remove. */
  removeTags?: readonly string[];
  /** Notes to link to (FR-TK-06), each by its path in the vault, `.md` or not. */
  addLinks?: readonly string[];
  /** Links to remove, each by the note's item id, or by its path while the note is in the vault. */
  removeLinks?: readonly string[];
  /**
   * The key or identifier of the project it moves to, at the end of its board's first column: a normal project for a task
   * (FR-TK-08), an issue project for an issue (FR-IS-06).
   */
  project?: string;
  /**
   * An issue's milestone (UC-65, FR-IS-08, UC-62 AF-02): one of its project's milestones, by its id or its title
   * ignoring case, an open one, or the closed one it has already; null clearing it. Moved to another project, an issue
   * leaves its milestone behind unless one of that project's is given.
   */
  milestone?: string | null;
}

/**
 * Where a task moves on its board (UC-34 step 2, FR-TK-10), in any view: a column and a place in it. What is absent
 * stays: its own column, and the end of the column.
 */
export interface MoveTask {
  /** The identifier of a column of the task's board. */
  column?: string;
  /** Its place among the column's other tasks, 0 for the first; past the last, the last. */
  index?: number;
}

/** A task deleted to the Trash (UC-50 for a task): it as it was, and when. */
export interface DeletedTask {
  task: Task;
  trashedAt: Date;
}

/** A task restored from the Trash (UC-51 for a task): it as it is now, where it went, and when it had been deleted. */
export interface RestoredTask {
  task: Task;
  /**
   * The project it is in now: its own, or the Inbox when a task's is gone (AF-02), or the issue project picked when an
   * issue's is gone for good (AF-05).
   */
  project: Project;
  /** The name of the column it is in. */
  column: string;
  /** Whether a task went to the Inbox because its project is in the Trash or gone for good (AF-02). */
  inbox: boolean;
  /** Whether an issue went into the issue project picked, its own gone for good (AF-05): a draft there until numbered. */
  moved: boolean;
  trashedAt: Date;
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
  /** Whether it is done, a task, or closed, an issue: in its board's last column (FR-TK-11, FR-IS-04). */
  done: boolean;
  completedAt: number | null;
  createdAt: number;
  /** By the note's path, the missing ones last. */
  links: TaskLink[];
  subtasks: Subtask[];
  /** How it repeats (UC-35); null when it does not. */
  recurrence: Recurrence | null;
  /** The day it was added to today for, YYYY-MM-DD (UC-39); null when it is not planned. */
  plannedFor: string | null;
  /** A task of a normal project, or an issue of an issue project (UC-61). */
  kind: WorkItemKind;
  /** An issue's number in its project (FR-IS-03): null while it is a draft, not synced yet, and for a task. */
  number: number | null;
  /** Why an issue is closed (UC-63, FR-IS-04): set while it is closed, in the last column; null while open, and for a task. */
  closeReason: CloseReason | null;
  /**
   * An issue's milestone (UC-65): one of its project's out of the Trash; null for none, for a task, and for one naming a
   * milestone in the Trash, gone or of another project.
   */
  milestone: TaskMilestone | null;
}

/**
 * Where a task a link names is (UC-37: a checklist line's link opens its task): open in its project, in the Trash, or
 * gone, deleted for good or never on this device (not synced here yet).
 */
export type TaskWhereabouts =
  { state: 'open'; task: Task; project: Project } | { state: 'trashed' } | { state: 'gone' };

/**
 * A task on the Today dashboard (UC-38 step 2, FR-TD-02): open and due on or before the day asked, with its project, and
 * whether it is overdue, its due date before that day.
 */
export interface DueTask {
  task: Task;
  project: Project;
  overdue: boolean;
}

/**
 * A task planned for today on the dashboard (UC-39 step 2, FR-TD-03): open and planned for the day asked or before it, with
 * its project, and whether it was planned on an earlier day.
 */
export interface PlannedTask {
  task: Task;
  project: Project;
  earlier: boolean;
}

/**
 * A task the dashboard suggests adding to today (UC-39 step 1, the owner's decision of 2026-12-09), and why: its start
 * date has come (`started`, `date` its start date), or it is due within the next 7 days (`due`, `date` its due date).
 */
export interface SuggestedTask {
  task: Task;
  project: Project;
  reason: 'started' | 'due';
  date: string;
}

/**
 * A work item on the calendar (UC-40 step 2, FR-CA-06, BR-24): one with a due date, open or done, with its project. It
 * shows on its due date, at its due time when it has one, in the all-day row when it has none.
 */
export interface DatedTask {
  task: Task;
  project: Project;
}

/** How many tasks the dashboard suggests at most. */
export const SUGGESTED_TASKS = 8;

/** How many days ahead a task due is suggested. */
const SUGGESTED_DUE_DAYS = 7;

/** By title, ignoring case, then as written, then by id: what breaks the dashboard's ties. */
function byTitle(left: Task, right: Task): number {
  return (
    byText(left.title.toLowerCase(), right.title.toLowerCase()) ||
    byText(left.title, right.title) ||
    byText(left.id, right.id)
  );
}

/** The order of the planned tasks (UC-39): by the day planned for, the oldest first, then by title. */
function byPlan(a: PlannedTask, b: PlannedTask): number {
  return byText(a.task.plannedFor ?? '', b.task.plannedFor ?? '') || byTitle(a.task, b.task);
}

/**
 * The order of the suggestions: those started first, the latest start first (the nearest today), then those due soon,
 * the soonest first, by due time, those without one last; then by title.
 */
function bySuggestion(a: SuggestedTask, b: SuggestedTask): number {
  if (a.reason !== b.reason) {
    return a.reason === 'started' ? -1 : 1;
  }
  const byDate = a.reason === 'started' ? byText(b.date, a.date) : byText(a.date, b.date);
  return (
    byDate ||
    (a.reason === 'due' ? byText(a.task.dueTime ?? '99:99', b.task.dueTime ?? '99:99') : 0) ||
    byTitle(a.task, b.task)
  );
}

/**
 * The order of the dashboard's due tasks (UC-38): by due date, so the overdue come first, the oldest first; then by due
 * time, those without one last; then by title, ignoring case; then by id.
 */
function byDue(a: DueTask, b: DueTask): number {
  const left = a.task;
  const right = b.task;
  return (
    byText(left.dueDate ?? '', right.dueDate ?? '') ||
    byText(left.dueTime ?? '99:99', right.dueTime ?? '99:99') ||
    byTitle(left, right)
  );
}

/**
 * The order of the calendar's work items (UC-40): by due date; within a day, those without a due time first, as the
 * all-day row is above the hours, then by due time; then by title.
 */
function byDueDate(a: DatedTask, b: DatedTask): number {
  const left = a.task;
  const right = b.task;
  return (
    byText(left.dueDate ?? '', right.dueDate ?? '') ||
    byText(left.dueTime ?? '', right.dueTime ?? '') ||
    byTitle(left, right)
  );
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
    get(itemId: string): Promise<LocalItem | null>;
    itemAt(path: string): Promise<string | null>;
    files(): Promise<{ path: string; itemId: string }[]>;
  }>;
  /** What saves, trashes and deletes permanently the work items: the SyncEngine. */
  sync: {
    save(change: ItemChangeInput): Promise<LocalItem>;
    setTrashed(itemId: string, trashedAt: Date | null): Promise<LocalItem | null>;
    deletePermanently(itemId: string): Promise<PermanentDeletion | null>;
  };
  /** The vault's projects, which hold the work items: they ask the work items back through `board` and `project`. */
  projects: () => WorkItemProjects;
  /**
   * Refuses an agent device what it may not do (§7), and names a repeating task's next occurrence (UC-36 AF-01):
   * ProjectContentKeys.
   */
  keys: {
    requireFullDevice(refusal: string): Promise<void>;
    nextOccurrenceId(contentKeyId: string, completedId: string): Promise<string | null>;
  };
  /** The vault folder, where linked notes are: a note another app wrote becomes an item so a task can name it. */
  vault?: () => Promise<VaultStore>;
  clock?: Clock;
  /**
   * The time zone of the device's calendar, whose today a repeating task's first due date counts from, and whose day a
   * task was completed on: its own when absent.
   */
  timeZone?: string;
  newId?: () => string;
  /** What records every change made here as an entry of the work item's history (FR-HI-01): ItemHistory; none when absent. */
  history?: HistoryRecorder;
  /** The projects' milestones, which issues name (UC-65): Milestones; none when absent. */
  milestones?: () => Pick<Milestones, 'refs' | 'forIssue'>;
}

/** What a work item shows besides its record: where its linked notes are, and the milestones it may name (UC-65). */
interface Shown {
  paths: ReadonlyMap<string, string>;
  milestones: ReadonlyMap<string, MilestoneRef>;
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

/**
 * When a repeating task's next occurrence's fields are written (UC-36): before any change a User makes, as the Inbox's
 * are, so two devices making it write it alike and any change made to it since wins its merge.
 */
const NEXT_OCCURRENCE_WRITTEN_AT = 0;

/** How many times a change of a task is made again when a sync changed the task meanwhile. */
const CHANGE_TRIES = 3;

/** An undo's change (UC-69): the history entry it undoes, which its own entry names. */
export interface UndoMark {
  undoes?: string;
}

/** The fields an undo never gives back (UC-69): what the item is, when it was made, and the number the sync gave it. */
const UNDONE_NEVER: ReadonlySet<string> = new Set(['kind', 'createdAt', 'number', 'numberedIn']);

/** A work item's details, which an undo checks together as an edit does. */
const DETAIL_FIELDS = ['title', 'description', 'startDate', 'dueDate', 'dueTime', 'estimate'] as const;

/** A task's own fields, given back as they were: an issue never repeats (FR-IS-02). */
const OWN_FIELDS: ReadonlySet<string> = new Set(['recurrence', 'scheduledFor']);

/** The fields of a work item's lists: a tag, a link or a checklist line's part (work-item-records.ts). */
const LIST_FIELD = /^(tag|link|subtask):/u;

/** A subtask's text as kept: trimmed; SubtaskTextRequiredError when none is left (§4.11 Subtask.Text). */
function subtaskText(text: string): string {
  const kept = text.trim();
  if (kept === '') {
    throw new SubtaskTextRequiredError();
  }
  return kept;
}

/**
 * The position that puts a line at `index` among `lines`, first to last (0 first, `lines.length` last): halfway between
 * its neighbours', one below the first or one above the last, so only its own position changes (FR-SY-06).
 */
function placeAt(lines: readonly Subtask[], index: number): number {
  const at = Math.max(0, Math.min(index, lines.length));
  const before = lines[at - 1];
  const after = lines[at];
  if (before !== undefined && after !== undefined) {
    return (before.position + after.position) / 2;
  }
  if (before !== undefined) {
    return before.position + 1;
  }
  return after === undefined ? 0 : after.position - 1;
}

/**
 * The reason an issue in the last column is closed with (UC-63): its own while it is closed with one, *completed* when it
 * enters the column open (AF-01), or was closed without one, as a record closed before issues had reasons was.
 */
function closingReason(record: WorkItemRecord): CloseReason {
  return record.completedAt !== null && record.closeReason !== null ? record.closeReason : 'Completed';
}

/**
 * The milestone `record` names, as it shows (UC-65): one of its own project's out of the Trash; none for one in the Trash,
 * gone or of another project, which two devices' changes can leave (work-item-records.ts).
 */
function milestoneOf(record: WorkItemRecord, milestones: ReadonlyMap<string, MilestoneRef>): TaskMilestone | null {
  const ref = record.milestone === null ? undefined : milestones.get(record.milestone);
  return ref?.projectId === record.project ? { id: ref.id, title: ref.title, closed: ref.closed } : null;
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
  private readonly history: HistoryRecorder;
  private changing: Promise<unknown> = Promise.resolve();

  /** The boards' work items as their columns need them (UC-30): what Projects takes as `workItems`. */
  readonly board: BoardWorkItems;

  /** The projects' work items as deleting a project needs them (UC-31): what Projects takes as `projectWorkItems`. */
  readonly project: ProjectWorkItems;

  constructor(private readonly options: WorkItemsOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
    this.history = options.history ?? NO_HISTORY;
    this.board = {
      of: (projectId) => this.columnItems(projectId),
      move: (projectId, ids, columnId, board) => this.moveInBoard(projectId, ids, columnId, board.lastColumnId),
      lastColumnChanged: (projectId, change) => this.oneAtATime(() => this.lastColumnChangedNow(projectId, change)),
      settleDone: (projectId, ids, board) => this.oneAtATime(() => this.settleDoneNow(projectId, ids, board)),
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
    return this.oneAtATime(async () => {
      const full = await this.creating(input);
      return this.createNow(input, await this.projectFor(input.project, full), full);
    });
  }

  /**
   * Creates an issue (UC-61 steps 1 and 2, FR-IS-01, FR-IS-02) in the issue project `input.project` names: its details
   * checked as a task's are, each refusal the TaskFieldError of its field (AF-01, AF-02), at the end of its board's first
   * column, a draft without a number, which its first sync numbers before it uploads it (FR-SY-23, issue-numbers.ts), and
   * the first entry of its history recorded (FR-HI-01). In a normal project, a task instead (AF-06, UC-32): the work item
   * answered says which it is. ProjectNotFoundError without the project. An agent device creates issues in its projects,
   * which are all it holds, and links no note (AgentDeviceRefusedError), as for tasks (§7).
   */
  createIssue(input: CreateIssue): Promise<Task> {
    return this.createWorkItem(input);
  }

  /**
   * Creates a work item in the project `input.project` names, the Inbox when it names none (UC-32, UC-61): a task in a
   * normal project, an issue in an issue project, which never repeats.
   */
  createWorkItem(input: CreateTask): Promise<Task> {
    return this.oneAtATime(async () => {
      const full = await this.creating(input);
      const project =
        input.project === undefined ? await this.projectFor(undefined, full) : await this.anyProject(input.project);
      return this.createNow(input, project, full);
    });
  }

  /**
   * Discards the issue `id` while it is a draft never uploaded (UC-61 AF-05: the CLI creating an issue it could not
   * number), with its history: true when it did; false when it is no such draft, numbered or uploaded already.
   */
  discardDraft(id: string): Promise<boolean> {
    return this.oneAtATime(async () => {
      const item = await (await this.options.items()).get(id);
      const record = item === null ? null : readWorkItemRecord(item.body);
      if (item?.revision !== null || record?.kind !== 'Issue' || record.number !== null) {
        return false;
      }
      await this.options.sync.setTrashed(id, this.clock.now());
      await this.options.sync.deletePermanently(id);
      await this.history.forget(id);
      return true;
    });
  }

  /** Runs `work` once every change of work items before it ended, so two never take one place. */
  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.changing.then(work, work);
    this.changing = next.catch(() => undefined);
    return next;
  }

  /**
   * Checks a new work item's details and links before its project is looked for, each refusal as UC-32 says it: whether
   * this is a full device.
   */
  private async creating(input: CreateTask): Promise<boolean> {
    checkTaskFields(input);
    const full = await this.onFullDevice();
    if (!full && (input.links ?? []).length > 0) {
      throw new AgentDeviceRefusedError(AGENT_CANNOT_LINK_NOTES);
    }
    return full;
  }

  /**
   * Creates a work item in `project`: a task in a normal project, an issue, a draft without its number, in an issue
   * project (UC-61). Its creation is the first entry of its history (FR-HI-01).
   */
  private async createNow(input: CreateTask, project: Project, full: boolean): Promise<Task> {
    const kind: WorkItemKind = project.kind === 'Issue' ? 'Issue' : 'Task';
    const fields = checkTaskFields(input);
    const links = input.links ?? [];
    if (!full && links.length > 0) {
      throw new AgentDeviceRefusedError(AGENT_CANNOT_LINK_NOTES);
    }
    const notes = await this.notesFor(links);
    const milestone = await this.milestoneFor(kind, project.id, input.milestone ?? null, null);
    const settled = await this.options.projects().settledColumns(project.id);
    const first = settled.columns[0];
    if (first === undefined) {
      throw new ProjectNotFoundError();
    }
    const at = this.clock.now().getTime();
    const record: WorkItemRecord = {
      kind,
      project: project.id,
      column: first.id,
      position: this.endOf(await this.heldIn(project.id), settled, first.id),
      ...fields,
      completedAt: null,
      createdAt: at,
      links: [...new Set(notes)],
      subtasks: fields.subtasks.map((text, position) => ({ id: this.newId(), text, done: false, position })),
      recurrence: null,
      plannedFor: null,
      scheduledFor: null,
      number: null,
      closeReason: null,
      milestone,
    };
    const item = await this.options.sync.save({
      itemId: this.newId(),
      kind: WORK_ITEM_KIND,
      name: WORK_ITEM_KIND,
      contentKeyId: project.contentKeyId,
      body: writeWorkItemRecord(record, at),
    });
    await this.history.record({ itemId: item.itemId, contentKeyId: item.contentKeyId, before: null, after: item.body });
    // As read back, so it is what every device reads of it.
    return this.taskOf({ item, record: readWorkItemRecord(item.body) ?? record }, settled, await this.shownWith());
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
    const paths = await this.shownWith();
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

  /**
   * The open work items due on `today` (YYYY-MM-DD, a day of the device's calendar) or before it (UC-38 step 2,
   * FR-TD-02, BR-22), from every project this device lists, the Inbox included, each with its project and marked overdue
   * when its due date is before `today`; a due time already past today does not make it overdue. Done ones, those in the
   * Trash, alone or with their project, are left out; a repeating task shows its one open occurrence. In the order
   * `byDue` says. An agent device lists its projects' only, which are all it holds. Issues come with UC-61: open until
   * closed, as a task is until done.
   */
  async dueBy(today: string): Promise<DueTask[]> {
    const due = await this.openListed(({ dueDate }) => dueDate !== null && dueDate <= today);
    return due.map(({ task, project }) => ({ task, project, overdue: (task.dueDate ?? today) < today })).sort(byDue);
  }

  /**
   * The open work items planned for `today` (YYYY-MM-DD, a day of the device's calendar) or an earlier day (UC-39 step 2,
   * FR-TD-03, BR-22), from every project this device lists, each with its project and marked when planned on an earlier
   * day, until done: by the day planned for, the oldest first, then by title. One due on `today` or before is left out, as
   * the due ones list it (UC-38): a work item shows once. Done ones and those in the Trash, alone or with their project,
   * are left out, as by dueBy. A plan for a later day, made on a device whose calendar is ahead, waits for that day.
   */
  async plannedBy(today: string): Promise<PlannedTask[]> {
    const planned = await this.openListed(
      ({ plannedFor, dueDate }) =>
        plannedFor !== null && plannedFor <= today && !(dueDate !== null && dueDate <= today),
    );
    return planned
      .map(({ task, project }) => ({ task, project, earlier: (task.plannedFor ?? today) < today }))
      .sort(byPlan);
  }

  /**
   * The open work items the dashboard suggests adding to `today` (UC-39 step 1, the owner's decision of 2026-12-09):
   * neither planned nor due on `today` or before; first those whose start date has come, the latest start first, then
   * those due within the next 7 days, the soonest first; ties by title; 8 at most. Each with its project and why.
   */
  async suggestedFor(today: string): Promise<SuggestedTask[]> {
    const until = shiftDate(today, SUGGESTED_DUE_DAYS);
    const reasonOf = ({ startDate, dueDate }: WorkItemRecord): Pick<SuggestedTask, 'reason' | 'date'> | null => {
      if (startDate !== null && startDate <= today) {
        return { reason: 'started', date: startDate };
      }
      return dueDate !== null && dueDate <= until ? { reason: 'due', date: dueDate } : null;
    };
    const suggested = await this.openListed(
      (record) =>
        record.plannedFor === null &&
        !(record.dueDate !== null && record.dueDate <= today) &&
        reasonOf(record) !== null,
    );
    return suggested
      .flatMap(({ task, project, record }) => {
        const why = reasonOf(record);
        return why === null ? [] : [{ task, project, ...why }];
      })
      .sort(bySuggestion)
      .slice(0, SUGGESTED_TASKS);
  }

  /**
   * The work items due from `from` to `to` (YYYY-MM-DD, days of the calendar, both included), open or done, from every
   * project this device lists, the Inbox included, each with its project (UC-40 step 2, FR-CA-06, BR-24): the calendar
   * shows each on its due date, which is a day in no time zone, the same on every device. Done ones stay, so the calendar
   * shows what happened; those in the Trash, alone or with their project, and those without a due date are left out. A
   * repeating task's occurrences each show on their own due date. By due date, then those without a due time first, then
   * by due time, then by title. An agent device lists its projects' only, which are all it holds.
   */
  async dueBetween(from: string, to: string): Promise<DatedTask[]> {
    const dated = await this.listedWhere(({ dueDate }) => dueDate !== null && from <= dueDate && dueDate <= to);
    return dated.map(({ task, project }) => ({ task, project })).sort(byDueDate);
  }

  /**
   * The open work items out of the Trash of every project this device lists whose record `wanted` takes, each as its
   * board shows it, with its project.
   */
  private openListed(
    wanted: (record: WorkItemRecord) => boolean,
  ): Promise<{ task: Task; project: Project; record: WorkItemRecord }[]> {
    return this.listedWhere((record) => record.completedAt === null && wanted(record));
  }

  /**
   * The work items out of the Trash, open or done, of every project this device lists whose record `wanted` takes, each
   * as its board shows it, with its project.
   */
  private async listedWhere(
    wanted: (record: WorkItemRecord) => boolean,
  ): Promise<{ task: Task; project: Project; record: WorkItemRecord }[]> {
    const projects = this.options.projects();
    const listed = new Map((await projects.list()).map((project) => [project.id, project]));
    const found = (await this.held()).filter(({ record }) => listed.has(record.project) && wanted(record));
    if (found.length === 0) {
      return [];
    }
    const paths = await this.shownWith();
    const boards = new Map<string, SettledBoard>();
    const tasks: { task: Task; project: Project; record: WorkItemRecord }[] = [];
    for (const held of found) {
      const project = listed.get(held.record.project);
      if (project === undefined) {
        continue;
      }
      const settled = boards.get(project.id) ?? (await projects.settledColumns(project.id));
      boards.set(project.id, settled);
      tasks.push({ task: this.taskOf(held, settled, paths), project, record: held.record });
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
    const paths = await this.shownWith();
    return {
      ...board,
      columns: board.columns.map((column) => ({
        ...column,
        tasks: this.shownIn(held, settled, column.id).map((each) => this.taskOf(each, settled, paths)),
      })),
    };
  }

  /** The task with the identifier `id` out of the Trash, as its board shows it; null when there is none. */
  async task(id: string): Promise<Task | null> {
    const held = (await this.held()).find(({ item }) => item.itemId === id);
    return held === undefined ? null : this.shown(held);
  }

  /**
   * The work item `id` as the focus history names it (UC-48 AF-02): while this device holds it, in the Trash or not, its
   * title, whether it is in the Trash, and its project, held too, in the Trash or not; null once it is deleted
   * permanently or purged, or being deleted so.
   */
  async focusItem(id: string): Promise<FocusItem | null> {
    const items = await this.options.items();
    const item = await items.get(id);
    const record = item?.kind === WORK_ITEM_KIND && item.deleting !== true ? readWorkItemRecord(item.body) : null;
    if (item === null || record === null) {
      return null;
    }
    const projectItem = await items.get(record.project);
    const project = projectItem === null || projectItem.deleting === true ? null : readProjectRecord(projectItem.body);
    return {
      id: item.itemId,
      title: record.title,
      trashed: item.trashedAt !== null,
      project: project === null ? null : { id: record.project, key: project.key, name: project.name },
    };
  }

  /**
   * Where the task `id` is (UC-37), its id in any case: open, with its project; in the Trash, on its own or with its
   * project; or gone, deleted for good, never synced here, or not a task.
   */
  async locateTask(id: string): Promise<TaskWhereabouts> {
    const wanted = id.trim().toLowerCase();
    const item = await (await this.options.items()).get(wanted);
    if (item?.kind !== WORK_ITEM_KIND || item.deleting === true || readWorkItemRecord(item.body) === null) {
      return { state: 'gone' };
    }
    if (item.trashedAt !== null) {
      return { state: 'trashed' };
    }
    const task = await this.task(wanted);
    const project = task === null ? null : await this.options.projects().get(task.projectId);
    return task === null || project === null ? { state: 'gone' } : { state: 'open', task, project };
  }

  /**
   * The task `given` names (UC-33, the CLI's `<task>`): its identifier, or the start of it, in any case, among the tasks
   * out of the Trash. TaskNotFoundError when none has it; TaskAmbiguousError when more than one id starts with it.
   */
  async findTask(given: string): Promise<Task> {
    const found = matchingIds(await this.held(), given, ({ item }) => item.itemId);
    const [only] = found;
    if (only === undefined) {
      throw new TaskNotFoundError();
    }
    if (found.length > 1) {
      throw new TaskAmbiguousError(given.trim(), await this.matchesOf(found));
    }
    return this.shown(only);
  }

  /**
   * The issue `given` names (UC-62 step 1, FR-IS-03, the CLI's `<issue>`): its reference, `app#12`, its project's key in
   * any case, or its identifier or the start of it, as a draft's, which has no number yet, is given; among the issues out
   * of the Trash. A reference addresses the issue its project numbered so now: one moved away no longer has it.
   * IssueNotFoundError when none has it; IssueAmbiguousError when more than one id starts with it.
   */
  async findIssue(given: string): Promise<Task> {
    const wanted = given.trim().toLowerCase();
    const issues = (await this.held()).filter(({ record }) => record.kind === 'Issue');
    const reference = /^(.+)#(\d+)$/u.exec(wanted);
    let found: Held[];
    if (reference !== null) {
      const project = await this.options.projects().get(reference[1] ?? '');
      if (project === null && !(await this.onFullDevice())) {
        throw new AgentDeviceRefusedError(AGENT_NOT_ITS_PROJECT);
      }
      const number = Number(reference[2]);
      found = issues.filter(({ record }) => record.project === project?.id && record.number === number);
    } else {
      found = matchingIds(issues, given, ({ item }) => item.itemId);
    }
    const [only] = found;
    if (wanted === '' || only === undefined) {
      throw new IssueNotFoundError();
    }
    if (found.length > 1) {
      throw new IssueAmbiguousError(given.trim(), await this.matchesOf(found));
    }
    return this.shown(only);
  }

  /** The work items `found`, as an ambiguity lists them (FR-CL-05): id, kind and title. */
  private async matchesOf(found: readonly Held[]): Promise<IdMatch[]> {
    const matches: IdMatch[] = [];
    for (const held of found) {
      const task = await this.shown(held);
      matches.push({ id: task.id, kind: held.record.kind === 'Issue' ? 'issue' : 'task', title: task.title });
    }
    return matches;
  }

  /**
   * Changes the task `id` (UC-33 steps 1 to 3): the fields `changes` gives, checked as a new task's are, each refusal the
   * TaskFieldError of its field (AF-01, as UC-32 AF-01 to AF-03 and AF-05); its tags and links added and removed one by
   * one; and, given a project, moved to the end of that normal project's first column, open there (FR-TK-08, FR-TK-12),
   * under its content key (FR-VK-15). Only the fields whose value changes are written, at this device's time, so sync
   * merges them with another device's changes field by field, the later change to each winning (AF-02); nothing changed
   * saves nothing. TaskNotFoundError without the task; LinkedNoteNotFoundError for a note to link that is not in the
   * vault (UC-32 AF-04); TaskLinkNotFoundError for a link to remove it does not have. An agent device edits its projects'
   * tasks, which are all it holds, moves them only between its projects, and links and unlinks no note.
   *
   * An issue is edited the same (UC-62 steps 1 and 2, FR-IS-02), its due time included (the owner's decision of
   * 2026-12-12), and moves only to another issue project (IssueProjectNotIssueError), at the end of its first column,
   * where it is a draft until its next sync numbers it (step 3, FR-IS-06, moveFor); its old number is never given again,
   * its project's counter only growing. An agent device moving one to a project it was not given is refused, naming the
   * rule (AF-04, AgentDeviceRefusedError).
   */
  editTask(id: string, changes: EditTask): Promise<Task> {
    return this.oneAtATime(async () => {
      const linking = (changes.addLinks?.length ?? 0) + (changes.removeLinks?.length ?? 0) > 0;
      if (linking && !(await this.onFullDevice())) {
        throw new AgentDeviceRefusedError(AGENT_CANNOT_LINK_NOTES);
      }
      return this.changeTask(id, async (held) => {
        const { record } = held;
        const kept = <T>(given: T | undefined, now: T): T => (given === undefined ? now : given);
        const fields = checkTaskFields({
          title: kept(changes.title, record.title),
          description: kept(changes.description, record.description),
          startDate: kept(changes.startDate, record.startDate),
          dueDate: kept(changes.dueDate, record.dueDate),
          dueTime: kept(changes.dueTime, record.dueTime),
          estimate: kept(changes.estimate, record.estimate),
        });
        const written: Record<string, unknown> = {};
        for (const name of ['title', 'description', 'startDate', 'dueDate', 'dueTime', 'estimate'] as const) {
          if (fields[name] !== record[name]) {
            written[name] = fields[name];
          }
        }
        // Every N months keeps the day of the due date the User gives it (UC-36): a change of a repeating task's due date
        // here moves its series, which counts from that day from now on, unlike a move on the calendar (UC-42 AF-02).
        // Written with the due date, so a merge keeps them together.
        const rule = record.recurrence === null ? null : anchoredOn(record.recurrence, fields.dueDate);
        if ('dueDate' in written && JSON.stringify(rule) !== JSON.stringify(record.recurrence)) {
          written.recurrence = rule;
        }
        if ('dueDate' in written && record.recurrence !== null) {
          written.scheduledFor = fields.dueDate;
        }
        Object.assign(written, this.tagChanges(record, changes), await this.linkChanges(record, changes));
        const move = changes.project === undefined ? null : await this.moveFor(held, changes.project);
        // Its milestone (UC-65, FR-IS-08): one of the project it is in after the change; moved, it left its own behind.
        if (changes.milestone !== undefined) {
          const projectId = typeof move?.changes.project === 'string' ? move.changes.project : record.project;
          const current = move === null ? record.milestone : null;
          const milestone = await this.milestoneFor(record.kind, projectId, changes.milestone, current);
          if (move !== null) {
            delete move.changes.milestone;
          }
          if (milestone !== record.milestone) {
            written.milestone = milestone;
          }
        }
        return move === null
          ? { changes: written }
          : { changes: { ...move.changes, ...written }, contentKeyId: move.to };
      });
    });
  }

  /**
   * Makes the task `id` repeat by `rule` (UC-35 steps 2 and 3, FR-TK-13, FR-TK-14), or, given null, stops it repeating,
   * the task, its due date and the rest staying as they are (AF-02, FR-TK-16). The rule is checked first, each refusal the
   * TaskFieldError of the field `recurrence` (AF-01), and written whole as one field, so a merge takes one device's rule,
   * the later, and never a mix of two (FR-SY-06). A task without a due date gets the first day the rule allows from today
   * on the device's calendar, today included, or from its start date when that is later, so the start stays on or before
   * the due date (FR-TK-03); one with a due date keeps it, and its due time. The rule the task has already saves nothing.
   * TaskNotFoundError without it; IssueCannotRepeatError for an issue (FR-IS-02). An agent device makes its projects'
   * tasks repeat, as it edits them (UC-33 AF-03, §7). Every N months keeps the day of the due date (UC-36), which a change
   * of the due date moves too (editTask). Making the next occurrence when the task is completed is UC-36's (`completed`).
   */
  setRecurrence(id: string, rule: Recurrence | null): Promise<Task> {
    return this.oneAtATime(() => {
      const recurrence = rule === null ? null : checkRecurrence(rule);
      return this.changeTask(id, ({ record }) => {
        if (record.kind !== 'Task') {
          throw new IssueCannotRepeatError();
        }
        const changes: Record<string, unknown> = {};
        let dueDate = record.dueDate;
        if (recurrence !== null && dueDate === null) {
          const today = localDate(this.clock.now(), this.options.timeZone);
          const from = record.startDate !== null && record.startDate > today ? record.startDate : today;
          dueDate = firstOccurrence(recurrence, from);
          changes.dueDate = dueDate;
        }
        // Every N months keeps the day of its due date, the first one set included (UC-36).
        const rule = recurrence === null ? null : anchoredOn(recurrence, dueDate);
        if (JSON.stringify(record.recurrence) === JSON.stringify(rule)) {
          return Promise.resolve({ changes: {} });
        }
        // Another rule counts from the due date, not the day the one before gave an occurrence moved since (UC-42).
        if (record.scheduledFor !== null) {
          changes.scheduledFor = null;
        }
        return Promise.resolve({ changes: { recurrence: rule, ...changes } });
      });
    });
  }

  /**
   * Moves the work item `id` to the day `date` on the calendar (UC-42 step 2, FR-CA-07, BR-24): its due date becomes
   * `date`, its due time kept, and its start date moves by as many days, keeping the span between them (the owner's
   * decision of 2026-12-09, as a next occurrence's does, UC-36); done or open, it stays so. A repeating task's occurrence
   * moves alone (AF-02): its rule is unchanged, every N months keeping its day of the month, and it remembers the day its
   * rule gave it, `scheduledFor`, the day it was due before its first move, so its next occurrence keeps to the schedule
   * (followingDueDate). The fields are written together at this device's time, so a merge keeps the later move whole and
   * another device's change to another field (FR-SY-06); the day it is due already saves nothing. TaskDateInvalidError
   * for a day that is not one written YYYY-MM-DD; TaskNotDueError without a due date; TaskNotFoundError without it. An
   * agent device moves its projects' tasks, as it edits them (§7), though the calendar is not its.
   */
  rescheduleTask(id: string, date: string): Promise<Task> {
    return this.oneAtATime(() =>
      this.changeTask(id, ({ record }) => {
        if (!isCalendarDate(date)) {
          throw new TaskDateInvalidError('dueDate');
        }
        if (record.dueDate === null) {
          throw new TaskNotDueError();
        }
        if (date === record.dueDate) {
          return Promise.resolve({ changes: {} });
        }
        const changes: Record<string, unknown> = { dueDate: date };
        if (record.startDate !== null) {
          changes.startDate = shiftDate(record.startDate, daysBetween(record.dueDate, date));
        }
        if (record.recurrence !== null) {
          changes.scheduledFor = record.scheduledFor ?? record.dueDate;
        }
        return Promise.resolve({ changes });
      }),
    );
  }

  /**
   * Adds the task `id` to today (UC-39 steps 1 and 2, FR-TD-04): its plan records today, on the device's calendar, as the
   * field `plannedFor` of its record, written at this device's time, so it syncs to every device and merges as the other
   * fields do. TaskDoneError for a done one (AF-02); TaskAlreadyDueError for one due today or overdue, on today already
   * (AF-01); TaskAlreadyPlannedError for one planned already, for today or an earlier day; TaskNotFoundError without it,
   * in the Trash included. An agent device plans its projects' tasks, as it edits them (§7).
   */
  planForToday(id: string): Promise<Task> {
    return this.oneAtATime(() =>
      this.changeTask(id, ({ record }) => {
        const today = localDate(this.clock.now(), this.options.timeZone);
        if (record.completedAt !== null) {
          throw new TaskDoneError(record.kind);
        }
        if (record.plannedFor !== null) {
          throw new TaskAlreadyPlannedError(record.plannedFor);
        }
        if (record.dueDate !== null && record.dueDate <= today) {
          throw new TaskAlreadyDueError();
        }
        return Promise.resolve({ changes: { plannedFor: today } });
      }),
    );
  }

  /**
   * Removes the task `id` from today (UC-39 step 3, FR-TD-05): its plan is deleted, whatever day it was for.
   * TaskNotPlannedError when it has none; TaskNotFoundError without it.
   */
  removeFromToday(id: string): Promise<Task> {
    return this.oneAtATime(() =>
      this.changeTask(id, ({ record }) => {
        if (record.plannedFor === null) {
          throw new TaskNotPlannedError();
        }
        return Promise.resolve({ changes: { plannedFor: null } });
      }),
    );
  }

  /** The changes of `changes`'s tags to `record`'s: each removed one null, each added one as written. */
  private tagChanges(record: WorkItemRecord, changes: EditTask): Record<string, unknown> {
    const now = new Map(record.tags.map((tag) => [foldTag(tag), tag]));
    const written: Record<string, unknown> = {};
    for (const tag of changes.removeTags ?? []) {
      if (now.has(foldTag(tag.trim()))) {
        written[tagField(tag.trim())] = null;
        now.delete(foldTag(tag.trim()));
      }
    }
    for (const tag of checkTaskFields({ title: record.title, tags: changes.addTags ?? [] }).tags) {
      if (now.get(foldTag(tag)) !== tag) {
        written[tagField(tag)] = tag;
      }
    }
    return written;
  }

  /** The changes of `changes`'s links to `record`'s: each removed one null, each note newly linked true. */
  private async linkChanges(record: WorkItemRecord, changes: EditTask): Promise<Record<string, unknown>> {
    const written: Record<string, unknown> = {};
    const removing = changes.removeLinks ?? [];
    if (removing.length > 0) {
      const paths = await this.notePaths();
      for (const given of removing) {
        const wanted = given.trim().toLowerCase();
        const path = linkedNotePath(given).toLowerCase();
        const noteId = record.links.find((id) => id.toLowerCase() === wanted || paths.get(id)?.toLowerCase() === path);
        if (noteId === undefined) {
          throw new TaskLinkNotFoundError();
        }
        written[linkField(noteId)] = null;
      }
    }
    for (const noteId of await this.notesFor(changes.addLinks ?? [])) {
      if (!record.links.includes(noteId)) {
        written[linkField(noteId)] = true;
      }
    }
    return written;
  }

  /**
   * What moving `held` to the project `given` names writes (FR-TK-08): its project, the end of that board's first column,
   * and open, as out of the last column (FR-TK-12; a board keeps 2 columns at least); and the content key it goes under,
   * so it is re-encrypted with it (FR-VK-15). Null when it is that project already. ProjectNotFoundError without it; for a
   * task, TaskProjectNotNormalError for an issue project. An issue moves to an issue project only
   * (IssueProjectNotIssueError), where it is a draft without a number (FR-IS-06): it is not uploaded until its next sync
   * numbers it there (issue-numbers.ts), so the other devices show it in its old project, with its old number, meanwhile;
   * its old project's counter is left as it is, so that number is never given again. On an agent device, a project it does
   * not hold is one it was not given (AF-04): AgentDeviceRefusedError, naming the rule (FR-CL-12), for a task as for an
   * issue.
   */
  private async moveFor(held: Held, given: string): Promise<{ changes: Record<string, unknown>; to: string } | null> {
    const issue = held.record.kind === 'Issue';
    const project = issue ? await this.issueProject(given) : await this.normalProject(given, true);
    if (project.id === held.record.project) {
      return null;
    }
    const settled = await this.options.projects().settledColumns(project.id);
    const first = settled.columns[0];
    if (first === undefined) {
      throw new ProjectNotFoundError();
    }
    const changes: Record<string, unknown> = {
      project: project.id,
      column: first.id,
      position: this.endOf(await this.heldIn(project.id), settled, first.id),
    };
    if (held.record.completedAt !== null) {
      changes.completedAt = null;
    }
    if (issue) {
      changes.number = null;
      // Open there, out of the last column (FR-IS-05).
      if (held.record.closeReason !== null) {
        changes.closeReason = null;
      }
      // Its milestone is the old project's (UC-65): it is left behind, which its history entry records.
      if (held.record.milestone !== null) {
        changes.milestone = null;
      }
    }
    return { changes, to: project.contentKeyId };
  }

  /**
   * The issue project with the key or identifier `given` (FR-IS-06): IssueProjectNotIssueError for a normal project;
   * without it, ProjectNotFoundError, or on an agent device, which holds only its projects, AgentDeviceRefusedError.
   */
  private async issueProject(given: string): Promise<Project> {
    const project = await this.options.projects().get(given);
    if (project === null) {
      if (!(await this.onFullDevice())) {
        throw new AgentDeviceRefusedError(AGENT_ISSUES_IN_ITS_PROJECTS);
      }
      throw new ProjectNotFoundError();
    }
    if (project.kind !== 'Issue') {
      throw new IssueProjectNotIssueError();
    }
    return project;
  }

  /** The project, normal or issue, with the key or identifier `given`: ProjectNotFoundError without it. */
  private async anyProject(given: string): Promise<Project> {
    const project = await this.options.projects().get(given);
    if (project === null) {
      throw new ProjectNotFoundError();
    }
    return project;
  }

  /**
   * The normal project with the key or identifier `given`: ProjectNotFoundError without it, TaskProjectNotNormalError for
   * an issue project. `moving` a task there, a project an agent device does not hold is one it was not given:
   * AgentDeviceRefusedError, naming the rule (FR-CL-12).
   */
  private async normalProject(given: string, moving = false): Promise<Project> {
    const project = await this.options.projects().get(given);
    if (project === null) {
      if (moving && !(await this.onFullDevice())) {
        throw new AgentDeviceRefusedError(AGENT_TASKS_MOVE_IN_ITS_PROJECTS);
      }
      throw new ProjectNotFoundError();
    }
    if (project.kind !== 'Normal') {
      throw new TaskProjectNotNormalError();
    }
    return project;
  }

  /**
   * Adds a line with `text` to the task `id`'s checklist (FR-TK-07), unticked: at `index`, 0 for the first, or last.
   * SubtaskTextRequiredError for no text.
   */
  addSubtask(id: string, text: string, index?: number): Promise<Task> {
    return this.oneAtATime(() =>
      this.changeTask(id, ({ record }) => {
        const line = subtaskText(text);
        const position = placeAt(record.subtasks, index ?? record.subtasks.length);
        return Promise.resolve({ changes: subtaskChanges({ id: this.newId(), text: line, done: false, position }) });
      }),
    );
  }

  /** Ticks the line `subtaskId` of the task `id`'s checklist, or unticks it. SubtaskNotFoundError without it. */
  setSubtaskDone(id: string, subtaskId: string, done: boolean): Promise<Task> {
    return this.changeSubtask(id, subtaskId, (line) =>
      line.done === done ? {} : { [subtaskFields(line.id).done]: done },
    );
  }

  /** Gives the line `subtaskId` of the task `id`'s checklist the text `text`. SubtaskTextRequiredError for none. */
  renameSubtask(id: string, subtaskId: string, text: string): Promise<Task> {
    return this.changeSubtask(id, subtaskId, (line) => {
      const kept = subtaskText(text);
      return kept === line.text ? {} : { [subtaskFields(line.id).text]: kept };
    });
  }

  /** Removes the line `subtaskId` from the task `id`'s checklist. */
  removeSubtask(id: string, subtaskId: string): Promise<Task> {
    return this.changeSubtask(id, subtaskId, (line) => removeSubtask(line.id));
  }

  /** Moves the line `subtaskId` of the task `id`'s checklist to `index`, 0 for the first: only its position changes. */
  moveSubtask(id: string, subtaskId: string, index: number): Promise<Task> {
    return this.changeSubtask(id, subtaskId, (line, record) => {
      const others = record.subtasks.filter((each) => each.id !== line.id);
      const at = Math.max(0, Math.min(index, others.length));
      if (record.subtasks[at]?.id === line.id) {
        return {};
      }
      return { [subtaskFields(line.id).position]: placeAt(others, at) };
    });
  }

  /** Changes the line `subtaskId` of the task `id` as `change` says. SubtaskNotFoundError without it. */
  private changeSubtask(
    id: string,
    subtaskId: string,
    change: (line: Subtask, record: WorkItemRecord) => Record<string, unknown>,
  ): Promise<Task> {
    return this.oneAtATime(() =>
      this.changeTask(id, ({ record }) => {
        const line = record.subtasks.find((each) => each.id === subtaskId);
        if (line === undefined) {
          throw new SubtaskNotFoundError();
        }
        return Promise.resolve({ changes: change(line, record) });
      }),
    );
  }

  /**
   * Saves the changes `make` makes of the task `id` as it is now, under the content key it names (its own when absent):
   * nothing when it makes none. Made again from the task as it is when a sync changed it meanwhile. TaskNotFoundError
   * without it. Each change is written by `change`, which records its history (FR-HI-01).
   */
  private async changeTask(
    id: string,
    make: (held: Held) => Promise<{ changes: Record<string, unknown>; contentKeyId?: string }>,
    { undoes }: UndoMark = {},
  ): Promise<Task> {
    for (let tries = 1; ; tries++) {
      const held = (await this.held()).find(({ item }) => item.itemId === id);
      if (held === undefined) {
        throw new TaskNotFoundError();
      }
      const { changes, contentKeyId } = await make(held);
      if (Object.keys(changes).length === 0) {
        return this.shown(held);
      }
      try {
        await this.change(
          held,
          changes,
          contentKeyId === undefined ? {} : { contentKeyId },
          undoes === undefined ? {} : { undoes },
        );
      } catch (error) {
        if (error instanceof ItemChangedError && tries < CHANGE_TRIES) {
          continue;
        }
        throw error;
      }
      if (held.record.completedAt === null && typeof changes.completedAt === 'number') {
        await this.completed([id]);
      }
      const task = await this.task(id);
      if (task === null) {
        throw new TaskNotFoundError();
      }
      return task;
    }
  }

  /**
   * Moves the task `id` on its board (UC-34 steps 2 and 3, FR-TK-10), whichever view moved it (FR-TK-09): to the column
   * `to.column` names, its own when absent, at the place `to.index` among the column's other tasks, the end when absent.
   * It takes a position between its new neighbours', so only it changes; when they leave no room, the column is numbered
   * again (as UC-30 places columns). Moved within its column, only its position is written; into another, its column,
   * position and done state, written together so its done state stays with its column through a merge: done from now in
   * the last column (FR-TK-11), open in any other (FR-TK-12). Moved to its own place, nothing is saved.
   * ColumnNotFoundError for a column not on its board; TaskNotFoundError without it. An agent device moves its
   * projects' tasks, which are all it holds (§7).
   */
  moveTask(id: string, to: MoveTask = {}): Promise<Task> {
    return this.oneAtATime(() =>
      this.changeTask(id, async (held) => {
        const settled = await this.options.projects().settledColumns(held.record.project);
        const columnId = to.column ?? settled.columnOf(held.record.column);
        if (columnId === null || !settled.columns.some((column) => column.id === columnId)) {
          throw new ColumnNotFoundError();
        }
        return { changes: await this.placeChanges(held, settled, columnId, to.index) };
      }),
    );
  }

  /**
   * Ticks the task `id` (UC-34 AF-01, UC-36 steps 1 and 2, FR-TK-11), from a list, a table, a card or the dashboard: to
   * the end of its board's last column, done from now; a repeating task gets its next occurrence (`completed`, step 3),
   * which nextOccurrenceOf answers. Done already, in the last column, nothing changes. An issue so moved closes as
   * *completed*, as any move into the last column closes it (UC-63 AF-01); closed already, it keeps its reason.
   */
  completeTask(id: string): Promise<Task> {
    return this.oneAtATime(() =>
      this.changeTask(id, async (held) => {
        const settled = await this.options.projects().settledColumns(held.record.project);
        const last = settled.columns.at(-1);
        if (last === undefined) {
          throw new ColumnNotFoundError();
        }
        if (settled.columnOf(held.record.column) !== last.id) {
          return { changes: await this.placeChanges(held, settled, last.id) };
        }
        return { changes: held.record.completedAt === null ? this.doneChanges(held, true) : {} };
      }),
    );
  }

  /**
   * Unticks the task `id` (UC-34 AF-02, FR-TK-12): out of its board's last column, to the end of the first, open. Open
   * already, out of the last column, nothing changes. An issue so moved reopens, its close reason cleared (UC-63 step 3).
   */
  reopenTask(id: string): Promise<Task> {
    return this.oneAtATime(() =>
      this.changeTask(id, async (held) => {
        const settled = await this.options.projects().settledColumns(held.record.project);
        const first = settled.columns[0];
        if (first === undefined) {
          throw new ColumnNotFoundError();
        }
        if (settled.columnOf(held.record.column) === settled.columns.at(-1)?.id) {
          return { changes: await this.placeChanges(held, settled, first.id) };
        }
        const closed = held.record.completedAt !== null || held.record.closeReason !== null;
        return { changes: closed ? this.doneChanges(held, false) : {} };
      }),
    );
  }

  /**
   * Closes the issue `id` as `reason` (UC-63 steps 1 and 2, FR-IS-04), from its detail, its card or the CLI: an open one
   * moves to the end of its board's last column, closed from now with the reason, as a task completed goes (UC-36); a
   * closed one, in the last column, stays where it is and takes the reason, its time kept (AF-01: its reason changed
   * without a move). The reason it has already saves nothing. Each change records its history entry (FR-HI-01), through
   * `change`. IssueNotFoundError for a task, or without it. An agent device closes its projects' issues (§7), the only
   * ones it holds.
   */
  closeIssue(id: string, reason: CloseReason): Promise<Task> {
    return this.oneAtATime(() =>
      this.changeTask(id, async (held) => {
        if (held.record.kind !== 'Issue') {
          throw new IssueNotFoundError();
        }
        const settled = await this.options.projects().settledColumns(held.record.project);
        const last = settled.columns.at(-1);
        if (last === undefined) {
          throw new ColumnNotFoundError();
        }
        if (settled.columnOf(held.record.column) !== last.id) {
          return { changes: { ...(await this.placeChanges(held, settled, last.id)), closeReason: reason } };
        }
        const changes: Record<string, unknown> = {};
        if (held.record.completedAt === null) {
          changes.completedAt = this.clock.now().getTime();
        }
        if (held.record.closeReason !== reason) {
          changes.closeReason = reason;
        }
        return { changes };
      }),
    ).catch((error: unknown) => {
      throw error instanceof TaskNotFoundError ? new IssueNotFoundError() : error;
    });
  }

  /**
   * Reopens the issue `id` on request (UC-63 step 3, FR-IS-05): out of the last column to the end of its board's first,
   * its close time and reason cleared, its number kept; open already, nothing changes. As reopenTask moves a task, so a
   * history entry is recorded. IssueNotFoundError for a task, or without it.
   */
  async reopenIssue(id: string): Promise<Task> {
    const held = (await this.held()).find(({ item }) => item.itemId === id);
    if (held?.record.kind !== 'Issue') {
      throw new IssueNotFoundError();
    }
    return this.reopenTask(id);
  }

  /**
   * What moving `held` to `index` among the other tasks of the column `columnId` of `settled` writes (the end when
   * absent): its position, and, in another column, the column and its done state; none at its own place. The other
   * tasks of the column are numbered again first when its neighbours leave no room.
   */
  private async placeChanges(
    held: Held,
    settled: SettledBoard,
    columnId: string,
    index?: number,
  ): Promise<Record<string, unknown>> {
    const shown = this.shownIn(await this.heldIn(held.record.project), settled, columnId);
    const others = shown.filter(({ item }) => item.itemId !== held.item.itemId);
    const at = Math.max(0, Math.min(index ?? others.length, others.length));
    const same = settled.columnOf(held.record.column) === columnId;
    if (same && shown[at]?.item.itemId === held.item.itemId) {
      return {};
    }
    const place = placeColumn(
      others.map(({ item, record }) => ({ id: item.itemId, position: record.position })),
      at,
    );
    for (const other of others) {
      const position = place.others.get(other.item.itemId);
      if (position !== undefined) {
        await this.change(other, { position });
      }
    }
    if (same) {
      return { position: place.position };
    }
    const last = settled.columns.at(-1)?.id;
    return { column: columnId, position: place.position, ...this.doneChanges(held, columnId === last) };
  }

  /**
   * What makes `held` done, in the last column, or open out of it (FR-TK-11, FR-TK-12, §4.11 CompletedAt): when it was
   * done kept while it stays done, now when it becomes done. The one place a work item's done or closed state is decided
   * on a move. An issue's close reason goes with it (UC-63, FR-IS-04, FR-IS-05): *completed* when it enters the last
   * column open (AF-01), kept while it stays closed, and cleared when it leaves (AF-02); always written, as its done
   * state is, so a merge keeps the two with the column.
   */
  private doneChanges({ record }: Held, inLast: boolean): Record<string, unknown> {
    const completedAt = inLast ? (record.completedAt ?? this.clock.now().getTime()) : null;
    if (record.kind !== 'Issue') {
      return { completedAt };
    }
    return { completedAt, closeReason: inLast ? closingReason(record) : null };
  }

  /**
   * The tasks `ids` became done here, ticked, moved or edited into the last column, or the column they are in made last
   * (UC-34 AF-03, UC-36 step 3, FR-TK-15): each repeating task gets its next occurrence, unless it has one already, open
   * or not, in the Trash or not (AF-01), so a task keeps one open occurrence at a time, and one deleted is not made
   * again. Settling a done state another device's change left apart (settleDone) does not come here: several devices
   * settle at once, and nobody completed the task then. Always in a change of work items, one at a time.
   *
   * The next occurrence's identifier is derived from the completed one's under its content key (occurrence-ids.ts), so
   * two devices completing one occurrence before they sync make one item, which merges as one record (AF-01); its fields
   * are written at the time 0, as the Inbox's are, so any change made to it since, on any device, wins its merge, and
   * a device making it later offline takes nothing back. It goes at the end of the board's first column, carrying the
   * task's details: its title, description, tags, estimate, due time, links, subtasks unticked (under their own
   * identifiers, so both devices write the same fields) and rule, every N months keeping its day of the month; its due
   * date the rule's next (followingDueDate), its start date moved by as many days. Not its done state. An agent device,
   * which links no note (§7), makes it without links; a full device making it too adds them in the merge.
   */
  private async completed(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    const items = await this.options.items();
    const full = await this.onFullDevice();
    for (const id of ids) {
      const done = (await this.held()).find(({ item }) => item.itemId === id);
      const { recurrence, completedAt, kind } = done?.record ?? {};
      if (done === undefined || kind !== 'Task' || recurrence == null || completedAt == null) {
        continue;
      }
      const nextId = await this.options.keys.nextOccurrenceId(done.item.contentKeyId, id);
      if (nextId === null || (await items.get(nextId)) !== null) {
        continue;
      }
      await this.makeNext(done, nextId, recurrence, completedAt, full);
    }
  }

  /** Saves the occurrence `nextId` that follows `done`, completed at `completedAt` by its rule `recurrence`: see `completed`. */
  private async makeNext(
    done: Held,
    nextId: string,
    recurrence: Recurrence,
    completedAt: number,
    full: boolean,
  ): Promise<void> {
    const { record } = done;
    const settled = await this.options.projects().settledColumns(record.project);
    const first = settled.columns[0];
    if (first === undefined) {
      return;
    }
    const completedOn = localDate(new Date(completedAt), this.options.timeZone);
    const from = record.dueDate ?? completedOn;
    // Every N months keeps the day of the date its rule gave the occurrence, wherever it was moved since (UC-42 AF-02).
    const rule = 'anchorDay' in recurrence ? recurrence : anchoredOn(recurrence, record.scheduledFor ?? from);
    const dueDate = followingDueDate(rule, {
      dueDate: record.dueDate,
      scheduledFor: record.scheduledFor,
      completedOn,
      today: localDate(this.clock.now(), this.options.timeZone),
    });
    const moved = record.startDate === null ? null : shiftDate(record.startDate, daysBetween(from, dueDate));
    const next: WorkItemRecord = {
      ...record,
      column: first.id,
      position: this.endOf(await this.heldIn(record.project), settled, first.id),
      startDate: moved !== null && moved > dueDate ? dueDate : moved,
      dueDate,
      completedAt: null,
      createdAt: this.clock.now().getTime(),
      links: full ? record.links : [],
      subtasks: record.subtasks.map((line) => ({ ...line, done: false })),
      recurrence: rule,
      // The plan stays with the occurrence completed (UC-39).
      plannedFor: null,
      // The day the rule gives it, which a move on the calendar keeps (UC-42 AF-02).
      scheduledFor: dueDate,
    };
    const made = await this.options.sync.save({
      itemId: nextId,
      kind: WORK_ITEM_KIND,
      name: WORK_ITEM_KIND,
      contentKeyId: done.item.contentKeyId,
      body: writeWorkItemRecord(next, NEXT_OCCURRENCE_WRITTEN_AT),
    });
    await this.history.record({ itemId: nextId, contentKeyId: made.contentKeyId, before: null, after: made.body });
  }

  /**
   * The open occurrence that follows the task `id` (UC-36 step 3), as completing it made it, or another device did; null
   * when it has none, the task never having been completed or not repeating, or none open: done, or in the Trash.
   */
  async nextOccurrenceOf(id: string): Promise<Task | null> {
    const held = (await this.held()).find(({ item }) => item.itemId === id);
    if (held === undefined) {
      return null;
    }
    const nextId = await this.options.keys.nextOccurrenceId(held.item.contentKeyId, id);
    const next = nextId === null ? null : await this.task(nextId);
    return next === null || next.done ? null : next;
  }

  /**
   * Undoes a change of the work item `id` (UC-69 steps 2 and 3, FR-HI-04): gives back to each field in `values` the value
   * it had before the entry `undoes`, as its detail, its table and its roadmap change it, and records the change as a new
   * entry naming the one it undoes. The details are checked as an edit's are (TaskFieldError); a column no longer on its
   * board is refused (ColumnNotFoundError), and its done or closed state follows the column it ends in (FR-TK-11,
   * FR-TK-12, UC-63); a milestone is one its project allows (MilestoneNotFoundError, MilestoneClosedError). A move
   * between projects (UC-62) goes back through the move: re-encrypted under the project's key, an issue a draft there
   * until numbered, its milestone left behind unless the entry gives it back; HistoryProjectGoneError when that project
   * is no longer here. The number and the creation time are the sync's and the item's own, never restored. Nothing saved
   * when a value is refused; HistoryNothingToUndoError when it is as it was already. TaskNotFoundError without it, in
   * the Trash included.
   */
  undoChanges(id: string, values: Readonly<Record<string, unknown>>, undoes: string): Promise<Task> {
    return this.oneAtATime(async () => {
      const outcome = { changed: false };
      const task = await this.changeTask(
        id,
        async (held) => {
          const changes = await this.undoneChanges(held, values);
          outcome.changed = Object.keys(changes.changes).length > 0;
          return changes;
        },
        { undoes },
      );
      if (!outcome.changed) {
        throw new HistoryNothingToUndoError();
      }
      return task;
    });
  }

  /** What undoing gives back of `values` to `held` (undoChanges): only the fields whose value it changes. */
  private async undoneChanges(
    held: Held,
    values: Readonly<Record<string, unknown>>,
  ): Promise<{ changes: Record<string, unknown>; contentKeyId?: string }> {
    const { record } = held;
    const wanted = new Map(Object.entries(values).filter(([name]) => !UNDONE_NEVER.has(name)));
    const projects = this.options.projects();
    const changes: Record<string, unknown> = {};
    let projectId = record.project;
    let contentKeyId: string | undefined;
    const goingTo = wanted.get('project');
    if (typeof goingTo === 'string' && goingTo !== record.project) {
      if ((await projects.get(goingTo)) === null) {
        throw new HistoryProjectGoneError();
      }
      const move = await this.moveFor(held, goingTo);
      if (move !== null) {
        Object.assign(changes, move.changes);
        projectId = goingTo;
        contentKeyId = move.to;
      }
    }
    // Its details, checked together as an edit checks them.
    const detail = (name: (typeof DETAIL_FIELDS)[number]) =>
      wanted.has(name) ? (wanted.get(name) as string | number | null) : record[name];
    if (DETAIL_FIELDS.some((name) => wanted.has(name))) {
      const fields = checkTaskFields({
        title: typeof detail('title') === 'string' ? (detail('title') as string) : '',
        description: detail('description') as string | null,
        startDate: detail('startDate') as string | null,
        dueDate: detail('dueDate') as string | null,
        dueTime: detail('dueTime') as string | null,
        estimate: detail('estimate') as number | null,
      });
      for (const name of DETAIL_FIELDS) {
        if (wanted.has(name)) {
          changes[name] = fields[name];
        }
      }
    }
    for (const [name, value] of wanted) {
      if (LIST_FIELD.test(name) || (OWN_FIELDS.has(name) && record.kind === 'Task') || name === 'plannedFor') {
        changes[name] = value;
      }
    }
    // Its column on its board, and its done or closed state with it.
    const settled = await projects.settledColumns(projectId);
    const last = settled.columns.at(-1)?.id;
    let column = settled.columnOf(typeof changes.column === 'string' ? changes.column : record.column);
    const givenColumn = wanted.get('column');
    if (typeof givenColumn === 'string' && (projectId !== record.project || givenColumn !== record.column)) {
      if (!settled.columns.some((each) => each.id === givenColumn)) {
        if (projectId === record.project) {
          throw new ColumnNotFoundError();
        }
      } else {
        column = givenColumn;
        changes.column = givenColumn;
        const position = wanted.get('position');
        changes.position =
          typeof position === 'number' && projectId === record.project
            ? position
            : this.endOf(await this.heldIn(projectId), settled, givenColumn);
      }
    } else if (typeof wanted.get('position') === 'number' && projectId === record.project) {
      changes.position = wanted.get('position');
    }
    const inLast = column !== null && column === last;
    const wantedDone = wanted.get('completedAt');
    changes.completedAt = inLast
      ? typeof wantedDone === 'number'
        ? wantedDone
        : (record.completedAt ?? this.clock.now().getTime())
      : null;
    if (record.kind === 'Issue') {
      const wantedReason = CLOSE_REASONS.find((reason) => reason === wanted.get('closeReason'));
      changes.closeReason = !inLast ? null : (wantedReason ?? closingReason(record));
      if (wanted.has('milestone')) {
        const given = wanted.get('milestone');
        const current = projectId === record.project ? record.milestone : null;
        changes.milestone =
          typeof given === 'string' ? await this.milestoneFor('Issue', projectId, given, current) : null;
      }
    }
    // Only what it changes, so nothing else of a merge is overwritten.
    const now = workItemValues(record);
    const kept = Object.fromEntries(
      Object.entries(changes).filter(
        ([name, value]) => name === 'project' || canonicalJson(now[name] ?? null) !== canonicalJson(value ?? null),
      ),
    );
    return contentKeyId === undefined ? { changes: kept } : { changes: kept, contentKeyId };
  }

  /**
   * Deletes the task `id` to the Trash (UC-50 for a task, FR-TR-01): on its own, an entry of its own, not marked as its
   * project's deletion marks what it takes (UC-31), so it is restored and deleted permanently on its own. Only its trashed
   * time changes; a change another device made to it before the deletion reached it brings it back (FR-SY-27).
   * TaskNotFoundError without it; AgentDeviceRefusedError on an agent device, which deletes nothing (§7).
   */
  deleteTask(id: string, { undoes }: UndoMark = {}): Promise<DeletedTask> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_DELETE_WORK_ITEMS);
      const held = (await this.held()).find(({ item }) => item.itemId === id);
      if (held === undefined) {
        throw new TaskNotFoundError();
      }
      const task = await this.shown(held);
      const trashedAt = this.clock.now();
      const trashed = await this.options.sync.setTrashed(id, trashedAt);
      // Its deletion is an entry of its history (UC-69), so it can be undone: no field changes, its deletion time does.
      await this.history.record({
        itemId: id,
        contentKeyId: trashed?.contentKeyId ?? held.item.contentKeyId,
        before: held.item.body,
        after: held.item.body,
        extra: { [TRASHED_AT_CHANGE]: { old: null, new: trashedAt.getTime() } },
        ...(undoes === undefined ? {} : { undoes }),
      });
      return { task, trashedAt };
    });
  }

  /**
   * The tasks and issues in the Trash on their own (UC-51 step 1 for a work item, FR-TR-02), each one entry under its
   * title, saying the project it was in, while this device holds its record, and whether restoring a task puts it in the
   * Inbox (AF-02); an issue's says whether its issue project is in the Trash, restored with it (AF-04), or gone for good,
   * so it needs one picked (AF-05). Those deleted with their project are its entry's (Projects.trashEntries).
   * AgentDeviceRefusedError on an agent device.
   */
  async trashEntries(): Promise<TrashEntry[]> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_TRASH);
    const items = await this.options.items();
    const projects = this.options.projects();
    const entries: TrashEntry[] = [];
    for (const item of await items.ofKind(WORK_ITEM_KIND)) {
      const record = item.trashedAt === null || item.deleting === true ? null : readWorkItemRecord(item.body);
      if (record === null || item.trashedAt === null || deletedWithProject(item.kind, item.body, item.trashedAt)) {
        continue;
      }
      const projectItem = await items.get(record.project);
      const project = projectItem === null ? null : readProjectRecord(projectItem.body);
      const listed = await projects.get(record.project);
      const issue = record.kind === 'Issue';
      const home = listed?.kind === (issue ? 'Issue' : 'Normal');
      const inTrash = !home && projectItem?.trashedAt != null && projectItem.deleting !== true && project !== null;
      entries.push({
        id: item.itemId,
        kind: WORK_ITEM_KIND,
        path: record.title,
        trashedAt: item.trashedAt,
        files: [],
        folders: [],
        items: [{ itemId: item.itemId, kind: WORK_ITEM_KIND, path: record.title }],
        task: {
          project: project === null ? null : { id: record.project, name: project.name, key: project.key },
          inbox: !issue && !home,
          issue,
          withProject: issue && inTrash,
          needsProject: issue && !home && !inTrash,
        },
      });
    }
    return entries;
  }

  /**
   * Restores the task or issue `id` from the Trash (UC-51 for a work item, FR-TR-03): back in its column and place while
   * its column is on its board, done when that is the last one now and open otherwise (FR-TK-11, FR-TK-12); at the end
   * of the first column when its column is gone (AF-03). A task whose project is gone, in the Trash or for good, goes to
   * the end of the Inbox's first column, under its key (AF-02): a project in the Trash would take it back there with it.
   * An issue never goes to the Inbox: its issue project in the Trash comes back with it first (VaultTrash.restore, AF-04),
   * so here it is IssueProjectInTrashError; its project gone for good, it goes, open, to the end of the first column of
   * the issue project `into` names (AF-05), a draft there that the next sync numbers (FR-IS-06): IssueProjectNeededError
   * without one, NoIssueProjectError when the vault has no issue project, IssueProjectNotIssueError for a normal one,
   * ProjectNotFoundError for none. `into` is for that only: TrashProjectNotNeededError otherwise. TrashEntryNotFoundError
   * when it is not in the Trash on its own; TrashEntryInProjectError when it went with its project, which is restored
   * whole; TaskInboxNotFoundError when it needs the Inbox and this device has none yet; AgentDeviceRefusedError on an
   * agent device.
   */
  restoreFromTrash(id: string, into?: string, { undoes }: UndoMark = {}): Promise<RestoredTask> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_TRASH);
      const items = await this.options.items();
      const item = await items.get(id);
      const record = item === null ? null : readWorkItemRecord(item.body);
      if (item?.trashedAt == null || item.deleting === true || item.kind !== WORK_ITEM_KIND || record === null) {
        throw new TrashEntryNotFoundError(id);
      }
      const { trashedAt } = item;
      if (deletedWithProject(item.kind, item.body, trashedAt)) {
        const project = await items.get(record.project);
        throw new TrashEntryInProjectError(project === null ? '' : (readProjectRecord(project.body)?.name ?? ''));
      }
      const projects = this.options.projects();
      const own = await projects.get(record.project);
      const issue = record.kind === 'Issue';
      // A task goes back to its normal project, an issue to its issue project (UC-61, UC-62).
      const home = own !== null && own.kind === (issue ? 'Issue' : 'Normal') ? own : null;
      if (into !== undefined && (home !== null || !issue)) {
        throw new TrashProjectNotNeededError();
      }
      const project = home ?? (issue ? await this.issueProjectFor(record.project, into) : await this.inbox());
      const settled = await projects.settledColumns(project.id);
      const first = settled.columns[0];
      const last = settled.columns.at(-1);
      if (first === undefined || last === undefined) {
        throw new ProjectNotFoundError();
      }
      const changes: Record<string, unknown> = {};
      let column = record.column;
      const moved = project.id !== record.project;
      if (moved || !settled.columns.some((each) => each.id === record.column)) {
        // Into the Inbox, its project gone: a done task stays done, in the last column (FR-TR-03). An issue into another
        // issue project is open there, at the end of its first column, without a number until its next sync (AF-05).
        column = moved && !issue && record.completedAt !== null ? last.id : first.id;
        Object.assign(changes, {
          ...(moved ? { project: project.id } : {}),
          ...(moved && issue ? { number: null } : {}),
          // Its milestone was its old project's (UC-65): it goes into the one picked without it.
          ...(moved && issue && record.milestone !== null ? { milestone: null } : {}),
          column,
          position: this.endOf(await this.heldIn(project.id), settled, column),
        });
      }
      const completedAt = column === last.id ? (record.completedAt ?? this.clock.now().getTime()) : null;
      if (completedAt !== record.completedAt) {
        changes.completedAt = completedAt;
      }
      // An issue is closed with its reason exactly while in the last column (UC-63).
      const reason = completedAt === null ? null : closingReason(record);
      if (issue && reason !== record.closeReason) {
        changes.closeReason = reason;
      }
      const saved = await this.options.sync.save({
        itemId: item.itemId,
        kind: item.kind,
        name: item.name,
        contentKeyId: project.contentKeyId,
        body:
          Object.keys(changes).length === 0 ? item.body : changeRecord(item.body, changes, this.clock.now().getTime()),
        trashedAt: null,
        expectedBody: item.body,
      });
      // What restoring changed of its fields, its project and milestone among them (UC-65), is in its history (FR-HI-01),
      // with its coming out of the Trash (UC-69).
      await this.history.record({
        itemId: item.itemId,
        contentKeyId: saved.contentKeyId,
        before: item.body,
        after: saved.body,
        extra: { [TRASHED_AT_CHANGE]: { old: trashedAt.getTime(), new: null } },
        ...(undoes === undefined ? {} : { undoes }),
      });
      const task = await this.task(id);
      if (task === null) {
        throw new TaskNotFoundError();
      }
      return {
        task,
        project,
        column: settled.columns.find((each) => each.id === task.columnId)?.name ?? '',
        inbox: moved && !issue,
        moved: moved && issue,
        trashedAt,
      };
    });
  }

  /** The Inbox, the project of a task whose own is gone (AF-02): TaskInboxNotFoundError when this device has none yet. */
  private async inbox(): Promise<Project> {
    const inbox = (await this.options.projects().list()).find((each) => each.inbox);
    if (inbox === undefined) {
      throw new TaskInboxNotFoundError();
    }
    return inbox;
  }

  /**
   * The issue project an issue whose own, `projectId`, is not out of the Trash is restored into (UC-51 AF-04, AF-05):
   * IssueProjectInTrashError while its own is in the Trash, to come back with it; gone for good, the one `into` names,
   * as `restoreFromTrash` says.
   */
  private async issueProjectFor(projectId: string, into: string | undefined): Promise<Project> {
    const own = await (await this.options.items()).get(projectId);
    if (own?.trashedAt != null && own.deleting !== true && readProjectRecord(own.body) !== null) {
      throw new IssueProjectInTrashError();
    }
    const projects = this.options.projects();
    if (!(await projects.list()).some((each) => each.kind === 'Issue')) {
      throw new NoIssueProjectError();
    }
    if (into === undefined) {
      throw new IssueProjectNeededError();
    }
    const project = await projects.get(into);
    if (project === null) {
      throw new ProjectNotFoundError();
    }
    if (project.kind !== 'Issue') {
      throw new IssueProjectNotIssueError();
    }
    return project;
  }

  /**
   * Deletes the task `id`, in the Trash on its own, permanently (UC-52 for a task, FR-TR-04): it leaves the Trash at once
   * and waits to be deleted from the remote at the next sync (SyncEngine.deletePermanently). TrashEntryNotFoundError when
   * it is not in the Trash on its own; AgentDeviceRefusedError on an agent device (AF-03).
   */
  deleteFromTrash(id: string): Promise<DeletedPermanently> {
    return this.oneAtATime(async () => {
      const entry = (await this.trashEntries()).find((each) => each.id === id);
      if (entry === undefined) {
        throw new TrashEntryNotFoundError(id);
      }
      const deleted = await this.options.sync.deletePermanently(id);
      return { entry, waiting: deleted !== null && !deleted.removed ? 1 : 0 };
    });
  }

  /** `held` as its board shows it. */
  private async shown(held: Held): Promise<Task> {
    const settled = await this.options.projects().settledColumns(held.record.project);
    return this.taskOf(held, settled, await this.shownWith());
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
      return this.normalProject(given);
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

  /** What the work items show besides their records: their notes' paths and the milestones (UC-65). */
  private async shownWith(): Promise<Shown> {
    const milestones = (await this.options.milestones?.().refs()) ?? new Map<string, MilestoneRef>();
    return { paths: await this.notePaths(), milestones };
  }

  /**
   * The milestone a work item of `kind` in the project `projectId` takes (UC-65, FR-IS-08): `given`, by id or title, one
   * of that project's (Milestones.forIssue), `current` being the one it has; null for none. TaskMilestoneNotIssueError
   * for a task; MilestoneNotFoundError where there are no milestones.
   */
  private async milestoneFor(
    kind: WorkItemKind,
    projectId: string,
    given: string | null,
    current: string | null,
  ): Promise<string | null> {
    if (given === null) {
      return null;
    }
    if (kind !== 'Issue') {
      throw new TaskMilestoneNotIssueError();
    }
    const milestones = this.options.milestones?.();
    if (milestones === undefined) {
      throw new MilestoneNotFoundError();
    }
    return milestones.forIssue(projectId, given, current);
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

  private taskOf({ item, record }: Held, settled: SettledBoard, { paths, milestones }: Shown): Task {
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
      recurrence: record.recurrence,
      plannedFor: record.plannedFor,
      kind: record.kind,
      number: record.number,
      closeReason: record.closeReason,
      milestone: milestoneOf(record, milestones),
    };
  }

  /**
   * Saves `changes` to the work item `held`, as it was read, at this device's time: ItemChangedError when changed since.
   * The one place a change of a work item's fields is written, and its history entry recorded with it (FR-HI-01), naming
   * each field whose value changed; but for `settling` (settleDone), which every full device does alike from the records
   * it synced, and nobody asked for.
   */
  private async change(
    held: Held,
    changes: Record<string, unknown>,
    extra: Partial<ItemChangeInput> = {},
    { settling = false, undoes }: { settling?: boolean; undoes?: string } = {},
  ) {
    const { item } = held;
    const saved = await this.options.sync.save({
      itemId: item.itemId,
      kind: item.kind,
      name: item.name,
      contentKeyId: item.contentKeyId,
      body: changeRecord(item.body, changes, this.clock.now().getTime()),
      expectedBody: item.body,
      ...extra,
    });
    if (!settling) {
      await this.history.record({
        itemId: item.itemId,
        contentKeyId: saved.contentKeyId,
        before: item.body,
        after: saved.body,
        ...(undoes === undefined ? {} : { undoes }),
      });
    }
  }

  // UC-30's seam ------------------------------------------------------------------------------------------------------

  private async columnItems(projectId: string): Promise<ColumnWorkItem[]> {
    return (await this.heldIn(projectId)).map(({ item, record }) => ({
      id: item.itemId,
      columnId: record.column,
      done: record.completedAt !== null,
      // An issue closed without a reason, or open with one, which a merge can leave (UC-63): settling mends it.
      reasonApart: record.kind === 'Issue' && (record.completedAt !== null) !== (record.closeReason !== null),
    }));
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
   * open again (FR-TK-11, FR-TK-12, §4.11 CompletedAt), as UC-34 moves a card; an issue closes as *completed*, or keeps
   * its reason when closed already, and reopens out of it (UC-63).
   */
  private async moveInBoard(projectId: string, ids: readonly string[], columnId: string, lastColumnId: string) {
    const held = await this.heldIn(projectId);
    const settled = await this.options.projects().settledColumns(projectId);
    const staying = held.filter(({ item }) => !ids.includes(item.itemId));
    let position = this.endOf(staying, settled, columnId);
    const now = this.clock.now().getTime();
    const completed: string[] = [];
    for (const each of this.inBoardOrder(
      held.filter(({ item }) => ids.includes(item.itemId)),
      settled,
    )) {
      const completedAt = columnId === lastColumnId ? (each.record.completedAt ?? now) : null;
      await this.change(each, {
        column: columnId,
        position,
        completedAt,
        ...(each.record.kind === 'Issue'
          ? { closeReason: completedAt === null ? null : closingReason(each.record) }
          : {}),
      });
      if (each.record.completedAt === null && completedAt !== null) {
        completed.push(each.item.itemId);
      }
      position += 1;
    }
    await this.completed(completed);
  }

  /**
   * Which column is last changed here (UC-30 AF-04), the board's change saved: the tasks showing in the new last column
   * `change.to` are done from now and its issues close as *completed*, and those in the old one `change.from` open
   * again, each kept as it is when it is so already (FR-TK-11, FR-TK-12, UC-63 AF-01, AF-02). Only their done state, and
   * an issue's reason, is written; each is made again when a sync changed it meanwhile. Each records its history entry.
   */
  private async lastColumnChangedNow(projectId: string, change: LastColumnChange): Promise<void> {
    const settled = await this.options.projects().settledColumns(projectId);
    const completed = await this.changeEach(projectId, (held) => {
      const shown = settled.columnOf(held.record.column);
      if (shown === change.to && held.record.completedAt === null) {
        return this.doneChanges(held, true);
      }
      return shown === change.from && held.record.completedAt !== null ? this.doneChanges(held, false) : null;
    });
    await this.completed(completed);
  }

  /** BoardWorkItems.settleDone (UC-34's postcondition): see there. */
  private async settleDoneNow(
    projectId: string,
    ids: readonly string[],
    { lastColumnId, orderedAt }: { lastColumnId: string; orderedAt: number },
  ): Promise<number> {
    const settled = await this.options.projects().settledColumns(projectId);
    let saved = 0;
    for (const held of (await this.heldIn(projectId)).filter(({ item }) => ids.includes(item.itemId))) {
      const { record } = held;
      const inLast = settled.columnOf(record.column) === lastColumnId;
      const changes: Record<string, unknown> = {};
      if (inLast !== (record.completedAt !== null)) {
        // Done from when it entered its column, or from when its column became last, whichever came later: what every
        // device reads from the same records, so two settling at once write one time.
        const entered = readFieldRecord(held.item.body)?.fields.column?.t ?? record.createdAt;
        changes.completedAt = inLast ? Math.max(entered, orderedAt) : null;
      }
      // An issue is closed with a reason exactly while it is in the last column (UC-63, §4.11 CloseReason): one there
      // without a reason is closed as *completed*, the reason a move into it gives; one out of it loses its reason.
      const reason = inLast ? (record.closeReason ?? 'Completed') : null;
      if (record.kind === 'Issue' && reason !== record.closeReason) {
        changes.closeReason = reason;
      }
      if (Object.keys(changes).length === 0) {
        continue;
      }
      try {
        await this.change(held, changes, {}, { settling: true });
        saved += 1;
      } catch (error) {
        // Changed meanwhile, on this device or by a sync: the next settling reads it as it is now.
        if (!(error instanceof ItemChangedError)) {
          throw error;
        }
      }
    }
    return saved;
  }

  /**
   * Saves, for each work item of the project, the changes `decide` makes of it (none when null), made again over it as it
   * is when a sync changed it meanwhile: the ids of those it made done.
   */
  private async changeEach(
    projectId: string,
    decide: (held: Held) => Record<string, unknown> | null,
  ): Promise<string[]> {
    const done: string[] = [];
    for (const first of await this.heldIn(projectId)) {
      let held: Held | undefined = first;
      for (let tries = 1; held !== undefined; tries++) {
        const changes = decide(held);
        if (changes === null) {
          break;
        }
        try {
          await this.change(held, changes);
          if (held.record.completedAt === null && typeof changes.completedAt === 'number') {
            done.push(held.item.itemId);
          }
          break;
        } catch (error) {
          if (!(error instanceof ItemChangedError) || tries >= CHANGE_TRIES) {
            throw error;
          }
          held = (await this.heldIn(projectId)).find(({ item }) => item.itemId === first.item.itemId);
        }
      }
    }
    return done;
  }

  // UC-31's seam ------------------------------------------------------------------------------------------------------

  private async heldBy(projectId: string): Promise<HeldWorkItems> {
    return { workItems: (await this.heldIn(projectId)).length, milestones: 0 };
  }

  /**
   * Moves the project's work items to `to` (UC-31 step 3), each saved under the Inbox's content key (FR-VK-15), in the
   * order the deleted board showed them: an open task to the end of the Inbox's first column, and a done one to the end
   * of its last, still done (FR-TK-11).
   */
  private async moveToProject(projectId: string, to: WorkItemsTarget): Promise<void> {
    const projects = this.options.projects();
    const from = await projects.settledColumns(projectId);
    const target = await projects.settledColumns(to.projectId);
    const held = await this.heldIn(to.projectId);
    const ends = new Map<string, number>();
    for (const each of this.inBoardOrder(await this.heldIn(projectId), from)) {
      const done = each.record.completedAt !== null;
      const column = done ? to.lastColumnId : to.firstColumnId;
      const position = ends.get(column) ?? this.endOf(held, target, column);
      ends.set(column, position + 1);
      await this.change(
        each,
        {
          project: to.projectId,
          column,
          position,
          completedAt: column === to.lastColumnId ? each.record.completedAt : null,
          // An issue moved to another issue project is a draft there, numbered on its next sync (FR-IS-06), closed there
          // with its reason when it was closed (UC-63).
          ...(each.record.kind === 'Issue'
            ? { number: null, closeReason: column === to.lastColumnId ? closingReason(each.record) : null }
            : {}),
        },
        { contentKeyId: to.contentKeyId },
      );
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
      .filter((item) => deletedWithProject(item.kind, item.body, item.trashedAt))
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
