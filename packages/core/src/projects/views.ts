import { MosaicError } from '../errors';
import { AmbiguousIdError, type IdMatch } from '../id-prefix';
import { byPosition } from './board-columns';
import { numberedProjectName, sameProjectName } from './project-names';
import { VIEW_TYPES, type ProjectKind, type ViewType } from './project-records';
import { isCalendarDate } from './task-fields';

// A project's views (UC-66, FR-VW-01 to FR-VW-05, FR-VW-09, the System Requirements Document §4.10): between 1 and 20,
// each a record of the project (project-records.ts) with a name of 1 to 50 characters unique in the project ignoring
// case, a type (list, table, board or roadmap), its filters, sorting and grouping and, for a table, its fields in order.
// Every view shows the same work items, those of the project's board, under its own settings (FR-TK-09):
//
// - Filters, on every type: by state (open, or done: a done task or a closed issue), by the columns they show in, by tags
//   (an issue's labels), by milestone (or none), by a range of start or due dates, and by text in the title or the
//   description, ignoring case. Within one kind any value matches; every kind given must match.
// - Sorting, on a list, a table and a board (each column's cards): by title, start date, due date or creation, either
//   way, those without the field last; without one, the board's order. A roadmap goes by dates, as the app's timeline
//   draws them (UC-68) and the CLI lists them: by start date, or due date when it has none, then by due date.
// - Grouping, on a list and a table: by column, state or milestone. A board's columns are its grouping: it keeps them,
//   those its column filter names only. A roadmap keeps its grouping, for when it is given another type, but ignores it
//   (UC-68): the app's timeline groups an issue project's work items by milestone.
//
// Views merged from several devices settle as a board's columns do (UC-30), every device reaching the same answer from the
// same records: more than 20 are kept, adding waiting until some are deleted; a project left with none gets back the view
// deleted last; and the newer of two views with one name, ignoring case, takes the next numbered name the project has not.
// A deleted view's record stays, saying when it was deleted, as a removed column's does.

/** The most views a project has, before adding is offered no more (FR-VW-03, AF-01). */
export const MAX_VIEWS = 20;

/** The fewest views a project keeps, at which deleting is offered no more (FR-VW-03, AF-02). */
export const MIN_VIEWS = 1;

/** The longest a view's name is, in characters (FR-VW-03, AF-03). */
export const MAX_VIEW_NAME_LENGTH = 50;

/** What a refusal of a view's change is about. */
export type ViewField = 'name' | 'type' | 'filters' | 'sorting' | 'grouping' | 'columns';

/** A view's field was refused: `field` says which, so the app says it under that field. */
export class ViewFieldError extends MosaicError {
  constructor(
    code: string,
    message: string,
    readonly field: ViewField,
  ) {
    super(code, message);
  }
}

/** AF-03: the name is empty. */
export class ViewNameRequiredError extends ViewFieldError {
  constructor() {
    super('view-name-required', 'A view needs a name.', 'name');
  }
}

/** AF-03: the name is longer than 50 characters. */
export class ViewNameTooLongError extends ViewFieldError {
  constructor() {
    super('view-name-too-long', `A view's name has at most ${String(MAX_VIEW_NAME_LENGTH)} characters.`, 'name');
  }
}

/** AF-03: another view of the project has the name, ignoring case. */
export class ViewNameTakenError extends ViewFieldError {
  constructor() {
    super(
      'view-name-taken',
      'Another view of this project already has this name (names are compared ignoring case).',
      'name',
    );
  }
}

/** The type given is none of the four (FR-VW-01). */
export class ViewTypeInvalidError extends ViewFieldError {
  constructor() {
    super('view-type-invalid', 'A view is a list, a table, a board or a roadmap.', 'type');
  }
}

/** A filter, a sorting, a grouping or a table's fields given that a view does not take, saying why. */
export class ViewSettingInvalidError extends ViewFieldError {
  constructor(message: string, field: ViewField) {
    super('view-setting-invalid', message, field);
  }
}

/** AF-01: the project has 20 views, or more once merged. */
export class ViewLimitReachedError extends MosaicError {
  constructor() {
    super('view-limit-reached', `A project has at most ${String(MAX_VIEWS)} views: delete one before adding another.`);
  }
}

