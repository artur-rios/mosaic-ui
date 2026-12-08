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
