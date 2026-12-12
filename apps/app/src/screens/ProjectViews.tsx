import {
  MAX_VIEWS,
  MIN_VIEWS,
  NO_MILESTONE,
  type ArrangedView,
  type BoardColumn,
  type DateRange,
  type GroupField,
  type Project,
  type ProjectView,
  type SortField,
  type TableField,
  type Task,
  type ViewFilters,
  type ViewState,
  type ViewType,
} from '@mosaic/core';
import { useId, useState, type ReactNode } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { BoardState, ViewAction } from '../stores/board-store';
import { ProjectFormField } from './ProjectFormField';
import { TaskCard, type CardMove } from './TaskForm';

// A project's views on its screen (UC-66): the views to pick from, the one shown pressed, each offering to be renamed,
// given another type, filtered, sorted and grouped (its settings), and deleted once confirmed; New view adds one. A list,
// a table and a roadmap show the work items the view arranges (the board shows them in its columns, BoardScreen).

const TYPE_NAMES: Record<ViewType, string> = { List: 'List', Table: 'Table', Board: 'Board', Roadmap: 'Roadmap' };

const VIEW_TYPES: readonly ViewType[] = ['List', 'Table', 'Board', 'Roadmap'];

const SORT_NAMES: Record<SortField, string> = {
  title: 'Title',
  start: 'Start date',
  due: 'Due date',
  created: 'Created',
};

const GROUP_NAMES: Record<GroupField, string> = { column: 'Column', state: 'State', milestone: 'Milestone' };

