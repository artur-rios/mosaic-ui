import {
  AGENT_CANNOT_DELETE_VIEWS,
  ColumnNotFoundError,
  GROUP_FIELDS,
  NO_MILESTONE,
  ProjectNotFoundError,
  sameColumnName,
  SORT_FIELDS,
  TABLE_FIELDS,
  type DateRange,
  type EditView,
  type GroupField,
  type Milestones,
  type Project,
  type ProjectView,
  type ProjectViews,
  type Projects,
  type SortField,
  type TableField,
  type Task,
  type ViewFilters,
  type ViewGrouping,
  type ViewSorting,
} from '@mosaic/core';

import { UsageError } from '../output';
import type { Services } from '../services';
import { uploaded } from './note';
import { pulled, settled, vaultProjectsOver } from './project';
import { openSync, type OpenedSync } from './sync';
import { dueOf, refuseAgent, requireKeys, stateOf, taskReportOf, titleOf, type TaskReport } from './task';

type Warn = (code: string, message: string) => void;

/** A view as `mosaic view … --json` gives it (UC-66, FR-VW-01, FR-VW-05): kept within a major version (NFR-24). */
export interface ViewReport {
  id: string;
  /** The project it shows. */
  project: { id: string; key: string; name: string };
  /** Unique in its project, ignoring case: numbered, `Due soon 2`, when two devices gave two views one name (FR-PJ-13). */
  name: string;
  type: 'List' | 'Table' | 'Board' | 'Roadmap';
  /** Its place among the project's views, 1 for the first. */
  position: number;
  /** Its filters as `--filter` takes them; "" for none. */
  filter: string;
  /**
   * Its filters as kept: `state` (`open` or `done`), `columns` and `milestones` by id (`none` for no milestone), `tags`,
   * `start` and `due` ranges `{from, to}`, either null, and `text`; only those set.
   */
  filters: ViewFilters;
  /** What it sorts by and which way; null for the board's order. */
  sorting: ViewSorting | null;
  /** What it groups by; null for none. */
  grouping: ViewGrouping | null;
  /** A table's fields, in order; null for the other types, and for a table with the default ones. */
  columns: TableField[] | null;
}

/** `mosaic view list --json`'s shape (UC-66 step 1). */
export interface ViewsReport {
  project: { id: string; key: string; name: string };
  /** First to last; the project opens on `opening` on this device. */
  views: ViewReport[];
  /** The id of the view the project opens on here: the one last shown here, or the first (FR-VW-08). */
  opening: string | null;
}

/** `mosaic view add`, `rename`, `type` and `edit --json`'s shape (UC-66 steps 2 to 4). */
export interface ViewChangedReport {
  view: ViewReport;
  action: 'added' | 'renamed' | 'retyped' | 'edited';
  /** Whether it changed; false when it was so already. */
  changed: boolean;
  /** Its name and type before the change. */
  previous: { name: string; type: ViewReport['type'] } | null;
  /** Whether it was uploaded; false when it waits on this device for the next sync. */
  synced: boolean;
}

/** `mosaic view delete --json`'s shape (UC-66 step 4). */
export interface ViewDeletedReport {
  /** The view as it was. */
  view: ViewReport;
  /** When it was deleted, ISO 8601. */
  deletedAt: string;
  synced: boolean;
}

/** A group of a view's work items in `mosaic view show --json`: a column of a board, a column, state or milestone. */
export interface ViewGroupReport {
  /** The column's name, `Open`, `Done` or `Closed`, or the milestone's title (`No milestone`); null when not grouped. */
  name: string | null;
  workItems: TaskReport[];
}

/** `mosaic view show --json`'s shape (UC-66 step 3, AF-05). */
export interface ViewShownReport {
  view: ViewReport;
  /**
   * The work items as the view shows them: a board's columns, those its filter names, each even when empty; a list's or a
   * table's groups, or one group named null when it is not grouped; a roadmap's dated work items, its grouping ignored.
   */
  groups: ViewGroupReport[];
  /** A roadmap's work items with no dates; null for the other types. */
  undated: TaskReport[] | null;
  /** A table's fields, in order; null for the other types. */
  fields: TableField[] | null;
  /** How many work items it shows. */
  count: number;
}

