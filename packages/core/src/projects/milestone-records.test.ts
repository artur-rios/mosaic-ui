import { describe, expect, it } from 'vitest';

import { readFieldRecord, writeFieldRecord } from '../sync/field-merge';
import { BUILT_IN_ITEM_KINDS } from '../sync/item-merge';
import { readMilestoneRecord, writeMilestoneRecord, type MilestoneRecord } from './milestone-records';
import {
  changeRecord,
  deletedWithProject,
  holdingProject,
  MILESTONE_KIND,
  PROJECT_RECORD_KINDS,
} from './project-records';

// UC-65: a milestone's record (§4.12 Milestone), a record of its issue project merged field by field.

const PROJECT = 'd4444444-0000-4000-8000-000000000001';

const milestone: MilestoneRecord = {
  project: PROJECT,
  title: 'Beta',
  description: '**First** cut',
  dueDate: '2027-01-15',
  closedAt: null,
  createdAt: 1_000,
};

describe('a milestone’s record (UC-65, §4.12)', () => {
  it('given a milestone, when its record is written and read back, then it says the same, out of the Trash, each field written at its time', () => {
    // Act
    const body = writeMilestoneRecord(milestone, 1_000);

    // Assert
    expect(readMilestoneRecord(body)).toEqual(milestone);
    expect(readFieldRecord(body)?.fields.trashedAt).toEqual({ v: null, t: 1_000 });
  });

  it.each([
    ['without a title', { title: '' }],
    ['without a project', { project: '' }],
  ])('given a record %s, when read, then it is no milestone', (_case, change) => {
    // Act & Assert
    expect(readMilestoneRecord(writeMilestoneRecord({ ...milestone, ...change }, 1))).toBeNull();
  });

  it('given a record of a newer format, when read, then it is no milestone', () => {
    // Act & Assert
    expect(readMilestoneRecord(writeFieldRecord({ format: 2, fields: { title: { v: 'Beta', t: 1 } } }))).toBeNull();
  });

  it('given a milestone closed, then reopened, when read, then its closing time follows', () => {
    // Arrange
    const body = writeMilestoneRecord(milestone, 1_000);

    // Act
    const closed = changeRecord(body, { closedAt: 2_000 }, 2_000);
    const reopened = changeRecord(closed, { closedAt: null }, 3_000);

    // Assert
    expect(readMilestoneRecord(closed)?.closedAt).toBe(2_000);
    expect(readMilestoneRecord(reopened)?.closedAt).toBeNull();
  });

  it('given a milestone, then it is a project’s record, merged field by field, deleted with its project only when marked with its Trash time', () => {
    // Arrange
    const body = writeMilestoneRecord(milestone, 1_000);
    const marked = changeRecord(body, { deletedAt: 5_000 }, 5_000);

    // Act & Assert
    expect(PROJECT_RECORD_KINDS.has(MILESTONE_KIND)).toBe(true);
    expect(BUILT_IN_ITEM_KINDS.strategyOf(MILESTONE_KIND)).toBe('fields');
    expect(holdingProject(MILESTONE_KIND, body)).toBe(PROJECT);
    expect(deletedWithProject(MILESTONE_KIND, marked, new Date(5_000))).toBe(true);
    expect(deletedWithProject(MILESTONE_KIND, body, new Date(5_000))).toBe(false);
  });
});
