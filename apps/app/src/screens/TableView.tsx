import {
  defaultTableColumns,
  NO_MILESTONE,
  TABLE_FIELDS,
  type ArrangedView,
  type BoardColumn,
  type CloseReason,
  type DateRange,
  type Project,
  type ProjectView,
  type SortField,
  type TableField,
  type Task,
  type ViewFilters,
  type ViewState,
} from '@mosaic/core';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { BoardState, CellChange, MilestoneOption } from '../stores/board-store';
import { changesOf, fieldsOf, type Fields } from './TaskDetail';
import { issueStateText } from './TaskForm';

// A table view at work (UC-67): its columns picked and ordered (step 1, FR-VW-05), and its work items' fields edited in
// their cells (steps 2 and 3, FR-VW-06), each edit the very one the work item's detail makes, or, its column, the very
// move the board makes. A grid as WAI-ARIA's grid practice has it (AF-03): the arrow keys move between the cells, Home and
// End along a row, Control with them to the first and last cell; Enter or F2 edits the cell focused, Enter or Tab saves,
// Escape gives the edit up; each column header and row header is the grid's own, so a screen reader names them. A
// header sorts or filters the view by its column (AF-02), the view keeping it. A value refused keeps the cell's old one
// and says why, linked to the cell (AF-01). While a cell is edited its rows stay as they were, so a sync arriving keeps
// what is typed, as the detail does; once saved, the row takes its place, the focus following it, or, when it left the
// view, going to the row that took its place.

