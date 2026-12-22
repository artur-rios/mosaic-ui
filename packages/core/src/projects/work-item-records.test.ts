import { describe, expect, it } from 'vitest';

import { readFieldRecord, writeFieldRecord } from '../sync/field-merge';
import { BUILT_IN_ITEM_KINDS, mergeItems } from '../sync/item-merge';
import {
  changeRecord,
  DELETION_MARK,
  deletedWithProject,
  holdingProject,
  PROJECT_RECORD_FORMAT,
  WORK_ITEM_KIND,
} from './project-records';
import { readWorkItemRecord, removeSubtask, writeWorkItemRecord, type WorkItemRecord } from './work-item-records';

const PROJECT = 'd4444444-0000-4000-8000-000000000001';
const COLUMN = 'c3333333-0000-4000-8000-000000000001';
const NOTE_A = 'n1111111-0000-4000-8000-00000000000a';
const NOTE_B = 'n1111111-0000-4000-8000-00000000000b';
const SUB_1 = 's1111111-0000-4000-8000-000000000001';
const SUB_2 = 's1111111-0000-4000-8000-000000000002';

const task: WorkItemRecord = {
  kind: 'Task',
  project: PROJECT,
  column: COLUMN,
  position: 3,
  title: 'Paint the hall',
  description: '**Two** coats',
  startDate: '2026-12-10',
  dueDate: '2026-12-12',
  dueTime: '18:30',
  tags: ['Home', 'paint'],
  estimate: 4,
  completedAt: null,
  createdAt: 1_000,
  links: [NOTE_A],
  subtasks: [
    { id: SUB_1, text: 'Buy paint', done: false, position: 0 },
    { id: SUB_2, text: 'Tape the edges', done: true, position: 1 },
  ],
  recurrence: null,
  plannedFor: '2026-12-08',
  scheduledFor: '2026-12-11',
  number: null,
  closeReason: null,
  milestone: null,
};

const strategy = BUILT_IN_ITEM_KINDS.strategyOf(WORK_ITEM_KIND);

/** Merges two versions of a work item's body as sync does (FR-SY-06). */
function merged(ours: Uint8Array, theirs: Uint8Array): WorkItemRecord | null {
  const result = mergeItems(
    strategy,
    null,
    { kind: WORK_ITEM_KIND, name: WORK_ITEM_KIND, body: ours },
    { kind: WORK_ITEM_KIND, name: WORK_ITEM_KIND, body: theirs },
  );
  return result.outcome === 'merged' ? readWorkItemRecord(result.item.body) : null;
}

