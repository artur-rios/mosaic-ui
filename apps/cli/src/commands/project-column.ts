import {
  AgentKeyStore,
  ColumnNotFoundError,
  ProjectNotFoundError,
  sameColumnName,
  VaultKeyStore,
  VaultLockedError,
  type BoardColumn,
  type ProjectBoard,
  type Projects,
} from '@mosaic/core';

import type { Services } from '../services';
import { requireVault, uploaded } from './note';
import { projectsOver, pulled, settled } from './project';
import { openSync, type OpenedSync } from './sync';

type Warn = (code: string, message: string) => void;

/** A column in `mosaic project column … --json`: kept within a major version (NFR-24). */
export interface ColumnReport {
  id: string;
  name: string;
  /** Its place on the board, 1 for the first; the last holds what is done. */
  position: number;
  /** The work items it shows: none until work items exist (UC-32, UC-61). */
  workItems: number;
}

/** A project's board in `mosaic project column … --json`: kept within a major version (NFR-24). */
export interface BoardColumnsReport {
  project: { id: string; key: string; name: string };
  /** Its columns, first to last. */
  columns: ColumnReport[];
}

/** `mosaic project column add --json`'s shape. */
export interface ColumnAddedReport extends BoardColumnsReport {
  column: ColumnReport;
  /** Whether it was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

/** `mosaic project column rename --json`'s shape. */
export interface ColumnRenamedReport extends BoardColumnsReport {
  column: ColumnReport;
  previous: { name: string };
  synced: boolean;
}

/** `mosaic project column move --json`'s shape. */
export interface ColumnMovedReport extends BoardColumnsReport {
  column: ColumnReport;
  previous: { position: number };
  synced: boolean;
}

/** `mosaic project column remove --json`'s shape. */
export interface ColumnRemovedReport extends BoardColumnsReport {
  removed: { id: string; name: string };
  /** The column its work items went to. */
  movedTo: ColumnReport;
  movedWorkItems: number;
  synced: boolean;
}

export interface ColumnOptions {
  /** The project's key. */
  project: string;
}

export interface AddColumnOptions extends ColumnOptions {
  name: string;
}

export interface RenameColumnOptions extends ColumnOptions {
  /** The column's name now, compared ignoring case. */
  column: string;
  name: string;
}

export interface MoveColumnOptions extends ColumnOptions {
  column: string;
  /** Its new position as given with --to: 1 for the first. */
  to: string;
}

export interface RemoveColumnOptions extends ColumnOptions {
  column: string;
  /** The column its work items go to, given with --move-to; the one to its left (right for the first) when absent. */
  moveTo?: string;
}

function columnReport(column: BoardColumn, columns: readonly BoardColumn[]): ColumnReport {
  return {
    id: column.id,
    name: column.name,
    position: columns.findIndex((each) => each.id === column.id) + 1,
    workItems: column.workItems,
  };
}

function boardReport(board: ProjectBoard): BoardColumnsReport {
  const { id, key, name } = board.project;
  return { project: { id, key, name }, columns: board.columns.map((column) => columnReport(column, board.columns)) };
}

/** The board of the project with the key `key`, as it is now; ProjectNotFoundError without one. */
async function boardOf(projects: Projects, key: string): Promise<ProjectBoard> {
  const board = await projects.board(key);
  if (board === null) {
    throw new ProjectNotFoundError();
  }
  return board;
}

/** The column of `board` named `name`, ignoring case; ColumnNotFoundError without one. */
function columnNamed(board: ProjectBoard, name: string): BoardColumn {
  const column = board.columns.find((each) => sameColumnName(each.name, name.trim()));
  if (column === undefined) {
    throw new ColumnNotFoundError();
  }
  return column;
}

/**
 * Runs one change of a board's columns on a full device (UC-30): it syncs once first, so the board is the one every
 * device left, and settles what two devices changed offline; `change` then makes the change over the board as it is,
 * and `report` says what it did with the board after it. An agent device is refused: only a full device changes a
 * board (§7). The warnings never name a project or a column.
 */
async function changingColumns<T, R>(
  services: Services,
  warn: Warn,
  key: string,
  change: (projects: Projects, board: ProjectBoard) => Promise<T>,
  report: (done: T, before: ProjectBoard, after: ProjectBoard, opened: OpenedSync) => Promise<R>,
): Promise<R> {
  const opened = await openSync(services, warn, 'sync projects');
  try {
    await requireVault(opened.storage, "change a board's columns");
    await pulled(opened.engine, warn);
    const projects = projectsOver(opened);
    await projects.settle();
    const before = await boardOf(projects, key);
    const done = await change(projects, before);
    return await report(done, before, await boardOf(projects, before.project.id), opened);
  } finally {
    opened.close();
  }
}

/**
 * `mosaic project column add` (UC-30 step 1, FR-PJ-05): a column named `name` before the last column of the project's
 * board, which keeps what is done; refused at 8 columns (AF-01), or for a name empty or another column's, ignoring case
 * (AF-03), each a usage error saying why. Then one sync to upload it; unreachable, it waits here (NFR-14).
 */
export async function addColumn(services: Services, warn: Warn, options: AddColumnOptions): Promise<ColumnAddedReport> {
  return changingColumns(
    services,
    warn,
    options.project,
    (projects, board) => projects.addColumn(board.project.id, options.name),
    async (added, _before, after, opened) => ({
      ...boardReport(after),
      column: columnReport(added, after.columns),
      synced: await uploaded(opened.engine, warn, 'added', 'column'),
    }),
  );
}

/** `mosaic project column rename` (UC-30 step 1, FR-PJ-06): the column named `column` takes `name`, checked as on adding. */
export async function renameColumn(
  services: Services,
  warn: Warn,
  options: RenameColumnOptions,
): Promise<ColumnRenamedReport> {
  return changingColumns(
    services,
    warn,
    options.project,
    async (projects, board) => {
      const column = columnNamed(board, options.column);
      await projects.renameColumn(board.project.id, column.id, options.name);
      return column;
    },
    async (column, _before, after, opened) => ({
      ...boardReport(after),
      column: columnReport(columnNamed(after, options.name), after.columns),
      previous: { name: column.name },
      synced: await uploaded(opened.engine, warn, 'renamed', 'column'),
    }),
  );
}

/**
 * `mosaic project column move` (UC-30 step 1, FR-PJ-07): the column named `column` goes to the position given with --to,
 * 1 for the first; a position the board does not have is a usage error naming the range. A move that changes which
 * column is last completes and closes, or reopens, the work items there (AF-04).
 */
export async function moveColumn(
  services: Services,
  warn: Warn,
  options: MoveColumnOptions,
): Promise<ColumnMovedReport> {
  return changingColumns(
    services,
    warn,
    options.project,
    async (projects, board) => {
      const column = columnNamed(board, options.column);
      const to = /^\d+$/u.test(options.to.trim()) ? Number(options.to.trim()) : Number.NaN;
      return projects.moveColumn(board.project.id, column.id, to - 1);
    },
    async (moved, before, after, opened) => ({
      ...boardReport(after),
      column: columnReport(moved, after.columns),
      previous: { position: columnReport(moved, before.columns).position },
      synced: await uploaded(opened.engine, warn, 'moved', 'column'),
    }),
  );
}

/**
 * `mosaic project column remove` (UC-30 step 3, FR-PJ-08): the column named `column` leaves the board, its work items
 * moved first to the column named with --move-to, or to the one to its left (right for the first). Refused on a board of
 * 2 columns (AF-02), and for --move-to the column itself or one the board does not have.
 */
export async function removeColumn(
  services: Services,
  warn: Warn,
  options: RemoveColumnOptions,
): Promise<ColumnRemovedReport> {
  return changingColumns(
    services,
    warn,
    options.project,
    (projects, board) => {
      const column = columnNamed(board, options.column);
      const moveTo = options.moveTo === undefined ? undefined : columnNamed(board, options.moveTo).id;
      return projects.removeColumn(board.project.id, column.id, moveTo === undefined ? {} : { moveTo });
    },
    async (removed, _before, after, opened) => ({
      ...boardReport(after),
      removed: { id: removed.column.id, name: removed.column.name },
      movedTo: columnReport(
        after.columns.find((column) => column.id === removed.movedTo.id) ?? removed.movedTo,
        after.columns,
      ),
      movedWorkItems: removed.workItems,
      synced: await uploaded(opened.engine, warn, 'removed', 'column'),
    }),
  );
}

/**
 * `mosaic project column list` (UC-30): the project's board, first to last, with each column's work items, after one
 * sync; unreachable, as this device last synced it, a warning saying so. An agent device lists its projects' boards.
 */
export async function listColumns(services: Services, warn: Warn, options: ColumnOptions): Promise<BoardColumnsReport> {
  const opened = await openSync(services, warn, 'sync projects');
  try {
    const { storage } = opened;
    if ((await new VaultKeyStore(storage).load()) === null && (await new AgentKeyStore(storage).load()) === null) {
      throw new VaultLockedError();
    }
    await pulled(opened.engine, warn);
    const projects = projectsOver(opened);
    await settled(opened, projects);
    return boardReport(await boardOf(projects, options.project));
  } finally {
    opened.close();
  }
}

function inWords(names: readonly string[]): string {
  if (names.length <= 1) {
    return names.join('');
  }
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
}

function workItems(count: number): string {
  return `${String(count)} work item${count === 1 ? '' : 's'}`;
}

/** The project as a sentence names it, and its board after the change. */
function ofProject(report: BoardColumnsReport): string {
  return `the project ${report.project.name} (key ${report.project.key})`;
}

function board(report: BoardColumnsReport, synced: boolean): string {
  const columns = `: ${inWords(report.columns.map((column) => column.name))}`;
  return synced ? `${columns}, and uploaded it.` : `${columns}.`;
}

export function formatColumnAdded(report: ColumnAddedReport): string {
  return `Added the column ${report.column.name} to ${ofProject(report)}${board(report, report.synced)}`;
}

export function formatColumnRenamed(report: ColumnRenamedReport): string {
  const done = `Renamed the column ${report.previous.name} of ${ofProject(report)} to ${report.column.name}`;
  return report.synced ? `${done}, and uploaded it.` : `${done}.`;
}

export function formatColumnMoved(report: ColumnMovedReport): string {
  const { column, previous } = report;
  return `Moved the column ${column.name} of ${ofProject(report)} from position ${String(previous.position)} to ${String(column.position)}${board(report, report.synced)}`;
}

export function formatColumnRemoved(report: ColumnRemovedReport): string {
  const moved =
    report.movedWorkItems === 0 ? '' : `, its ${workItems(report.movedWorkItems)} moved to ${report.movedTo.name}`;
  return `Removed the column ${report.removed.name} of ${ofProject(report)}${moved}${board(report, report.synced)}`;
}

export function formatColumns(report: BoardColumnsReport): string {
  const rows = report.columns.map((column) => [String(column.position), workItems(column.workItems)]);
  const widths = [0, 1].map((at) => Math.max(...rows.map((row) => (row[at] ?? '').length)));
  return report.columns
    .map((column, index) => {
      const cells = (rows[index] ?? []).map((cell, at) => cell.padEnd(widths[at] ?? 0));
      return `${cells.join('  ')}  ${column.name}`;
    })
    .join('\n');
}
