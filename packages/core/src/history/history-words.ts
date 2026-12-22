import { describeRecurrence, readRecurrence } from '../projects/recurrence';
import { readColumns, readFilters, readGrouping, readSorting, type TableField } from '../projects/views';
import { canonicalJson, TRASHED_AT_CHANGE, type FieldChange } from './history-records';

// What an entry of an item's history says, in words (UC-69 step 1, FR-HI-02): each field it changed with its name and
// its old and new values as a person reads them, never the record's raw JSON. Texts of Markdown are shortened, and the
// fields that only keep the records in step (when it was made, its key's id, a comment's writer) are left out of the
// words, though the entry keeps them. The app and the CLI both say entries so.

/** What an item of the history is. */
export type HistoryItemKind = 'task' | 'issue' | 'milestone' | 'project' | 'view' | 'comment' | 'unknown';

/** A field an entry changed, in words: its name, and its value before and after. */
export interface ChangeInWords {
  field: string;
  label: string;
  old: string;
  new: string;
}

/** The names the words give what an entry names by id: columns, projects, milestones, notes and checklist lines. */
export interface HistoryNames {
  columns: ReadonlyMap<string, string>;
  projects: ReadonlyMap<string, string>;
  milestones: ReadonlyMap<string, string>;
  notes: ReadonlyMap<string, string>;
  /** A checklist line's text, by its id. */
  subtasks: ReadonlyMap<string, string>;
}

export const NO_NAMES: HistoryNames = {
  columns: new Map(),
  projects: new Map(),
  milestones: new Map(),
  notes: new Map(),
  subtasks: new Map(),
};

/** How long a text in an entry's words is at most, in characters: the rest is shortened to an ellipsis. */
export const SHORT_TEXT = 80;

/** The fields left out of the words: they keep the records in step, and nobody changes them. */
const UNSAID: ReadonlySet<string> = new Set([
  'createdAt',
  'contentKeyId',
  'inbox',
  'numberedIn',
  'device',
  'workItem',
  'editedAt',
  'deletedAt',
  'scheduledFor',
  'kind',
]);

const LABELS: Readonly<Record<string, string>> = {
  title: 'Title',
  description: 'Description',
  startDate: 'Start date',
  dueDate: 'Due date',
  dueTime: 'Due time',
  estimate: 'Estimate',
  column: 'Column',
  project: 'Project',
  milestone: 'Milestone',
  recurrence: 'Repeat',
  plannedFor: 'Planned for',
  number: 'Number',
  closeReason: 'Close reason',
  name: 'Name',
  key: 'Key',
  type: 'Type',
  filters: 'Filters',
  sorting: 'Sorting',
  grouping: 'Grouping',
  columns: 'Table columns',
  body: 'Text',
  [TRASHED_AT_CHANGE]: 'Trash',
  removedAt: 'Deleted',
};

