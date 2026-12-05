import { describe, expect, it } from 'vitest';

import { readFieldRecord, writeFieldRecord } from '../sync/field-merge';
import { BUILT_IN_ITEM_KINDS, mergeItems } from '../sync/item-merge';
import { PIN_KIND, pinRecordBody, pinStates, readPinRecord, type PinRecordItem } from './pins';

const NOTE = 'b2222222-0000-4000-8000-000000000001';
const OTHER = 'b2222222-0000-4000-8000-000000000002';

function record(itemId: string, note: string, pinned: boolean, at: number, trashed = false): PinRecordItem {
  return { itemId, trashedAt: trashed ? new Date(at) : null, body: pinRecordBody(note, pinned, at) };
}

describe('pin records', () => {
  it('given a pin, when its record is written and read, then it holds the note and whether it is pinned since when', () => {
    // Act
    const body = pinRecordBody(NOTE, true, 1_000);

    // Assert
    expect(readPinRecord(body)).toEqual({ note: NOTE, pinned: true, at: 1_000 });
    expect(readFieldRecord(body)).toEqual({
      fields: { note: { v: NOTE, t: 1_000 }, pinned: { v: true, t: 1_000 } },
    });
  });

  it('given a record, when it is unpinned, then only its pinned field changes, its note kept as it was', () => {
    // Arrange
    const pinned = pinRecordBody(NOTE, true, 1_000);

    // Act
    const unpinned = pinRecordBody(NOTE, false, 2_000, pinned);

    // Assert
    expect(readFieldRecord(unpinned)).toEqual({
      fields: { note: { v: NOTE, t: 1_000 }, pinned: { v: false, t: 2_000 } },
    });
  });

  it.each([
    ['not JSON', new TextEncoder().encode('pinned')],
    ['no note', writeFieldRecord({ fields: { pinned: { v: true, t: 1 } } })],
    ['a note that is no text', writeFieldRecord({ fields: { note: { v: 7, t: 1 }, pinned: { v: true, t: 1 } } })],
    ['no pinned field', writeFieldRecord({ fields: { note: { v: NOTE, t: 1 } } })],
    [
      'a pinned field that is no boolean',
      writeFieldRecord({ fields: { note: { v: NOTE, t: 1 }, pinned: { v: 1, t: 1 } } }),
    ],
  ])('given a record with %s, when read, then it is no pin', (_case, body) => {
    // Act
    const read = readPinRecord(body);

    // Assert
    expect(read).toBeNull();
  });

  it('given the built-in kinds, when the pin kind is asked, then it merges field by field (FR-SY-06)', () => {
    // Act
    const strategy = BUILT_IN_ITEM_KINDS.strategyOf(PIN_KIND);

    // Assert
    expect(strategy).toBe('fields');
  });

  it('given a record pinned on one device and unpinned later on another, when merged, then the later change wins on both', () => {
    // Arrange
    const base = { kind: PIN_KIND, name: 'pin', body: pinRecordBody(NOTE, true, 1_000) };
    const laptop = { ...base, body: pinRecordBody(NOTE, false, 3_000, base.body) };
    const phone = { ...base, body: pinRecordBody(NOTE, true, 2_000, base.body) };

    // Act
    const onLaptop = mergeItems('fields', base, laptop, phone);
    const onPhone = mergeItems('fields', base, phone, laptop);

    // Assert
    expect(onLaptop.outcome === 'merged' && readPinRecord(onLaptop.item.body)).toEqual({
      note: NOTE,
      pinned: false,
      at: 3_000,
    });
    expect(onPhone.outcome === 'merged' && readPinRecord(onPhone.item.body)).toEqual({
      note: NOTE,
      pinned: false,
      at: 3_000,
    });
  });
});

describe('pinStates', () => {
  it('given records of two notes, when their states are read, then each note has its own with its records', () => {
    // Act
    const states = pinStates([record('r1', NOTE, true, 1_000), record('r2', OTHER, false, 2_000)]);

    // Assert
    expect(states.get(NOTE)).toEqual({ pinned: true, at: 1_000, records: ['r1'] });
    expect(states.get(OTHER)).toEqual({ pinned: false, at: 2_000, records: ['r2'] });
  });

  it('given two records of one note from devices that pinned it at once, when read, then the latest change wins', () => {
    // Act
    const unpinnedLater = pinStates([record('r1', NOTE, false, 3_000), record('r2', NOTE, true, 2_000)]);
    const pinnedLater = pinStates([record('r1', NOTE, false, 3_000), record('r2', NOTE, true, 4_000)]);

    // Assert
    expect(unpinnedLater.get(NOTE)).toEqual({ pinned: false, at: 3_000, records: ['r1', 'r2'] });
    expect(pinnedLater.get(NOTE)).toEqual({ pinned: true, at: 4_000, records: ['r1', 'r2'] });
  });

  it('given two records of one note changed at the same time, when read in either order, then pinned wins on every device', () => {
    // Arrange
    const a = record('r1', NOTE, false, 3_000);
    const b = record('r2', NOTE, true, 3_000);

    // Act
    const one = pinStates([a, b]);
    const other = pinStates([b, a]);

    // Assert
    expect(one.get(NOTE)?.pinned).toBe(true);
    expect(other.get(NOTE)?.pinned).toBe(true);
  });

  it('given a record in the Trash and one unreadable, when read, then neither counts', () => {
    // Act
    const states = pinStates([
      record('r1', NOTE, true, 1_000, true),
      { itemId: 'r2', trashedAt: null, body: new TextEncoder().encode('{}') },
    ]);

    // Assert
    expect(states.size).toBe(0);
  });
});