describe('work-item records (UC-32, the System Requirements Document §4.11)', () => {
  it('given a task with every detail, when its record is written and read, then it holds every one', () => {
    // Act
    const body = writeWorkItemRecord(task, 1_000);

    // Assert
    expect(readWorkItemRecord(body)).toEqual(task);
  });

  it('given a task, when its record is written, then each tag, link and subtask line is a field of its own', () => {
    // Act
    const record = readFieldRecord(writeWorkItemRecord(task, 1_000));

    // Assert
    expect(record?.format).toBe(PROJECT_RECORD_FORMAT);
    expect(record?.fields).toMatchObject({
      'tag:home': { v: 'Home', t: 1_000 },
      'tag:paint': { v: 'paint', t: 1_000 },
      [`link:${NOTE_A}`]: { v: true, t: 1_000 },
      [`subtask:${SUB_1}:text`]: { v: 'Buy paint', t: 1_000 },
      [`subtask:${SUB_2}:done`]: { v: true, t: 1_000 },
      [`subtask:${SUB_2}:position`]: { v: 1, t: 1_000 },
    });
  });

  it('given a task with no details, when written and read, then its optional fields are empty', () => {
    // Arrange
    const bare: WorkItemRecord = {
      ...task,
      description: null,
      startDate: null,
      dueDate: null,
      dueTime: null,
      tags: [],
      estimate: null,
      links: [],
      subtasks: [],
      plannedFor: null,
      scheduledFor: null,
    };

    // Act
    const read = readWorkItemRecord(writeWorkItemRecord(bare, 5));

    // Assert
    expect(read).toEqual(bare);
  });

  it('given bodies that are no work item of format 1, when read, then none is a work item', () => {
    // Arrange
    const newer = writeFieldRecord({ format: 2, fields: { kind: { v: 'Task', t: 1 } } });
    const noTitle = changeRecord(writeWorkItemRecord(task, 1), { title: '' }, 2);
    const noKind = changeRecord(writeWorkItemRecord(task, 1), { kind: 'Epic' }, 2);

    // Act & Assert
    expect(readWorkItemRecord(newer)).toBeNull();
    expect(readWorkItemRecord(noTitle)).toBeNull();
    expect(readWorkItemRecord(noKind)).toBeNull();
    expect(readWorkItemRecord(new TextEncoder().encode('not json'))).toBeNull();
  });

  it('given a subtask line removed, when read, then it is gone, and its fields stay as the removal', () => {
    // Arrange
    const body = writeWorkItemRecord(task, 1_000);

    // Act
    const removed = changeRecord(body, removeSubtask(SUB_1), 2_000);

    // Assert
    expect(readWorkItemRecord(removed)?.subtasks.map((line) => line.id)).toEqual([SUB_2]);
    expect(readFieldRecord(removed)?.fields[`subtask:${SUB_1}:text`]).toEqual({ v: null, t: 2_000 });
  });

  it('given a task that repeats, when its record is written and read, then its rule is one field holding it whole', () => {
    // Arrange
    const repeating: WorkItemRecord = { ...task, recurrence: { kind: 'Schedule', weekdays: ['mon', 'wed'] } };

    // Act
    const body = writeWorkItemRecord(repeating, 1_000);

    // Assert
    expect(readWorkItemRecord(body)).toEqual(repeating);
    expect(readFieldRecord(body)?.fields.recurrence).toEqual({
      v: { kind: 'Schedule', weekdays: ['mon', 'wed'] },
      t: 1_000,
    });
  });

  it('given a record of format 1 written before tasks repeated, when read, then the task does not repeat', () => {
    // Arrange
    const record = readFieldRecord(writeWorkItemRecord(task, 1_000));
    const fields = { ...record?.fields };
    delete fields.recurrence;
    const older = writeFieldRecord({ format: PROJECT_RECORD_FORMAT, fields });

    // Act
    const read = readWorkItemRecord(older);

    // Assert
    expect(read).toEqual(task);
    expect(read?.recurrence).toBeNull();
  });

  it('given a task planned for a day, when its record is written, then its plan is one field holding the day (UC-39)', () => {
    // Act
    const body = writeWorkItemRecord(task, 1_000);

    // Assert
    expect(readFieldRecord(body)?.fields.plannedFor).toEqual({ v: '2026-12-08', t: 1_000 });
  });

  it('given a record of format 1 written before tasks were planned, when read, then the task is planned for no day (UC-39)', () => {
    // Arrange
    const record = readFieldRecord(writeWorkItemRecord(task, 1_000));
    const fields = { ...record?.fields };
    delete fields.plannedFor;
    const older = writeFieldRecord({ format: PROJECT_RECORD_FORMAT, fields });

    // Act
    const read = readWorkItemRecord(older);

    // Assert
    expect(read).toEqual({ ...task, plannedFor: null });
  });

  it('given an occurrence moved on the calendar, when its record is written, then the day its rule gave it is one field (UC-42)', () => {
    // Act
    const body = writeWorkItemRecord(task, 1_000);

    // Assert
    expect(readFieldRecord(body)?.fields.scheduledFor).toEqual({ v: '2026-12-11', t: 1_000 });
  });

  it('given a record of format 1 written before occurrences remembered their day, when read, then it has none (UC-42)', () => {
    // Arrange
    const record = readFieldRecord(writeWorkItemRecord(task, 1_000));
    const fields = { ...record?.fields };
    delete fields.scheduledFor;
    const older = writeFieldRecord({ format: PROJECT_RECORD_FORMAT, fields });

    // Act
    const read = readWorkItemRecord(older);

    // Assert
    expect(read).toEqual({ ...task, scheduledFor: null });
  });

  it('given a rule this version does not read, or one on an issue, when read, then the work item does not repeat', () => {
    // Arrange
    const unknown = changeRecord(writeWorkItemRecord(task, 1), { recurrence: { kind: 'Yearly', month: 3 } }, 2);
    const issue = writeWorkItemRecord({ ...task, kind: 'Issue', recurrence: { kind: 'Schedule', dayOfMonth: 3 } }, 1);

    // Act & Assert
    expect(readWorkItemRecord(unknown)?.recurrence).toBeNull();
    expect(readWorkItemRecord(issue)?.recurrence).toBeNull();
  });

  it('given a removed link and tag, when read, then they are gone', () => {
    // Arrange
    const body = changeRecord(writeWorkItemRecord(task, 1_000), { [`link:${NOTE_A}`]: null, 'tag:home': null }, 2_000);

    // Act
    const read = readWorkItemRecord(body);

    // Assert
    expect(read?.links).toEqual([]);
    expect(read?.tags).toEqual(['paint']);
  });
});