const projectOf = (project: Project) => ({ id: project.id, key: project.key, name: project.name });

/** A filter value as `--filter` writes it: quoted when it holds a space, a comma, a colon or a quote. */
function written(value: string): string {
  return /[\s,:"]/u.test(value) ? `"${value.replaceAll('"', '')}"` : value;
}

function rangeText({ from, to }: DateRange): string {
  return from !== null && from === to ? from : `${from ?? ''}..${to ?? ''}`;
}

/** `filters` as `--filter` takes them, columns and milestones by name: what the help and the README describe. */
export function filterText(
  filters: ViewFilters,
  columns: readonly { id: string; name: string }[],
  milestones: ReadonlyMap<string, string>,
): string {
  const terms: string[] = [];
  if (filters.state !== undefined) {
    terms.push(`state:${filters.state}`);
  }
  if (filters.columns !== undefined) {
    const names = filters.columns.map((id) => columns.find((column) => column.id === id)?.name ?? id);
    terms.push(`column:${names.map(written).join(',')}`);
  }
  if (filters.tags !== undefined) {
    terms.push(`tag:${filters.tags.map(written).join(',')}`);
  }
  if (filters.milestones !== undefined) {
    const titles = filters.milestones.map((id) => (id === NO_MILESTONE ? NO_MILESTONE : (milestones.get(id) ?? id)));
    terms.push(`milestone:${titles.map(written).join(',')}`);
  }
  if (filters.start !== undefined) {
    terms.push(`start:${rangeText(filters.start)}`);
  }
  if (filters.due !== undefined) {
    terms.push(`due:${rangeText(filters.due)}`);
  }
  if (filters.text !== undefined) {
    terms.push(`text:${written(filters.text)}`);
  }
  return terms.join(' ');
}

/** What a view report needs to name a filter's columns and milestones: the board's columns and the milestones' titles. */
interface Names {
  columns: readonly { id: string; name: string }[];
  milestones: ReadonlyMap<string, string>;
}

export function viewReport(view: ProjectView, project: Project, place: number, names: Names): ViewReport {
  return {
    id: view.id,
    project: projectOf(project),
    name: view.name,
    type: view.type,
    position: place,
    filter: filterText(view.filters, names.columns, names.milestones),
    filters: view.filters,
    sorting: view.sorting,
    grouping: view.grouping,
    columns: view.columns,
  };
}

/** The filter's terms (`key:value`, or words of text), split at the spaces outside quotes. */
function terms(expression: string): string[] {
  const found: string[] = [];
  let term = '';
  let quoted = false;
  for (const character of expression) {
    if (character === '"') {
      quoted = !quoted;
      term += character;
    } else if (/\s/u.test(character) && !quoted) {
      if (term !== '') {
        found.push(term);
      }
      term = '';
    } else {
      term += character;
    }
  }
  if (quoted) {
    throw new UsageError('A quote of --filter is not closed: close it with another ".');
  }
  if (term !== '') {
    found.push(term);
  }
  return found;
}

/** The values of a term, split at the commas outside quotes, their quotes taken off. */
function values(value: string): string[] {
  const found: string[] = [];
  let part = '';
  let quoted = false;
  for (const character of value) {
    if (character === '"') {
      quoted = !quoted;
    } else if (character === ',' && !quoted) {
      found.push(part);
      part = '';
    } else {
      part += character;
    }
  }
  found.push(part);
  return found.map((each) => each.trim()).filter((each) => each !== '');
}

/** The keys --filter takes. */
const FILTER_KEYS = ['state', 'column', 'tag', 'label', 'milestone', 'start', 'due', 'text'] as const;

type FilterKey = (typeof FILTER_KEYS)[number];

/** A date range as written: `FROM..TO`, either end left out, or one day. */
function rangeOf(key: string, value: string): DateRange {
  const day = (text: string) => (text.trim() === '' ? null : text.trim());
  if (!value.includes('..')) {
    const one = day(value);
    return { from: one, to: one };
  }
  const [from = '', to = '', ...rest] = value.split('..');
  if (rest.length > 0) {
    throw new UsageError(`${key}: takes one range, FROM..TO, each a day written YYYY-MM-DD.`);
  }
  return { from: day(from), to: day(to) };
}

/**
 * The filters `expression` gives (`mosaic view edit --filter`): terms separated by spaces, each `key:value`, values
 * separated by commas and quoted when they hold a space or a comma, and words without a key, which are text:
 *
 *   state:open|done (closed is done)   column:<name>,…   tag:<tag>,… (label:)   milestone:<title or id>,…|none
 *   start:FROM..TO   due:FROM..TO (either end left out, or one day)   text:<words>
 *
 * Within a key any value matches; every key given must. Columns are found on the project's board by name, ignoring
 * case, and milestones among an issue project's by title or id (`resolve`). A key given twice, or one there is not, is a
 * usage error naming the keys.
 */
export async function parseFilter(
  expression: string,
  resolve: { column(name: string): string; milestone(given: string): Promise<string> },
): Promise<ViewFilters> {
  const filters: ViewFilters = {};
  const text: string[] = [];
  const seen = new Set<string>();
  for (const term of terms(expression)) {
    const match = /^([a-z]+):(.*)$/su.exec(term);
    const key = match?.[1];
    if (match === null || key === undefined) {
      text.push(values(term).join(','));
      continue;
    }
    if (!(FILTER_KEYS as readonly string[]).includes(key)) {
      throw new UsageError(`--filter takes the keys ${FILTER_KEYS.join(', ')}; “${key}” is none of them.`);
    }
    const kind = (key === 'label' ? 'tag' : key) as Exclude<FilterKey, 'label'>;
    if (seen.has(kind)) {
      throw new UsageError(`--filter takes ${kind}: once; give its values separated by commas.`);
    }
    seen.add(kind);
    const given = values(match[2] ?? '');
    switch (kind) {
      case 'state': {
        const state = given.join('').toLowerCase();
        if (state !== 'open' && state !== 'done' && state !== 'closed') {
          throw new UsageError('state: is open, or done (closed for an issue).');
        }
        filters.state = state === 'open' ? 'open' : 'done';
        break;
      }
      case 'column':
        filters.columns = given.map((name) => resolve.column(name));
        break;
      case 'tag':
        filters.tags = given;
        break;
      case 'milestone': {
        const ids: string[] = [];
        for (const each of given) {
          ids.push(each.toLowerCase() === NO_MILESTONE ? NO_MILESTONE : await resolve.milestone(each));
        }
        filters.milestones = ids;
        break;
      }
      case 'start':
      case 'due':
        filters[kind] = rangeOf(kind, given.join(','));
        break;
      case 'text':
        text.push(given.join(','));
        break;
    }
  }
  if (text.length > 0) {
    filters.text = text.join(' ');
  }
  return filters;
}

/** A sorting as `--sort` gives it: `<field>[:asc|desc]`, or `none` for the board's order. */
export function parseSort(given: string): ViewSorting | null {
  const [field = '', direction = 'asc', ...rest] = given.trim().toLowerCase().split(':');
  if (field === 'none' && rest.length === 0) {
    return null;
  }
  if (
    !(SORT_FIELDS as readonly string[]).includes(field) ||
    (direction !== 'asc' && direction !== 'desc') ||
    rest.length > 0
  ) {
    throw new UsageError(`--sort takes ${SORT_FIELDS.join(', ')} or none, then :asc or :desc (due:desc).`);
  }
  return { field: field as SortField, direction };
}

/** A grouping as `--group` gives it: column, state, milestone, or none. */
export function parseGroup(given: string): ViewGrouping | null {
  const field = given.trim().toLowerCase();
  if (field === 'none') {
    return null;
  }
  if (!(GROUP_FIELDS as readonly string[]).includes(field)) {
    throw new UsageError(`--group takes ${GROUP_FIELDS.join(', ')} or none.`);
  }
  return { field: field as GroupField };
}

/** A table's fields as `--columns` gives them: separated by commas, in order; `default` for its kind's. */
export function parseColumns(given: string): TableField[] | null {
  const fields = given
    .split(',')
    .map((each) => each.trim().toLowerCase())
    .filter((each) => each !== '');
  if (fields.length === 1 && fields[0] === 'default') {
    return null;
  }
  const unknown = fields.find((field) => !(TABLE_FIELDS as readonly string[]).includes(field));
  if (unknown !== undefined || fields.length === 0) {
    throw new UsageError(`--columns takes fields separated by commas, of ${TABLE_FIELDS.join(', ')}, or default.`);
  }
  return fields as TableField[];
}

interface OverViews {
  opened: OpenedSync;
  projects: Projects;
  views: ProjectViews;
  milestones: Milestones;
  project: Project;
  /** What a report names a filter's columns and milestones by. */
  names: () => Promise<Names>;
  report: (view: ProjectView) => Promise<ViewReport>;
}

/**
 * Runs `work` over the project `key` and its views after one sync, so they are the ones every device left, settled on a
 * full device; unreachable, as this device last synced them, a warning saying so. An agent device holds its projects'.
 */
async function overViews<T>(
  services: Services,
  warn: Warn,
  key: string,
  work: (vault: OverViews) => Promise<T>,
  before?: (opened: OpenedSync) => Promise<void>,
): Promise<T> {
  const opened = await openSync(services, warn, 'sync views');
  try {
    await requireKeys(opened);
    await before?.(opened);
    await pulled(opened.engine, warn);
    const { projects, views, milestones, workItems } = vaultProjectsOver(opened);
    await settled(opened, projects);
    const project = await projects.get(key);
    if (project === null) {
      throw new ProjectNotFoundError();
    }
    const names = async (): Promise<Names> => {
      const board = await workItems.taskBoard(project.id);
      const titles =
        project.kind === 'Issue'
          ? new Map((await milestones.list(project.id)).map((each) => [each.id, each.title]))
          : new Map<string, string>();
      return { columns: board?.columns ?? [], milestones: titles };
    };
    const report = async (view: ProjectView) => {
      const all = await views.list(project.id);
      const place = all.findIndex((each) => each.id === view.id) + 1;
      return viewReport(view, project, place === 0 ? view.position + 1 : place, await names());
    };
    return await work({ opened, projects, views, milestones, project, names, report });
  } finally {
    opened.close();
  }
}

/**
 * `mosaic view list <project-key>` (UC-66 step 1): the project's views, first to last, after one sync, and the one it
 * opens on here: the one last shown here with `mosaic view show`, or the first (FR-VW-08).
 */
export function listViews(services: Services, warn: Warn, options: { project: string }): Promise<ViewsReport> {
  return overViews(services, warn, options.project, async ({ views, project, names }) => {
    const listed = await views.list(project.id);
    const known = await names();
    return {
      project: projectOf(project),
      views: listed.map((view, index) => viewReport(view, project, index + 1, known)),
      opening: (await views.opening(project.id))?.id ?? null,
    };
  });
}

/**
 * `mosaic view add <project-key> --name <name> --type <type>` (UC-66 step 2, FR-VW-03): a view after the others, with no
 * filter, sorting or grouping, then one sync to upload it. Refused, a usage error saying why: at 20 views (AF-01), and a
 * name empty, over 50 characters, or another view's of the project ignoring case (AF-03). An agent device adds views to
 * its projects (§7).
 */
export function addView(
  services: Services,
  warn: Warn,
  options: { project: string; name: string; type: string },
): Promise<ViewChangedReport> {
  return overViews(services, warn, options.project, async ({ opened, views, project, report }) => {
    const added = await views.add(project.id, { name: options.name, type: options.type });
    const synced = await uploaded(opened.engine, warn, 'added', 'view');
    return { view: await report(added), action: 'added', changed: true, previous: null, synced };
  });
}

/** Changes the view `options` names with `change`, after one sync, then one sync to upload it when it changed. */
function changing(
  services: Services,
  warn: Warn,
  options: { project: string; view: string },
  action: ViewChangedReport['action'],
  change: (vault: OverViews, id: string) => Promise<ProjectView>,
): Promise<ViewChangedReport> {
  return overViews(services, warn, options.project, async (vault) => {
    const { opened, views, project, report } = vault;
    const before = await views.find(project.id, options.view);
    const after = await change(vault, before.id);
    const changed = JSON.stringify({ ...before, position: 0 }) !== JSON.stringify({ ...after, position: 0 });
    const synced = changed ? await uploaded(opened.engine, warn, 'saved', 'view') : true;
    return {
      view: await report((await views.get(after.id)) ?? after),
      action,
      changed,
      previous: { name: before.name, type: before.type },
      synced,
    };
  });
}

/** `mosaic view rename <project-key> <view> <new-name>` (UC-66 step 4): the name checked as on adding (AF-03). */
export function renameView(
  services: Services,
  warn: Warn,
  options: { project: string; view: string; name: string },
): Promise<ViewChangedReport> {
  return changing(services, warn, options, 'renamed', ({ views }, id) => views.rename(id, options.name));
}

/**
 * `mosaic view type <project-key> <view> <type>` (UC-66 step 4, FR-VW-04): the view shown as a list, a table, a board or a
 * roadmap, keeping its filters, sorting and grouping.
 */
export function retypeView(
  services: Services,
  warn: Warn,
  options: { project: string; view: string; type: string },
): Promise<ViewChangedReport> {
  return changing(services, warn, options, 'retyped', ({ views }, id) => views.setType(id, options.type));
}

/** `mosaic view edit`'s options as given on the command line. */
export interface EditViewOptions {
  project: string;
  view: string;
  /** --filter <expression>, or false with --no-filter. */
  filter?: string | false;
  /** --sort <field>[:asc|desc] or none. */
  sort?: string;
  /** --group <field> or none. */
  group?: string;
  /** --columns <fields> or default. */
  columns?: string;
}

/**
 * `mosaic view edit <project-key> <view>` (UC-66 step 3, FR-VW-05): its filters (--filter, which replaces them, or
 * --no-filter), sorting (--sort), grouping (--group) and a table's fields (--columns), only those given, after one sync,
 * then one sync to upload it. A filter, a sorting or a grouping the CLI does not take is a usage error naming what it
 * takes; a column or a milestone the project has not, too.
 */
export async function editView(services: Services, warn: Warn, options: EditViewOptions): Promise<ViewChangedReport> {
  const sorting = options.sort === undefined ? undefined : parseSort(options.sort);
  const grouping = options.group === undefined ? undefined : parseGroup(options.group);
  const columns = options.columns === undefined ? undefined : parseColumns(options.columns);
  if (options.filter === undefined && sorting === undefined && grouping === undefined && columns === undefined) {
    throw new UsageError('Nothing to change: give --filter, --no-filter, --sort, --group or --columns.');
  }
  return changing(services, warn, options, 'edited', async (vault, id) => {
    const changes: EditView = {
      ...(sorting === undefined ? {} : { sorting }),
      ...(grouping === undefined ? {} : { grouping }),
      ...(columns === undefined ? {} : { columns }),
    };
    if (options.filter === false) {
      changes.filters = {};
    } else if (options.filter !== undefined) {
      changes.filters = await filtersFor(vault, options.filter);
    }
    return vault.views.edit(id, changes);
  });
}

/** The filters `expression` gives for the project: its columns and milestones found by name. */
async function filtersFor({ milestones, project, names }: OverViews, expression: string): Promise<ViewFilters> {
  const { columns } = await names();
  return parseFilter(expression, {
    column(name) {
      const found = columns.find((column) => sameColumnName(column.name, name));
      if (found === undefined) {
        throw new ColumnNotFoundError();
      }
      return found.id;
    },
    async milestone(given) {
      return (await milestones.find(project.id, given)).id;
    },
  });
}

/**
 * `mosaic view delete <project-key> <view>` (UC-66 step 4): the view deleted, after one sync, then one sync to upload it.
 * Refused, a usage error, when it is the project's only view (AF-02). An agent device is refused before anything is read,
 * naming the rule, exit 8 (AF-04).
 */
export function deleteView(
  services: Services,
  warn: Warn,
  options: { project: string; view: string },
): Promise<ViewDeletedReport> {
  return overViews(
    services,
    warn,
    options.project,
    async ({ opened, views, project, report }) => {
      const found = await views.find(project.id, options.view);
      const before = await report(found);
      const deleted = await views.delete(found.id);
      return {
        view: before,
        deletedAt: new Date(deleted.removedAt).toISOString(),
        synced: await uploaded(opened.engine, warn, 'deleted', 'view'),
      };
    },
    (opened) => refuseAgent(opened, AGENT_CANNOT_DELETE_VIEWS),
  );
}

/**
 * `mosaic view show <project-key> [<view>]` (UC-66 step 3, AF-05): the project's work items as the view shows them,
 * after one sync, as a list, or a table for a table view; without a view, the one the project opens on here. The view
 * named is the one the project opens on here next (FR-VW-08).
 */
export function showView(
  services: Services,
  warn: Warn,
  options: { project: string; view?: string },
): Promise<ViewShownReport> {
  return overViews(services, warn, options.project, async ({ views, project, report }) => {
    const shown = await views.show(project.id, options.view);
    await views.use(shown.view.id);
    const of = (tasks: readonly Task[]) => tasks.map((task) => taskReportOf(task, project, shown.board));
    const { arranged } = shown;
    return {
      view: await report(shown.view),
      groups: arranged.groups.map((group) => ({
        name: arranged.type === 'Board' || arranged.grouped ? group.name : null,
        workItems: of(group.tasks),
      })),
      undated: arranged.undated === null ? null : of(arranged.undated),
      fields: arranged.fields,
      count: arranged.count,
    };
  });
}

const TYPE_WORDS: Record<ViewReport['type'], string> = {
  List: 'list',
  Table: 'table',
  Board: 'board',
  Roadmap: 'roadmap',
};

/** How much of a view's id the list shows: what `<view>` takes besides its name. */
const SHORT_ID = 8;

/** The settings of `view` in words: its filter, sorting and grouping; empty for none. */
function settingsText(view: ViewReport): string {
  const parts = [
    view.filter === '' ? null : `filter ${view.filter}`,
    view.sorting === null ? null : `sorted by ${view.sorting.field} ${view.sorting.direction}`,
    view.grouping === null ? null : `grouped by ${view.grouping.field}`,
  ].filter((part) => part !== null);
  return parts.length === 0 ? '' : ` (${parts.join('; ')})`;
}

export function formatViews(report: ViewsReport): string {
  const { project } = report;
  const rows = report.views.map((view) => [view.id.slice(0, SHORT_ID), TYPE_WORDS[view.type]]);
  const widths = [0, 1].map((at) => Math.max(...rows.map((row) => (row[at] ?? '').length)));
  return [
    `Views of ${project.name} (key ${project.key}):`,
    ...report.views.map((view, index) => {
      const cells = (rows[index] ?? []).map((cell, at) => cell.padEnd(widths[at] ?? 0));
      const opening = view.id === report.opening ? '  (opens here)' : '';
      return `  ${cells.join('  ')}  ${view.name}${settingsText(view)}${opening}`;
    }),
  ].join('\n');
}

export function formatViewChanged(report: ViewChangedReport): string {
  const { view } = report;
  const upload = report.synced ? ', and uploaded it.' : '.';
  const where = `${view.project.name} (key ${view.project.key})`;
  switch (report.action) {
    case 'added':
      return `Added the ${TYPE_WORDS[view.type]} view ${view.name} to ${where}${upload}`;
    case 'renamed':
      return report.changed
        ? `Renamed the view ${report.previous?.name ?? ''} of ${where} to ${view.name}${upload}`
        : `The view ${view.name} has this name already.`;
    case 'retyped':
      return report.changed
        ? `The view ${view.name} of ${where} is a ${TYPE_WORDS[view.type]} now, its filters, sorting and grouping kept${upload}`
        : `The view ${view.name} is a ${TYPE_WORDS[view.type]} already.`;
    case 'edited':
      return report.changed
        ? `Changed the view ${view.name} of ${where}${settingsText(view)}${upload}`
        : `The view ${view.name} is so already.`;
  }
}

export function formatViewDeleted(report: ViewDeletedReport): string {
  const done = `Deleted the view ${report.view.name} of ${report.view.project.name} (key ${report.view.project.key})`;
  return report.synced ? `${done}, and uploaded it.` : `${done}.`;
}

/** The dates of a work item as a roadmap lists them: its start and due dates, either alone. */
function datesOf(task: TaskReport): string {
  const dates = [task.startDate, dueOf(task)].filter((date) => date !== null);
  return dates.length === 0 ? '-' : dates.join(' → ');
}

/**
 * A work item's line in a list: its short id, column and due date (on a roadmap, its dates), then its title and state.
 */
function itemLines(items: readonly TaskReport[], indent: string, roadmap = false): string[] {
  if (items.length === 0) {
    return [`${indent}No work items.`];
  }
  const rows = items.map((task) => [
    task.id.slice(0, SHORT_ID),
    task.column.name,
    roadmap ? datesOf(task) : (dueOf(task) ?? '-'),
  ]);
  const widths = [0, 1, 2].map((at) => Math.max(...rows.map((row) => (row[at] ?? '').length)));
  return items.map((task, index) => {
    const cells = (rows[index] ?? []).map((cell, at) => cell.padEnd(widths[at] ?? 0));
    return `${indent}${cells.join('  ')}  ${titleOf(task)}${stateOf(task)}`;
  });
}

const FIELD_HEADINGS: Record<TableField, string> = {
  title: 'Title',
  number: 'Number',
  state: 'State',
  column: 'Column',
  start: 'Start',
  due: 'Due',
  tags: 'Tags',
  milestone: 'Milestone',
  estimate: 'Estimate',
};

/** `task`'s cell for `field` in a table; `-` for none. */
function cellOf(task: TaskReport, field: TableField): string {
  switch (field) {
    case 'title':
      return task.title;
    case 'number':
      return task.reference ?? (task.kind === 'Issue' ? 'draft' : '-');
    case 'state':
      return task.done ? (task.kind === 'Issue' ? 'closed' : 'done') : 'open';
    case 'column':
      return task.column.name;
    case 'start':
      return task.startDate ?? '-';
    case 'due':
      return dueOf(task) ?? '-';
    case 'tags':
      return task.tags.length === 0 ? '-' : task.tags.join(', ');
    case 'milestone':
      return task.milestone?.title ?? '-';
    case 'estimate':
      return task.estimate === null ? '-' : String(task.estimate);
  }
}

/** A table of `groups`, its heading row first, each group's name on a line of its own before its rows. */
function tableLines(groups: readonly ViewGroupReport[], fields: readonly TableField[]): string[] {
  const rows = groups.flatMap((group) => group.workItems.map((task) => fields.map((field) => cellOf(task, field))));
  const headings = fields.map((field) => FIELD_HEADINGS[field]);
  const widths = fields.map((_, at) =>
    Math.max(headings[at]?.length ?? 0, ...rows.map((row) => (row[at] ?? '').length)),
  );
  const line = (cells: readonly string[]) =>
    `  ${cells.map((cell, at) => (at === cells.length - 1 ? cell : cell.padEnd(widths[at] ?? 0))).join('  ')}`.trimEnd();
  const lines = [line(headings)];
  for (const group of groups) {
    if (group.name !== null) {
      lines.push(`${group.name}:`);
    }
    lines.push(...group.workItems.map((task) => line(fields.map((field) => cellOf(task, field)))));
  }
  return lines;
}

/** What `mosaic view show` prints: the view's work items as a list, a board's columns, a table, or a roadmap's dates. */
export function formatViewShown(report: ViewShownReport): string {
  const { view } = report;
  const count = `${String(report.count)} work item${report.count === 1 ? '' : 's'}`;
  const heading = `${view.name}, a ${TYPE_WORDS[view.type]} of ${view.project.name} (key ${view.project.key}): ${count}${settingsText(view)}.`;
  if (report.fields !== null) {
    return report.count === 0 ? heading : [heading, ...tableLines(report.groups, report.fields)].join('\n');
  }
  const lines = [heading];
  if (view.type === 'Roadmap') {
    lines.push('The app draws this roadmap as a timeline: here, its work items are listed by their dates.');
  }
  const roadmap = view.type === 'Roadmap';
  for (const group of report.groups) {
    if (group.name === null) {
      lines.push(...itemLines(group.workItems, '  ', roadmap));
    } else {
      lines.push(`${group.name}:`, ...itemLines(group.workItems, '  ', roadmap));
    }
  }
  if (report.undated !== null) {
    const dated = report.groups.flatMap((group) => group.workItems).length;
    if (dated === 0) {
      lines.push('  No work items with dates.');
    }
    lines.push('No dates:', ...itemLines(report.undated, '  '));
  }
  return lines.join('\n');
}