const FIELD_NAMES: Record<TableField, string> = {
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

/** The place of a task moved by keyboard (UC-34, FR-TK-10): its column and its index among that column's other tasks. */
export interface CardPlace {
  columnId: string;
  index: number;
}

/**
 * Where `move` takes the task `taskId`, from the board's `columns` and the tasks of each: up or down its column, or to
 * the same place in the column on either side, the last there when it holds fewer; null at an edge.
 */
export function placeOfMove(
  columns: readonly { id: string }[],
  tasks: ReadonlyMap<string, readonly Task[]>,
  taskId: string,
  move: CardMove,
): CardPlace | null {
  const columnIndex = columns.findIndex((column) => (tasks.get(column.id) ?? []).some((task) => task.id === taskId));
  const column = columns[columnIndex];
  if (column === undefined) {
    return null;
  }
  const inColumn = tasks.get(column.id) ?? [];
  const at = inColumn.findIndex((task) => task.id === taskId);
  if (move === 'up' || move === 'down') {
    const index = move === 'up' ? at - 1 : at + 1;
    return index < 0 || index >= inColumn.length ? null : { columnId: column.id, index };
  }
  const beside = columns[move === 'left' ? columnIndex - 1 : columnIndex + 1];
  if (beside === undefined) {
    return null;
  }
  return { columnId: beside.id, index: Math.min(at, (tasks.get(beside.id) ?? []).length) };
}

/**
 * Where `move` takes the task `taskId` on a board a view filters or sorts (UC-66 step 3): as `placeOfMove` reads it from
 * the columns and cards `shown`, its index then found among `all` the column's cards, the board's order, so it lands
 * next to the card it is shown next to. A sorted board keeps the cards in the view's order: up and down are not moves
 * there (null), and a card moved to a column beside goes to its end.
 */
export function placeOfViewMove(
  columns: readonly { id: string }[],
  shown: ReadonlyMap<string, readonly Task[]>,
  all: ReadonlyMap<string, readonly Task[]>,
  taskId: string,
  move: CardMove,
  sorted: boolean,
): CardPlace | null {
  const place = placeOfMove(columns, shown, taskId, move);
  if (place === null) {
    return null;
  }
  const others = (tasks: ReadonlyMap<string, readonly Task[]>) =>
    (tasks.get(place.columnId) ?? []).filter((task) => task.id !== taskId);
  const allOthers = others(all);
  if (sorted) {
    return move === 'up' || move === 'down' ? null : { columnId: place.columnId, index: allOthers.length };
  }
  const shownOthers = others(shown);
  const before = shownOthers[place.index];
  if (before !== undefined) {
    return { columnId: place.columnId, index: allOthers.findIndex((task) => task.id === before.id) };
  }
  const last = shownOthers.at(-1);
  return {
    columnId: place.columnId,
    index: last === undefined ? allOthers.length : allOthers.findIndex((task) => task.id === last.id) + 1,
  };
}

/** The problem of the change `action` to the view `viewId` (null when adding one), if it is the one said. */
function useViewProblem(store: StoreApi<BoardState>, action: ViewAction, viewId: string | null) {
  const problem = useStore(store, (state) => state.viewProblem);
  return problem?.action === action && problem.viewId === viewId ? problem : null;
}

/** A form of a view's name, and of its type when adding one (UC-66 steps 2 and 4), refusals said by their field. */
function ViewNameForm({
  store,
  label,
  submit,
  view,
  onDone,
}: {
  store: StoreApi<BoardState>;
  label: string;
  submit: string;
  /** The view renamed; null when adding one. */
  view: ProjectView | null;
  onDone: () => void;
}) {
  const changing = useStore(store, (state) => state.changingView);
  const addView = useStore(store, (state) => state.addView);
  const renameView = useStore(store, (state) => state.renameView);
  const problem = useViewProblem(store, view === null ? 'add' : 'rename', view?.id ?? null);
  const [name, setName] = useState(view?.name ?? '');
  const [type, setType] = useState<ViewType>('List');
  const typeId = useId();

  async function save() {
    if (await (view === null ? addView(name, type) : renameView(view.id, name))) {
      onDone();
    }
  }

  return (
    <form
      aria-label={label}
      className="project-form board-column-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {problem !== null && problem.field !== 'name' ? <p role="alert">{problem.message}</p> : null}
      <ProjectFormField
        label="Name"
        hint="Up to 50 characters, none of the project's other views', ignoring case."
        value={name}
        error={problem?.field === 'name' ? problem.message : undefined}
        onChange={setName}
      />
      {view === null ? (
        <div className="field">
          <label htmlFor={typeId}>Type</label>
          <select
            id={typeId}
            value={type}
            onChange={(event) => {
              setType(event.target.value as ViewType);
            }}
          >
            {VIEW_TYPES.map((each) => (
              <option key={each} value={each}>
                {TYPE_NAMES[each]}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="project-form-actions">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" disabled={changing}>
          {submit}
        </button>
      </div>
    </form>
  );
}

/** Giving a view another type (step 4, FR-VW-04): its filters, sorting and grouping are kept. */
function ViewTypeForm({ store, view, onDone }: { store: StoreApi<BoardState>; view: ProjectView; onDone: () => void }) {
  const changing = useStore(store, (state) => state.changingView);
  const setViewType = useStore(store, (state) => state.setViewType);
  const problem = useViewProblem(store, 'type', view.id);
  const [type, setType] = useState<ViewType>(view.type);
  const id = useId();

  return (
    <form
      aria-label="Change view type"
      className="project-form board-column-form"
      onSubmit={(event) => {
        event.preventDefault();
        void setViewType(view.id, type).then((changed) => {
          if (changed) {
            onDone();
          }
        });
      }}
    >
      {problem === null ? null : <p role="alert">{problem.message}</p>}
      <div className="field">
        <label htmlFor={id}>Type</label>
        <select
          id={id}
          value={type}
          onChange={(event) => {
            setType(event.target.value as ViewType);
          }}
        >
          {VIEW_TYPES.map((each) => (
            <option key={each} value={each}>
              {TYPE_NAMES[each]}
            </option>
          ))}
        </select>
      </div>
      <p className="field-hint">Its filters, sorting and grouping are kept.</p>
      <div className="project-form-actions">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" disabled={changing}>
          Save
        </button>
      </div>
    </form>
  );
}

/** Deleting a view (step 4), once confirmed: the work items stay, a view only showing them. */
function DeleteViewDialog({
  store,
  view,
  onDone,
}: {
  store: StoreApi<BoardState>;
  view: ProjectView;
  onDone: () => void;
}) {
  const changing = useStore(store, (state) => state.changingView);
  const deleteView = useStore(store, (state) => state.deleteView);
  const problem = useViewProblem(store, 'delete', view.id);

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="view-delete-title"
      aria-describedby="view-delete-description"
      className="shell-dialog"
    >
      <h2 id="view-delete-title">Delete the view “{view.name}”?</h2>
      <p id="view-delete-description">Its work items stay in the project: a view only shows them.</p>
      {problem === null ? null : <p role="alert">{problem.message}</p>}
      <div className="shell-dialog-actions">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button
          type="button"
          disabled={changing}
          onClick={() => {
            void deleteView(view.id).then((deleted) => {
              if (deleted) {
                onDone();
              }
            });
          }}
        >
          Delete
        </button>
      </div>
    </div>
  );
}

const valueOf = (range: DateRange | undefined, end: 'from' | 'to') => range?.[end] ?? '';

const rangeOf = (from: string, to: string): DateRange | undefined =>
  from === '' && to === '' ? undefined : { from: from === '' ? null : from, to: to === '' ? null : to };

/** A labelled field of the settings: its label, and the control `children` builds with its id. */
function SettingField({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

/** A set of checkboxes of a filter, by `options`' ids, those in `chosen` ticked. */
function ChoiceSet({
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
 * A view's settings (step 3, FR-VW-05): its filters, by state, column, tag (an issue's labels), milestone (an issue
 * project's), start and due date ranges and text; its sorting and its grouping, which a board does not take, its columns
 * being its groups. Within a filter any value chosen matches; every filter set must.
 */
function ViewSettingsForm({
  store,
  project,
  view,
  columns,
  onDone,
}: {
  store: StoreApi<BoardState>;
  project: Project;
  view: ProjectView;
  columns: readonly BoardColumn[];
  onDone: () => void;
}) {
  const changing = useStore(store, (state) => state.changingView);
  const editView = useStore(store, (state) => state.editView);
  const milestoneOptions = useStore(store, (state) => state.milestoneOptions);
  const problem = useViewProblem(store, 'edit', view.id);
  const issues = project.kind === 'Issue';
  const { filters } = view;
  const [state, setState] = useState<ViewState | ''>(filters.state ?? '');
  const [chosenColumns, setChosenColumns] = useState<string[]>([...(filters.columns ?? [])]);
  const [tags, setTags] = useState((filters.tags ?? []).join(', '));
  const [chosenMilestones, setChosenMilestones] = useState<string[]>([...(filters.milestones ?? [])]);
  const [startFrom, setStartFrom] = useState(valueOf(filters.start, 'from'));
  const [startTo, setStartTo] = useState(valueOf(filters.start, 'to'));
  const [dueFrom, setDueFrom] = useState(valueOf(filters.due, 'from'));
  const [dueTo, setDueTo] = useState(valueOf(filters.due, 'to'));
  const [text, setText] = useState(filters.text ?? '');
  const [sortField, setSortField] = useState<SortField | ''>(view.sorting?.field ?? '');
  const [direction, setDirection] = useState(view.sorting?.direction ?? 'asc');
  const [group, setGroup] = useState<GroupField | ''>(view.grouping?.field ?? '');
  const board = view.type === 'Board';

  async function save() {
    const tagList = tags
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag !== '');
    const start = rangeOf(startFrom, startTo);
    const due = rangeOf(dueFrom, dueTo);
    const chosen: ViewFilters = {
      ...(state === '' ? {} : { state }),
      ...(chosenColumns.length === 0 ? {} : { columns: chosenColumns }),
      ...(tagList.length === 0 ? {} : { tags: tagList }),
      ...(chosenMilestones.length === 0 || !issues ? {} : { milestones: chosenMilestones }),
      ...(start === undefined ? {} : { start }),
      ...(due === undefined ? {} : { due }),
      ...(text.trim() === '' ? {} : { text: text.trim() }),
    };
    const saved = await editView(view.id, {
      filters: chosen,
      sorting: sortField === '' ? null : { field: sortField, direction },
      ...(board ? {} : { grouping: group === '' ? null : { field: group } }),
    });
    if (saved) {
      onDone();
    }
  }

  return (
    <form
      aria-label="View settings"
      className="project-form view-settings"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {problem === null ? null : <p role="alert">{problem.message}</p>}
      <h2>Filters</h2>
      <SettingField label="State">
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
      </SettingField>
      <ChoiceSet
        legend="Columns"
        options={columns.map(({ id, name }) => ({ id, name }))}
        chosen={chosenColumns}
        onChange={setChosenColumns}
      />
      <SettingField label={issues ? 'Labels' : 'Tags'}>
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
      </SettingField>
      {issues ? (
        <ChoiceSet
          legend="Milestones"
          options={[
            ...milestoneOptions.map(({ id, title }) => ({ id, name: title })),
            { id: NO_MILESTONE, name: 'No milestone' },
          ]}
          chosen={chosenMilestones}
          onChange={setChosenMilestones}
        />
      ) : null}
      {(
        [
          ['Start from', startFrom, setStartFrom],
          ['Start until', startTo, setStartTo],
          ['Due from', dueFrom, setDueFrom],
          ['Due until', dueTo, setDueTo],
        ] as const
      ).map(([label, value, set]) => (
        <SettingField key={label} label={label}>
          {(id) => (
            <input
              id={id}
              type="date"
              value={value}
              onChange={(event) => {
                set(event.target.value);
              }}
            />
          )}
        </SettingField>
      ))}
      <SettingField label="Text">
        {(id) => (
          <input
            id={id}
            value={text}
            placeholder="In the title or description"
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        )}
      </SettingField>
      <h2>Sorting and grouping</h2>
      <SettingField label="Sort by">
        {(id) => (
          <select
            id={id}
            value={sortField}
            onChange={(event) => {
              setSortField(event.target.value as typeof sortField);
            }}
          >
            <option value="">The board's order</option>
            {(Object.keys(SORT_NAMES) as SortField[]).map((field) => (
              <option key={field} value={field}>
                {SORT_NAMES[field]}
              </option>
            ))}
          </select>
        )}
      </SettingField>
      <SettingField label="Direction">
        {(id) => (
          <select
            id={id}
            value={direction}
            disabled={sortField === ''}
            onChange={(event) => {
              setDirection(event.target.value as typeof direction);
            }}
          >
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
        )}
      </SettingField>
      {board ? (
        <p className="field-hint">A board groups its work items by its columns, and sorts the cards in each.</p>
      ) : (
        <SettingField label="Group by">
          {(id) => (
            <select
              id={id}
              value={group}
              onChange={(event) => {
                setGroup(event.target.value as typeof group);
              }}
            >
              <option value="">Nothing</option>
              {(Object.keys(GROUP_NAMES) as GroupField[])
                .filter((field) => issues || field !== 'milestone')
                .map((field) => (
                  <option key={field} value={field}>
                    {GROUP_NAMES[field]}
                  </option>
                ))}
            </select>
          )}
        </SettingField>
      )}
      {view.type === 'Roadmap' ? (
        <p className="field-hint">A roadmap goes by its work items&apos; dates, whatever the sorting.</p>
      ) : null}
      <div className="project-form-actions">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" disabled={changing}>
          Save
        </button>
      </div>
    </form>
  );
}

/**
 * The project's views (UC-66 steps 1 to 4): a group of buttons, one per view, the one shown pressed, and New view while
 * the project has fewer than 20 (AF-01); the view shown offers Rename view, Change view type, View settings, and Delete
 * view while the project has more than 1 (AF-02), which asks to confirm.
 */
export function ViewBar({
  store,
  project,
  columns,
}: {
  store: StoreApi<BoardState>;
  project: Project;
  columns: readonly BoardColumn[];
}) {
  const views = useStore(store, (state) => state.views);
  const activeView = useStore(store, (state) => state.activeView);
  const showView = useStore(store, (state) => state.showView);
  const clearViewProblem = useStore(store, (state) => state.clearViewProblem);
  const [form, setForm] = useState<'add' | 'rename' | 'type' | 'settings' | 'delete' | null>(null);
  const close = () => {
    clearViewProblem();
    setForm(null);
  };
  // A form done once its change is saved closes itself only: another one opened while it saved stays open.
  const done = (which: NonNullable<typeof form>) => () => {
    setForm((current) => (current === which ? null : current));
  };
  const open = (opened: typeof form) => {
    clearViewProblem();
    setForm(opened);
  };
  if (activeView === null) {
    return null;
  }

  return (
    <div className="view-bar">
      <div role="group" aria-label="Views" className="view-switcher">
        {views.map((view) => (
          <button
            key={view.id}
            type="button"
            aria-pressed={view.id === activeView.id}
            onClick={() => {
              close();
              void showView(view.id);
            }}
          >
            {view.name}
          </button>
        ))}
      </div>
      <div className="board-column-actions">
        {views.length < MAX_VIEWS ? (
          <button
            type="button"
            onClick={() => {
              open('add');
            }}
          >
            New view
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => {
            open('rename');
          }}
        >
          Rename view
        </button>
        <button
          type="button"
          onClick={() => {
            open('type');
          }}
        >
          Change view type
        </button>
        <button
          type="button"
          aria-expanded={form === 'settings'}
          onClick={() => {
            open(form === 'settings' ? null : 'settings');
          }}
        >
          View settings
        </button>
        {views.length > MIN_VIEWS ? (
          <button
            type="button"
            onClick={() => {
              open('delete');
            }}
          >
            Delete view
          </button>
        ) : null}
      </div>
      {form === 'add' ? (
        <ViewNameForm store={store} label="New view" submit="Add view" view={null} onDone={done('add')} />
      ) : null}
      {form === 'rename' ? (
        <ViewNameForm
          key={activeView.id}
          store={store}
          label="Rename view"
          submit="Save"
          view={activeView}
          onDone={done('rename')}
        />
      ) : null}
      {form === 'type' ? (
        <ViewTypeForm key={activeView.id} store={store} view={activeView} onDone={done('type')} />
      ) : null}
      {form === 'settings' ? (
        <ViewSettingsForm
          key={activeView.id}
          store={store}
          project={project}
          view={activeView}
          columns={columns}
          onDone={done('settings')}
        />
      ) : null}
      {form === 'delete' ? <DeleteViewDialog store={store} view={activeView} onDone={done('delete')} /> : null}
    </div>
  );
}

/** What a list, a table and a roadmap offer of each work item: opening it, ticking it, and adding it to today. */
interface ItemActions {
  onOpenTask?: (task: Task) => void;
  onOpenNote?: (path: string) => void;
  onSetDone: (task: Task, done: boolean) => void;
  onSetPlanned: (task: Task, planned: boolean) => void;
  busy: boolean;
  planBusy: boolean;
  focusCounts: ReadonlyMap<string, number> | null;
  today: string;
}

/** A work item's dates as a roadmap lists them: its start and due dates, either alone. */
function datesOf(task: Task): string {
  return [task.startDate, task.dueDate].filter((date) => date !== null).join(' → ');
}

/** The cards of `tasks`, in their order, as a list named `label`. */
function Cards({
  label,
  tasks,
  actions,
  dated = false,
}: {
  label: string;
  tasks: readonly Task[];
  actions: ItemActions;
  /** Whether each card says its dates first, as a roadmap lists them. */
  dated?: boolean;
}) {
  return (
    <ul aria-label={label} className="board-cards view-cards">
      {tasks.map((task) => (
        <li key={task.id}>
          {dated ? <p className="view-dates">{datesOf(task)}</p> : null}
          <TaskCard
            task={task}
            busy={actions.busy}
            today={actions.today}
            planBusy={actions.planBusy}
            focusDone={actions.focusCounts === null ? null : (actions.focusCounts.get(task.id) ?? 0)}
            onSetDone={(done) => {
              actions.onSetDone(task, done);
            }}
            onSetPlanned={(planned) => {
              actions.onSetPlanned(task, planned);
            }}
            {...(actions.onOpenNote === undefined ? {} : { onOpenNote: actions.onOpenNote })}
            {...(actions.onOpenTask === undefined ? {} : { onOpen: actions.onOpenTask })}
          />
        </li>
      ))}
    </ul>
  );
}

/** A table's cell of `task` for `field` (step 3): `-` for none. */
function cellText(task: Task, field: TableField, project: Project, columns: readonly BoardColumn[]): string {
  switch (field) {
    case 'title':
      return task.title;
    case 'number':
      return task.number === null ? (task.kind === 'Issue' ? 'Draft' : '-') : `${project.key}#${String(task.number)}`;
    case 'state':
      return task.done ? (task.kind === 'Issue' ? 'Closed' : 'Done') : 'Open';
    case 'column':
      return columns.find((column) => column.id === task.columnId)?.name ?? '-';
    case 'start':
      return task.startDate ?? '-';
    case 'due':
      return task.dueDate ?? '-';
    case 'tags':
      return task.tags.length === 0 ? '-' : task.tags.join(', ');
    case 'milestone':
      return task.milestone?.title ?? '-';
    case 'estimate':
      return task.estimate === null ? '-' : String(task.estimate);
  }
}

/**
 * A view of a list, a table or a roadmap (step 3): its work items as it arranges them, under each group's name when
 * grouped; a table's in a table of its fields, read only (UC-67 edits them); a roadmap's dated ones by their dates, those
 * without apart, its timeline coming later.
 */
export function ArrangedItems({
  view,
  arranged,
  project,
  columns,
  actions,
}: {
  view: ProjectView;
  arranged: ArrangedView<Task>;
  project: Project;
  columns: readonly BoardColumn[];
  actions: ItemActions;
}) {
  const empty = <p className="board-empty">No work items in this view.</p>;
  if (arranged.fields !== null) {
    const fields = arranged.fields;
    return arranged.count === 0 ? (
      empty
    ) : (
      <table aria-label={view.name} className="view-table">
        <thead>
          <tr>
            {fields.map((field) => (
              <th key={field} scope="col">
                {FIELD_NAMES[field]}
              </th>
            ))}
          </tr>
        </thead>
        {arranged.groups.map((group) => (
          <tbody key={group.key} {...(arranged.grouped ? { 'aria-label': group.name } : {})}>
            {arranged.grouped ? (
              <tr>
                <th scope="rowgroup" colSpan={fields.length}>
                  {group.name}
                </th>
              </tr>
            ) : null}
            {group.tasks.map((task) => (
              <tr key={task.id}>
                {fields.map((field) => (
                  <td key={field}>
                    {field === 'title' && actions.onOpenTask !== undefined ? (
                      <button
                        type="button"
                        className="view-table-title"
                        onClick={() => {
                          actions.onOpenTask?.(task);
                        }}
                      >
                        {task.title}
                      </button>
                    ) : (
                      cellText(task, field, project, columns)
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    );
  }
  const roadmap = arranged.undated !== null;
  return (
    <div aria-label={view.name} role="region" className="view-items">
      {roadmap ? (
        <p className="field-hint">The timeline comes later: until then, the work items are listed by their dates.</p>
      ) : null}
      {arranged.count === 0 ? empty : null}
      {arranged.groups.map((group) =>
        arranged.grouped ? (
          <section key={group.key} aria-label={group.name}>
            <h2>{group.name}</h2>
            <Cards label={`Work items in ${group.name}`} tasks={group.tasks} actions={actions} dated={roadmap} />
          </section>
        ) : (
          <Cards
            key={group.key}
            label={roadmap ? 'Work items by date' : 'Work items'}
            tasks={group.tasks}
            actions={actions}
            dated={roadmap}
          />
        ),
      )}
      {arranged.undated === null || arranged.undated.length === 0 ? null : (
        <section aria-label="No dates">
          <h2>No dates</h2>
          <Cards label="Work items with no dates" tasks={arranged.undated} actions={actions} />
        </section>
      )}
    </div>
  );
}