describe("an issue's number in its record (UC-61, FR-IS-01)", () => {
  const issue: WorkItemRecord = { ...task, kind: 'Issue', dueTime: null, plannedFor: null, scheduledFor: null };

  it('given a draft issue, when its record is written and read, then it has no number, held as a field of its own', () => {
    // Act
    const body = writeWorkItemRecord(issue, 1_000);

    // Assert
    expect(readWorkItemRecord(body)).toEqual(issue);
    expect(readFieldRecord(body)?.fields.number).toEqual({ v: null, t: 1_000 });
  });

  it('given an issue numbered, when read, then it has its number; a task never holds one', () => {
    // Arrange
    const numbered = changeRecord(writeWorkItemRecord(issue, 1_000), { number: 12 }, 2_000);
    const taskBody = writeWorkItemRecord(task, 1_000);

    // Act & Assert
    expect(readWorkItemRecord(numbered)?.number).toBe(12);
    expect(readFieldRecord(taskBody)?.fields.number).toBeUndefined();
    expect(readWorkItemRecord(changeRecord(taskBody, { number: 3 }, 2_000))?.number).toBeNull();
  });

  it.each([0, -1, 1.5, '12'])('given an issue whose number is %j, when read, then it is a draft', (number) => {
    expect(readWorkItemRecord(changeRecord(writeWorkItemRecord(issue, 1), { number }, 2))?.number).toBeNull();
  });
});

describe("an issue's close reason in its record (UC-63, FR-IS-04, §4.11 CloseReason)", () => {
  const issue: WorkItemRecord = { ...task, kind: 'Issue', dueTime: null, plannedFor: null, scheduledFor: null };

  it('given an open issue, when its record is written and read, then it has no reason, held as a field of its own', () => {
    // Act
    const body = writeWorkItemRecord(issue, 1_000);

    // Assert
    expect(readWorkItemRecord(body)?.closeReason).toBeNull();
    expect(readFieldRecord(body)?.fields.closeReason).toEqual({ v: null, t: 1_000 });
  });

  it.each(['Completed', 'NotPlanned'] as const)(
    'given an issue closed as %s, when its record is written and read, then it has that reason',
    (reason) => {
      // Arrange
      const closed: WorkItemRecord = { ...issue, completedAt: 2_000, closeReason: reason };

      // Act
      const read = readWorkItemRecord(writeWorkItemRecord(closed, 2_000));

      // Assert
      expect(read).toEqual(closed);
    },
  );

  it.each(['completed', 'Done', 1, true])(
    'given an issue whose reason is %j, when read, then it has none: a reason this version does not read',
    (reason) => {
      expect(
        readWorkItemRecord(changeRecord(writeWorkItemRecord(issue, 1), { closeReason: reason }, 2))?.closeReason,
      ).toBeNull();
    },
  );

  it('given a task, when its record is written, then it holds no reason, and one written to it is not read', () => {
    // Arrange
    const body = writeWorkItemRecord({ ...task, completedAt: 2_000 }, 1_000);

    // Act & Assert
    expect(readFieldRecord(body)?.fields.closeReason).toBeUndefined();
    expect(readWorkItemRecord(changeRecord(body, { closeReason: 'Completed' }, 3_000))?.closeReason).toBeNull();
  });

  it('given one device reopening an issue and another changing its reason later, when merged either way, then the merge holds the later reason on an open issue, for settling to mend', () => {
    // Arrange
    const closed = writeWorkItemRecord({ ...issue, completedAt: 1_000, closeReason: 'NotPlanned' }, 1_000);
    const reopened = changeRecord(closed, { column: 'first', completedAt: null, closeReason: null }, 2_000);
    const changed = changeRecord(closed, { closeReason: 'Completed' }, 3_000);

    // Act & Assert
    for (const [ours, theirs] of [
      [reopened, changed],
      [changed, reopened],
    ] as const) {
      expect(merged(ours, theirs)).toMatchObject({ column: 'first', completedAt: null, closeReason: 'Completed' });
    }
  });
});