/** AF-02: the project has 1 view. */
export class ViewMinimumReachedError extends MosaicError {
  constructor() {
    super(
      'view-minimum-reached',
      `A project keeps at least ${String(MIN_VIEWS)} view: add another before deleting this one.`,
    );
  }
}

/** The project has no view with the name or identifier given. */
export class ViewNotFoundError extends MosaicError {
  constructor() {
    super('view-not-found', 'The project has no view with this name: it was deleted, or no view has that name or id.');
  }
}

/** The start of an id given is the start of more than one view's. */
export class ViewAmbiguousError extends AmbiguousIdError {
  constructor(given: string, matches: readonly IdMatch[]) {
    super(
      'view-ambiguous',
      `${String(matches.length)} views have an id starting with “${given}”: give more of it.`,
      matches,
    );
  }
}

/** The name a view is saved with: composed, trimmed, 1 to 50 characters (AF-03). */
export function checkViewName(name: string): string {
  const kept = name.normalize('NFC').trim();
  if (kept === '') {
    throw new ViewNameRequiredError();
  }
  if (Array.from(kept).length > MAX_VIEW_NAME_LENGTH) {
    throw new ViewNameTooLongError();
  }
  return kept;
}

/** Whether two view names are one name in a project: the same ignoring case and composition, as projects' names. */
export const sameViewName = sameProjectName;

/** `name` numbered `n` (`Board` → `Board 2`, FR-PJ-13's way), its end shortened so it stays within 50 characters. */
export function numberedViewName(name: string, n: number): string {
  const room = MAX_VIEW_NAME_LENGTH - String(n).length - 1;
  const characters = Array.from(name);
  return numberedProjectName(characters.length > room ? characters.slice(0, room).join('').trimEnd() : name, n);
}

/** The type `given` names, in any case (FR-VW-01); ViewTypeInvalidError for another. */
export function checkViewType(given: string): ViewType {
  const wanted = given.trim().toLowerCase();
  const type = VIEW_TYPES.find((each) => each.toLowerCase() === wanted);
  if (type === undefined) {
    throw new ViewTypeInvalidError();
  }
  return type;
}

/** A work item's state, as a view filters by it: open, or done (a done task or a closed issue). */
export type ViewState = 'open' | 'done';

export const VIEW_STATES: readonly ViewState[] = ['open', 'done'];

/** A range of days, YYYY-MM-DD, both ends included; null for an end left open. */
export interface DateRange {
  from: string | null;
  to: string | null;
}

/** The milestone filter's value for the work items without a milestone. */
export const NO_MILESTONE = 'none';

/**
 * A view's filters (FR-VW-05): only the kinds set filter. Columns and milestones are named by identifier, so they follow
 * renames; tags are compared ignoring case. Within one kind any value matches; every kind set must.
 */
export interface ViewFilters {
  state?: ViewState;
  /** The columns the work items show in. */
  columns?: string[];
  /** Tags, an issue's labels: a work item with any of them. */
  tags?: string[];
  /** Milestones by identifier, NO_MILESTONE for those without one. */
  milestones?: string[];
  /** The start dates within the range: a work item without one does not match. */
  start?: DateRange;
  /** The due dates within the range: a work item without one does not match. */
  due?: DateRange;
  /** Text in the title or the description, ignoring case. */
  text?: string;
}

/** What a view sorts by. */
export type SortField = 'title' | 'start' | 'due' | 'created';

export const SORT_FIELDS: readonly SortField[] = ['title', 'start', 'due', 'created'];

export type SortDirection = 'asc' | 'desc';

export const SORT_DIRECTIONS: readonly SortDirection[] = ['asc', 'desc'];

/** A view's sorting; none is the board's order. */
export interface ViewSorting {
  field: SortField;
  direction: SortDirection;
}

/** What a view groups by. */
export type GroupField = 'column' | 'state' | 'milestone';

export const GROUP_FIELDS: readonly GroupField[] = ['column', 'state', 'milestone'];

/** A view's grouping; none shows its work items as one. */
export interface ViewGrouping {
  field: GroupField;
}

/** A field a table shows as a column (FR-VW-05); editing them in cells is UC-67's. */
export type TableField = 'title' | 'number' | 'state' | 'column' | 'start' | 'due' | 'tags' | 'milestone' | 'estimate';

