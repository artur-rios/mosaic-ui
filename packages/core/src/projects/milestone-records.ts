import { readFieldRecord, writeFieldRecord, type FieldRecord } from '../sync/field-merge';
import { PROJECT_RECORD_FORMAT } from './project-records';

// A milestone of an issue project (UC-65, FR-IS-07 to FR-IS-11, the System Requirements Document §4.12 Milestone): a
// record of its project, an item of kind `milestone`, encrypted with the project's content key (FR-VK-15) as its issues
// are, so an agent device given the project receives it, and named by its kind, never by its title. Its body is a
// FieldRecord of format 1, merged field by field, the later change to each field winning (FR-SY-06):
//
//   project      the issue project's item id; a project's deletion that moves its issues moves its milestones with them
//                (UC-31), and so does restoring one whose project is gone for good into another (UC-51 AF-05)
//   title        required, 1 to 200 characters, unique in the project ignoring case (AF-01); two devices that gave one
//                title before syncing leave it to the milestone created first, the newer showing a numbered one
//                (`Release 2`, FR-PJ-13's way), which a full device saves (milestones.ts)
//   description  Markdown, or null
//   dueDate      YYYY-MM-DD or null: a day of the calendar, in no time zone
//   closedAt     when it was closed, in milliseconds; null while it is open (FR-IS-09)
//   createdAt    when it was created, in milliseconds: which of two milestones of one title keeps it
//   trashedAt    when it was deleted on its own (AF-02, FR-IS-11), in milliseconds; null while it is out of the Trash. The
//                item's own Trash time says whether it is in the Trash: this field is what its history entries show of
//                the deletion and of a restoring
//
// A project's deletion writes its mark, `deletedAt`, as in its other records (project-records.ts). An issue names its
// milestone in its own record (work-item-records.ts, `milestone`), so deleting a milestone clears it from each of them.

/** The longest title, in characters (FR-IS-07). */
export const MAX_MILESTONE_TITLE_LENGTH = 200;

/** What a milestone's record says (§4.12 Milestone). */
export interface MilestoneRecord {
  /** Its issue project's item id. */
  project: string;
  title: string;
  /** Markdown, or null. */
  description: string | null;
  /** YYYY-MM-DD, or null. */
  dueDate: string | null;
  /** When it was closed; null while open. */
  closedAt: number | null;
  createdAt: number;
}

/** A new milestone's record holding `record`, each field written at `at`, out of the Trash. */
export function writeMilestoneRecord(record: MilestoneRecord, at: number): Uint8Array {
  const fields: FieldRecord['fields'] = {};
  for (const [name, v] of Object.entries({ ...record, trashedAt: null })) {
    fields[name] = { v, t: at };
  }
  return writeFieldRecord({ format: PROJECT_RECORD_FORMAT, fields });
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const textOrNull = (value: unknown): string | null => (isText(value) ? value : null);

/** What a milestone's record says; null when it is no milestone of a format this version reads. */
export function readMilestoneRecord(body: Uint8Array): MilestoneRecord | null {
  const record = readFieldRecord(body);
  if (record?.format !== PROJECT_RECORD_FORMAT) {
    return null;
  }
  const values = Object.fromEntries(Object.entries(record.fields).map(([name, field]) => [name, field.v]));
  const { project, title, createdAt, closedAt } = values;
  if (!isText(project) || !isText(title) || !isNumber(createdAt)) {
    return null;
  }
  return {
    project,
    title,
    description: textOrNull(values.description),
    dueDate: textOrNull(values.dueDate),
    closedAt: isNumber(closedAt) ? closedAt : null,
    createdAt,
  };
}
