import { describe, expect, it } from 'vitest';

import { readFieldRecord, writeFieldRecord } from '../sync/field-merge';
import { BUILT_IN_ITEM_KINDS, mergeItems } from '../sync/item-merge';
import {
  BOARD_COLUMN_KIND,
  changeRecord,
  ISSUE_COUNTER_KIND,
  PROJECT_KIND,
  PROJECT_RECORD_FORMAT,
  readBoardColumnRecord,
  readBoardColumnTimes,
  readIssueCounterRecord,
  readProjectRecord,
  readViewMadeAt,
  readViewRecord,
  VIEW_KIND,
  writeBoardColumnRecord,
  writeIssueCounterRecord,
  writeProjectRecord,
  writeViewRecord,
  type ProjectRecord,
} from './project-records';

const PROJECT = 'd4444444-0000-4000-8000-000000000001';
const KEY = 'a1111111-0000-4000-8000-000000000000';

const project: ProjectRecord = {
  kind: 'Issue',
  name: 'Mosaic app',
  key: 'app',
  contentKeyId: KEY,
  inbox: false,
  createdAt: 1_000,
};

describe('project records (UC-28, the System Requirements Document §4.10)', () => {
  it('given a project, when its record is written and read, then it holds every field, each changed when written', () => {
    // Act
    const body = writeProjectRecord(project, 1_000);

    // Assert
    expect(readProjectRecord(body)).toEqual(project);
    expect(readFieldRecord(body)).toEqual({
      format: PROJECT_RECORD_FORMAT,
      fields: {
        kind: { v: 'Issue', t: 1_000 },
        name: { v: 'Mosaic app', t: 1_000 },
        key: { v: 'app', t: 1_000 },
        contentKeyId: { v: KEY, t: 1_000 },
        inbox: { v: false, t: 1_000 },
        createdAt: { v: 1_000, t: 1_000 },
      },
    });
  });

  it('given a board column, a view and an issue counter, when written and read, then each holds its fields', () => {
    // Act
    const column = writeBoardColumnRecord({ project: PROJECT, name: 'Doing', position: 1 }, 5);
    const view = writeViewRecord(
      {
        project: PROJECT,
        name: 'Board',
        type: 'Board',
        position: 0,
        filters: null,
        sorting: null,
        grouping: null,
        columns: null,
      },
      5,
    );
    const counter = writeIssueCounterRecord({ project: PROJECT, nextNumber: 1 }, 5);

    // Assert
    expect(readBoardColumnRecord(column)).toEqual({ project: PROJECT, name: 'Doing', position: 1, removedInto: null });
    expect(readViewRecord(view)).toEqual({
      project: PROJECT,
      name: 'Board',
      type: 'Board',
      position: 0,
      filters: null,
      sorting: null,
      grouping: null,
      columns: null,
      removedAt: null,
    });
    expect(readIssueCounterRecord(counter)).toEqual({ project: PROJECT, nextNumber: 1 });
  });

  it('given a record, when one field changes, then only that field takes the new time, the others kept', () => {
    // Arrange
    const body = writeProjectRecord(project, 1_000);

    // Act
    const renamed = changeRecord(body, { key: 'app-2' }, 2_000);

    // Assert
    expect(readProjectRecord(renamed)).toEqual({ ...project, key: 'app-2' });
    const fields = readFieldRecord(renamed)?.fields;
    expect(fields?.key).toEqual({ v: 'app-2', t: 2_000 });
    expect(fields?.name).toEqual({ v: 'Mosaic app', t: 1_000 });
    expect(readFieldRecord(renamed)?.format).toBe(PROJECT_RECORD_FORMAT);
  });

  it('given a project renamed on one device and its key changed on another, when merged, then both changes stay', () => {
    // Arrange
    const base = writeProjectRecord(project, 1_000);
    const ours = changeRecord(base, { name: 'Mosaic' }, 2_000);
    const theirs = changeRecord(base, { key: 'mosaic' }, 3_000);

    // Act
    const merged = mergeItems(
      BUILT_IN_ITEM_KINDS.strategyOf(PROJECT_KIND),
      { kind: PROJECT_KIND, name: PROJECT_KIND, body: base },
      { kind: PROJECT_KIND, name: PROJECT_KIND, body: ours },
      { kind: PROJECT_KIND, name: PROJECT_KIND, body: theirs },
    );

    // Assert
    expect(merged.outcome).toBe('merged');
    expect(merged.outcome === 'merged' ? readProjectRecord(merged.item.body) : null).toEqual({
      ...project,
      name: 'Mosaic',
      key: 'mosaic',
    });
  });

  it('given the kinds of a project, when sync asks how they merge, then each merges field by field (FR-SY-06)', () => {
    for (const kind of [PROJECT_KIND, BOARD_COLUMN_KIND, VIEW_KIND, ISSUE_COUNTER_KIND]) {
      expect(BUILT_IN_ITEM_KINDS.strategyOf(kind)).toBe('fields');
    }
  });

  const fields = (values: Record<string, unknown>, format: number | null = PROJECT_RECORD_FORMAT) =>
    writeFieldRecord({
      ...(format === null ? {} : { format }),
      fields: Object.fromEntries(Object.entries(values).map(([name, v]) => [name, { v, t: 1 }])),
    });

  it.each([
    ['not JSON', new TextEncoder().encode('project')],
    ['no format', fields({ ...project }, null)],
    ['a newer format', fields({ ...project }, PROJECT_RECORD_FORMAT + 1)],
    ['a kind there is not', fields({ ...project, kind: 'Shared' })],
    ['an empty name', fields({ ...project, name: '' })],
    ['a name that is no text', fields({ ...project, name: 7 })],
    ['no key', fields({ ...project, key: undefined })],
    ['no content key', fields({ ...project, contentKeyId: null })],
    ['an inbox flag that is no boolean', fields({ ...project, inbox: 'no' })],
    ['a creation time that is no number', fields({ ...project, createdAt: 'today' })],
  ])('given a project record with %s, when read, then it is no project', (_case, body) => {
    expect(readProjectRecord(body)).toBeNull();
  });

  it.each([
    ['a column without its project', () => readBoardColumnRecord(fields({ name: 'To do', position: 0 }))],
    ['a column without a name', () => readBoardColumnRecord(fields({ project: PROJECT, name: '', position: 0 }))],
    [
      'a column at no position',
      () => readBoardColumnRecord(fields({ project: PROJECT, name: 'To do', position: 'first' })),
    ],
    [
      'a view of a type there is not',
      () => readViewRecord(fields({ project: PROJECT, name: 'Board', type: 'Kanban', position: 0 })),
    ],
    [
      'a column removed into no column',
      () => readBoardColumnRecord(fields({ project: PROJECT, name: 'To do', position: 0, removedInto: 7 })),
    ],
    ['a view without a name', () => readViewRecord(fields({ project: PROJECT, name: '', type: 'Board', position: 0 }))],
    [
      'a view removed at no time',
      () => readViewRecord(fields({ project: PROJECT, name: 'Board', type: 'Board', position: 0, removedAt: 'now' })),
    ],
    ['a counter below 1', () => readIssueCounterRecord(fields({ project: PROJECT, nextNumber: 0 }))],
    ['a counter that is no whole number', () => readIssueCounterRecord(fields({ project: PROJECT, nextNumber: 1.5 }))],
  ])('given %s, when read, then it is none', (_case, read) => {
    expect(read()).toBeNull();
  });

  it('given a view without filters, sorting, grouping or table columns, when read, then each is null', () => {
    expect(readViewRecord(fields({ project: PROJECT, name: 'Board', type: 'Board', position: 0 }))).toEqual({
      project: PROJECT,
      name: 'Board',
      type: 'Board',
      position: 0,
      filters: null,
      sorting: null,
      grouping: null,
      columns: null,
      removedAt: null,
    });
  });

  it('given a view deleted, when read, then it says when, and its record keeps when it was made (UC-66 step 4)', () => {
    // Arrange
    const made = writeViewRecord(
      {
        project: PROJECT,
        name: 'Due soon',
        type: 'List',
        position: 1,
        filters: { state: 'open' },
        sorting: null,
        grouping: null,
        columns: null,
      },
      5,
    );

    // Act
    const removed = changeRecord(made, { removedAt: 9 }, 9);

    // Assert
    expect(readViewRecord(removed)).toMatchObject({ name: 'Due soon', filters: { state: 'open' }, removedAt: 9 });
    expect(readViewMadeAt(removed)).toBe(5);
    expect(readViewMadeAt(new Uint8Array())).toBeNull();
  });

  it('given a column removed into another, when read, then it names that column (UC-30 step 3)', () => {
    // Arrange
    const made = writeBoardColumnRecord({ project: PROJECT, name: 'Review', position: 1.5 }, 5);

    // Act
    const removed = changeRecord(made, { removedInto: 'c-done' }, 9);

    // Assert
    expect(readBoardColumnRecord(removed)).toEqual({
      project: PROJECT,
      name: 'Review',
      position: 1.5,
      removedInto: 'c-done',
    });
  });

  it('given a column made, renamed, then removed, when its times are read, then it was made when its project was written and removed when it was removed', () => {
    // Arrange
    const made = writeBoardColumnRecord({ project: PROJECT, name: 'Review', position: 1 }, 5);
    const renamed = changeRecord(made, { name: 'Checking' }, 7);

    // Act
    const removed = changeRecord(renamed, { removedInto: 'c-done' }, 9);

    // Assert
    expect(readBoardColumnTimes(made)).toEqual({ madeAt: 5, removedAt: null });
    expect(readBoardColumnTimes(renamed)).toEqual({ madeAt: 5, removedAt: null });
    expect(readBoardColumnTimes(removed)).toEqual({ madeAt: 5, removedAt: 9 });
    expect(readBoardColumnTimes(changeRecord(removed, { removedInto: null }, 11))).toEqual({
      madeAt: 5,
      removedAt: null,
    });
    expect(readBoardColumnTimes(new TextEncoder().encode('not a record'))).toBeNull();
  });
});