describe("an issue's milestone in its record (UC-65, FR-IS-08)", () => {
  const issue: WorkItemRecord = { ...task, kind: 'Issue', dueTime: null, plannedFor: null, scheduledFor: null };

  it('given an issue with a milestone, when its record is written and read back, then it names the milestone', () => {
    // Arrange
    const body = writeWorkItemRecord({ ...issue, milestone: 'm1111111-0000-4000-8000-000000000001' }, 1_000);

    // Act & Assert
    expect(readWorkItemRecord(body)?.milestone).toBe('m1111111-0000-4000-8000-000000000001');
    expect(readWorkItemRecord(changeRecord(body, { milestone: null }, 2_000))?.milestone).toBeNull();
  });

  it('given a record written before issues had milestones, when read, then it names none', () => {
    // Arrange
    const body = writeWorkItemRecord(issue, 1_000);
    const fields = { ...readFieldRecord(body)?.fields };
    delete fields.milestone;

    // Act & Assert
    expect(readWorkItemRecord(writeFieldRecord({ format: 1, fields }))?.milestone).toBeNull();
  });

  it('given a task, when its record is written, then it holds no milestone, and one written to it is not read', () => {
    // Arrange
    const body = writeWorkItemRecord(task, 1_000);

    // Act & Assert
    expect(readFieldRecord(body)?.fields.milestone).toBeUndefined();
    expect(readWorkItemRecord(changeRecord(body, { milestone: 'm1' }, 2_000))?.milestone).toBeNull();
  });
});

