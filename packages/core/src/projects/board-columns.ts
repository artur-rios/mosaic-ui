import { MosaicError } from '../errors';
import { numberedProjectName, sameProjectName } from './project-names';

// A board's columns (UC-30, FR-PJ-05 to FR-PJ-08, the System Requirements Document §4.10): between 2 and 8, each named
// uniquely in its board ignoring case, as projects' names are compared, first to last by position. The first receives
// new work items; the last holds the done tasks and the closed issues (FR-TK-11, FR-IS-04).
//
// Every device reaches the same board from the same records, so devices that changed one board offline agree once they
// sync without asking each other, as projects' names do (FR-PJ-13):
//
// - Positions are real numbers: a column moved between two others takes a position between theirs and changes nothing
//   else, so two devices that reorder offline keep each one's move, the later change to each column winning; equal
//   positions go by item id. When two neighbours leave no room between them, the board is numbered again.
// - A removed column stays as a record naming the column its work items went to. A work item that names it (moved there
//   offline by another device) shows in that column, or in the first column when that one is gone too: none is lost.
// - A board left with fewer than 2 columns by removals made offline gets back the column removed last (the latest
//   removal, ties by the higher id), empty, then the one before, until it has 2; what each removal moved stays where it
//   went.
// - A board with more than 8 columns once merged keeps them all; adding waits until it has fewer than 8.
// - Two columns of one board with one name, ignoring case, leave it to the column made first (ties by the lower id);
//   the newer takes the next numbered name no column of the board has ("Review 2").

/** The most columns a board has, before adding is offered no more (FR-PJ-05, AF-01). */
export const MAX_BOARD_COLUMNS = 8;

/** The fewest columns a board keeps, at which removing is offered no more (FR-PJ-08, AF-02). */
export const MIN_BOARD_COLUMNS = 2;

/** Below this gap between two neighbours' positions, the board is numbered again rather than split further. */
const SMALLEST_GAP = 1e-9;

/** AF-03: the name is empty. */
export class ColumnNameRequiredError extends MosaicError {
  constructor() {
    super('column-name-required', 'A column needs a name.');
  }
}

/** AF-03: another column of the board has the name, ignoring case. */
export class ColumnNameTakenError extends MosaicError {
  constructor() {
    super(
      'column-name-taken',
      'Another column of this board already has this name (names are compared ignoring case).',
    );
  }
}

/** AF-01: the board has 8 columns, or more once merged. */
export class ColumnLimitReachedError extends MosaicError {
  constructor() {
    super(
      'column-limit-reached',
      `A board has at most ${String(MAX_BOARD_COLUMNS)} columns: remove one before adding another.`,
    );
  }
}

/** AF-02: the board has 2 columns. */
export class ColumnMinimumReachedError extends MosaicError {
  constructor() {
    super(
      'column-minimum-reached',
      `A board keeps at least ${String(MIN_BOARD_COLUMNS)} columns: add one before removing another.`,
    );
  }
}

/** The board has no column with the name (or identifier) given. */
export class ColumnNotFoundError extends MosaicError {
  constructor() {
    super('column-not-found', 'The board has no column with this name.');
  }
}

/** A removed column's work items were sent to the column itself. */
export class ColumnMoveToItselfError extends MosaicError {
  constructor() {
    super('column-move-to-itself', "A column's work items move to another column of the board, not to itself.");
  }
}

/** A column was moved to a place the board does not have. */
export class ColumnPositionInvalidError extends MosaicError {
  constructor(count: number) {
    super('column-position-invalid', `A column's position on this board is from 1 to ${String(count)}.`);
  }
}

/** The name a column is saved with: composed, without the spaces around it. ColumnNameRequiredError when empty. */
export function checkColumnName(name: string): string {
  const kept = name.normalize('NFC').trim();
  if (kept === '') {
    throw new ColumnNameRequiredError();
  }
  return kept;
}

/** Whether two column names are one name in a board: the same ignoring case and composition, as projects' names. */
export const sameColumnName = sameProjectName;

/** A column's record as a device holds it, with the times of its fields (project-records.ts). */
export interface HeldColumn {
  id: string;
  name: string;
  position: number;
  /** The column its work items went to when it was removed; null while it is on the board. */
  removedInto: string | null;
  madeAt: number;
  removedAt: number | null;
}

