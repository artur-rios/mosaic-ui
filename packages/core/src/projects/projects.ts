import { AgentDeviceRefusedError } from '../accounts/errors';
import { systemClock, type Clock } from '../platform/clock';
import { ItemChangedError, type ItemChangeInput } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import { randomUuid } from '../vault/content-keys';
import { AGENT_CANNOT_MANAGE_COLUMNS, AGENT_CANNOT_RENAME_PROJECTS } from '../vault/project-content-keys';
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
  ISSUE_COUNTER_KIND,
  PROJECT_KIND,
  readBoardColumnRecord,
  readBoardColumnTimes,
  readProjectRecord,
  readViewRecord,
  VIEW_KIND,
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
  /** Its work items not done: none until work items exist (UC-32). */
  openWorkItems: number;
}

/** A column of a project's board, first to last, under the name it settles on (UC-30). */
export interface BoardColumn {
  id: string;
  name: string;
  position: number;
  /** The work items it shows: those naming it, and those naming a column removed into it (none until UC-32, UC-61). */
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

/** The columns a new project starts with (FR-PJ-04): the last holds what is done. */
export const NEW_PROJECT_COLUMNS: Readonly<Record<ProjectKind, readonly string[]>> = {
  Normal: ['To do', 'Doing', 'Done'],
  Issue: ['To do', 'Doing', 'Closed'],
};

/** The view a new project starts with (FR-VW-02). */
export const NEW_PROJECT_VIEW = 'Board';

export interface ProjectsOptions {
  items: () => Promise<{ ofKind(kind: string): Promise<LocalItem[]> }>;
  sync: { save(change: ItemChangeInput): Promise<LocalItem> };
  /**
   * Makes a new project's content key (FR-VK-15), and refuses a device that may not change a project's record, an agent
   * device's included (§7): ProjectContentKeys.
   */
  keys: { create(projectId: string): Promise<string>; requireFullDevice(refusal: string): Promise<void> };
  clock?: Clock;
  newId?: () => string;
  /** The boards' work items (UC-32, UC-61): none until they exist. */
  workItems?: BoardWorkItems;
}

interface Held {
  item: LocalItem;
  record: ProjectRecord;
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

/** A board with something to settle: its project, and its work items naming a column not on it, by where they show. */
interface UnsettledBoard extends HeldColumns {
  projectId: string;
  strays: Map<string, string[]>;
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
 * board's columns (board-columns.ts). A project in the Trash is outside the vault: its name and key are free (UC-31
 * restores it under a numbered one when they are taken by then).
 */
export class Projects {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private readonly workItems: BoardWorkItems;
  private changing: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: ProjectsOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
    this.workItems = options.workItems ?? NO_WORK_ITEMS;
  }

  /** The project records out of the Trash this version reads. */
  private async held(): Promise<Held[]> {
    const items = await this.options.items();
    const held: Held[] = [];
    for (const item of await items.ofKind(PROJECT_KIND)) {
      const record = item.trashedAt === null ? readProjectRecord(item.body) : null;
      if (record !== null) {
        held.push({ item, record });
      }
    }
    return held;
  }

  /** The projects, each under the name and key it settles on: the Inbox first, then by name ignoring case. */
  async list(): Promise<Project[]> {
    const held = await this.held();
    const names = settled(held);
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
          openWorkItems: 0,
        };
      })
      .sort(byPlace);
  }

  /** The project with the key or identifier `keyOrId`; null when there is none out of the Trash. */
  async get(keyOrId: string): Promise<Project | null> {
    return (await this.list()).find((project) => project.key === keyOrId || project.id === keyOrId) ?? null;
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
      if (record?.project === project.id && record.type === 'Board' && record.position < viewPosition) {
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

  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.changing.then(work, work);
    this.changing = next.catch(() => undefined);
    return next;
  }

  private async renameNow(keyOrId: string, changes: RenameProject): Promise<Project> {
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
        await this.options.sync.save({
          itemId: held.item.itemId,
          kind: PROJECT_KIND,
          name: PROJECT_KIND,
          contentKeyId: held.item.contentKeyId,
          body: changeRecord(held.item.body, changed, this.clock.now().getTime()),
          expectedBody: held.item.body,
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
    await save(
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
    await save(PROJECT_KIND, writeProjectRecord(record, at), id);
    return { id, ...record, openWorkItems: 0 };
  }

  /**
   * Saves what the vault's projects and boards settle on, so every device and every command finds one project by each
   * key and one column by each name; answers how many records it changed and work items it moved. The projects' numbered
   * names and keys (see `settled`, FR-PJ-13); for each board (UC-30, board-columns.ts), the removed columns that come back
   * to keep 2, the numbered names of columns sharing one, and the work items that name a removed column, moved where
   * they show. A full device runs it after a sync brings other devices' changes; an agent device changes nothing of a
   * project or a board (§7), and shows them settled meanwhile.
   */
  async settle(): Promise<number> {
    const held = await this.held();
    const names = settled(held);
    const unsettled = held.filter(({ item, record }) => {
      const now = names.get(item.itemId);
      return now !== undefined && (now.name !== record.name || now.key !== record.key);
    });
    const boards = await this.unsettledBoards(held);
    if (unsettled.length === 0 && boards.length === 0) {
      return 0;
    }
    try {
      await this.options.keys.requireFullDevice(AGENT_CANNOT_RENAME_PROJECTS);
    } catch (error) {
      if (error instanceof AgentDeviceRefusedError) {
        return 0;
      }
      throw error;
    }
    let changed = 0;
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

  /** The boards of the projects `held` with a column to restore or number, or work items naming a removed column. */
  private async unsettledBoards(held: readonly Held[]): Promise<UnsettledBoard[]> {
    const byProject = await this.columnsByProject();
    const boards: UnsettledBoard[] = [];
    for (const { item } of held) {
      const columns = byProject.get(item.itemId);
      if (columns === undefined) {
        continue;
      }
      const settled = settleBoard(columns.held);
      // The work items naming a column that is not on the board, by the column they show in.
      const strays = new Map<string, string[]>();
      for (const workItem of await this.workItems.of(item.itemId)) {
        const shown = settled.columnOf(workItem.columnId);
        if (shown !== null && shown !== workItem.columnId) {
          strays.set(shown, [...(strays.get(shown) ?? []), workItem.id]);
        }
      }
      if (settled.restored.length > 0 || settled.renamed.size > 0 || strays.size > 0) {
        boards.push({ ...columns, settled, projectId: item.itemId, strays });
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
    for (const [columnId, ids] of board.strays) {
      if (last !== undefined) {
        await this.workItems.move(board.projectId, ids, columnId, { lastColumnId: last });
        changed += ids.length;
      }
    }
    return changed;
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
