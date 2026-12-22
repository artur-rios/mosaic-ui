import { AgentDeviceRefusedError } from '../accounts/errors';
import { HistoryNothingToUndoError } from '../history/history-errors';
import { TRASHED_AT_CHANGE } from '../history/history-records';
import { NO_HISTORY, type HistoryRecorder } from '../history/item-history';
import type { DeletedPermanently } from '../notes/notes';
import { systemClock, type Clock } from '../platform/clock';
import { readFieldRecord } from '../sync/field-merge';
import {
  ItemChangedError,
  type ItemChangeInput,
  type PermanentDeletion,
  type TakenAwayProject,
} from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import { TrashEntryNotFoundError, type TrashEntry } from '../trash/trash';
import { randomUuid } from '../vault/content-keys';
import { agentProjectTakenAway } from './taken-away-projects';
import {
  AGENT_CANNOT_DELETE_PROJECTS,
  AGENT_CANNOT_MANAGE_COLUMNS,
  AGENT_CANNOT_RENAME_PROJECTS,
  AGENT_CANNOT_USE_TRASH,
} from '../vault/project-content-keys';
import {
  checkColumnName,
  ColumnLimitReachedError,
  ColumnMinimumReachedError,
  ColumnMoveToItselfError,
  ColumnNameTakenError,
  ColumnNotFoundError,
  ColumnPositionInvalidError,
  lastColumnChange,
  MAX_BOARD_COLUMNS,
  MIN_BOARD_COLUMNS,
  NO_WORK_ITEMS,
  placeColumn,
  sameColumnName,
  settleBoard,
  suggestedMoveTarget,
  type BoardWorkItems,
  type HeldColumn,
  type SettledBoard,
  type SettledColumn,
} from './board-columns';
import {
  InboxNotDeletableError,
  NO_PROJECT_WORK_ITEMS,
  NoOtherIssueProjectError,
  ProjectMoveTargetInvalidError,
  ProjectWorkItemsChoiceRequiredError,
  settleTrashGroup,
  type GroupSettling,
  type HeldWorkItems,
  type ProjectWorkItems,
} from './project-deletion';
import {
  checkProjectKey,
  checkProjectName,
  INBOX_KEY,
  INBOX_NAME,
  numberedProjectKey,
  numberedProjectName,
  ProjectKeyRequiredError,
  ProjectKeyReservedError,
  ProjectKeyTakenError,
  ProjectNameReservedError,
  ProjectNameTakenError,
  ProjectNotFoundError,
  sameProjectName,
  suggestProjectKey,
} from './project-names';
import {
  BOARD_COLUMN_KIND,
  changeRecord,
  DELETION_MARK,
  ISSUE_COUNTER_KIND,
  MILESTONE_KIND,
  PROJECT_KIND,
  readBoardColumnRecord,
  readBoardColumnTimes,
  readDeletionMark,
  readProjectRecord,
  readRecordProject,
  readViewRecord,
  VIEW_KIND,
  WORK_ITEM_KIND,
  writeBoardColumnRecord,
  writeIssueCounterRecord,
  writeProjectRecord,
  writeViewRecord,
  type ProjectKind,
  type ProjectRecord,
  type ViewType,
} from './project-records';

/** A project as the projects list shows it (FR-PJ-09). */
export interface Project {
  /** Its item's identifier, which its columns, views and work items name. */
  id: string;
  kind: ProjectKind;
  name: string;
  key: string;
  inbox: boolean;
  contentKeyId: string;
  createdAt: number;
  /** Its work items out of the Trash not done or closed (FR-PJ-09). */
  openWorkItems: number;
}

/** A column of a project's board, first to last, under the name it settles on (UC-30). */
export interface BoardColumn {
  id: string;
  name: string;
  position: number;
  /** The work items it shows: those naming it, and those naming a column removed into it (UC-30, UC-32). */
  workItems: number;
}

/** Where a removed column's work items go (UC-30 step 3): the column to its left, or right for the first, when absent. */
export interface RemoveColumn {
  moveTo?: string;
}

/** A column removed (UC-30 step 3): it, as it was, the column its work items went to, and how many went. */
export interface RemovedColumn {
  column: BoardColumn;
  movedTo: BoardColumn;
  workItems: number;
}

/** A project's board: its columns and the board view it is shown through (FR-VW-02). */
export interface ProjectBoard {
  project: Project;
  view: { id: string; name: string; type: ViewType } | null;
  columns: BoardColumn[];
}

export interface CreateProject {
  kind: ProjectKind;
  name: string;
  /** The key the User chose; the one suggested from the name when absent. */
  key?: string;
}

/** A project's new name, its new key, or both (UC-29): what is absent stays as it is. */
export interface RenameProject {
  name?: string;
  key?: string;
}

/** An undo's change (UC-69): the history entry it undoes, which its own entry names. */
interface ProjectUndoMark {
  undoes?: string;
}

/**
 * What happens to a deleted project's work items and milestones (UC-31 step 2), needed only when it holds some (AF-02):
 * they move, a normal project's tasks to the Inbox and an issue project's issues and milestones to the issue project
 * `moveTo` names, by key or identifier; or they go to the Trash with it.
 */
export interface DeleteProject {
  workItems?: 'move' | 'trash';
  moveTo?: string;
}

/** What deleting a project asks about (UC-31 step 2): what it holds, and where that can move (none: AF-04). */
export interface ProjectDeletion {
  project: Project;
  held: HeldWorkItems;
  /** The Inbox for a normal project; the other issue projects out of the Trash for an issue project. */
  moveTargets: Project[];
}

/** A project deleted (UC-31 step 3): it as it was, when, what it held, and where that moved; null when it went with it. */
export interface DeletedProject {
  project: Project;
  trashedAt: Date;
  held: HeldWorkItems;
  movedTo: Project | null;
}

/** A project restored from the Trash (UC-51 for a project): it as listed now, and its name and key when deleted. */
export interface RestoredProject {
  project: Project;
  from: { name: string; key: string };
  trashedAt: Date;
}

/** The columns a new project starts with (FR-PJ-04): the last holds what is done. */
export const NEW_PROJECT_COLUMNS: Readonly<Record<ProjectKind, readonly string[]>> = {
  Normal: ['To do', 'Doing', 'Done'],
  Issue: ['To do', 'Doing', 'Closed'],
};

/** The view a new project starts with (FR-VW-02). */
export const NEW_PROJECT_VIEW = 'Board';