/** A table's fields by the names its headers give them. */
export const FIELD_NAMES: Record<TableField, string> = {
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

/** The fields a table's header sorts by: those a view sorts by (UC-66). */
const SORT_BY: Partial<Record<TableField, SortField>> = { title: 'title', start: 'start', due: 'due' };

/** The filter of a view each field's header sets (UC-66 FR-VW-05): the title's is the text in the title or description. */
const FILTER_OF: Partial<Record<TableField, keyof ViewFilters>> = {
  title: 'text',
  state: 'state',
  column: 'columns',
  tags: 'tags',
  milestone: 'milestones',
  start: 'start',
  due: 'due',
};

/** What a field's header offers in a project of `kind`: sorting the view by it, filtering it by it. */
export function headerOffers(field: TableField, kind: Project['kind']): { sort: boolean; filter: boolean } {
  return {
    sort: SORT_BY[field] !== undefined,
    filter: FILTER_OF[field] !== undefined && (field !== 'milestone' || kind === 'Issue'),
  };
}

/**
 * Whether the cell of `task` for `field` is edited in place (step 2): its title, dates, column, tags (an issue's labels)
 * and estimate, and an issue's milestone and state (open, or closed and why: UC-63); a task's state is its Done box
 * instead (UC-34 AF-01, AF-02), and its number read only.
 */
export function isEditable(field: TableField, task: Task): boolean {
  switch (field) {
    case 'number':
      return false;
    case 'state':
    case 'milestone':
      return task.kind === 'Issue';
    default:
      return true;
  }
}

/** Whether the cell of `task` for `field` changes nothing: its number, and a task's milestone. */
export function isReadOnly(field: TableField, task: Task): boolean {
  return field === 'number' || (field === 'milestone' && task.kind !== 'Issue');
}

/** A table's cell of `task` for `field`: `-` for none; a due date with its time when it has one. */
export function cellText(task: Task, field: TableField, project: Project, columns: readonly BoardColumn[]): string {
  switch (field) {
    case 'title':
      return task.title;
    case 'number':
      return task.number === null ? (task.kind === 'Issue' ? 'Draft' : '-') : `${project.key}#${String(task.number)}`;
    case 'state':
      return task.kind === 'Issue' ? issueStateText(task) : task.done ? 'Done' : 'Open';
    case 'column':
      return columns.find((column) => column.id === task.columnId)?.name ?? '-';
    case 'start':
      return task.startDate ?? '-';
    case 'due':
      return task.dueDate === null ? '-' : task.dueTime === null ? task.dueDate : `${task.dueDate} ${task.dueTime}`;
    case 'tags':
      return task.tags.length === 0 ? '-' : task.tags.join(', ');
    case 'milestone':
      return task.milestone?.title ?? '-';
    case 'estimate':
      return task.estimate === null ? '-' : String(task.estimate);
  }
}

/** `fields` with `field` moved one place left (-1) or right (1); as they are at an edge. */
export function moveField(fields: readonly TableField[], field: TableField, by: -1 | 1): TableField[] {
  const at = fields.indexOf(field);
  const to = at + by;
  if (at === -1 || to < 0 || to >= fields.length) {
    return [...fields];
  }
  const moved = [...fields];
  moved.splice(at, 1);
  moved.splice(to, 0, field);
  return moved;
}

/** A cell of the grid: its row, 0 for the header's, then the work items' from 1, and its column, from 0. */
export interface GridCell {
  row: number;
  column: number;
}

/**
 * Where the key `key` takes the focus from the cell `at` of a grid of `rows` work items' rows under its header and
 * `columns` columns (AF-03, WAI-ARIA's grid practice): the arrow keys to the cell beside, Home and End to the row's first
 * and last cell, and with Control to the grid's first and last; null for another key, or at the grid's edge.
 */
export function gridMove(at: GridCell, key: string, control: boolean, rows: number, columns: number): GridCell | null {
  const to = (row: number, column: number) =>
    row < 0 || row > rows || column < 0 || column >= columns || (row === at.row && column === at.column)
      ? null
      : { row, column };
  switch (key) {
    case 'ArrowUp':
      return to(at.row - 1, at.column);
    case 'ArrowDown':
      return to(at.row + 1, at.column);
    case 'ArrowLeft':
      return to(at.row, at.column - 1);
    case 'ArrowRight':
      return to(at.row, at.column + 1);
    case 'Home':
      return control ? to(0, 0) : to(at.row, 0);
    case 'End':
      return control ? to(rows, columns - 1) : to(at.row, columns - 1);
    default:
      return null;
  }
}

/** An issue's state as its cell's editor holds it: open, or closed and why. */
export type IssueState = 'open' | CloseReason;

/** A cell's values as its editor holds them: the detail's fields, as typed, the column, and an issue's state. */
export type CellFields = Fields & { column: string; state: IssueState };

export function cellFieldsOf(task: Task): CellFields {
  return { ...fieldsOf(task), column: task.columnId, state: task.done ? (task.closeReason ?? 'Completed') : 'open' };
}

/** The values of the detail's fields a cell of `field` edits. */
const EDITED: Record<TableField, readonly (keyof CellFields)[]> = {
  title: ['title'],
  number: [],
  state: ['state'],
  column: ['column'],
  start: ['startDate'],
  due: ['dueDate', 'dueTime'],
  tags: ['tags'],
  milestone: ['milestone'],
  estimate: ['estimate'],
};

/**
 * What saving the cell of `field` changes, from the values it was edited from (`base`) to those typed (`now`): the
 * column moved to, or the detail's edit of its fields alone (changesOf), so another field another device changed
 * meanwhile is not written back; null when nothing changed.
 */
export function cellChange(field: TableField, base: CellFields, now: CellFields): CellChange | null {
  if (field === 'column') {
    return now.column === base.column ? null : { column: now.column };
  }
  if (field === 'state') {
    return now.state === base.state ? null : { close: now.state === 'open' ? null : now.state };
  }
  const typed: CellFields = { ...base, ...Object.fromEntries(EDITED[field].map((key) => [key, now[key]])) };
  const changes = changesOf(base, typed);
  return Object.keys(changes).length === 0 ? null : { changes };
}

/** Where the focus goes once a cell's edit ends: the cell itself, the one after or before it, or nowhere (it left). */
type After = 'stay' | 'next' | 'previous' | 'none';

/** The label of a cell's editor's control: the field, and the work item's title, so the row is heard too. */
function editorLabel(field: TableField | 'dueTime', task: Task): string {
  const names: Record<TableField | 'dueTime', string> = {
    title: 'Title',
    number: 'Number',
    state: 'State',
    column: 'Column',
    start: 'Start date',
    due: 'Due date',
    dueTime: 'Due time',
    tags: task.kind === 'Issue' ? 'Labels' : 'Tags',
    milestone: 'Milestone',
    estimate: 'Estimate',
  };
  return `${names[field]} of “${task.title}”`;
}

/**
 * A cell being edited (step 2): its value in a control focused at once, saved by Enter, or Tab from its last control
 * (Shift+Tab from its first), given up by Escape, and saved when the focus leaves it otherwise. Read again while
 * untouched, as the detail is, so another device's change shows; once typed in, what is typed stays.
 */
function CellEditor({
  task,
  field,
  columns,
  milestones,
  onSave,
  onCancel,
}: {
  task: Task;
  field: TableField;
  columns: readonly BoardColumn[];
  milestones: readonly MilestoneOption[];
  onSave: (change: CellChange | null, after: After) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(() => ({ base: cellFieldsOf(task), now: cellFieldsOf(task) }));
  const [seen, setSeen] = useState(task);
  const first = useRef<HTMLInputElement & HTMLSelectElement>(null);
  const ended = useRef(false);
  const untouched = EDITED[field].every((key) => form.base[key] === form.now[key]);
  if (seen !== task) {
    setSeen(task);
    if (untouched) {
      setForm({ base: cellFieldsOf(task), now: cellFieldsOf(task) });
    }
  }

  useEffect(() => {
    const control: HTMLElement | null = first.current;
    control?.focus();
    if (control instanceof HTMLInputElement && control.type === 'text') {
      control.select();
    }
  }, []);

  const end = (after: After) => {
    if (!ended.current) {
      ended.current = true;
      onSave(cellChange(field, form.base, form.now), after);
    }
  };
  const change = (key: keyof CellFields) => (value: string) => {
    setForm((current) => ({ ...current, now: { ...current.now, [key]: value } }));
  };

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!ended.current) {
        ended.current = true;
        onCancel();
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      end('stay');
    } else if (event.key === 'Tab') {
      const controls = [...event.currentTarget.querySelectorAll('input, select')];
      const edge = event.shiftKey ? controls[0] : controls.at(-1);
      if (event.target === edge) {
        event.preventDefault();
        end(event.shiftKey ? 'previous' : 'next');
      }
    }
  }

  function onBlur(event: FocusEvent<HTMLDivElement>) {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
      end('none');
    }
  }

  const text = (key: keyof CellFields, label: string, type = 'text', ref = true) => (
    <input
      ref={ref ? first : undefined}
      aria-label={label}
      type={type}
      autoComplete="off"
      inputMode={key === 'estimate' ? 'numeric' : undefined}
      value={form.now[key]}
      onChange={(event) => {
        change(key)(event.target.value);
      }}
    />
  );

  let control: ReactNode;
  switch (field) {
    case 'state':
      control = (
        <select
          ref={first}
          aria-label={editorLabel('state', task)}
          value={form.now.state}
          onChange={(event) => {
            change('state')(event.target.value);
          }}
        >
          <option value="open">Open</option>
          <option value="Completed">Closed — completed</option>
          <option value="NotPlanned">Closed — not planned</option>
        </select>
      );
      break;
    case 'column':
      control = (
        <select
          ref={first}
          aria-label={editorLabel('column', task)}
          value={form.now.column}
          onChange={(event) => {
            change('column')(event.target.value);
          }}
        >
          {columns.map((column) => (
            <option key={column.id} value={column.id}>
              {column.name}
            </option>
          ))}
        </select>
      );
      break;
    case 'milestone':
      control = (
        <select
          ref={first}
          aria-label={editorLabel('milestone', task)}
          value={form.now.milestone}
          onChange={(event) => {
            change('milestone')(event.target.value);
          }}
        >
          <option value="">No milestone</option>
          {milestones
            .filter((milestone) => !milestone.closed || milestone.id === task.milestone?.id)
            .map((milestone) => (
              <option key={milestone.id} value={milestone.id}>
                {milestone.closed ? `${milestone.title} (closed)` : milestone.title}
              </option>
            ))}
        </select>
      );
      break;
    case 'start':
      control = text('startDate', editorLabel('start', task), 'date');
      break;
    case 'due':
      control = (
        <>
          {text('dueDate', editorLabel('due', task), 'date')}
          {text('dueTime', editorLabel('dueTime', task), 'time', false)}
        </>
      );
      break;
    case 'tags':
      control = text('tags', editorLabel('tags', task));
      break;
    case 'estimate':
      control = text('estimate', editorLabel('estimate', task));
      break;
    default:
      control = text('title', editorLabel('title', task));
  }
  return (
    <div className="view-table-editor" onKeyDown={onKeyDown} onBlur={onBlur}>
      {control}
    </div>
  );
}