export const TABLE_FIELDS: readonly TableField[] = [
  'title',
  'number',
  'state',
  'column',
  'start',
  'due',
  'tags',
  'milestone',
  'estimate',
];

/** The fields a table shows until it is given its own: an issue project's with the number and milestone. */
export function defaultTableColumns(kind: ProjectKind): TableField[] {
  return kind === 'Issue'
    ? ['number', 'title', 'state', 'column', 'start', 'due', 'tags', 'milestone']
    : ['title', 'state', 'column', 'start', 'due', 'tags'];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The distinct texts of `values`, trimmed, the empty dropped, one per spelling when `ignoringCase`. */
function distinct(values: readonly unknown[], ignoringCase: boolean): string[] {
  const kept: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string') {
      continue;
    }
    const text = value.normalize('NFC').trim();
    const key = ignoringCase ? text.toLowerCase() : text;
    if (text !== '' && !seen.has(key)) {
      seen.add(key);
      kept.push(text);
    }
  }
  return kept;
}

/** `range` read: each end a day, or null; null when both are open, or `strict` and an end is no day. */
function rangeOf(range: unknown, strict: boolean): DateRange | null {
  if (!isRecord(range)) {
    return null;
  }
  const end = (value: unknown): string | null => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text === '' || value === null || value === undefined) {
      return null;
    }
    if (!isCalendarDate(text)) {
      if (strict) {
        throw new ViewSettingInvalidError('A date is a day of the calendar, written YYYY-MM-DD.', 'filters');
      }
      return null;
    }
    return text;
  };
  const from = end(range.from);
  const to = end(range.to);
  if (from !== null && to !== null && to < from && strict) {
    throw new ViewSettingInvalidError(
      'A date range ends before it starts: give its first day, then its last.',
      'filters',
    );
  }
  return from === null && to === null ? null : { from, to };
}

/** The filters `value` holds: strict, each refused saying why; or not, what this version does not know left out. */
function filtersOf(value: unknown, strict: boolean): ViewFilters {
  if (!isRecord(value)) {
    return {};
  }
  const filters: ViewFilters = {};
  if (value.state !== undefined && value.state !== null) {
    if (VIEW_STATES.includes(value.state as ViewState)) {
      filters.state = value.state as ViewState;
    } else if (strict) {
      throw new ViewSettingInvalidError('A state filter is open or done.', 'filters');
    }
  }
  const list = (name: 'columns' | 'tags' | 'milestones', ignoringCase: boolean) => {
    const given = value[name];
    const kept = Array.isArray(given) ? distinct(given, ignoringCase) : [];
    if (kept.length > 0) {
      filters[name] = kept;
    }
  };
  list('columns', false);
  list('tags', true);
  list('milestones', false);
  for (const name of ['start', 'due'] as const) {
    const range = rangeOf(value[name], strict);
    if (range !== null) {
      filters[name] = range;
    }
  }
  const text = typeof value.text === 'string' ? value.text.normalize('NFC').trim() : '';
  if (text !== '') {
    filters.text = text;
  }
  return filters;
}

/**
 * The filters given, as a view keeps them (step 3): trimmed, the empty dropped, tags one per spelling ignoring case.
 * ViewSettingInvalidError for a state there is not, a date that is no day, or a range ending before it starts.
 */
export function checkFilters(filters: ViewFilters): ViewFilters {
  return filtersOf(filters, true);
}

/** The filters a view's record holds; what this version does not know is left out. */
export function readFilters(value: unknown): ViewFilters {
  return filtersOf(value, false);
}

/** Whether `filters` filter anything. */
export function hasFilters(filters: ViewFilters): boolean {
  return Object.keys(filters).length > 0;
}

/** The sorting given; ViewSettingInvalidError for a field or a direction there is not. */
export function checkSorting(sorting: ViewSorting): ViewSorting {
  if (!SORT_FIELDS.includes(sorting.field)) {
    throw new ViewSettingInvalidError('A view sorts by title, start, due or created.', 'sorting');
  }
  if (!(SORT_DIRECTIONS as readonly string[]).includes(sorting.direction)) {
    throw new ViewSettingInvalidError('A view sorts ascending (asc) or descending (desc).', 'sorting');
  }
  return { field: sorting.field, direction: sorting.direction };
}