describe('work-item records merged from two devices (FR-SY-06, UC-33 AF-02)', () => {
  const base = writeWorkItemRecord(task, 1_000);

  it('given subtask lines added on two devices, when merged, then both are kept, in position order', () => {
    // Arrange
    const ours = changeRecord(
      base,
      { 'subtask:s-ours:text': 'Sand', 'subtask:s-ours:done': false, 'subtask:s-ours:position': 2 },
      2_000,
    );
    const theirs = changeRecord(
      base,
      { 'subtask:s-theirs:text': 'Clean', 'subtask:s-theirs:done': false, 'subtask:s-theirs:position': 3 },
      2_500,
    );

    // Act
    const result = merged(ours, theirs);

    // Assert
    expect(result?.subtasks.map((line) => line.text)).toEqual(['Buy paint', 'Tape the edges', 'Sand', 'Clean']);
  });

  it('given one line ticked on one device and reworded on another, when merged, then it keeps both changes', () => {
    // Arrange
    const ours = changeRecord(base, { [`subtask:${SUB_1}:done`]: true }, 2_000);
    const theirs = changeRecord(base, { [`subtask:${SUB_1}:text`]: 'Buy white paint' }, 2_500);

    // Act
    const result = merged(ours, theirs);

    // Assert
    expect(result?.subtasks[0]).toEqual({ id: SUB_1, text: 'Buy white paint', done: true, position: 0 });
  });

  it('given a line removed on one device and ticked earlier on another, when merged, then it stays removed', () => {
    // Arrange
    const ours = changeRecord(base, removeSubtask(SUB_1), 3_000);
    const theirs = changeRecord(base, { [`subtask:${SUB_1}:done`]: true }, 2_000);

    // Act
    const result = merged(ours, theirs);

    // Assert
    expect(result?.subtasks.map((line) => line.id)).toEqual([SUB_2]);
  });

  it('given notes linked and tags added on two devices, when merged, then every link and tag is kept', () => {
    // Arrange
    const ours = changeRecord(base, { [`link:${NOTE_B}`]: true, 'tag:urgent': 'Urgent' }, 2_000);
    const theirs = changeRecord(base, { [`link:${NOTE_A}`]: null, 'tag:weekend': 'weekend' }, 2_500);

    // Act
    const result = merged(ours, theirs);

    // Assert
    expect(result?.links).toEqual([NOTE_B]);
    expect(result?.tags).toEqual(['Home', 'paint', 'Urgent', 'weekend']);
  });

  it('given two rules set on two devices, when merged, then the later rule wins whole, never a mix of the two', () => {
    // Arrange
    const ours = changeRecord(base, { recurrence: { kind: 'Schedule', weekdays: ['mon'] } }, 2_000);
    const theirs = changeRecord(base, { recurrence: { kind: 'Schedule', interval: 2, intervalUnit: 'weeks' } }, 2_500);

    // Act
    const one = merged(ours, theirs);
    const other = merged(theirs, ours);

    // Assert
    expect(one?.recurrence).toEqual({ kind: 'Schedule', interval: 2, intervalUnit: 'weeks' });
    expect(other?.recurrence).toEqual(one?.recurrence);
  });

  it('given a rule set on one device and the repeat stopped later on another, when merged, then it does not repeat', () => {
    // Arrange
    const ours = changeRecord(base, { recurrence: { kind: 'AfterCompletion', daysAfterCompletion: 3 } }, 2_000);
    const theirs = changeRecord(base, { recurrence: null, title: 'Paint the hallway' }, 2_500);

    // Act
    const result = merged(ours, theirs);

    // Assert
    expect(result).toMatchObject({ title: 'Paint the hallway', recurrence: null });
  });

  it('given a task planned on one device and taken off today later on another, when merged either way, then it is planned for no day (UC-39)', () => {
    // Arrange
    const ours = changeRecord(base, { plannedFor: '2026-12-08' }, 2_000);
    const theirs = changeRecord(base, { plannedFor: null, title: 'Paint the hallway' }, 2_500);

    // Act
    const one = merged(ours, theirs);
    const other = merged(theirs, ours);

    // Assert
    expect(one).toMatchObject({ title: 'Paint the hallway', plannedFor: null });
    expect(other).toEqual(one);
  });

  it('given a task planned on two devices on two days, when merged either way, then the later plan wins (UC-39)', () => {
    // Arrange
    const ours = changeRecord(base, { plannedFor: '2026-12-08', estimate: 2 }, 2_000);
    const theirs = changeRecord(base, { plannedFor: '2026-12-09' }, 2_500);

    // Act
    const one = merged(ours, theirs);
    const other = merged(theirs, ours);

    // Assert
    expect(one).toMatchObject({ plannedFor: '2026-12-09', estimate: 2 });
    expect(other).toEqual(one);
  });

  it('given a task moved to another day on one device and renamed on another, when merged either way, then both changes are kept (UC-42)', () => {
    // Arrange
    const moved = { dueDate: '2026-12-14', startDate: '2026-12-12', scheduledFor: '2026-12-12' };
    const ours = changeRecord(base, moved, 2_000);
    const theirs = changeRecord(base, { title: 'Paint the hallway' }, 2_500);

    // Act
    const one = merged(ours, theirs);
    const other = merged(theirs, ours);

    // Assert
    expect(one).toMatchObject({ title: 'Paint the hallway', dueTime: '18:30', ...moved });
    expect(other).toEqual(one);
  });

  it('given a task moved to two days on two devices, when merged either way, then the later move wins whole (UC-42)', () => {
    // Arrange
    const ours = changeRecord(
      base,
      { dueDate: '2026-12-14', startDate: '2026-12-12', scheduledFor: '2026-12-12' },
      2_000,
    );
    const theirs = changeRecord(
      base,
      { dueDate: '2026-12-10', startDate: '2026-12-08', scheduledFor: '2026-12-12' },
      2_500,
    );

    // Act
    const one = merged(ours, theirs);
    const other = merged(theirs, ours);

    // Assert
    expect(one).toMatchObject({ dueDate: '2026-12-10', startDate: '2026-12-08', scheduledFor: '2026-12-12' });
    expect(other).toEqual(one);
  });

  it('given the title changed on two devices, when merged, then the later change wins and the rest is kept', () => {
    // Arrange
    const ours = changeRecord(base, { title: 'Paint the hall white', estimate: 5 }, 2_000);
    const theirs = changeRecord(base, { title: 'Paint the hallway' }, 2_500);

    // Act
    const result = merged(ours, theirs);

    // Assert
    expect(result).toMatchObject({ title: 'Paint the hallway', estimate: 5 });
  });
});

describe('the project holding a work item (UC-31 with UC-32)', () => {
  it('given a work item, when its holding project is asked, then it is the project it names', () => {
    // Act & Assert
    expect(holdingProject(WORK_ITEM_KIND, writeWorkItemRecord(task, 1))).toBe(PROJECT);
  });

  it('given work items in the Trash, when asked whether each went with its project, then only one marked then did', () => {
    // Arrange
    const withIt = changeRecord(writeWorkItemRecord(task, 1), { [DELETION_MARK]: 5_000 }, 5_000);
    const own = writeWorkItemRecord(task, 1);

    // Act & Assert
    expect(deletedWithProject(WORK_ITEM_KIND, withIt, new Date(5_000))).toBe(true);
    expect(deletedWithProject(WORK_ITEM_KIND, withIt, new Date(6_000))).toBe(false);
    expect(deletedWithProject(WORK_ITEM_KIND, own, new Date(5_000))).toBe(false);
  });

  it('given a column, when asked whether it went with its project, then it always does', () => {
    // Act & Assert
    expect(deletedWithProject('board-column', new Uint8Array(), null)).toBe(true);
  });
});
