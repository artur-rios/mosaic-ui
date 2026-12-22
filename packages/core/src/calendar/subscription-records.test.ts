import { describe, expect, it } from 'vitest';

import { readFieldRecord, writeFieldRecord } from '../sync/field-merge';
import { BUILT_IN_ITEM_KINDS, mergeItems } from '../sync/item-merge';
import {
  CALENDAR_COLORS,
  changeSubscriptionRecord,
  readSubscriptionRecord,
  SUBSCRIPTION_KIND,
  writeSubscriptionRecord,
  type SubscriptionRecord,
} from './subscription-records';

// UC-43 (§4.13 CalendarSubscription): a subscription is a record of its own kind, encrypted like any record, merged field
// by field, the later change to each field winning.

const RECORD: SubscriptionRecord = {
  name: 'Team',
  address: 'https://calendar.example/private/basic.ics',
  color: 'green',
  createdAt: 1_000,
};

describe('a subscription record', () => {
  it('given a subscription, when written and read, then it is as it was', () => {
    // Arrange
    const body = writeSubscriptionRecord(RECORD, 2_000);

    // Act
    const read = readSubscriptionRecord(body);

    // Assert
    expect(read).toEqual(RECORD);
    expect(readFieldRecord(body)?.fields.address).toEqual({ v: RECORD.address, t: 2_000 });
  });

  it.each([
    ['without a name', { ...RECORD, name: '' }],
    ['without an address', { ...RECORD, address: '' }],
    ['with an address that is not http or https', { ...RECORD, address: 'webcal://calendar.example/basic.ics' }],
    ['without its creation', { ...RECORD, createdAt: Number.NaN }],
  ])('given a record %s, when read, then it is none', (_, record) => {
    // Arrange
    const body = writeSubscriptionRecord(record, 2_000);

    // Act
    const read = readSubscriptionRecord(body);

    // Assert
    expect(read).toBeNull();
  });

  it('given a color this version does not know, when read, then it shows in the first of the palette', () => {
    // Arrange
    const body = writeSubscriptionRecord({ ...RECORD, color: 'ultraviolet' }, 2_000);

    // Act
    const read = readSubscriptionRecord(body);

    // Assert
    expect(read?.color).toBe(CALENDAR_COLORS[0]);
  });

  it('given a record of another format, when read, then it is none', () => {
    // Arrange
    const body = writeFieldRecord({ format: 2, fields: { name: { v: 'Team', t: 1 } } });

    // Act
    const read = readSubscriptionRecord(body);

    // Assert
    expect(read).toBeNull();
  });

  it('given two devices that changed different fields, when merged, then both changes stay', () => {
    // Arrange
    const base = writeSubscriptionRecord(RECORD, 1_000);
    const renamed = changeSubscriptionRecord(base, { name: 'Work' }, 2_000);
    const recolored = changeSubscriptionRecord(base, { color: 'red' }, 3_000);

    // Act
    const merged = mergeItems(
      BUILT_IN_ITEM_KINDS.strategyOf(SUBSCRIPTION_KIND),
      { kind: SUBSCRIPTION_KIND, name: SUBSCRIPTION_KIND, body: base },
      { kind: SUBSCRIPTION_KIND, name: SUBSCRIPTION_KIND, body: renamed },
      { kind: SUBSCRIPTION_KIND, name: SUBSCRIPTION_KIND, body: recolored },
    );

    // Assert
    expect(merged.outcome).toBe('merged');
    const read = merged.outcome === 'merged' ? readSubscriptionRecord(merged.item.body) : null;
    expect(read).toEqual({ ...RECORD, name: 'Work', color: 'red' });
  });

  it('given the palette, when listed, then it has 8 colors, each once', () => {
    // Assert
    expect(CALENDAR_COLORS).toHaveLength(8);
    expect(new Set(CALENDAR_COLORS).size).toBe(8);
  });
});