/** The sorting a view's record holds; null for none, or one this version does not know. */
export function readSorting(value: unknown): ViewSorting | null {
  if (!isRecord(value) || !SORT_FIELDS.includes(value.field as SortField)) {
    return null;
  }
  return { field: value.field as SortField, direction: value.direction === 'desc' ? 'desc' : 'asc' };
}

/** The grouping given; ViewSettingInvalidError for a field there is not. */
export function checkGrouping(grouping: ViewGrouping): ViewGrouping {
  if (!GROUP_FIELDS.includes(grouping.field)) {
    throw new ViewSettingInvalidError('A view groups by column, state or milestone.', 'grouping');
  }
  return { field: grouping.field };
}

/** The grouping a view's record holds; null for none, or one this version does not know. */
export function readGrouping(value: unknown): ViewGrouping | null {
  return isRecord(value) && GROUP_FIELDS.includes(value.field as GroupField)
    ? { field: value.field as GroupField }
    : null;
}

/** A table's fields given, in order, each once; ViewSettingInvalidError for none, or a field there is not. */
export function checkColumns(columns: readonly TableField[]): TableField[] {
  const unknown = columns.find((field) => !TABLE_FIELDS.includes(field));
  if (unknown !== undefined) {
    throw new ViewSettingInvalidError(`A table shows the fields ${TABLE_FIELDS.join(', ')}.`, 'columns');
  }
  const kept = [...new Set(columns)];
  if (kept.length === 0) {
    throw new ViewSettingInvalidError('A table shows at least one field.', 'columns');
  }
  return kept;
}

/** A table's fields a view's record holds; null for none, those this version does not know left out. */
export function readColumns(value: unknown): TableField[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const kept = [...new Set(value.filter((field): field is TableField => TABLE_FIELDS.includes(field as TableField)))];
  return kept.length === 0 ? null : kept;
}

/** What a view shows its work items by. */
export interface ViewSettings {
  type: ViewType;
  filters: ViewFilters;
  sorting: ViewSorting | null;
  grouping: ViewGrouping | null;
  /** A table's fields, in order; null for the default ones. */
  columns: TableField[] | null;
}

/** What a view needs of a work item: a task or an issue as the board shows it (WorkItems' Task). */
export interface ArrangeableItem {
  id: string;
  /** The column it shows in. */
  columnId: string;
  done: boolean;
  title: string;
  description: string | null;
  startDate: string | null;
  dueDate: string | null;
  tags: readonly string[];
  milestone: { id: string; title: string } | null;
  createdAt: number;
}

/** A project's board as a view needs it: its columns first to last, each with its work items in their places. */
export interface ArrangeableBoard<T extends ArrangeableItem> {
  columns: readonly { id: string; name: string; tasks: readonly T[] }[];
}

/** A group of a view's work items: a column, a state or a milestone; one with no key or name when not grouped. */
export interface ViewGroup<T> {
  key: string;
  name: string;
  tasks: T[];
}

/** A view's work items as it shows them (step 3). */
export interface ArrangedView<T> {
  type: ViewType;
  /**
   * A board's columns, those its filter names only, each even when empty; a list's and a table's groups, each with work
   * items, or one group of them all when it is not grouped; a roadmap's one group of its dated work items, none without.
   */
  groups: ViewGroup<T>[];
  /** Whether the groups are its grouping's: a list's or a table's grouped; never a roadmap's, which ignores it (UC-68). */
  grouped: boolean;
  /** Whether a sorting orders them, not the board's order (a board's cards, a list's, a table's; never a roadmap's). */
  sorted: boolean;
  /** A roadmap's work items with no dates, in the board's order; null for the other types. */
  undated: T[] | null;
  /** A table's fields, in order; null for the other types. */
  fields: TableField[] | null;
  /** How many work items it shows. */
  count: number;
}

const fold = (text: string) => text.normalize('NFC').toLowerCase();

const inRange = (date: string | null, range: DateRange) =>
  date !== null && (range.from === null || range.from <= date) && (range.to === null || date <= range.to);

