import { readFieldRecord, writeFieldRecord, type FieldRecord } from '../sync/field-merge';
import { PROJECT_RECORD_FORMAT } from './project-records';
import { readRecurrence, type Recurrence } from './recurrence';

// A work item's record (UC-32, the System Requirements Document §4.11): an item of kind `work-item`, encrypted with its
// project's content key (FR-VK-15) like the project's other records, named by its kind and never by its title. Its body
// is a FieldRecord of format 1, merged field by field, the later change to each field winning (FR-SY-06, UC-33 AF-02).
//
//   kind          'Task' in a normal project, 'Issue' in an issue project (UC-61); never changed
//   project       the project's item id; a move to another project changes it, and the content key with it (FR-TK-08)
//   column        the column of the project's board it is in; one removed since resolves as UC-30 says (board-columns.ts)
//   position      a real number ordering it in its column, the first lowest; ties by item id
//   title         required, at most 200 characters
//   description   Markdown, or null
//   startDate     YYYY-MM-DD or null: a day of the calendar, as the User wrote it, in no time zone
//   dueDate       YYYY-MM-DD or null, likewise; startDate is never after it
//   dueTime       HH:MM (00:00 to 23:59) or null, the wall-clock time of the due day; only with a due date
//   estimate      a whole number of Pomodoro sessions, at least 1, or null
//   completedAt   when it was done (a task) or closed (an issue), in milliseconds, set while it is in the last column
//   createdAt     when it was created, in milliseconds
//   recurrence    how a task repeats (UC-35, recurrence.ts), the whole rule in one field, so a merge keeps one device's
//                 rule and never mixes two; null, or absent in a record written before tasks repeated, for none. An
//                 issue never repeats (FR-IS-02): one an issue holds is read as none
//   plannedFor    its today plan (UC-39, §4.11 TodayPlan): the day, YYYY-MM-DD on the calendar of the device that
//                 planned it, it was added to today for; null, or absent in a record written before work items were
//                 planned, for none. One field, so two devices planning and unplanning it before they sync keep the
//                 later change, as with any other field
//   scheduledFor  a repeating task's occurrence: the day, YYYY-MM-DD, its rule gave it (UC-42 AF-02), set when the
//                 occurrence is made (UC-36) and kept when it is moved on the calendar to another day, so its next
//                 occurrence keeps to the schedule; a change of the due date in its form, or of the rule, makes the due
//                 date the rule's day again. Null, or absent in a record written before occurrences remembered it, when
//                 the due date is that day. Written with the due date, so a merge keeps them together
//   number        an issue's number in its project (UC-61, FR-IS-01, FR-SY-23): null while it is a draft, made on a device
//                 and not synced yet, then the number its project's issue counter gave it on its first sync. Moved to
//                 another issue project, an issue is a draft again, and gets a number there on its next sync (FR-IS-06).
//                 Only an issue has the field; a task's record never holds it
//   numberedIn    the project an issue's number was given in, written with the number by the sync that gives it
//                 (UC-62): a number is the issue's only in that project. Two devices that moved an issue to two projects
//                 before syncing can leave the merge one's project and the other's number, a number of another project:
//                 the issue is then read as a draft, and numbered again in its project before it is uploaded. Absent, or
//                 null, in a record numbered before issues moved: its number is its project's
//   closeReason   an issue's close reason (UC-63, FR-IS-04): 'Completed' or 'NotPlanned' while it is closed, in its
//                 board's last column, null while it is open. Written with the column and completedAt by every move, so
//                 a merge keeps them together; only a change of the reason of a closed issue writes it alone (AF-01).
//                 Two devices, one reopening it and the other changing its reason, can merge into an open issue with a
//                 reason, or a closed one without: settling puts it back (WorkItems.settleDone). Absent, or null, in a
//                 record closed before issues had reasons: read as null, and settled to 'Completed'. Only an issue has
//                 the field; a task's record never holds it
//
//   milestone     an issue's milestone (UC-65, FR-IS-08, §4.11 MilestoneId): a milestone of its project, by its item id,
//                 or null for none. Moved to another issue project, an issue leaves its milestone behind, as it belongs
//                 to the old project (null), unless its project's deletion moves the milestones with it (UC-31); deleting
//                 the milestone clears it (FR-IS-11). One naming a milestone in the Trash, gone, or of another project,
//                 which two devices' changes can leave, is read as naming none (milestones.ts). Absent in a record written
//                 before issues had milestones. Only an issue has the field; a task's record never holds it
//
// What a device adds or takes away of a list, on two devices at once, must survive the merge, so each entry of its lists
// is a field of its own rather than one field holding the list:
//
//   tag:<tag>               a tag (FR-TK-04): the field is named by the tag lowercased, so tags compare ignoring case,
//                           and holds it as written; null once taken away
//   link:<note id>          a link to a note (FR-TK-06), by the note's item id as a pin names it (UC-24), so it follows
//                           the note through renames and moves (UC-20) without the work item changing, and the work item
//                           tells nothing of the note to an agent device holding the project; true, or null once removed
//   subtask:<id>:text       a subtask, a line of the checklist (FR-TK-07): its text, null once removed
//   subtask:<id>:done       whether it is ticked
//   subtask:<id>:position   its place in the checklist, a real number, the first lowest; ties by id
//
// Two devices adding lines, ticking one and rewording another, or linking two notes, keep every change; a line removed on
// one device and changed later on another comes back, as a change wins over a deletion (FR-SY-27).
//
// A project's deletion writes its mark, `deletedAt` (project-records.ts).