const TABLE_FIELD_NAMES: Readonly<Record<TableField, string>> = {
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

const SORT_NAMES: Readonly<Record<string, string>> = {
  title: 'title',
  start: 'start',
  due: 'due date',
  created: 'creation',
};

/** `text` on one line, at most SHORT_TEXT characters, the rest an ellipsis. */
export function shortText(text: string): string {
  const line = text.replace(/\s+/gu, ' ').trim();
  const characters = Array.from(line);
  return characters.length <= SHORT_TEXT
    ? line
    : `${characters
        .slice(0, SHORT_TEXT - 1)
        .join('')
        .trimEnd()}…`;
}

/** Whether the field `name` is said in words. */
export function isSaid(name: string): boolean {
  return !UNSAID.has(name);
}

/** The name the words give the field `name` of an item of `kind`. */
export function fieldLabel(kind: HistoryItemKind, name: string, names: HistoryNames = NO_NAMES): string {
  if (name === 'completedAt') {
    return kind === 'issue' ? 'State' : 'Done';
  }
  if (name === 'closedAt') {
    return 'State';
  }
  if (name.startsWith('tag:')) {
    return kind === 'issue' ? 'Label' : 'Tag';
  }
  if (name.startsWith('link:')) {
    return 'Linked note';
  }
  const line = /^subtask:(.*):(text|done|position)$/u.exec(name);
  if (line !== null) {
    const text = names.subtasks.get(line[1] ?? '');
    const which = text === undefined ? 'Checklist line' : `Checklist line "${shortText(text)}"`;
    return line[2] === 'done' ? `${which} ticked` : line[2] === 'position' ? `${which} place` : 'Checklist line';
  }
  if (name === 'position') {
    return 'Place';
  }
  return LABELS[name] ?? name;
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** The value `value` of the field `name` in words. */
export function valueInWords(kind: HistoryItemKind, name: string, value: unknown, names: HistoryNames = NO_NAMES) {
  if (name === 'completedAt') {
    return kind === 'issue' ? (isTime(value) ? 'Closed' : 'Open') : isTime(value) ? 'yes' : 'no';
  }
  if (name === 'closedAt') {
    return isTime(value) ? 'Closed' : 'Open';
  }
  if (name === TRASHED_AT_CHANGE) {
    return isTime(value) ? 'In the Trash' : 'Out of the Trash';
  }
  if (name === 'removedAt' || name === 'deletedAt') {
    return isTime(value) ? 'yes' : 'no';
  }
  if (value === null || value === undefined || value === '') {
    return 'none';
  }
  if (name === 'column') {
    return typeof value === 'string' ? (names.columns.get(value) ?? 'a removed column') : 'none';
  }
  if (name === 'project') {
    return typeof value === 'string' ? (names.projects.get(value) ?? 'a project no longer here') : 'none';
  }
  if (name === 'milestone') {
    return typeof value === 'string' ? (names.milestones.get(value) ?? 'a milestone no longer here') : 'none';
  }
  if (name.startsWith('link:')) {
    return names.notes.get(name.slice('link:'.length)) ?? 'a note';
  }
  if (/^subtask:.*:done$/u.test(name)) {
    return value === true ? 'yes' : 'no';
  }
  if (name === 'estimate' && typeof value === 'number') {
    return `${String(value)} ${value === 1 ? 'session' : 'sessions'}`;
  }
  if (name === 'number' && typeof value === 'number') {
    return `#${String(value)}`;
  }
  if (name === 'closeReason') {
    return value === 'NotPlanned' ? 'not planned' : 'completed';
  }
  if (name === 'recurrence') {
    const rule = readRecurrence(value);
    return rule === null ? 'none' : describeRecurrence(rule);
  }
  if (name === 'filters') {
    const count = Object.keys(readFilters(value)).length;
    return count === 0 ? 'none' : `${String(count)} ${count === 1 ? 'filter' : 'filters'}`;
  }
  if (name === 'sorting') {
    const sorting = readSorting(value);
    return sorting === null
      ? 'none'
      : `by ${SORT_NAMES[sorting.field] ?? sorting.field}, ${sorting.direction === 'asc' ? 'ascending' : 'descending'}`;
  }
  if (name === 'grouping') {
    const grouping = readGrouping(value);
    return grouping === null ? 'none' : `by ${grouping.field}`;
  }
  if (name === 'columns') {
    const columns = readColumns(value);
    return columns === null ? 'none' : columns.map((field) => TABLE_FIELD_NAMES[field]).join(', ');
  }
  if (typeof value === 'string') {
    return shortText(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return shortText(canonicalJson(value));
}

/** The fields `changes` changed of an item of `kind`, in words, those said only, in the order of their names. */
export function changesInWords(
  kind: HistoryItemKind,
  changes: Readonly<Record<string, FieldChange>>,
  names: HistoryNames = NO_NAMES,
): ChangeInWords[] {
  const isPlace = (field: string) => field === 'position' || /^subtask:.*:position$/u.test(field);
  return (
    Object.keys(changes)
      .sort()
      .filter(isSaid)
      // A place given as it was made says nothing its order does not.
      .filter((field) => !isPlace(field) || changes[field]?.old != null)
      .map((field) => {
        const change = changes[field] ?? { old: null, new: null };
        if (isPlace(field)) {
          // A place among others, which only their order shows.
          return {
            field,
            label: fieldLabel(kind, field, names),
            old: change.old === null ? 'none' : 'where it was',
            new: change.new === null ? 'none' : 'moved',
          };
        }
        return {
          field,
          label: fieldLabel(kind, field, names),
          old: valueInWords(kind, field, change.old, names),
          new: valueInWords(kind, field, change.new, names),
        };
      })
  );
}
