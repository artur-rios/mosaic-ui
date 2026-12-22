import { describe, expect, it } from 'vitest';

import { mergeFields, readFieldRecord, writeFieldRecord, type FieldRecord } from '../sync/field-merge';
import { changeEventRecord, readEventRecord, writeEventRecord, type EventRecord } from './event-records';

// An event's record (UC-41, §4.13): an item of kind `event`, encrypted with the personal content key, merged field by
// field (FR-SY-06). Its reminders and its occurrences' exceptions are each a field of their own, so what two devices
// change offline is kept from both sides; one occurrence's exception is one field, so two changes of it keep the later.

const RECORD: EventRecord = {
  title: 'Standup',
  when: { allDay: false, start: Date.parse('2026-12-14T09:00:00.000Z'), end: Date.parse('2026-12-14T09:15:00.000Z') },
  place: 'Room 2',
  notes: null,
  reminders: [10, 0],
  repeat: { rule: 'FREQ=WEEKLY;BYDAY=MO', timeZone: 'Europe/Lisbon' },
  exceptions: {},
  createdAt: 1,
};

function record(body: Uint8Array): FieldRecord {
  const read = readFieldRecord(body);
  if (read === null) {
    throw new Error('not a record');
  }
  return read;
}

describe('event records (UC-41, §4.13)', () => {
  it('given an event, when its record is written and read back, then every field comes back, its reminders in order', () => {
    // Arrange and Act
    const read = readEventRecord(writeEventRecord(RECORD, 5));

    // Assert
    expect(read).toEqual({ ...RECORD, reminders: [0, 10] });
  });

  it('given two devices that each changed another occurrence offline, when their records merge, then both exceptions are kept', () => {
    // Arrange
    const base = writeEventRecord(RECORD, 5);
    const laptop = changeEventRecord(base, { 'exception:2026-12-21T09:00:00.000Z': { removed: true } }, 10);
    const phone = changeEventRecord(
      base,
      {
        'exception:2026-12-28T09:00:00.000Z': {
          title: 'Standup (moved)',
          when: {
            allDay: false,
            start: Date.parse('2026-12-28T10:00:00.000Z'),
            end: Date.parse('2026-12-28T10:15:00.000Z'),
          },
          place: null,
          notes: null,
          reminders: [5],
        },
      },
      11,
    );

    // Act
    const merged = readEventRecord(writeFieldRecord(mergeFields(record(laptop), record(phone))));

    // Assert
    expect(merged?.exceptions).toEqual({
      '2026-12-21T09:00:00.000Z': { removed: true },
      '2026-12-28T09:00:00.000Z': {
        title: 'Standup (moved)',
        when: {
          allDay: false,
          start: Date.parse('2026-12-28T10:00:00.000Z'),
          end: Date.parse('2026-12-28T10:15:00.000Z'),
        },
        place: null,
        notes: null,
        reminders: [5],
      },
    });
  });

  it('given two devices that each changed the same occurrence offline, when their records merge, then the later change is the whole occurrence, never a mix', () => {
    // Arrange
    const base = writeEventRecord(RECORD, 5);
    const key = 'exception:2026-12-21T09:00:00.000Z';
    const changed = { ...RECORD, title: 'Earlier', reminders: [] as number[] };
    const laptop = changeEventRecord(
      base,
      { [key]: { title: changed.title, when: RECORD.when, place: 'Room 9', notes: null, reminders: [] } },
      10,
    );
    const phone = changeEventRecord(base, { [key]: { removed: true } }, 12);

    // Act
    const merged = readEventRecord(writeFieldRecord(mergeFields(record(laptop), record(phone))));

    // Assert
    expect(merged?.exceptions).toEqual({ '2026-12-21T09:00:00.000Z': { removed: true } });
  });

  it('given two devices that each added a reminder offline, when their records merge, then both reminders are kept', () => {
    // Arrange
    const base = writeEventRecord({ ...RECORD, reminders: [] }, 5);
    const laptop = changeEventRecord(base, { 'reminder:15': true }, 10);
    const phone = changeEventRecord(base, { 'reminder:60': true }, 11);

    // Act
    const merged = readEventRecord(writeFieldRecord(mergeFields(record(laptop), record(phone))));

    // Assert
    expect(merged?.reminders).toEqual([15, 60]);
  });

  it('given bodies that are no event of this format, when they are read, then none is an event, and an unreadable exception or reminder is left out', () => {
    // Arrange
    const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    const good = record(writeEventRecord(RECORD, 5));
    const odd = {
      ...good,
      fields: {
        ...good.fields,
        'reminder:abc': { v: true, t: 5 },
        'reminder:-5': { v: true, t: 5 },
        'exception:x': { v: { title: '' }, t: 5 },
      },
    };

    // Act and Assert
    expect(readEventRecord(encode({ format: 2, fields: good.fields }))).toBeNull();
    expect(readEventRecord(encode({ format: 1, fields: { ...good.fields, title: { v: '', t: 1 } } }))).toBeNull();
    expect(
      readEventRecord(
        encode({ format: 1, fields: { ...good.fields, when: { v: { allDay: false, start: 2, end: 1 }, t: 1 } } }),
      ),
    ).toBeNull();
    expect(
      readEventRecord(
        encode({ format: 1, fields: { ...good.fields, when: { v: { allDay: true, date: 'x' }, t: 1 } } }),
      ),
    ).toBeNull();
    expect(readEventRecord(encode('nonsense'))).toBeNull();
    const read = readEventRecord(writeFieldRecord(odd));
    expect(read?.reminders).toEqual([0, 10]);
    expect(read?.exceptions).toEqual({});
  });
});