export type WorkItemKind = 'Task' | 'Issue';

export const WORK_ITEM_KINDS: readonly WorkItemKind[] = ['Task', 'Issue'];

/** Why an issue was closed (UC-63, FR-IS-04, §4.11 WorkItem.CloseReason): done, or given up. */
export type CloseReason = 'Completed' | 'NotPlanned';

export const CLOSE_REASONS: readonly CloseReason[] = ['Completed', 'NotPlanned'];

/** A line of a work item's checklist (§4.11 Subtask). */
export interface Subtask {
  id: string;
  text: string;
  done: boolean;
  position: number;
}

/** What a work item's record says (§4.11 WorkItem, Subtask, WorkItemNoteLink). */
export interface WorkItemRecord {
  kind: WorkItemKind;
  project: string;
  column: string;
  position: number;
  title: string;
  description: string | null;
  startDate: string | null;
  dueDate: string | null;
  dueTime: string | null;
  /** Its tags as written, one for each spelling ignoring case, by their lowercased spelling. */
  tags: string[];
  estimate: number | null;
  completedAt: number | null;
  createdAt: number;
  /** The item ids of the notes it links to, in order. */
  links: string[];
  /** Its checklist, by position, then by id. */
  subtasks: Subtask[];
  /** How the task repeats; null when it does not (§4.11 Recurrence). */
  recurrence: Recurrence | null;
  /** The day it was added to today for, YYYY-MM-DD; null when it is not planned (§4.11 TodayPlan, UC-39). */
  plannedFor: string | null;
  /** A repeating task's occurrence: the day its rule gave it, YYYY-MM-DD; null when its due date is that day (UC-42). */
  scheduledFor: string | null;
  /** An issue's number in its project, from 1; null for a draft not numbered yet, and for a task (UC-61). */
  number: number | null;
  /** Why an issue was closed, set while it is closed (UC-63); null while it is open, and for a task. */
  closeReason: CloseReason | null;
  /** An issue's milestone, by its item id (UC-65); null for none, and for a task. */
  milestone: string | null;
}

const TAG = 'tag:';
const LINK = 'link:';
const SUBTASK = 'subtask:';

/** The field naming a tag: the tag composed and lowercased, so two spellings ignoring case are one tag (FR-TK-04). */
export function tagField(tag: string): string {
  return `${TAG}${foldTag(tag)}`;
}

/** A tag as tags are compared: composed and lowercased. */
export function foldTag(tag: string): string {
  return tag.normalize('NFC').toLowerCase();
}

export function linkField(noteId: string): string {
  return `${LINK}${noteId}`;
}

/** The fields of the subtask `id`'s text, tick and position. */
export function subtaskFields(id: string): { text: string; done: string; position: string } {
  return { text: `${SUBTASK}${id}:text`, done: `${SUBTASK}${id}:done`, position: `${SUBTASK}${id}:position` };
}

/** The changes that write `line` as a subtask. */
export function subtaskChanges(line: Subtask): Record<string, unknown> {
  const fields = subtaskFields(line.id);
  return { [fields.text]: line.text, [fields.done]: line.done, [fields.position]: line.position };
}

/** The change that removes the subtask `id` from the checklist. */
export function removeSubtask(id: string): Record<string, unknown> {
  return { [subtaskFields(id).text]: null };
}

