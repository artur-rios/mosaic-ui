import { describe, expect, it } from 'vitest';

import { readFieldRecord, writeFieldRecord, type FieldRecord } from '../sync/field-merge';
import { BUILT_IN_ITEM_KINDS, mergeItems } from '../sync/item-merge';
import {
  changeSessionRecord,
  lastChangedAt,
  POMODORO_SESSION_KIND,
  readSessionRecord,
  SESSION_RECORD_FORMAT,
  writeSessionRecord,
  type SessionRecord,
} from './session-records';

// UC-45 (§4.14 PomodoroSession): a session is a record of its own kind, encrypted like any record, merged field by field,
// the later change to each field winning (FR-SY-06).

const RECORD: SessionRecord = {
  kind: 'focus',
  workItemId: 'task-1',
  startedAt: 1_000,
  endsAt: 1_500_000,
  pausedAt: null,
  state: 'running',
  deviceId: 'device-1',
  supersededBy: null,
  lengthMs: 1_499_000,
};

describe('a session record', () => {
  it('given a session, when written and read, then it is as it was, each field changed when it was written', () => {
    // Arrange
    const body = writeSessionRecord(RECORD, 2_000);

    // Act
    const read = readSessionRecord(body);

    // Assert
    expect(read).toEqual(RECORD);
    expect(readFieldRecord(body)?.fields.endsAt).toEqual({ v: 1_500_000, t: 2_000 });
  });

  it.each([
    ['of an unknown kind', { ...RECORD, kind: 'nap' }],
    ['of an unknown state', { ...RECORD, state: 'dozing' }],
    ['without its start', { ...RECORD, startedAt: Number.NaN }],
    ['without its end', { ...RECORD, endsAt: null }],
  ])('given a record %s, when read, then it is none', (_, record) => {
    // Arrange
    const body = writeSessionRecord(record as SessionRecord, 2_000);

    // Act
    const read = readSessionRecord(body);

    // Assert
    expect(read).toBeNull();
  });

  it('given a session of no work item, started on an unknown device, when read, then both are null', () => {
    // Arrange
    const body = writeSessionRecord({ ...RECORD, workItemId: null, deviceId: null }, 2_000);

    // Act
    const read = readSessionRecord(body);

    // Assert
    expect(read).toMatchObject({ workItemId: null, deviceId: null, supersededBy: null });
  });

  it('given a session, when its state is changed, then only that field takes the new time', () => {
    // Arrange
    const body = writeSessionRecord(RECORD, 2_000);

    // Act
    const changed = changeSessionRecord(body, { state: 'stopped', supersededBy: 'session-2' }, 3_000);

    // Assert
    expect(readSessionRecord(changed)).toEqual({ ...RECORD, state: 'stopped', supersededBy: 'session-2' });
    const fields = readFieldRecord(changed)?.fields;
    expect(fields?.state).toEqual({ v: 'stopped', t: 3_000 });
    expect(fields?.endsAt).toEqual({ v: 1_500_000, t: 2_000 });
  });

  it('given two devices changed a session, when merged, then each field keeps its later change', () => {
    // Arrange
    const base = writeSessionRecord(RECORD, 2_000);
    const ours = changeSessionRecord(base, { state: 'stopped' }, 3_000);
    const theirs = changeSessionRecord(base, { supersededBy: 'session-2', state: 'paused' }, 2_500);

    // Act
    const merged = mergeItems(
      BUILT_IN_ITEM_KINDS.strategyOf(POMODORO_SESSION_KIND),
      { kind: POMODORO_SESSION_KIND, name: POMODORO_SESSION_KIND, body: base },
      { kind: POMODORO_SESSION_KIND, name: POMODORO_SESSION_KIND, body: ours },
      { kind: POMODORO_SESSION_KIND, name: POMODORO_SESSION_KIND, body: theirs },
    );

    // Assert
    expect(merged.outcome).toBe('merged');
    const item = merged.outcome === 'merged' ? merged.item : null;
    expect(readSessionRecord(item?.body ?? new Uint8Array())).toEqual({
      ...RECORD,
      state: 'stopped',
      supersededBy: 'session-2',
    });
  });
});

/** The fields of `record` changed at 2 000, those `kept` keeps. */
function fieldsOf(record: SessionRecord, kept: (name: string) => boolean = () => true): FieldRecord['fields'] {
  return Object.fromEntries(
    Object.entries(record)
      .filter(([name]) => kept(name))
      .map(([name, v]): [string, { v: unknown; t: number }] => [name, { v, t: 2_000 }]),
  );
}

describe("a session record's planned length (UC-48, the owner's decision of 2026-12-12)", () => {
  it('given a record written before sessions kept their length, when read, then its length is null', () => {
    // Arrange
    const body = writeFieldRecord({
      format: SESSION_RECORD_FORMAT,
      fields: fieldsOf(RECORD, (name) => name !== 'lengthMs'),
    });

    // Act
    const read = readSessionRecord(body);

    // Assert
    expect(read).toEqual({ ...RECORD, lengthMs: null });
  });

  it.each([
    ['of no time', 0],
    ['below none', -60_000],
    ['that is no number', '25'],
  ])('given a length %s, when read, then it is null', (_, lengthMs) => {
    // Arrange
    const body = writeSessionRecord({ ...RECORD, lengthMs: lengthMs as number }, 2_000);

    // Act
    const read = readSessionRecord(body);

    // Assert
    expect(read?.lengthMs).toBeNull();
  });

  it('given a session with its length, when paused, resumed and completed, then its length is kept as written', () => {
    // Arrange
    const body = writeSessionRecord(RECORD, 2_000);

    // Act
    const paused = changeSessionRecord(body, { state: 'paused', pausedAt: 3_000 }, 3_000);
    const resumed = changeSessionRecord(paused, { state: 'running', pausedAt: null, endsAt: 1_600_000 }, 103_000);
    const completed = changeSessionRecord(resumed, { state: 'completed', pausedAt: null }, 1_600_000);

    // Assert
    expect(readSessionRecord(completed)).toMatchObject({ state: 'completed', endsAt: 1_600_000, lengthMs: 1_499_000 });
    expect(readFieldRecord(completed)?.fields.lengthMs).toEqual({ v: 1_499_000, t: 2_000 });
  });

  it('given a record holding a field this version does not know, when changed, then the field is kept', () => {
    // Arrange: a record a later version wrote, as an older device holding this version reads it.
    const fields = fieldsOf(RECORD);
    const body = writeFieldRecord({ format: SESSION_RECORD_FORMAT, fields: { ...fields, later: { v: 7, t: 2_000 } } });

    // Act
    const changed = changeSessionRecord(body, { state: 'stopped' }, 3_000);

    // Assert
    expect(readFieldRecord(changed)?.fields.later).toEqual({ v: 7, t: 2_000 });
    expect(readSessionRecord(changed)).toEqual({ ...RECORD, state: 'stopped' });
  });
});

describe('when a session record was last changed (UC-46)', () => {
  it('given a record changed at two times, when read, then it is the later of them', () => {
    // Arrange
    const body = changeSessionRecord(writeSessionRecord(RECORD, 2_000), { state: 'paused', pausedAt: 3_000 }, 3_500);

    // Act
    const at = lastChangedAt(body);

    // Assert
    expect(at).toBe(3_500);
  });

  it('given a body that is no record, when read, then it is 0', () => {
    // Arrange
    const body = new TextEncoder().encode('not a record');

    // Act
    const at = lastChangedAt(body);

    // Assert
    expect(at).toBe(0);
  });
});
