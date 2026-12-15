import { afterEach, describe, expect, it } from 'vitest';

import { createMemoryRecordStore } from '../testing/memory-record-store';
import { DeletedVaultRecord } from './move-records';

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

describe('DeletedVaultRecord (UC-76)', () => {
  it('given a deletion kept, when the records are read again, then it is there with when, until it is cleared', async () => {
    // Arrange
    const { store, close } = await createMemoryRecordStore();
    closers.push(close);
    const deletedAt = new Date('2027-01-14T03:00:00.000Z');

    // Act
    const before = await new DeletedVaultRecord(store).load();
    await new DeletedVaultRecord(store).save({ deletedAt });
    const kept = await new DeletedVaultRecord(store).load();
    await new DeletedVaultRecord(store).save(null);
    const cleared = await new DeletedVaultRecord(store).load();

    // Assert
    expect(before).toBeNull();
    expect(kept).toEqual({ deletedAt });
    expect(cleared).toBeNull();
  });

  it('given a deletion the server did not date, when kept and read, then it is kept without a date', async () => {
    // Arrange
    const { store, close } = await createMemoryRecordStore();
    closers.push(close);
    await new DeletedVaultRecord(store).save({ deletedAt: null });

    // Act
    const kept = await new DeletedVaultRecord(store).load();

    // Assert
    expect(kept).toEqual({ deletedAt: null });
  });
});