/** The values of a work item's record, each field as it is written (`changeRecord` changes some of them). */
export function workItemValues(record: WorkItemRecord): Record<string, unknown> {
  const values: Record<string, unknown> = {
    kind: record.kind,
    project: record.project,
    column: record.column,
    position: record.position,
    title: record.title,
    description: record.description,
    startDate: record.startDate,
    dueDate: record.dueDate,
    dueTime: record.dueTime,
    estimate: record.estimate,
    completedAt: record.completedAt,
    createdAt: record.createdAt,
    recurrence: record.recurrence,
    plannedFor: record.plannedFor,
    scheduledFor: record.scheduledFor,
  };
  if (record.kind === 'Issue') {
    values.number = record.number;
    values.closeReason = record.closeReason;
    values.milestone = record.milestone;
  }
  for (const tag of record.tags) {
    values[tagField(tag)] = tag;
  }
  for (const note of record.links) {
    values[linkField(note)] = true;
  }
  for (const line of record.subtasks) {
    Object.assign(values, subtaskChanges(line));
  }
  return values;
}

/** A new work item's record holding `record`, each field changed at `at`. */
export function writeWorkItemRecord(record: WorkItemRecord, at: number): Uint8Array {
  const fields: FieldRecord['fields'] = {};
  for (const [name, v] of Object.entries(workItemValues(record))) {
    fields[name] = { v, t: at };
  }
  return writeFieldRecord({ format: PROJECT_RECORD_FORMAT, fields });
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const textOrNull = (value: unknown): string | null => (isText(value) ? value : null);

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** What a work item's record says; null when it is no work item of a format this version reads. */
export function readWorkItemRecord(body: Uint8Array): WorkItemRecord | null {
  const record = readFieldRecord(body);
  if (record?.format !== PROJECT_RECORD_FORMAT) {
    return null;
  }
  const values = Object.fromEntries(Object.entries(record.fields).map(([name, field]) => [name, field.v]));
  const { kind, project, column, position, title, createdAt } = values;
  if (
    !WORK_ITEM_KINDS.includes(kind as WorkItemKind) ||
    !isText(project) ||
    !isText(column) ||
    !isNumber(position) ||
    !isText(title) ||
    !isNumber(createdAt)
  ) {
    return null;
  }
  const tags = new Map<string, string>();
  const links: string[] = [];
  const lines = new Map<string, Partial<Subtask>>();
  for (const [name, value] of Object.entries(values)) {
    if (name.startsWith(TAG)) {
      if (isText(value)) {
        tags.set(name.slice(TAG.length), value);
      }
    } else if (name.startsWith(LINK)) {
      if (value === true) {
        links.push(name.slice(LINK.length));
      }
    } else if (name.startsWith(SUBTASK)) {
      const rest = name.slice(SUBTASK.length);
      const at = rest.lastIndexOf(':');
      const id = rest.slice(0, at);
      const line = lines.get(id) ?? { id };
      const part = rest.slice(at + 1);
      if (part === 'text') {
        line.text = isText(value) ? value : '';
      } else if (part === 'done') {
        line.done = value === true;
      } else if (part === 'position' && isNumber(value)) {
        line.position = value;
      }
      lines.set(id, line);
    }
  }
  const subtasks: Subtask[] = [];
  for (const [id, line] of lines) {
    if (isText(line.text)) {
      subtasks.push({ id, text: line.text, done: line.done ?? false, position: line.position ?? 0 });
    }
  }
  subtasks.sort((a, b) => a.position - b.position || byText(a.id, b.id));
  const { estimate, completedAt, number, numberedIn, closeReason, milestone } = values;
  const numbered =
    kind === 'Issue' &&
    Number.isSafeInteger(number) &&
    (number as number) >= 1 &&
    (!isText(numberedIn) || numberedIn === project);
  return {
    kind: kind as WorkItemKind,
    project,
    column,
    position,
    title,
    description: textOrNull(values.description),
    startDate: textOrNull(values.startDate),
    dueDate: textOrNull(values.dueDate),
    dueTime: textOrNull(values.dueTime),
    tags: [...tags].sort(([a], [b]) => byText(a, b)).map(([, tag]) => tag),
    estimate: Number.isSafeInteger(estimate) && (estimate as number) >= 1 ? (estimate as number) : null,
    completedAt: isNumber(completedAt) ? completedAt : null,
    createdAt,
    links: links.sort(byText),
    subtasks,
    recurrence: kind === 'Task' ? readRecurrence(values.recurrence) : null,
    plannedFor: textOrNull(values.plannedFor),
    scheduledFor: textOrNull(values.scheduledFor),
    number: numbered ? (number as number) : null,
    closeReason:
      kind === 'Issue' && CLOSE_REASONS.includes(closeReason as CloseReason) ? (closeReason as CloseReason) : null,
    milestone: kind === 'Issue' && isText(milestone) ? milestone : null,
  };
}