/** Whether `item` matches every kind of `filters` (step 3). */
export function matchesFilters(item: ArrangeableItem, filters: ViewFilters): boolean {
  if (filters.state !== undefined && (filters.state === 'done') !== item.done) {
    return false;
  }
  if (filters.columns !== undefined && !filters.columns.includes(item.columnId)) {
    return false;
  }
  if (filters.tags !== undefined) {
    const wanted = new Set(filters.tags.map(fold));
    if (!item.tags.some((tag) => wanted.has(fold(tag)))) {
      return false;
    }
  }
  if (filters.milestones !== undefined && !filters.milestones.includes(item.milestone?.id ?? NO_MILESTONE)) {
    return false;
  }
  if (filters.start !== undefined && !inRange(item.startDate, filters.start)) {
    return false;
  }
  if (filters.due !== undefined && !inRange(item.dueDate, filters.due)) {
    return false;
  }
  if (filters.text !== undefined) {
    const text = fold(filters.text);
    if (!fold(item.title).includes(text) && !fold(item.description ?? '').includes(text)) {
      return false;
    }
  }
  return true;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The value `item` sorts by for `field`; null when it has none, which sorts last either way. */
function sortValue(item: ArrangeableItem, field: SortField): string | number | null {
  switch (field) {
    case 'title':
      return fold(item.title);
    case 'start':
      return item.startDate;
    case 'due':
      return item.dueDate;
    case 'created':
      return item.createdAt;
  }
}

/** `items` sorted by `sorting`, those without its field last, ties in `order`, the board's. */
function sorted<T extends ArrangeableItem>(
  items: readonly T[],
  sorting: ViewSorting,
  order: ReadonlyMap<string, number>,
): T[] {
  const sign = sorting.direction === 'desc' ? -1 : 1;
  return [...items].sort((a, b) => {
    const left = sortValue(a, sorting.field);
    const right = sortValue(b, sorting.field);
    if (left !== right) {
      if (left === null) {
        return 1;
      }
      if (right === null) {
        return -1;
      }
      return (
        sign *
        (typeof left === 'number' && typeof right === 'number' ? left - right : byText(String(left), String(right)))
      );
    }
    return (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
  });
}

/** A roadmap's order: by start date, or due date without one, then due date, then the board's. */
function byDates<T extends ArrangeableItem>(items: readonly T[], order: ReadonlyMap<string, number>): T[] {
  return [...items].sort((a, b) => {
    const first = byText(a.startDate ?? a.dueDate ?? '', b.startDate ?? b.dueDate ?? '');
    if (first !== 0) {
      return first;
    }
    if (a.dueDate !== b.dueDate) {
      return a.dueDate === null ? 1 : b.dueDate === null ? -1 : byText(a.dueDate, b.dueDate);
    }
    return (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
  });
}

/** `items` in groups by `field`, each with work items, in its order: the board's columns, open then done, milestones by title. */
function grouped<T extends ArrangeableItem>(
  items: readonly T[],
  field: GroupField,
  columns: readonly { id: string; name: string }[],
  kind: ProjectKind,
): ViewGroup<T>[] {
  const groups = new Map<string, ViewGroup<T>>();
  const add = (key: string, name: string, task: T) => {
    const group = groups.get(key) ?? { key, name, tasks: [] };
    group.tasks.push(task);
    groups.set(key, group);
  };
  for (const task of items) {
    if (field === 'column') {
      add(task.columnId, columns.find((column) => column.id === task.columnId)?.name ?? '', task);
    } else if (field === 'state') {
      add(task.done ? 'done' : 'open', task.done ? (kind === 'Issue' ? 'Closed' : 'Done') : 'Open', task);
    } else {
      add(task.milestone?.id ?? NO_MILESTONE, task.milestone?.title ?? 'No milestone', task);
    }
  }
  const all = [...groups.values()];
  if (field === 'column') {
    const at = new Map(columns.map((column, index) => [column.id, index]));
    return all.sort((a, b) => (at.get(a.key) ?? 0) - (at.get(b.key) ?? 0));
  }
  if (field === 'state') {
    return all.sort((a, b) => (a.key === 'open' ? -1 : b.key === 'open' ? 1 : 0));
  }
  return all.sort((a, b) => {
    if (a.key === NO_MILESTONE || b.key === NO_MILESTONE) {
      return a.key === NO_MILESTONE ? 1 : -1;
    }
    return byText(fold(a.name), fold(b.name)) || byText(a.name, b.name) || byText(a.key, b.key);
  });
}

/**
 * The work items of `board`, a project of `kind`, as the view of `settings` shows them (step 3, FR-TK-09): filtered,
 * sorted and grouped as its type takes them (see the top of this file).
 */
export function arrangeView<T extends ArrangeableItem>(
  settings: ViewSettings,
  board: ArrangeableBoard<T>,
  kind: ProjectKind,
): ArrangedView<T> {
  const all = board.columns.flatMap((column) => column.tasks);
  const order = new Map(all.map((task, index) => [task.id, index]));
  const shown = all.filter((task) => matchesFilters(task, settings.filters));
  const { sorting, grouping } = settings;
  if (settings.type === 'Board') {
    const named = settings.filters.columns ?? [];
    // A filter naming only columns gone from the board would leave it none: it shows them all.
    const columns = board.columns.filter((column) => named.includes(column.id));
    return {
      type: 'Board',
      groups: (columns.length === 0 ? board.columns : columns).map((column) => {
        const tasks = shown.filter((task) => task.columnId === column.id);
        return { key: column.id, name: column.name, tasks: sorting === null ? tasks : sorted(tasks, sorting, order) };
      }),
      grouped: false,
      sorted: sorting !== null,
      undated: null,
      fields: null,
      count: shown.length,
    };
  }
  const roadmap = settings.type === 'Roadmap';
  const dated = roadmap ? shown.filter((task) => task.startDate !== null || task.dueDate !== null) : shown;
  const ordered = roadmap ? byDates(dated, order) : sorting === null ? dated : sorted(dated, sorting, order);
  // A roadmap ignores the grouping it keeps, as it does the sorting (UC-68): its timeline groups an issue project's work
  // items by milestone, under their markers, and a normal project's not at all.
  const groupBy = roadmap ? null : grouping;
  return {
    type: settings.type,
    groups:
      groupBy === null
        ? roadmap && ordered.length === 0
          ? []
          : [{ key: '', name: '', tasks: ordered }]
        : grouped(ordered, groupBy.field, board.columns, kind),
    grouped: groupBy !== null,
    sorted: !roadmap && sorting !== null,
    undated: roadmap ? shown.filter((task) => task.startDate === null && task.dueDate === null) : null,
    fields: settings.type === 'Table' ? (settings.columns ?? defaultTableColumns(kind)) : null,
    count: shown.length,
  };
}

/** A view's record as a device holds it, with when it was made (project-records.ts). */
export interface HeldView {
  id: string;
  name: string;
  position: number;
  /** When it was deleted; null while it is a view of the project. */
  removedAt: number | null;
  madeAt: number;
}

/** What a project's views settle on (settleViews). */
export interface SettledViews {
  /** The project's views, first to last, under the names they settle on. */
  views: { id: string; name: string; position: number }[];
  /** The deleted views that come back, the project having been left with none: the latest deletion first. */
  restored: string[];
  /** The views numbered because an older one has their name: their new name, by id. */
  renamed: Map<string, string>;
}

const byId = (a: { id: string }, b: { id: string }) => byText(a.id, b.id);

/** What the views of `held`, the records of one project's views, settle on (see the top of this file). */
export function settleViews(held: readonly HeldView[]): SettledViews {
  const kept = held.filter((view) => view.removedAt === null);
  const restored: string[] = [];
  const removed = held
    .filter((view) => view.removedAt !== null)
    .sort((a, b) => (b.removedAt ?? 0) - (a.removedAt ?? 0) || byId(b, a));
  for (const view of removed) {
    if (kept.length >= MIN_VIEWS) {
      break;
    }
    kept.push(view);
    restored.push(view.id);
  }
  const used = new Set(kept.map((view) => fold(view.name)));
  const taken = new Set<string>();
  const renamed = new Map<string, string>();
  for (const view of [...kept].sort((a, b) => a.madeAt - b.madeAt || byId(a, b))) {
    let name = view.name;
    if (taken.has(fold(name))) {
      for (let n = 2; ; n++) {
        const candidate = numberedViewName(view.name, n);
        if (!used.has(fold(candidate)) && !taken.has(fold(candidate))) {
          name = candidate;
          break;
        }
      }
      renamed.set(view.id, name);
    }
    taken.add(fold(name));
  }
  return {
    views: kept.map(({ id, name, position }) => ({ id, name: renamed.get(id) ?? name, position })).sort(byPosition),
    restored,
    renamed,
  };
}