export interface ProjectsOptions {
  items: () => Promise<{ ofKind(kind: string): Promise<LocalItem[]>; get(itemId: string): Promise<LocalItem | null> }>;
  /** What saves, trashes, restores and deletes permanently the projects' records: the SyncEngine. */
  sync: {
    save(change: ItemChangeInput): Promise<LocalItem>;
    setTrashed(itemId: string, trashedAt: Date | null): Promise<LocalItem | null>;
    deletePermanently(itemId: string): Promise<PermanentDeletion | null>;
  };
  /**
   * Makes a new project's content key (FR-VK-15), and refuses a device that may not change a project's record, an agent
   * device's included (§7): ProjectContentKeys.
   */
  keys: { create(projectId: string): Promise<string>; requireFullDevice(refusal: string): Promise<void> };
  clock?: Clock;
  newId?: () => string;
  /** The boards' work items (UC-32, UC-61): WorkItems.board; none when absent. */
  workItems?: BoardWorkItems;
  /** The projects' work items and milestones, as deleting one needs them (UC-31): WorkItems.project; none when absent. */
  projectWorkItems?: ProjectWorkItems;
  /**
   * What records the creation and every change made here of a project or a view as an entry of its history (FR-HI-01):
   * ItemHistory; none when absent. A board's columns and an issue counter are records of their own, which FR-HI-01 does
   * not name: they keep none.
   */
  history?: HistoryRecorder;
  /**
   * The projects' views (UC-66): what several devices' changes to them merged into is settled with the projects, after
   * them (ProjectViews.settle); none when absent.
   */
  views?: { settle(): Promise<number> };
  /**
   * The projects taken from this agent device (UC-60 step 5): one of them, asked for, is refused, saying why, rather than
   * not found. None when absent.
   */
  takenAway?: () => Promise<readonly TakenAwayProject[]>;
}

interface Held {
  item: LocalItem;
  record: ProjectRecord;
}

/**
 * A project's records this device holds, in the Trash or not: its own, its columns', views' and counter's, and its work
 * items', which settle in and out of the Trash with them (UC-31, UC-32) and are listed, restored and deleted with it
 * through ProjectWorkItems.
 */
interface HeldGroup extends Held {
  members: LocalItem[];
  workItems: LocalItem[];
}

/** The kinds of the records that name their project (§4.10): a board's columns, a project's views and its counter. */
const MEMBER_KINDS = [BOARD_COLUMN_KIND, VIEW_KIND, ISSUE_COUNTER_KIND] as const;

/** The first numbered form of `wanted` that `taken` does not hold, `wanted` itself when free (FR-PJ-13). */
function freeOf(wanted: string, taken: (candidate: string) => boolean, numbered: (n: number) => string): string {
  if (!taken(wanted)) {
    return wanted;
  }
  for (let n = 2; ; n++) {
    const candidate = numbered(n);
    if (!taken(candidate)) {
      return candidate;
    }
  }
}

/** How many times a rename is made again over a project a sync changed meanwhile, before it gives up. */
const RENAME_TRIES = 3;

/** A project's columns as this device holds them: each record, by id, and what the board settles on. */
interface HeldColumns {
  records: Map<string, LocalItem>;
  held: HeldColumn[];
  settled: SettledBoard;
}

/** A project's board as a change of its columns starts from (UC-30). */
interface HeldBoard extends HeldColumns {
  project: Project;
}

/**
 * A board with something to settle: its project, its work items naming a column not on it, by where they show, and
 * those whose done state does not match their column (UC-34).
 */
interface UnsettledBoard extends HeldColumns {
  projectId: string;
  strays: Map<string, string[]>;
  undone: string[];
}

/**
 * When the board of `records`, a project's column records, was last reordered or had a column removed: the latest change
 * of any column's position or removal, which every device reads the same from the same records (UC-34, settleDone).
 */
function orderedAt(records: Iterable<LocalItem>): number {
  let latest = 0;
  for (const item of records) {
    const fields = readFieldRecord(item.body)?.fields;
    latest = Math.max(latest, fields?.position?.t ?? 0, fields?.removedInto?.t ?? 0);
  }
  return latest;
}