const rangeText = (range: DateRange | undefined, end: 'from' | 'to') => range?.[end] ?? '';

/** `filters` with the filter `key` set to `value`, or left out when undefined. */
function withFilter(
  filters: ViewFilters,
  key: keyof ViewFilters,
  value: ViewFilters[keyof ViewFilters] | undefined,
): ViewFilters {
  const others = Object.fromEntries(Object.entries(filters).filter(([each]) => each !== key)) as ViewFilters;
  return value === undefined ? others : { ...others, [key]: value };
}

/** A set of checkboxes, by `options`' ids, those in `chosen` ticked. */
function Choices({
  legend,
  options,
  chosen,
  onChange,
}: {
  legend: string;
  options: readonly { id: string; name: string }[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
}) {
  return (
    <fieldset aria-label={legend}>
      <legend>{legend}</legend>
      {options.map((option) => (
        <label key={option.id}>
          <input
            type="checkbox"
            checked={chosen.includes(option.id)}
            onChange={(event) => {
              onChange(event.target.checked ? [...chosen, option.id] : chosen.filter((each) => each !== option.id));
            }}
          />
          {option.name}
        </label>
      ))}
    </fieldset>
  );
}

/**
 * What a column's header opens (AF-02): sorting the view by the column, either way or not at all, and its filter by the
 * column, set or cleared; each the view's own sorting and filter (UC-66), kept on it and synced. Escape closes it, the
 * focus back on the header.
 */
function HeaderMenu({
  store,
  field,
  view,
  project,
  columns,
  onClose,
}: {
  store: StoreApi<BoardState>;
  field: TableField;
  view: ProjectView;
  project: Project;
  columns: readonly BoardColumn[];
  onClose: () => void;
}) {
  const editView = useStore(store, (state) => state.editView);
  const changing = useStore(store, (state) => state.changingView);
  const milestoneOptions = useStore(store, (state) => state.milestoneOptions);
  const viewProblem = useStore(store, (state) => state.viewProblem);
  const problem = viewProblem?.action === 'edit' && viewProblem.viewId === view.id ? viewProblem : null;
  const offers = headerOffers(field, project.kind);
  const sortField = SORT_BY[field];
  const filterKey = FILTER_OF[field];
  const issues = project.kind === 'Issue';
  const { filters } = view;
  const [text, setText] = useState(filters.text ?? '');
  const [state, setState] = useState<ViewState | ''>(filters.state ?? '');
  const [chosenColumns, setChosenColumns] = useState<string[]>([...(filters.columns ?? [])]);
  const [tags, setTags] = useState((filters.tags ?? []).join(', '));
  const [chosenMilestones, setChosenMilestones] = useState<string[]>([...(filters.milestones ?? [])]);
  const range = field === 'start' ? filters.start : filters.due;
  const [from, setFrom] = useState(rangeText(range, 'from'));
  const [until, setUntil] = useState(rangeText(range, 'to'));
  const panel = useRef<HTMLDivElement>(null);
  const name = FIELD_NAMES[field];

  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('button, input, select')?.focus();
  }, []);

  /** This column's filter as set in the menu; undefined for none. */
  function chosenFilter(): ViewFilters[keyof ViewFilters] | undefined {
    switch (field) {
      case 'title':
        return text.trim() === '' ? undefined : text.trim();
      case 'state':
        return state === '' ? undefined : state;
      case 'column':
        return chosenColumns.length === 0 ? undefined : chosenColumns;
      case 'tags': {
        const list = tags
          .split(',')
          .map((tag) => tag.trim())
          .filter((tag) => tag !== '');
        return list.length === 0 ? undefined : list;
      }
      case 'milestone':
        return chosenMilestones.length === 0 ? undefined : chosenMilestones;
      default:
        return from === '' && until === ''
          ? undefined
          : { from: from === '' ? null : from, to: until === '' ? null : until };
    }
  }

  async function filterBy(value: ViewFilters[keyof ViewFilters] | undefined) {
    if (filterKey !== undefined && (await editView(view.id, { filters: withFilter(filters, filterKey, value) }))) {
      onClose();
    }
  }

  async function sortBy(direction: 'asc' | 'desc' | null) {
    if (
      sortField !== undefined &&
      (await editView(view.id, { sorting: direction === null ? null : { field: sortField, direction } }))
    ) {
      onClose();
    }
  }

  const sorted = sortField !== undefined && view.sorting?.field === sortField ? view.sorting.direction : null;
  const filtered = filterKey !== undefined && filters[filterKey] !== undefined;
  let filterControl: ReactNode = null;
  switch (field) {
    case 'title':
      filterControl = (
        <MenuField label="Text in the title or description">
          {(id) => (
            <input
              id={id}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          )}
        </MenuField>
      );
      break;
    case 'state':
      filterControl = (
        <MenuField label="State">
          {(id) => (
            <select
              id={id}
              value={state}
              onChange={(event) => {
                setState(event.target.value as typeof state);
              }}
            >
              <option value="">Any</option>
              <option value="open">Open</option>
              <option value="done">{issues ? 'Closed' : 'Done'}</option>
            </select>
          )}
        </MenuField>
      );
      break;
    case 'column':
      filterControl = (
        <Choices
          legend="Columns"
          options={columns.map(({ id, name: columnName }) => ({ id, name: columnName }))}
          chosen={chosenColumns}
          onChange={setChosenColumns}
        />
      );
      break;
    case 'tags':
      filterControl = (
        <MenuField label={issues ? 'Labels' : 'Tags'}>
          {(id) => (
            <input
              id={id}
              value={tags}
              placeholder="Separated by commas"
              onChange={(event) => {
                setTags(event.target.value);
              }}
            />
          )}
        </MenuField>
      );
      break;
    case 'milestone':
      filterControl = (
        <Choices
          legend="Milestones"
          options={[
            ...milestoneOptions.map(({ id, title }) => ({ id, name: title })),
            { id: NO_MILESTONE, name: 'No milestone' },
          ]}
          chosen={chosenMilestones}
          onChange={setChosenMilestones}
        />
      );
      break;
    case 'start':
    case 'due':
      filterControl = (
        <>
          <MenuField label="From">
            {(id) => (
              <input
                id={id}
                type="date"
                value={from}
                onChange={(event) => {
                  setFrom(event.target.value);
                }}
              />
            )}
          </MenuField>
          <MenuField label="Until">
            {(id) => (
              <input
                id={id}
                type="date"
                value={until}
                onChange={(event) => {
                  setUntil(event.target.value);
                }}
              />
            )}
          </MenuField>
        </>
      );
      break;
    default:
      break;
  }

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={`${name} column`}
      className="view-table-menu"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {problem === null ? null : <p role="alert">{problem.message}</p>}
      {offers.sort ? (
        <div role="group" aria-label={`Sort by ${name}`} className="board-column-actions">
          <button
            type="button"
            className="button-quiet button-small"
            aria-pressed={sorted === 'asc'}
            disabled={changing}
            onClick={() => void sortBy('asc')}
          >
            Sort ascending
          </button>
          <button
            type="button"
            className="button-quiet button-small"
            aria-pressed={sorted === 'desc'}
            disabled={changing}
            onClick={() => void sortBy('desc')}
          >
            Sort descending
          </button>
          {sorted === null ? null : (
            <button
              type="button"
              className="button-quiet button-small"
              disabled={changing}
              onClick={() => void sortBy(null)}
            >
              No sorting
            </button>
          )}
        </div>
      ) : null}
      {offers.filter ? (
        <form
          aria-label={`Filter by ${name}`}
          className="project-form view-settings"
          onSubmit={(event) => {
            event.preventDefault();
            void filterBy(chosenFilter());
          }}
        >
          {filterControl}
          <div className="project-form-actions">
            {filtered ? (
              <button
                type="button"
                className="button-small"
                disabled={changing}
                onClick={() => void filterBy(undefined)}
              >
                Clear filter
              </button>
            ) : null}
            <button type="submit" className="button-small" disabled={changing}>
              Apply filter
            </button>
          </div>
        </form>
      ) : null}
      <button type="button" className="button-small" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