/** A column on the board, under the name it settles on. */
export interface SettledColumn {
  id: string;
  name: string;
  position: number;
}

/** What a board's columns settle on (settleBoard). */
export interface SettledBoard {
  /** The columns on the board, first to last. */
  columns: SettledColumn[];
  /** The removed columns that come back, the board having been left with fewer than 2: the latest removal first. */
  restored: string[];
  /** The columns numbered because an older one has their name: their new name, by id. */
  renamed: Map<string, string>;
  /**
   * The column of the board a work item naming `columnId` shows in: that column while on the board; the column a
   * removed one's work items went to, while that one is on the board; else the first column. Null on a board with none.
   */
  columnOf(columnId: string): string | null;
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** First to last: by position, then by id. */
export function byPosition(a: { id: string; position: number }, b: { id: string; position: number }): number {
  return a.position - b.position || byId(a, b);
}

/** The removal made last first: by its time, latest first, then by the higher id. */
function byLatestRemoval(a: HeldColumn, b: HeldColumn): number {
  return (b.removedAt ?? 0) - (a.removedAt ?? 0) || byId(b, a);
}

/** The column made first first: by when it was made, then by the lower id. */
function bySeniority(a: HeldColumn, b: HeldColumn): number {
  return a.madeAt - b.madeAt || byId(a, b);
}

/** What the board of `held`, the records of one project's columns, settles on (see the top of this file). */
export function settleBoard(held: readonly HeldColumn[]): SettledBoard {
  const onBoard = held.filter((column) => column.removedInto === null);
  const restored: string[] = [];
  for (const column of held.filter((each) => each.removedInto !== null).sort(byLatestRemoval)) {
    if (onBoard.length >= MIN_BOARD_COLUMNS) {
      break;
    }
    onBoard.push(column);
    restored.push(column.id);
  }
  const comparable = (name: string) => name.normalize('NFC').toLowerCase();
  const used = new Set(onBoard.map((column) => comparable(column.name)));
  const kept = new Set<string>();
  const renamed = new Map<string, string>();
  for (const column of [...onBoard].sort(bySeniority)) {
    let name = column.name;
    if (kept.has(comparable(name))) {
      for (let n = 2; ; n++) {
        const candidate = numberedProjectName(column.name, n);
        if (!used.has(comparable(candidate)) && !kept.has(comparable(candidate))) {
          name = candidate;
          break;
        }
      }
      renamed.set(column.id, name);
    }
    kept.add(comparable(name));
  }
  const columns = onBoard
    .map(({ id, name, position }) => ({ id, name: renamed.get(id) ?? name, position }))
    .sort(byPosition);
  const live = new Set(columns.map((column) => column.id));
  const targets = new Map(held.map((column) => [column.id, column.removedInto]));
  return {
    columns,
    restored,
    renamed,
    columnOf(columnId) {
      if (live.has(columnId)) {
        return columnId;
      }
      const target = targets.get(columnId);
      if (target != null && live.has(target)) {
        return target;
      }
      return columns[0]?.id ?? null;
    },
  };
}

/**
 * Where a column goes among `columns` (first to last, without it), or a work item among its column's (UC-34), at
 * `index`; `others` holds any of them renumbered.
 */
export interface ColumnPlace {
  position: number;
  /** The new positions of the others, by id, when there was no room left: empty otherwise. */
  others: Map<string, number>;
}

/**
 * The position a column takes at `index` among `columns`, the board first to last without it (0 puts it first,
 * `columns.length` last): between its neighbours', one below the first or one above the last. When its neighbours leave
 * no room, the board is numbered again, 0 up, and `others` says which columns that moves. A work item takes its place
 * among its column's the same way (UC-34, FR-TK-10), so two devices moving two cards offline keep both moves.
 */
export function placeColumn(columns: readonly { id: string; position: number }[], index: number): ColumnPlace {
  const before = columns[index - 1];
  const after = columns[index];
  if (before === undefined) {
    return { position: after === undefined ? 0 : after.position - 1, others: new Map() };
  }
  if (after === undefined) {
    return { position: before.position + 1, others: new Map() };
  }
  const middle = (before.position + after.position) / 2;
  if (after.position - before.position > SMALLEST_GAP && before.position < middle && middle < after.position) {
    return { position: middle, others: new Map() };
  }
  const others = new Map<string, number>();
  columns.forEach((column, at) => {
    const position = at < index ? at : at + 1;
    if (column.position !== position) {
      others.set(column.id, position);
    }
  });
  return { position: index, others };
}

/**
 * The column suggested for a removed column's work items (step 3, FR-PJ-08): the one to its left, or the one to its
 * right for the first. Null when the board has no other column, or not this one.
 */
export function suggestedMoveTarget(columns: readonly { id: string }[], columnId: string): string | null {
  const at = columns.findIndex((column) => column.id === columnId);
  if (at === -1) {
    return null;
  }
  return (at === 0 ? columns[1] : columns[at - 1])?.id ?? null;
}

/** Which column was last before a change of the board and which is after (AF-04). */
export interface LastColumnChange {
  from: string;
  to: string;
}

/**
 * Whether a change of the board, from `before` to `after` (each first to last), changes which column is last: what makes
 * the tasks in the new last column done and its issues closed as completed, and reopens those of the old one (AF-04,
 * UC-34, UC-63). Null when the last column stays, or one side has none.
 */
export function lastColumnChange(
  before: readonly { id: string }[],
  after: readonly { id: string }[],
): LastColumnChange | null {
  const from = before.at(-1)?.id;
  const to = after.at(-1)?.id;
  return from === undefined || to === undefined || from === to ? null : { from, to };
}

/**
 * A work item as a board's columns see it: its identifier, the column its record names (§4.11 WorkItem.ColumnId), and
 * whether it is done or closed (CompletedAt set), which matches being in the last column once settled (UC-34).
 */
export interface ColumnWorkItem {
  id: string;
  /** The column it names: one of the board's, or one removed since, as when another device moved it there offline. */
  columnId: string;
  done: boolean;
  /**
   * Whether it is an issue whose close reason disagrees with its done state (UC-63, §4.11 CloseReason): closed without a
   * reason, or open with one, as two devices' changes can merge it; settling mends it, as it does a done state.
   */
  reasonApart?: boolean;
}

/**
 * The work items of a project's board, as the columns need them (UC-30): the seam tasks (UC-32) and issues (UC-61) plug
 * into, through ProjectsOptions.workItems. Until they exist, a board holds none (NO_WORK_ITEMS).
 */
export interface BoardWorkItems {
  /** The project's work items out of the Trash, each with the column its record names, whether or not it is on the board. */
  of(projectId: string): Promise<ColumnWorkItem[]>;
  /**
   * Moves the work items `ids` of the project into the column `columnId`, after the ones there, as UC-34 moves a card:
   * an item entering `lastColumnId`, the board's last column once the change is made, is done (a task) or closed as
   * completed (an issue); one leaving it reopens. Before a column is removed (step 3), and when settling one that names a
   * removed column.
   */
  move(projectId: string, ids: readonly string[], columnId: string, board: { lastColumnId: string }): Promise<void>;
  /**
   * A change of the board made here changed which column is last (AF-04): the tasks in `change.to` become done and its
   * issues close as completed; those in `change.from` reopen (UC-34, UC-63). Called after the change is saved.
   */
  lastColumnChanged(projectId: string, change: LastColumnChange): Promise<void>;
  /**
   * Settles the done state of the work items `ids` of the project back to their column (UC-34's postcondition), once two
   * devices' changes merged into a done item out of the last column `lastColumnId` or an open one in it: one in it is
   * done, from a time every device reaches from the same records (the later of its move into its column and
   * `orderedAt`, the board's latest reorder or removal); one out of it reopens. An issue's close reason follows (UC-63):
   * one in the last column without a reason is closed as *completed*, and one out of it loses its reason. Run by
   * Projects.settle, on a full device only, recording no history, as nobody made the change: how many it saved.
   */
  settleDone(
    projectId: string,
    ids: readonly string[],
    board: { lastColumnId: string; orderedAt: number },
  ): Promise<number>;
}

/** A board without work items: what Projects holds when none are plugged in (WorkItems plugs in tasks, UC-32). */
export const NO_WORK_ITEMS: BoardWorkItems = {
  of: () => Promise.resolve([]),
  move: () => Promise.resolve(),
  lastColumnChanged: () => Promise.resolve(),
  settleDone: () => Promise.resolve(0),
};