/** How many of `items` show in each column of `settled`, by column id. */
function countsOf(settled: SettledBoard, items: readonly { columnId: string }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const column = settled.columnOf(item.columnId);
    if (column !== null) {
      counts.set(column, (counts.get(column) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Refuses a name or key another project has (UC-28 AF-02 and AF-03, UC-29 AF-01 and AF-02), or the Inbox's, which no
 * other project takes even once the Inbox is renamed (§4.10). `project` is the project being renamed, whose own name and
 * key are free to it; null for a new one.
 */
function checkFree(projects: readonly Project[], project: Project | null, name: string, key: string): void {
  const others = projects.filter((each) => each.id !== project?.id);
  // The Inbox takes its name and key back; a project that had one of them before they were left to it may keep it.
  const inbox = project?.inbox === true;
  if (others.some((other) => sameProjectName(other.name, name))) {
    throw new ProjectNameTakenError();
  }
  if (!inbox && sameProjectName(name, INBOX_NAME) && !(project !== null && sameProjectName(name, project.name))) {
    throw new ProjectNameReservedError();
  }
  if (others.some((other) => other.key === key)) {
    throw new ProjectKeyTakenError();
  }
  if (!inbox && key === INBOX_KEY && key !== project?.key) {
    throw new ProjectKeyReservedError();
  }
}

/** Inbox first (FR-PJ-03), then by name ignoring case, then by key. */
function byPlace(a: Project, b: Project): number {
  if (a.inbox !== b.inbox) {
    return a.inbox ? -1 : 1;
  }
  const left = a.name.normalize('NFC').toLowerCase();
  const right = b.name.normalize('NFC').toLowerCase();
  if (left !== right) {
    return left < right ? -1 : 1;
  }
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** Which of two projects keeps a name or key both have: the Inbox, then the earlier created, then the lower id. */
function bySeniority(a: Held, b: Held): number {
  if (a.record.inbox !== b.record.inbox) {
    return a.record.inbox ? -1 : 1;
  }
  if (a.record.createdAt !== b.record.createdAt) {
    return a.record.createdAt - b.record.createdAt;
  }
  return a.item.itemId < b.item.itemId ? -1 : a.item.itemId > b.item.itemId ? 1 : 0;
}

/**
 * The names and keys the projects settle on (FR-PJ-01, FR-PJ-11): every project keeps its own, except one whose name
 * or key an older project has, ignoring case, which takes the next numbered one no other project has (`Work 2`,
 * `work-2`). Two devices offline can each create a project with the same name or key; once both sync, every device
 * reaches the same answer from the same records, so they agree without asking each other (as a note's numbered name
 * does, FR-SY-28). The Inbox never yields.
 */
function settled(held: readonly Held[]): Map<string, { name: string; key: string }> {
  const names = held.map(({ record }) => record.name.normalize('NFC').toLowerCase());
  const keys = held.map(({ record }) => record.key);
  const usedNames = new Set(names);
  const usedKeys = new Set(keys);
  const keptNames = new Set<string>();
  const keptKeys = new Set<string>();
  const result = new Map<string, { name: string; key: string }>();
  for (const { item, record } of [...held].sort(bySeniority)) {
    let { name, key } = record;
    if (keptNames.has(name.normalize('NFC').toLowerCase())) {
      for (let n = 2; ; n++) {
        const candidate = numberedProjectName(record.name, n);
        const compared = candidate.normalize('NFC').toLowerCase();
        if (!usedNames.has(compared) && !keptNames.has(compared)) {
          name = candidate;
          break;
        }
      }
    }
    if (keptKeys.has(key)) {
      for (let n = 2; ; n++) {
        const candidate = numberedProjectKey(record.key, n);
        if (!usedKeys.has(candidate) && !keptKeys.has(candidate)) {
          key = candidate;
          break;
        }
      }
    }
    keptNames.add(name.normalize('NFC').toLowerCase());
    keptKeys.add(key);
    result.set(item.itemId, { name, key });
  }
  return result;
}

/**
 * The vault's projects (UC-28, UC-29, UC-30): listing them, reading a project's board, creating one with its own content
 * key, its columns, its board view and, for an issue project, its issue counter, every one a record synced as an item of
 * its own (project-records.ts), renaming one or giving it another key, and adding, renaming, reordering and removing its
 * board's columns (board-columns.ts), and deleting one (UC-31): its records go to the Trash together, one entry of it,
 * restored and deleted permanently whole. A project in the Trash is outside the vault: its name and key are free, and it
 * is restored under numbered ones when they are taken by then.
 */
export class Projects {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private readonly workItems: BoardWorkItems;
  private readonly projectWorkItems: ProjectWorkItems;
  private readonly history: HistoryRecorder;
  private changing: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: ProjectsOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
    this.workItems = options.workItems ?? NO_WORK_ITEMS;
    this.projectWorkItems = options.projectWorkItems ?? NO_PROJECT_WORK_ITEMS;
    this.history = options.history ?? NO_HISTORY;
  }

  /**
   * The project records out of the Trash this version reads, and the Inbox's even in it: the Inbox is never deleted
   * (FR-PJ-03), and a full device takes it out of the Trash should another device put it there (`settle`).
   */
  private async held(): Promise<Held[]> {
    const items = await this.options.items();
    const held: Held[] = [];
    for (const item of await items.ofKind(PROJECT_KIND)) {
      const record = readProjectRecord(item.body);
      if (record !== null && (item.trashedAt === null || record.inbox)) {
        held.push({ item, record });
      }
    }
    return held;
  }

  /**
   * Every project's records this version reads, in the Trash or out of it, by the project's id: what deleting,
   * restoring and settling a project in and out of the Trash go over whole (UC-31). A record waiting to be deleted
   * permanently is left out.
   */
  private async groups(): Promise<Map<string, HeldGroup>> {
    const items = await this.options.items();
    const groups = new Map<string, HeldGroup>();
    for (const item of await items.ofKind(PROJECT_KIND)) {
      const record = item.deleting === true ? null : readProjectRecord(item.body);
      if (record !== null) {
        groups.set(item.itemId, { item, record, members: [], workItems: [] });
      }
    }
    // A project's work items and milestones (UC-65) go to the Trash with it, and come back with it, alike.
    for (const kind of [...MEMBER_KINDS, WORK_ITEM_KIND, MILESTONE_KIND]) {
      for (const item of await items.ofKind(kind)) {
        const project = item.deleting === true ? null : readRecordProject(item.body);
        const group = project === null ? undefined : groups.get(project);
        (kind === WORK_ITEM_KIND || kind === MILESTONE_KIND ? group?.workItems : group?.members)?.push(item);
      }
    }
    return groups;
  }

  /** The projects, each under the name and key it settles on: the Inbox first, then by name ignoring case. */
  async list(): Promise<Project[]> {
    const held = await this.held();
    const names = settled(held);
    const open = await this.projectWorkItems.open();
    return held
      .map(({ item, record }) => {
        const { name, key } = names.get(item.itemId) ?? record;
        return {
          id: item.itemId,
          kind: record.kind,
          name,
          key,
          inbox: record.inbox,
          contentKeyId: record.contentKeyId,
          createdAt: record.createdAt,
          openWorkItems: open.get(item.itemId) ?? 0,
        };
      })
      .sort(byPlace);
  }

  /** The project with the key or identifier `keyOrId`; null when there is none out of the Trash. */
  async get(keyOrId: string): Promise<Project | null> {
    const found = (await this.list()).find((project) => project.key === keyOrId || project.id === keyOrId) ?? null;
    if (found === null && this.options.takenAway !== undefined) {
      const wanted = keyOrId.toLowerCase();
      const taken = (await this.options.takenAway()).find(
        (project) => project.key.toLowerCase() === wanted || project.id.toLowerCase() === wanted,
      );
      if (taken !== undefined) {
        // FR-CL-12: an agent device works in its own projects only, and this one is no longer its.
        throw new AgentDeviceRefusedError(agentProjectTakenAway(taken.name));
      }
    }
    return found;
  }

  /** Every project's column records out of the Trash this version reads, by project id. */
  private async columnsByProject(): Promise<Map<string, { records: Map<string, LocalItem>; held: HeldColumn[] }>> {
    const items = await this.options.items();
    const boards = new Map<string, { records: Map<string, LocalItem>; held: HeldColumn[] }>();
    for (const item of await items.ofKind(BOARD_COLUMN_KIND)) {
      const record = item.trashedAt === null ? readBoardColumnRecord(item.body) : null;
      const times = readBoardColumnTimes(item.body);
      if (record === null || times === null) {
        continue;
      }
      const board = boards.get(record.project) ?? { records: new Map<string, LocalItem>(), held: [] };
      board.records.set(item.itemId, item);
      board.held.push({
        id: item.itemId,
        name: record.name,
        position: record.position,
        removedInto: record.removedInto ?? null,
        ...times,
      });
      boards.set(record.project, board);
    }
    return boards;
  }

  /**
   * What the board of the project `projectId` settles on (UC-30): its columns first to last, and the column a work item
   * naming a column shows in (SettledBoard.columnOf). What work items need to find their place (UC-32).
   */
  async settledColumns(projectId: string): Promise<SettledBoard> {
    return (await this.columnsOf(projectId)).settled;
  }

  /** The columns of the project `projectId` as held, and what its board settles on. */
  private async columnsOf(projectId: string): Promise<HeldColumns> {
    const { records, held } = (await this.columnsByProject()).get(projectId) ?? { records: new Map(), held: [] };
    return { records, held, settled: settleBoard(held) };
  }

  /** The columns of `settled`, each with the work items it shows. */
  private async counted(projectId: string, settled: SettledBoard): Promise<BoardColumn[]> {
    const counts = countsOf(settled, await this.workItems.of(projectId));
    return settled.columns.map((column) => ({ ...column, workItems: counts.get(column.id) ?? 0 }));
  }

  /**
   * The board of the project with the key or identifier `keyOrId`: its columns first to last, under the names they
   * settle on, each with the work items it shows (UC-30); null without one.
   */
  async board(keyOrId: string): Promise<ProjectBoard | null> {
    const project = await this.get(keyOrId);
    if (project === null) {
      return null;
    }
    const columns = await this.counted(project.id, (await this.columnsOf(project.id)).settled);
    const items = await this.options.items();
    let view: ProjectBoard['view'] = null;
    let viewPosition = Infinity;
    for (const item of await items.ofKind(VIEW_KIND)) {
      const record = item.trashedAt === null ? readViewRecord(item.body) : null;
      // A deleted view (UC-66) is no longer the project's.
      if (
        record?.project === project.id &&
        record.type === 'Board' &&
        (record.removedAt ?? null) === null &&
        record.position < viewPosition
      ) {
        view = { id: item.itemId, name: record.name, type: record.type };
        viewPosition = record.position;
      }
    }
    return { project, view, columns };
  }

  /** The key suggested for `name` (step 2): from the name, numbered when another project has it. */
  async suggestKey(name: string): Promise<string> {
    return suggestProjectKey(
      name,
      (await this.list()).map((project) => project.key),
    );
  }

  /**
   * Creates a project (step 3): checks its name and key (AF-01 to AF-03, each refused saying why), makes its content key
   * (AgentDeviceRefusedError on an agent device, AF-04), then saves its columns, its board view, an issue project's
   * counter and the project itself, each encrypted with that key, to sync. One at a time, so two at once never share
   * a name.
   */
  create(input: CreateProject): Promise<Project> {
    return this.oneAtATime(() => this.createNow(input));
  }

  /**
   * Renames the project with the key or identifier `keyOrId`, gives it another key, or both (UC-29, FR-PJ-02,
   * FR-PJ-11): AgentDeviceRefusedError on an agent device, which renames no project (§7), ProjectNotFoundError without
   * one, and each name or key refused saying why (AF-01, AF-02), its own being free to it. Only the fields that change
   * are saved, at this device's time, so another device's change to another field survives the merge (FR-SY-06), and so
   * does the Inbox's renaming over the records every device made at the time 0. Its columns, views and work items name it
   * by identifier: once its key changes, the new key alone addresses it and its issues. One change of projects at a time,
   * as creating is.
   */
  rename(keyOrId: string, changes: RenameProject): Promise<Project> {
    return this.oneAtATime(() => this.renameNow(keyOrId, changes));
  }

  /**
   * Undoes a change of the project `keyOrId` (UC-69 steps 2 and 3, FR-HI-04): gives its name and key in `values` back,
   * as renaming does, checked as a new name and key are (a name or key another project has now refused:
   * ProjectNameTakenError, ProjectKeyTakenError), recorded as a new entry naming the entry `undoes`. Its other fields are
   * never changed after it is made. HistoryNothingToUndoError when it is as it was already; ProjectNotFoundError without
   * it; AgentDeviceRefusedError on an agent device.
   */
  undoChanges(keyOrId: string, values: Readonly<Record<string, unknown>>, undoes: string): Promise<Project> {
    return this.oneAtATime(async () => {
      const changes: RenameProject = {};
      if (typeof values.name === 'string') {
        changes.name = values.name;
      }
      if (typeof values.key === 'string') {
        changes.key = values.key;
      }
      const before = await this.get(keyOrId);
      const after = await this.renameNow(keyOrId, changes, { undoes });
      if (before !== null && before.name === after.name && before.key === after.key) {
        throw new HistoryNothingToUndoError();
      }
      return after;
    });
  }

  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.changing.then(work, work);
    this.changing = next.catch(() => undefined);
    return next;
  }

  private async renameNow(keyOrId: string, changes: RenameProject, { undoes }: ProjectUndoMark = {}): Promise<Project> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_RENAME_PROJECTS);
    for (let tries = 1; ; tries++) {
      const projects = await this.list();
      const project = projects.find((each) => each.key === keyOrId || each.id === keyOrId);
      const held =
        project === undefined ? undefined : (await this.held()).find(({ item }) => item.itemId === project.id);
      if (project === undefined || held === undefined) {
        throw new ProjectNotFoundError();
      }
      const name = changes.name === undefined ? project.name : checkProjectName(changes.name);
      const key = changes.key ?? project.key;
      checkProjectKey(key);
      checkFree(projects, project, name, key);
      const changed: Record<string, unknown> = {};
      if (name !== held.record.name) {
        changed.name = name;
      }
      if (key !== held.record.key) {
        changed.key = key;
      }
      if (Object.keys(changed).length === 0) {
        return project;
      }
      try {
        const saved = await this.options.sync.save({
          itemId: held.item.itemId,
          kind: PROJECT_KIND,
          name: PROJECT_KIND,
          contentKeyId: held.item.contentKeyId,
          body: changeRecord(held.item.body, changed, this.clock.now().getTime()),
          expectedBody: held.item.body,
        });
        await this.history.record({
          itemId: saved.itemId,
          contentKeyId: saved.contentKeyId,
          before: held.item.body,
          after: saved.body,
          ...(undoes === undefined ? {} : { undoes }),
        });
      } catch (error) {
        // Changed by a sync since it was read: checked and made again over the project as it is now.
        if (error instanceof ItemChangedError && tries < RENAME_TRIES) {
          continue;
        }
        throw error;
      }
      return (await this.get(project.id)) ?? { ...project, name, key };
    }
  }

  private async createNow({ kind, name: given, key: chosen }: CreateProject): Promise<Project> {
    const name = checkProjectName(given);
    const projects = await this.list();
    const key =
      chosen ??
      suggestProjectKey(
        name,
        projects.map((project) => project.key),
      );
    if (key === '') {
      throw new ProjectKeyRequiredError();
    }
    checkProjectKey(key);
    checkFree(projects, null, name, key);
    const id = this.newId();
    const contentKeyId = await this.options.keys.create(id);
    const at = this.clock.now().getTime();
    const save = (itemKind: string, body: Uint8Array, itemId?: string) =>
      this.options.sync.save({ itemId, kind: itemKind, name: itemKind, body, contentKeyId });
    for (const [position, column] of NEW_PROJECT_COLUMNS[kind].entries()) {
      await save(BOARD_COLUMN_KIND, writeBoardColumnRecord({ project: id, name: column, position }, at));
    }
    const view = await save(
      VIEW_KIND,
      writeViewRecord(
        {
          project: id,
          name: NEW_PROJECT_VIEW,
          type: 'Board',
          position: 0,
          filters: null,
          sorting: null,
          grouping: null,
          columns: null,
        },
        at,
      ),
    );
    if (kind === 'Issue') {
      await save(ISSUE_COUNTER_KIND, writeIssueCounterRecord({ project: id, nextNumber: 1 }, at));
    }
    // The project last: a project listed has its board.
    const record: ProjectRecord = { kind, name, key, contentKeyId, inbox: false, createdAt: at };
    const project = await save(PROJECT_KIND, writeProjectRecord(record, at), id);
    // The first entries of the project's and its view's histories (FR-HI-01).
    for (const made of [project, view]) {
      await this.history.record({ itemId: made.itemId, contentKeyId, before: null, after: made.body });
    }
    return { id, ...record, openWorkItems: 0 };
  }

  /**
   * Saves what the vault's projects and boards settle on, so every device and every command finds one project by each
   * key and one column by each name; answers how many records it changed and work items it moved. The projects' numbered
   * names and keys (see `settled`, FR-PJ-13); for each board (UC-30, board-columns.ts), the removed columns that come back
   * to keep 2, the numbered names of columns sharing one, the work items that name a removed column, moved where they
   * show, and the done state of those whose column and done state two devices' changes left apart (UC-34). First, each project's records in and out of the Trash (settleTrashGroup, UC-31): a project another
   * device changed before its deletion reached it comes back whole (FR-SY-27), a record added to it meanwhile joins it in
   * the Trash, and the Inbox never stays there (FR-PJ-03). A full device runs it after a sync brings other devices'
   * changes; an agent device changes nothing of a project or a board (§7), and shows them settled meanwhile. One change of
   * projects at a time.
   */
  settle(): Promise<number> {
    return this.oneAtATime(async () => {
      const changed = await this.settleNow();
      // Then the titles two devices gave the milestones of a project (UC-65), once the projects are as they settle, and
      // the views their changes merged into (UC-66).
      const milestones = (await this.projectWorkItems.settle?.()) ?? 0;
      return changed + milestones + ((await this.options.views?.settle()) ?? 0);
    });
  }

  private async settleNow(): Promise<number> {
    let changed = 0;
    const trash = await this.unsettledTrash();
    if (trash.length > 0) {
      if (!(await this.onFullDevice())) {
        return 0;
      }
      for (const { group, settling } of trash) {
        changed += await this.settleTrashNow(group, settling);
      }
    }
    const held = await this.held();
    const names = settled(held);
    const unsettled = held.filter(({ item, record }) => {
      const now = names.get(item.itemId);
      return now !== undefined && (now.name !== record.name || now.key !== record.key);
    });
    const boards = await this.unsettledBoards(held);
    if (unsettled.length === 0 && boards.length === 0) {
      return changed;
    }
    if (!(await this.onFullDevice())) {
      return changed;
    }
    for (const { item, record } of unsettled) {
      const now = names.get(item.itemId);
      if (now === undefined) {
        continue;
      }
      const changes: Record<string, unknown> = {};
      if (now.name !== record.name) {
        changes.name = now.name;
      }
      if (now.key !== record.key) {
        changes.key = now.key;
      }
      changed += await this.saveSettled(item, PROJECT_KIND, changes);
    }
    for (const board of boards) {
      changed += await this.settleBoardNow(board);
    }
    return changed;
  }

  /** Whether this is a full device, which alone settles projects and boards (§7); an agent device is not. */
  private async onFullDevice(): Promise<boolean> {
    try {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_RENAME_PROJECTS);
      return true;
    } catch (error) {
      if (error instanceof AgentDeviceRefusedError) {
        return false;
      }
      throw error;
    }
  }

  /** The projects whose records are not all in the Trash or all out of it, and what settles each (settleTrashGroup). */
  private async unsettledTrash(): Promise<{ group: HeldGroup; settling: GroupSettling }[]> {
    const unsettled: { group: HeldGroup; settling: GroupSettling }[] = [];
    for (const group of (await this.groups()).values()) {
      const record = (item: LocalItem) => ({
        itemId: item.itemId,
        trashedAt: item.trashedAt?.getTime() ?? null,
        deletedAt: readDeletionMark(item.body),
      });
      const settling = settleTrashGroup({
        project: { ...record(group.item), inbox: group.record.inbox },
        members: group.members.map(record),
        workItems: group.workItems.map(record),
      });
      if (settling !== null) {
        unsettled.push({ group, settling });
      }
    }
    return unsettled;
  }

  /** Settles one project's records in or out of the Trash: how many changed; 0 when one changed meanwhile. */
  private async settleTrashNow(group: HeldGroup, settling: GroupSettling): Promise<number> {
    try {
      if (settling.action === 'trash') {
        const at = new Date(settling.at);
        let changed = 0;
        for (const member of [...group.members, ...group.workItems].filter((each) =>
          settling.ids.includes(each.itemId),
        )) {
          await this.saveTrashed(member, at);
          changed += 1;
        }
        return changed;
      }
      if (settling.project && !group.record.inbox) {
        const members = settling.ids.filter((id) => id !== group.item.itemId);
        return (await this.restoreGroupNow(group, settling.at, members)).changed;
      }
      for (const id of settling.ids) {
        await this.options.sync.setTrashed(id, null);
      }
      const work = settling.at === null ? 0 : await this.restoreWorkItems(group.item.itemId, settling.at, settling.ids);
      return settling.ids.length + work;
    } catch (error) {
      // Changed meanwhile, on this device or by a sync: the next settling reads it as it is now.
      if (error instanceof ItemChangedError) {
        return 0;
      }
      throw error;
    }
  }

  /** Saves `changes` to the record `item` of `kind`: 1, or 0 when it changed meanwhile and the next settling reads it. */
  private async saveSettled(item: LocalItem, kind: string, changes: Record<string, unknown>): Promise<number> {
    try {
      await this.options.sync.save({
        itemId: item.itemId,
        kind,
        name: kind,
        contentKeyId: item.contentKeyId,
        body: changeRecord(item.body, changes, this.clock.now().getTime()),
        expectedBody: item.body,
      });
      return 1;
    } catch (error) {
      // Changed meanwhile, on this device or by a sync: the next settling reads it as it is now.
      if (!(error instanceof ItemChangedError)) {
        throw error;
      }
      return 0;
    }
  }

  /**
   * The boards of the projects `held` with a column to restore or number, work items naming a removed column, or work
   * items whose done state, or an issue's close reason, does not match their column.
   */
  private async unsettledBoards(held: readonly Held[]): Promise<UnsettledBoard[]> {
    const byProject = await this.columnsByProject();
    const boards: UnsettledBoard[] = [];
    for (const { item } of held) {
      const columns = byProject.get(item.itemId);
      if (columns === undefined) {
        continue;
      }
      const settled = settleBoard(columns.held);
      // The work items naming a column that is not on the board, by the column they show in; moving them settles their
      // done state too. Of the others, those done out of the last column or open in it (UC-34), and the issues whose close
      // reason disagrees with their closed state (UC-63).
      const strays = new Map<string, string[]>();
      const undone: string[] = [];
      const last = settled.columns.at(-1)?.id;
      for (const workItem of await this.workItems.of(item.itemId)) {
        const shown = settled.columnOf(workItem.columnId);
        if (shown !== null && shown !== workItem.columnId) {
          strays.set(shown, [...(strays.get(shown) ?? []), workItem.id]);
        } else if (shown !== null && ((shown === last) !== workItem.done || workItem.reasonApart === true)) {
          undone.push(workItem.id);
        }
      }
      if (settled.restored.length > 0 || settled.renamed.size > 0 || strays.size > 0 || undone.length > 0) {
        boards.push({ ...columns, settled, projectId: item.itemId, strays, undone });
      }
    }
    return boards;
  }

  /** Saves what one board settles on and moves its work items where they show: how many records and items changed. */
  private async settleBoardNow(board: UnsettledBoard): Promise<number> {
    let changed = 0;
    for (const [id, item] of board.records) {
      const changes: Record<string, unknown> = {};
      if (board.settled.restored.includes(id)) {
        changes.removedInto = null;
      }
      const name = board.settled.renamed.get(id);
      if (name !== undefined) {
        changes.name = name;
      }
      if (Object.keys(changes).length > 0) {
        changed += await this.saveSettled(item, BOARD_COLUMN_KIND, changes);
      }
    }
    const last = board.settled.columns.at(-1)?.id;
    if (last === undefined) {
      return changed;
    }
    for (const [columnId, ids] of board.strays) {
      await this.workItems.move(board.projectId, ids, columnId, { lastColumnId: last });
      changed += ids.length;
    }
    if (board.undone.length > 0) {
      changed += await this.workItems.settleDone(board.projectId, board.undone, {
        lastColumnId: last,
        orderedAt: orderedAt(board.records.values()),
      });
    }
    return changed;
  }

  /**
   * The project that the record `itemId` is, or belongs to as a column, a view or an issue counter, as listed now; null
   * when it is in the Trash, or there is none.
   */
  async projectOf(itemId: string): Promise<Project | null> {
    const item = await (await this.options.items()).get(itemId);
    if (item === null) {
      return null;
    }
    const projectId = item.kind === PROJECT_KIND ? item.itemId : readRecordProject(item.body);
    return projectId === null ? null : this.get(projectId);
  }

  /**
   * What deleting the project with the key or identifier `keyOrId` asks about (UC-31 step 2, FR-PJ-10): the work items
   * and milestones it holds, and where they can move: the Inbox for a normal project, the other issue projects for an
   * issue project, none when there is no other (AF-04). AgentDeviceRefusedError on an agent device (AF-05);
   * ProjectNotFoundError without it; InboxNotDeletableError for the Inbox, which is never deleted (AF-01).
   */
  async deletion(keyOrId: string): Promise<ProjectDeletion> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_DELETE_PROJECTS);
    const projects = await this.list();
    const project = projects.find((each) => each.key === keyOrId || each.id === keyOrId);
    if (project === undefined) {
      throw new ProjectNotFoundError();
    }
    if (project.inbox) {
      throw new InboxNotDeletableError();
    }
    const moveTargets = projects.filter((other) =>
      project.kind === 'Normal' ? other.inbox : other.kind === 'Issue' && other.id !== project.id,
    );
    return { project, held: await this.projectWorkItems.held(project.id), moveTargets };
  }

  /**
   * Deletes the project with the key or identifier `keyOrId` (UC-31, FR-TR-01): AgentDeviceRefusedError on an agent
   * device (AF-05), refusals as `deletion` (AF-01). When it holds work items or milestones, `choice` says where they go
   * (step 2): ProjectWorkItemsChoiceRequiredError when it does not, NoOtherIssueProjectError for an issue project's when
   * no other issue project exists (AF-04), and ProjectMoveTargetInvalidError when `moveTo` names no other issue project.
   * They move first, or go to the Trash at its time (step 3); a project without any goes without asking (AF-02). Then
   * its columns, views, issue counter and itself go to the Trash at one time, each marked with it (project-records.ts):
   * one entry of the Trash, out of the projects, its name and key free. One change of projects at a time.
   */
  delete(keyOrId: string, choice: DeleteProject = {}, mark: ProjectUndoMark = {}): Promise<DeletedProject> {
    return this.oneAtATime(() => this.deleteNow(keyOrId, choice, mark));
  }

  private async deleteNow(
    keyOrId: string,
    choice: DeleteProject,
    { undoes }: ProjectUndoMark,
  ): Promise<DeletedProject> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_DELETE_PROJECTS);
    for (let tries = 1; ; tries++) {
      const { project, held, moveTargets } = await this.deletion(keyOrId);
      const trashedAt = this.clock.now();
      let movedTo: Project | null = null;
      if (held.workItems + held.milestones > 0) {
        if (choice.workItems === undefined) {
          throw new ProjectWorkItemsChoiceRequiredError(project.kind, held, moveTargets.length > 0);
        }
        if (choice.workItems === 'move') {
          movedTo = this.moveTargetOf(project, moveTargets, choice.moveTo);
          const { columns } = (await this.columnsOf(movedTo.id)).settled;
          const first = columns[0];
          const last = columns.at(-1);
          if (first === undefined || last === undefined) {
            throw new ProjectMoveTargetInvalidError();
          }
          await this.projectWorkItems.move(project.id, {
            projectId: movedTo.id,
            contentKeyId: movedTo.contentKeyId,
            firstColumnId: first.id,
            lastColumnId: last.id,
          });
        } else {
          await this.projectWorkItems.trash(project.id, trashedAt);
        }
      }
      let group: LocalItem;
      try {
        group = await this.trashGroup(project.id, trashedAt);
      } catch (error) {
        // Changed by a sync since it was read: deleted again as it is now.
        if (error instanceof ItemChangedError && tries < RENAME_TRIES) {
          continue;
        }
        throw error;
      }
      // Its deletion is an entry of its history (UC-69), its board, views and what went with it one with it.
      await this.history.record({
        itemId: project.id,
        contentKeyId: group.contentKeyId,
        before: group.body,
        after: group.body,
        extra: { [TRASHED_AT_CHANGE]: { old: null, new: trashedAt.getTime() } },
        ...(undoes === undefined ? {} : { undoes }),
      });
      return { project, trashedAt, held, movedTo };
    }
  }

  /** The project `project`'s work items move to (step 3): the Inbox, or the issue project `moveTo` names (AF-04). */
  private moveTargetOf(project: Project, targets: readonly Project[], moveTo: string | undefined): Project {
    if (project.kind === 'Issue' && targets.length === 0) {
      throw new NoOtherIssueProjectError();
    }
    const target =
      project.kind === 'Normal'
        ? targets[0]
        : targets.find((each) => moveTo !== undefined && (each.key === moveTo || each.id === moveTo));
    if (target === undefined) {
      throw new ProjectMoveTargetInvalidError();
    }
    return target;
  }

  /**
   * Puts the project `projectId`'s records in the Trash at `trashedAt`, its columns, views and counter before it: its
   * record as it was before.
   */
  private async trashGroup(projectId: string, trashedAt: Date): Promise<LocalItem> {
    const group = (await this.groups()).get(projectId);
    if (group === undefined) {
      throw new ProjectNotFoundError();
    }
    for (const member of group.members.filter((each) => each.trashedAt === null)) {
      await this.saveTrashed(member, trashedAt);
    }
    await this.saveTrashed(group.item, trashedAt);
    return group.item;
  }

  /** Saves the record `item`, as it was read, in the Trash at `trashedAt`, marked with that time (UC-31). */
  private async saveTrashed(item: LocalItem, trashedAt: Date): Promise<void> {
    const at = trashedAt.getTime();
    await this.options.sync.save({
      itemId: item.itemId,
      kind: item.kind,
      name: item.name,
      contentKeyId: item.contentKeyId,
      body: changeRecord(item.body, { [DELETION_MARK]: at }, at),
      trashedAt,
      expectedBody: item.body,
    });
  }

  /**
   * The projects in the Trash (UC-51 step 1 for a project, FR-TR-02), the Inbox never among them: each one entry, under
   * its name, of its records in the Trash since its deletion and the work items deleted with it, itself last; the latest
   * deleted first.
   */
  async trashEntries(): Promise<TrashEntry[]> {
    const entries: TrashEntry[] = [];
    const items = await this.options.items();
    for (const group of (await this.groups()).values()) {
      const { item, record } = group;
      if (item.trashedAt === null || record.inbox) {
        continue;
      }
      const trashedAt = item.trashedAt;
      const at = trashedAt.getTime();
      const members = group.members.filter((member) => member.trashedAt?.getTime() === at);
      const work = await this.projectWorkItems.trashedWith(item.itemId, trashedAt);
      // Its work items and its milestones (UC-65), each by its own kind.
      const kinds = new Map<string, string>();
      for (const id of work) {
        kinds.set(id, (await items.get(id))?.kind ?? WORK_ITEM_KIND);
      }
      const listed = (itemId: string, kind: string) => ({ itemId, kind, path: record.name });
      entries.push({
        id: item.itemId,
        kind: PROJECT_KIND,
        path: record.name,
        trashedAt,
        files: [],
        folders: [],
        items: [
          ...members.map((member) => listed(member.itemId, member.kind)),
          ...work.map((id) => listed(id, kinds.get(id) ?? WORK_ITEM_KIND)),
          listed(item.itemId, PROJECT_KIND),
        ],
        project: {
          kind: record.kind,
          key: record.key,
          workItems: work.filter((id) => kinds.get(id) === WORK_ITEM_KIND).length,
        },
      });
    }
    return entries.sort(
      (a, b) => b.trashedAt.getTime() - a.trashedAt.getTime() || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    );
  }

  /**
   * Restores the project `projectId` from the Trash (UC-51 for a project, FR-TR-03): it, its columns, views and counter,
   * and the work items deleted with it come out of the Trash, under a numbered name or key when another project took its
   * own since (FR-PJ-13), as a file restored where its name is taken. TrashEntryNotFoundError when it is not in the
   * Trash; AgentDeviceRefusedError on an agent device, which has no Trash (§7).
   */
  restoreFromTrash(projectId: string, { undoes }: ProjectUndoMark = {}): Promise<RestoredProject> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_TRASH);
      const group = this.inTrash(await this.groups(), projectId);
      const trashedAt = group.item.trashedAt ?? new Date(0);
      const at = trashedAt.getTime();
      const members = group.members.filter((member) => member.trashedAt?.getTime() === at).map((each) => each.itemId);
      const { project } = await this.restoreGroupNow(group, at, members);
      // Its coming out of the Trash is an entry of its history (UC-69), with a numbered name or key it took.
      const restored = await (await this.options.items()).get(projectId);
      await this.history.record({
        itemId: projectId,
        contentKeyId: group.item.contentKeyId,
        before: group.item.body,
        after: restored?.body ?? group.item.body,
        extra: { [TRASHED_AT_CHANGE]: { old: at, new: null } },
        ...(undoes === undefined ? {} : { undoes }),
      });
      return { project, from: { name: group.record.name, key: group.record.key }, trashedAt };
    });
  }

  /**
   * Deletes the project `projectId` in the Trash permanently (UC-52 step 2 for a project, FR-TR-04): every record and
   * work item of its entry leaves the Trash at once and waits to be deleted from the remote at the next sync, itself
   * first, the others once its deletion went through (SyncEngine). Its content key stays: a work item deleted on its own before may still be restored into another project
   * (UC-51 AF-05), which needs it to be read. TrashEntryNotFoundError when it is not in the Trash;
   * AgentDeviceRefusedError on an agent device.
   */
  deleteFromTrash(projectId: string): Promise<DeletedPermanently> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_TRASH);
      const entry = (await this.trashEntries()).find((each) => each.id === projectId);
      if (entry === undefined) {
        throw new TrashEntryNotFoundError(projectId);
      }
      // The project's record first: its columns, views and counter are deleted from the remote only once its deletion
      // went through, and kept when another device's restoring of it came first (UC-52 AF-04): never half of it.
      const records = [...entry.items].sort((a, b) => Number(b.itemId === projectId) - Number(a.itemId === projectId));
      let waiting = 0;
      for (const { itemId } of records) {
        const deleted = await this.options.sync.deletePermanently(itemId);
        waiting += deleted !== null && !deleted.removed ? 1 : 0;
      }
      return { entry, waiting };
    });
  }

  /** The project `projectId` in the Trash, the Inbox never; TrashEntryNotFoundError when there is none. */
  private inTrash(groups: ReadonlyMap<string, HeldGroup>, projectId: string): HeldGroup {
    const group = groups.get(projectId);
    if (group === undefined || group.item.trashedAt === null || group.record.inbox) {
      throw new TrashEntryNotFoundError(projectId);
    }
    return group;
  }

  /**
   * Takes the project of `group` out of the Trash, under its name and key, or the next numbered ones another project
   * does not have (FR-PJ-13), then its records `members` and the work items deleted with it at `at`. ItemChangedError
   * when its record changed since it was read.
   */
  private async restoreGroupNow(
    group: HeldGroup,
    at: number | null,
    members: readonly string[],
  ): Promise<{ project: Project; changed: number }> {
    const { item, record } = group;
    const projects = await this.list();
    const name = freeOf(
      record.name,
      (candidate) =>
        sameProjectName(candidate, INBOX_NAME) || projects.some((other) => sameProjectName(other.name, candidate)),
      (n) => numberedProjectName(record.name, n),
    );
    const key = freeOf(
      record.key,
      (candidate) => candidate === INBOX_KEY || projects.some((other) => other.key === candidate),
      (n) => numberedProjectKey(record.key, n),
    );
    const changes: Record<string, unknown> = {};
    if (name !== record.name) {
      changes.name = name;
    }
    if (key !== record.key) {
      changes.key = key;
    }
    await this.options.sync.save({
      itemId: item.itemId,
      kind: item.kind,
      name: item.name,
      contentKeyId: item.contentKeyId,
      body:
        Object.keys(changes).length === 0 ? item.body : changeRecord(item.body, changes, this.clock.now().getTime()),
      trashedAt: null,
      expectedBody: item.body,
    });
    for (const id of members) {
      await this.options.sync.setTrashed(id, null);
    }
    const work = at === null ? 0 : await this.restoreWorkItems(item.itemId, at, members);
    const project = (await this.get(item.itemId)) ?? {
      id: item.itemId,
      ...record,
      name,
      key,
      openWorkItems: 0,
    };
    return { project, changed: 1 + members.length + work };
  }

  /**
   * Takes the work items deleted with the project `projectId` at `at` out of the Trash, but those of `restored`, taken
   * out already: how many.
   */
  private async restoreWorkItems(projectId: string, at: number, restored: readonly string[]): Promise<number> {
    const ids = (await this.projectWorkItems.trashedWith(projectId, new Date(at))).filter(
      (id) => !restored.includes(id),
    );
    for (const id of ids) {
      await this.options.sync.setTrashed(id, null);
    }
    return ids.length;
  }

  /**
   * Adds a column named `name` to the board of the project with the key or identifier `keyOrId` (UC-30 step 1,
   * FR-PJ-05), before its last column, which keeps holding what is done: adding never changes which work items are
   * done or closed. Refused saying why: an empty name or one another column of the board has, ignoring case (AF-03),
   * and a board of 8 columns or more (AF-01).
   */
  addColumn(keyOrId: string, name: string): Promise<BoardColumn> {
    return this.changeBoard(keyOrId, async (board) => {
      const kept = checkColumnName(name);
      const { columns } = board.settled;
      if (columns.length >= MAX_BOARD_COLUMNS) {
        throw new ColumnLimitReachedError();
      }
      if (columns.some((column) => sameColumnName(column.name, kept))) {
        throw new ColumnNameTakenError();
      }
      const { position, others } = placeColumn(columns, Math.max(columns.length - 1, 0));
      const at = this.clock.now().getTime();
      await this.renumber(board, others, at);
      const item = await this.options.sync.save({
        kind: BOARD_COLUMN_KIND,
        name: BOARD_COLUMN_KIND,
        contentKeyId: board.project.contentKeyId,
        body: writeBoardColumnRecord({ project: board.project.id, name: kept, position }, at),
      });
      return { id: item.itemId, name: kept, position, workItems: 0 };
    });
  }

  /**
   * Renames the column `columnId` of the board of the project with the key or identifier `keyOrId` (UC-30 step 1,
   * FR-PJ-06): the name trimmed, required and unique in the board ignoring case, its own name free to it (AF-03).
   */
  renameColumn(keyOrId: string, columnId: string, name: string): Promise<BoardColumn> {
    return this.changeBoard(keyOrId, async (board) => {
      const column = this.columnOn(board, columnId);
      const kept = checkColumnName(name);
      if (board.settled.columns.some((other) => other.id !== columnId && sameColumnName(other.name, kept))) {
        throw new ColumnNameTakenError();
      }
      if (kept !== board.held.find((each) => each.id === columnId)?.name) {
        await this.saveColumn(board, columnId, { name: kept }, this.clock.now().getTime());
      }
      return { ...(await this.withCount(board, column)), name: kept };
    });
  }

  /**
   * Moves the column `columnId` of the board of the project with the key or identifier `keyOrId` to `index` among its
   * columns, 0 for the first (UC-30 step 1, FR-PJ-07): only its position changes, between its new neighbours'. A move that
   * changes which column is last tells the work items (AF-04).
   */
  moveColumn(keyOrId: string, columnId: string, index: number): Promise<BoardColumn> {
    return this.changeBoard(keyOrId, async (board) => {
      const column = this.columnOn(board, columnId);
      const { columns } = board.settled;
      if (!Number.isInteger(index) || index < 0 || index >= columns.length) {
        throw new ColumnPositionInvalidError(columns.length);
      }
      if (columns[index]?.id === columnId) {
        return this.withCount(board, column);
      }
      const others = columns.filter((each) => each.id !== columnId);
      const place = placeColumn(others, index);
      const at = this.clock.now().getTime();
      await this.renumber(board, place.others, at);
      await this.saveColumn(board, columnId, { position: place.position }, at);
      const moved = { ...column, position: place.position };
      const change = lastColumnChange(columns, [...others.slice(0, index), moved, ...others.slice(index)]);
      if (change !== null) {
        await this.workItems.lastColumnChanged(board.project.id, change);
      }
      return this.withCount(board, moved);
    });
  }

  /**
   * Removes the column `columnId` of the board of the project with the key or identifier `keyOrId` (UC-30 step 3,
   * FR-PJ-08): its work items move first to `moveTo`, by default the column to its left (or right, for the first), then
   * its record says it was removed into that column, so a work item another device moved into it offline goes there too.
   * Refused on a board of 2 columns (AF-02). Removing the last column tells the work items which column is last now
   * (AF-04).
   */
  removeColumn(keyOrId: string, columnId: string, { moveTo }: RemoveColumn = {}): Promise<RemovedColumn> {
    return this.changeBoard(keyOrId, async (board) => {
      const column = this.columnOn(board, columnId);
      const { columns } = board.settled;
      if (columns.length <= MIN_BOARD_COLUMNS) {
        throw new ColumnMinimumReachedError();
      }
      const target = moveTo ?? suggestedMoveTarget(columns, columnId);
      if (target === columnId) {
        throw new ColumnMoveToItselfError();
      }
      const into = columns.find((each) => each.id === target);
      if (into === undefined) {
        throw new ColumnNotFoundError();
      }
      const after = columns.filter((each) => each.id !== columnId);
      const last = after.at(-1)?.id ?? into.id;
      const workItems = await this.workItems.of(board.project.id);
      const counts = countsOf(board.settled, workItems);
      const moving = workItems.filter((item) => board.settled.columnOf(item.columnId) === columnId).map(({ id }) => id);
      if (moving.length > 0) {
        await this.workItems.move(board.project.id, moving, into.id, { lastColumnId: last });
      }
      await this.saveColumn(board, columnId, { removedInto: into.id }, this.clock.now().getTime());
      const change = lastColumnChange(columns, after);
      if (change !== null) {
        await this.workItems.lastColumnChanged(board.project.id, change);
      }
      return {
        column: { ...column, workItems: moving.length },
        movedTo: { ...into, workItems: (counts.get(into.id) ?? 0) + moving.length },
        workItems: moving.length,
      };
    });
  }

  /**
   * Runs `change` over the board of the project with the key or identifier `keyOrId` as it is now, one change of projects
   * at a time: AgentDeviceRefusedError on an agent device, which changes no board (§7, UC-30 has the User only),
   * ProjectNotFoundError without the project, and made again over the board when a sync changed it meanwhile.
   */
  private changeBoard<T>(keyOrId: string, change: (board: HeldBoard) => Promise<T>): Promise<T> {
    return this.oneAtATime(async () => {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_MANAGE_COLUMNS);
      for (let tries = 1; ; tries++) {
        const project = await this.get(keyOrId);
        if (project === null) {
          throw new ProjectNotFoundError();
        }
        try {
          return await change({ project, ...(await this.columnsOf(project.id)) });
        } catch (error) {
          // Changed by a sync since it was read: checked and made again over the board as it is now.
          if (error instanceof ItemChangedError && tries < RENAME_TRIES) {
            continue;
          }
          throw error;
        }
      }
    });
  }

  /** The column `columnId` on `board`; ColumnNotFoundError when it is not on it. */
  private columnOn(board: HeldBoard, columnId: string): SettledColumn {
    const column = board.settled.columns.find((each) => each.id === columnId);
    if (column === undefined) {
      throw new ColumnNotFoundError();
    }
    return column;
  }

  /** `column` with the work items it shows. */
  private async withCount(board: HeldBoard, column: SettledColumn): Promise<BoardColumn> {
    const counts = countsOf(board.settled, await this.workItems.of(board.project.id));
    return { ...column, workItems: counts.get(column.id) ?? 0 };
  }

  /** Saves `changes` to the column `columnId` of `board`, as it was read: ItemChangedError when a sync changed it since. */
  private async saveColumn(board: HeldBoard, columnId: string, changes: Record<string, unknown>, at: number) {
    const item = board.records.get(columnId);
    if (item === undefined) {
      throw new ColumnNotFoundError();
    }
    await this.options.sync.save({
      itemId: columnId,
      kind: BOARD_COLUMN_KIND,
      name: BOARD_COLUMN_KIND,
      contentKeyId: item.contentKeyId,
      body: changeRecord(item.body, changes, at),
      expectedBody: item.body,
    });
  }

  /** Saves the columns of `board` numbered again (placeColumn's `others`). */
  private async renumber(board: HeldBoard, positions: ReadonlyMap<string, number>, at: number): Promise<void> {
    for (const [id, position] of positions) {
      await this.saveColumn(board, id, { position }, at);
    }
  }
}