/** A labelled field of a header's menu: its label, and the control `children` builds with its id. */
function MenuField({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

/** A column of the grid: a field of the table, or the one opening each work item's detail. */
type GridColumn = TableField | 'open';

/** The rows of a table: its groups, each with its work items, as arranged or as they stood when an edit began. */
interface GridGroup {
  key: string;
  name: string;
  tasks: readonly Task[];
}

/** What stays while a cell is edited: the table's fields and its rows, by the work items' ids. */
interface Frozen {
  fields: readonly TableField[];
  grouped: boolean;
  groups: { key: string; name: string; ids: string[] }[];
  tasks: ReadonlyMap<string, Task>;
}

/** Where the focus goes once the grid shows a saved cell's row where it is now. */
interface FocusAfter {
  taskId: string;
  column: number;
  /** The row, from 1, the work item had: the one that takes its place there gets the focus when it left the view. */
  row: number;
}

const HEADER = 'header';

/** The fields made of words, which may take more than one line of their cell. */
const CELL_CLASSES: Partial<Record<TableField, string>> = {
  title: 'view-table-title',
  column: 'view-table-words',
  tags: 'view-table-words',
  milestone: 'view-table-words',
};

/**
 * A table view's work items as a grid of its fields (steps 2 and 3, AF-01 to AF-03; see the top of this file), with
 * each work item's detail opened from its row when `onOpenTask` is given.
 */
export function TableGrid({
  store,
  view,
  arranged,
  project,
  columns,
  onOpenTask,
}: {
  store: StoreApi<BoardState>;
  view: ProjectView;
  arranged: ArrangedView<Task>;
  project: Project;
  columns: readonly BoardColumn[];
  onOpenTask?: (task: Task) => void;
}) {
  const tasks = useStore(store, (state) => state.tasks);
  const milestoneOptions = useStore(store, (state) => state.milestoneOptions);
  const cellProblem = useStore(store, (state) => state.cellProblem);
  const editCell = useStore(store, (state) => state.editCell);
  const clearCellProblem = useStore(store, (state) => state.clearCellProblem);
  const [active, setActive] = useState<{ taskId: string | null; column: number }>({ taskId: null, column: 0 });
  const [editing, setEditing] = useState<{ taskId: string; field: TableField; frozen: Frozen } | null>(null);
  const [menu, setMenu] = useState<TableField | null>(null);
  const [left, setLeft] = useState<string | null>(null);
  const table = useRef<HTMLTableElement>(null);
  const focusAfter = useRef<FocusAfter | null>(null);
  // Asked for once a cell is saved, so the grid renders and the focus goes where it should even when nothing else changed
  // (a task's Done box ticked in its place); never later, after the keys took it elsewhere.
  const [, setSaves] = useState(0);
  const id = useId();
  const hintId = `${id}-hint`;
  const problemId = `${id}-problem`;
  const filteredId = `${id}-filtered`;

  const live = useMemo(() => new Map([...tasks.values()].flat().map((task) => [task.id, task])), [tasks]);
  const fields = editing?.frozen.fields ?? arranged.fields ?? defaultTableColumns(project.kind);
  const grouped = editing?.frozen.grouped ?? arranged.grouped;
  const groups: GridGroup[] =
    editing === null
      ? arranged.groups
      : editing.frozen.groups.map(({ key, name, ids }) => ({
          key,
          name,
          tasks: ids.flatMap((taskId) => {
            const task = live.get(taskId) ?? editing.frozen.tasks.get(taskId);
            return task === undefined ? [] : [task];
          }),
        }));
  const rows = groups.flatMap((group) => group.tasks);
  const gridColumns: GridColumn[] = [...fields, ...(onOpenTask === undefined ? [] : ['open' as const])];
  const headerField = fields.includes('title') ? 'title' : fields[0];
  // The cell taking the Tab key into the grid: the one focused last, or the first when its row is gone.
  const activeRow = active.taskId === null ? 0 : rows.findIndex((task) => task.id === active.taskId) + 1;
  const tabStop =
    active.taskId !== null && activeRow === 0
      ? { taskId: null, column: 0 }
      : { taskId: active.taskId, column: Math.min(active.column, gridColumns.length - 1) };

  // Once a saved cell's row shows where it is now, the focus follows it, or goes to the row in its place.
  useEffect(() => {
    const after = focusAfter.current;
    const grid = table.current;
    if (after === null || grid === null || editing !== null) {
      return;
    }
    focusAfter.current = null;
    const rendered = [...grid.querySelectorAll<HTMLElement>('tr[data-task]')];
    const row =
      rendered.find((each) => each.dataset.task === after.taskId) ??
      rendered[Math.min(after.row, rendered.length) - 1] ??
      null;
    const target =
      row === null
        ? grid.querySelector<HTMLElement>(`[data-row="${HEADER}"][data-column="${String(after.column)}"]`)
        : row.querySelector<HTMLElement>(`[data-column="${String(after.column)}"]`);
    target?.focus();
  });

  /** Focuses the cell at `cell`, its row 0 the header's. */
  function focusCell(cell: GridCell) {
    const taskId = cell.row === 0 ? HEADER : rows[cell.row - 1]?.id;
    table.current
      ?.querySelector<HTMLElement>(`[data-row="${taskId ?? ''}"][data-column="${String(cell.column)}"]`)
      ?.focus();
  }

  function startEdit(task: Task, field: TableField) {
    clearCellProblem();
    setLeft(null);
    setEditing({
      taskId: task.id,
      field,
      frozen: {
        fields,
        grouped,
        groups: groups.map(({ key, name, tasks: shown }) => ({ key, name, ids: shown.map((each) => each.id) })),
        tasks: new Map(rows.map((each) => [each.id, each])),
      },
    });
  }

  async function save(task: Task, field: TableField, change: CellChange | null, after: After) {
    const column = gridColumns.indexOf(field);
    const row = rows.findIndex((each) => each.id === task.id) + 1;
    const saved = change === null ? true : await editCell(task.id, field, change);
    const moved = saved && after === 'next' ? 1 : saved && after === 'previous' ? -1 : 0;
    if (after !== 'none') {
      focusAfter.current = {
        taskId: task.id,
        column: Math.max(0, Math.min(gridColumns.length - 1, column + moved)),
        row,
      };
    }
    // A row saved out of the view is said, its focus going to the row in its place.
    const still = store.getState().arranged?.groups.some((group) => group.tasks.some((each) => each.id === task.id));
    setLeft(saved && change !== null && still === false ? task.title : null);
    setEditing(null);
    setSaves((count) => count + 1);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTableElement>) {
    if (editing !== null || !(event.target instanceof HTMLElement)) {
      return;
    }
    const cell = event.target.closest<HTMLElement>('[data-row]');
    if (cell === null) {
      return;
    }
    const taskId = cell.dataset.row ?? HEADER;
    const column = Number(cell.dataset.column);
    const row = taskId === HEADER ? 0 : rows.findIndex((task) => task.id === taskId) + 1;
    const to = gridMove({ row, column }, event.key, event.ctrlKey || event.metaKey, rows.length, gridColumns.length);
    if (to !== null) {
      event.preventDefault();
      focusCell(to);
      return;
    }
    const field = gridColumns[column];
    const task = rows[row - 1];
    if (
      (event.key === 'Enter' || event.key === 'F2') &&
      task !== undefined &&
      field !== undefined &&
      field !== 'open' &&
      isEditable(field, task)
    ) {
      event.preventDefault();
      startEdit(task, field);
    }
  }

  function onFocus(event: FocusEvent<HTMLTableElement>) {
    const cell = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-row]') : null;
    if (cell !== null) {
      const taskId = cell.dataset.row ?? HEADER;
      setActive({ taskId: taskId === HEADER ? null : taskId, column: Number(cell.dataset.column) });
    }
  }

  const tabIndexOf = (taskId: string | null, column: number) =>
    tabStop.taskId === taskId && tabStop.column === column ? 0 : -1;
  const sortedBy = view.sorting;

  const header = (field: GridColumn, column: number) => {
    const at = { 'data-row': HEADER, 'data-column': column, tabIndex: tabIndexOf(null, column) };
    if (field === 'open') {
      return (
        <th key={field} scope="col" {...at}>
          Details
        </th>
      );
    }
    const offers = headerOffers(field, project.kind);
    const sortField = SORT_BY[field];
    const sort =
      sortField !== undefined && sortedBy?.field === sortField
        ? sortedBy.direction === 'asc'
          ? 'ascending'
          : 'descending'
        : undefined;
    const filterKey = FILTER_OF[field];
    const filtered = offers.filter && filterKey !== undefined && view.filters[filterKey] !== undefined;
    if (!offers.sort && !offers.filter) {
      return (
        <th key={field} scope="col" {...at}>
          {FIELD_NAMES[field]}
        </th>
      );
    }
    return (
      <th key={field} scope="col" aria-sort={sort}>
        <button
          type="button"
          id={`${id}-header-${field}`}
          className={['view-table-header', ...(sort === undefined ? [] : [`sorted-${sort}`])]
            .concat(filtered ? ['filtered'] : [])
            .join(' ')}
          aria-haspopup="dialog"
          aria-expanded={menu === field}
          aria-describedby={filtered ? filteredId : undefined}
          {...at}
          onClick={() => {
            setMenu((current) => (current === field ? null : field));
          }}
        >
          {FIELD_NAMES[field]}
        </button>
      </th>
    );
  };

  const cell = (task: Task, field: GridColumn, column: number) => {
    const at = { 'data-row': task.id, 'data-column': column };
    if (field === 'open') {
      return (
        <td key={field} role="gridcell">
          <button
            type="button"
            className="view-table-open"
            aria-label={`Open “${task.title}”`}
            {...at}
            tabIndex={tabIndexOf(task.id, column)}
            onClick={() => {
              onOpenTask?.(task);
            }}
          >
            Open
          </button>
        </td>
      );
    }
    const editable = isEditable(field, task);
    const edited = editing?.taskId === task.id && editing.field === field;
    const invalid = cellProblem?.taskId === task.id && cellProblem.field === field;
    const problemOf = {
      'aria-invalid': invalid ? true : undefined,
      'aria-describedby': invalid ? problemId : undefined,
    } as const;
    if (field === 'state' && task.kind !== 'Issue') {
      // A task's Done box (UC-34 AF-01, AF-02), the cell's one control: Space ticks it, as a list's does.
      return (
        <td key={field} role={field === headerField ? 'rowheader' : 'gridcell'} {...problemOf}>
          <input
            type="checkbox"
            className="view-table-done"
            aria-label={`Done: ${task.title}`}
            checked={task.done}
            {...at}
            tabIndex={tabIndexOf(task.id, column)}
            onChange={(event) => void save(task, field, { done: event.target.checked }, 'stay')}
          />
          {cellText(task, field, project, columns)}
        </td>
      );
    }
    return (
      <td
        key={field}
        role={field === headerField ? 'rowheader' : 'gridcell'}
        className={CELL_CLASSES[field]}
        {...at}
        tabIndex={edited ? undefined : tabIndexOf(task.id, column)}
        aria-readonly={isReadOnly(field, task) ? true : undefined}
        {...problemOf}
        onDoubleClick={() => {
          if (editable && editing === null) {
            startEdit(task, field);
          }
        }}
      >
        {edited ? (
          <CellEditor
            task={task}
            field={field}
            columns={columns}
            milestones={milestoneOptions}
            onSave={(change, after) => void save(task, field, change, after)}
            onCancel={() => {
              focusAfter.current = { taskId: task.id, column, row: rows.indexOf(task) + 1 };
              setEditing(null);
            }}
          />
        ) : (
          cellText(task, field, project, columns)
        )}
      </td>
    );
  };

  return (
    <div className="view-table-wrap">
      <p id={hintId} className="visually-hidden">
        Arrow keys move between the cells; Enter or F2 edits the cell focused, Enter or Tab saves it, and Escape gives
        the edit up.
      </p>
      <p id={filteredId} className="visually-hidden">
        Filtered.
      </p>
      {menu === null ? null : (
        <HeaderMenu
          key={menu}
          store={store}
          field={menu}
          view={view}
          project={project}
          columns={columns}
          onClose={() => {
            document.getElementById(`${id}-header-${menu}`)?.focus();
            setMenu(null);
          }}
        />
      )}
      <table
        ref={table}
        role="grid"
        aria-label={view.name}
        aria-describedby={hintId}
        className="view-table"
        onKeyDown={onKeyDown}
        onFocus={onFocus}
      >
        <thead>
          <tr>{gridColumns.map((field, column) => header(field, column))}</tr>
        </thead>
        {groups.map((group) => (
          <tbody key={group.key} {...(grouped ? { 'aria-label': group.name } : {})}>
            {grouped ? (
              <tr>
                <th scope="rowgroup" colSpan={gridColumns.length}>
                  {group.name}
                </th>
              </tr>
            ) : null}
            {group.tasks.map((task) => (
              <tr key={task.id} data-task={task.id}>
                {gridColumns.map((field, column) => cell(task, field, column))}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
      {rows.length === 0 ? <p className="board-empty">No work items in this view.</p> : null}
      {cellProblem === null ? null : (
        <p id={problemId} role="alert" className="field-error">
          {cellProblem.message}
        </p>
      )}
      {left === null ? null : (
        <p role="status" className="board-placed">
          {`Saved “${left}”: it no longer shows in this view, its filters leaving it out.`}
        </p>
      )}
    </div>
  );
}

/**
 * A table's columns (step 1, FR-VW-05): its fields in order, each moved left or right or removed, by keyboard as by
 * pointer, a field it does not show added at its end, or its project kind's default ones taken back; each change one of
 * the view, kept on it with its history and synced. The fields are those `mosaic view edit --columns` takes.
 */
export function ColumnPicker({
  store,
  view,
  project,
  onDone,
}: {
  store: StoreApi<BoardState>;
  view: ProjectView;
  project: Project;
  onDone: () => void;
}) {
  const editView = useStore(store, (state) => state.editView);
  const viewProblem = useStore(store, (state) => state.viewProblem);
  const problem = viewProblem?.action === 'edit' && viewProblem.viewId === view.id ? viewProblem : null;
  const fields = view.columns ?? defaultTableColumns(project.kind);
  const others = TABLE_FIELDS.filter((field) => !fields.includes(field));
  const [picked, setPicked] = useState<TableField | ''>('');
  const adding = picked !== '' && others.includes(picked) ? picked : (others[0] ?? '');
  const focusNext = useRef<string | null>(null);
  const id = useId();
  const idOf = (field: TableField, what: 'left' | 'right' | 'remove') => `${id}-${field}-${what}`;

  // Once the view shows the change, the focus goes where it was asked to: a control still there and enabled.
  useEffect(() => {
    const wanted = focusNext.current === null ? null : document.getElementById(focusNext.current);
    if (wanted instanceof HTMLButtonElement || wanted instanceof HTMLSelectElement) {
      if (!wanted.disabled) {
        focusNext.current = null;
        wanted.focus();
      }
    }
  });

  async function save(next: TableField[] | null, focus: string) {
    focusNext.current = focus;
    if (!(await editView(view.id, { columns: next }))) {
      focusNext.current = null;
    }
  }

  function move(field: TableField, by: -1 | 1) {
    const next = moveField(fields, field, by);
    const at = next.indexOf(field);
    const edge = by === -1 ? at === 0 : at === next.length - 1;
    void save(next, idOf(field, (by === -1) !== edge ? 'left' : 'right'));
  }

  function remove(field: TableField) {
    const at = fields.indexOf(field);
    const next = fields.filter((each) => each !== field);
    const neighbour = next[Math.min(at, next.length - 1)];
    void save(next, next.length > 1 && neighbour !== undefined ? idOf(neighbour, 'remove') : `${id}-add-field`);
  }

  return (
    <section aria-label="Table columns" className="project-form view-columns">
      {problem === null ? null : <p role="alert">{problem.message}</p>}
      <ol aria-label="Columns shown" className="view-columns-list">
        {fields.map((field, at) => (
          <li key={field}>
            <span>{FIELD_NAMES[field]}</span>
            <button
              type="button"
              className="button-quiet button-small"
              id={idOf(field, 'left')}
              aria-label={`Move ${FIELD_NAMES[field]} left`}
              disabled={at === 0}
              onClick={() => {
                move(field, -1);
              }}
            >
              ←
            </button>
            <button
              type="button"
              className="button-quiet button-small"
              id={idOf(field, 'right')}
              aria-label={`Move ${FIELD_NAMES[field]} right`}
              disabled={at === fields.length - 1}
              onClick={() => {
                move(field, 1);
              }}
            >
              →
            </button>
            <button
              type="button"
              className="button-quiet button-small"
              id={idOf(field, 'remove')}
              aria-label={`Remove ${FIELD_NAMES[field]}`}
              disabled={fields.length === 1}
              onClick={() => {
                remove(field);
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ol>
      {others.length === 0 ? null : (
        <div className="board-column-actions">
          <label htmlFor={`${id}-add-field`}>Field to add</label>
          <select
            id={`${id}-add-field`}
            value={adding}
            onChange={(event) => {
              setPicked(event.target.value as TableField);
            }}
          >
            {others.map((field) => (
              <option key={field} value={field}>
                {FIELD_NAMES[field]}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="button-small"
            onClick={() => {
              if (adding !== '') {
                void save([...fields, adding], idOf(adding, 'remove'));
              }
            }}
          >
            Add column
          </button>
        </div>
      )}
      <div className="project-form-actions">
        <button
          type="button"
          className="button-small"
          id={`${id}-default`}
          onClick={() => {
            void save(null, `${id}-default`);
          }}
        >
          Default columns
        </button>
        <button type="button" className="button-small" onClick={onDone}>
          Close
        </button>
      </div>
    </section>
  );
}
