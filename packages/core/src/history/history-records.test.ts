import { describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import { writeFieldRecord } from '../sync/field-merge';
import {
  canonicalJson,
  fieldChanges,
  historyCutoff,
  historySigningInput,
  readHistoryEntry,
  signHistoryEntry,
  verifyHistoryEntry,
  writeHistoryEntry,
  type UnsignedHistoryEntry,
} from './history-records';

// A history entry's record and signature (FR-HI-01, §4.12): what changed, field by field, signed by the device.

const ENTRY: UnsignedHistoryEntry = {
  id: '5e0c7c1d-1f8e-4a52-9d3b-0b9a7f6c2e11',
  item: '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90',
  device: 'd4444444-0000-4000-8000-000000000000',
  at: 1_765_000_000_000,
  changes: { title: { old: 'Paint', new: 'Paint the hall' }, 'tag:diy': { old: null, new: 'DIY' } },
};

function record(values: Record<string, unknown>, at = 1): Uint8Array {
  return writeFieldRecord({
    format: 1,
    fields: Object.fromEntries(Object.entries(values).map(([name, v]) => [name, { v, t: at }])),
  });
}

async function signingKeys() {
  return (await loadSodium()).crypto_sign_keypair();
}

describe('history entry changes', () => {
  it('given a new record, when its changes are read, then every field it was made with is new, those without a value left out', () => {
    // Arrange
    const after = record({ kind: 'Issue', title: 'Fix the login', description: null, 'tag:bug': 'Bug' });

    // Act
    const changes = fieldChanges(null, after);

    // Assert
    expect(changes).toEqual({
      kind: { old: null, new: 'Issue' },
      'tag:bug': { old: null, new: 'Bug' },
      title: { old: null, new: 'Fix the login' },
    });
  });

  it('given a record changed, when its changes are read, then only the fields whose value changed are, with both values', () => {
    // Arrange
    const before = record({
      title: 'Paint',
      dueDate: null,
      'tag:diy': 'diy',
      recurrence: { kind: 'AfterCompletion', d: 1 },
    });
    const after = record(
      {
        title: 'Paint the hall',
        dueDate: '2026-12-12',
        'tag:diy': null,
        recurrence: { d: 1, kind: 'AfterCompletion' },
      },
      2,
    );

    // Act
    const changes = fieldChanges(before, after);

    // Assert
    expect(changes).toEqual({
      dueDate: { old: null, new: '2026-12-12' },
      'tag:diy': { old: 'diy', new: null },
      title: { old: 'Paint', new: 'Paint the hall' },
    });
  });

  it('given values with keys in any order, when written as canonical JSON, then the keys are sorted at every depth', () => {
    expect(canonicalJson({ b: 1, a: [{ d: null, c: 'x' }], e: undefined })).toBe(
      '{"a":[{"c":"x","d":null}],"b":1,"e":null}',
    );
  });
});

describe('history entry signature', () => {
  it('given an entry, when its signing input is made, then it names what it covers in order', () => {
    // Act
    const input = new TextDecoder().decode(historySigningInput(ENTRY));

    // Assert
    expect(input).toBe(
      [
        'mosaic:history:1',
        ENTRY.id,
        ENTRY.item,
        ENTRY.device,
        String(ENTRY.at),
        '{"tag:diy":{"new":"DIY","old":null},"title":{"new":"Paint the hall","old":"Paint"}}',
      ].join('\n'),
    );
  });

  it("given a comment's entry naming its issue, when its signing input is made, then it names the issue last", () => {
    // Arrange
    const entry = { ...ENTRY, workItem: '7a1e0c3b-2d4f-4e6a-8b9c-0d1e2f3a4b5c' };

    // Act
    const input = new TextDecoder().decode(historySigningInput(entry));

    // Assert
    expect(input).toBe(`${new TextDecoder().decode(historySigningInput(ENTRY))}\n${entry.workItem}`);
  });

  it("given a comment's entry naming its issue, when it is written, read back and changed, then it keeps the issue under the signature", async () => {
    // Arrange
    const device = await signingKeys();
    const entry = { ...ENTRY, workItem: '7a1e0c3b-2d4f-4e6a-8b9c-0d1e2f3a4b5c' };
    const signature = await signHistoryEntry(device.privateKey, entry);

    // Act
    const read = readHistoryEntry(entry.id, writeHistoryEntry({ ...entry, signature }));

    // Assert
    expect(read).toEqual({ ...entry, signature });
    expect(read === null ? false : await verifyHistoryEntry(device.publicKey, read)).toBe(true);
    expect(await verifyHistoryEntry(device.publicKey, { ...entry, workItem: 'another', signature })).toBe(false);
    expect(await verifyHistoryEntry(device.publicKey, { ...ENTRY, signature })).toBe(false);
  });

  it("given an entry signed by a device, when it is written and read back, then it verifies with that device's key only", async () => {
    // Arrange
    const device = await signingKeys();
    const other = await signingKeys();
    const signature = await signHistoryEntry(device.privateKey, ENTRY);

    // Act
    const read = readHistoryEntry(ENTRY.id, writeHistoryEntry({ ...ENTRY, signature }));

    // Assert
    expect(read).toEqual({ ...ENTRY, signature });
    expect(read === null ? false : await verifyHistoryEntry(device.publicKey, read)).toBe(true);
    expect(read === null ? true : await verifyHistoryEntry(other.publicKey, read)).toBe(false);
  });

  it('given a signed entry, when any of what it says is changed, then the signature no longer holds', async () => {
    // Arrange
    const device = await signingKeys();
    const signature = await signHistoryEntry(device.privateKey, ENTRY);
    const forged = [
      { ...ENTRY, id: 'another' },
      { ...ENTRY, item: 'another' },
      { ...ENTRY, device: 'another' },
      { ...ENTRY, at: ENTRY.at + 1 },
      { ...ENTRY, changes: { title: { old: 'Paint', new: 'Burn the hall' } } },
    ];

    // Act
    const verified = await Promise.all(
      forged.map((entry) => verifyHistoryEntry(device.publicKey, { ...entry, signature })),
    );

    // Assert
    expect(verified).toEqual([false, false, false, false, false]);
    expect(await verifyHistoryEntry(device.publicKey, { ...ENTRY, signature: new Uint8Array(3) })).toBe(false);
  });

  it('given an undo naming the entry it undoes, when its signing input is made, then it names that entry last, marked', () => {
    // Arrange
    const comment = { ...ENTRY, workItem: '7a1e0c3b-2d4f-4e6a-8b9c-0d1e2f3a4b5c' };
    const undoes = '9f8e7d6c-5b4a-4321-8fed-cba987654321';

    // Act
    const plain = new TextDecoder().decode(historySigningInput({ ...ENTRY, undoes }));
    const onComment = new TextDecoder().decode(historySigningInput({ ...comment, undoes }));

    // Assert
    expect(plain).toBe(`${new TextDecoder().decode(historySigningInput(ENTRY))}\nundoes:${undoes}`);
    expect(onComment).toBe(`${new TextDecoder().decode(historySigningInput(comment))}\nundoes:${undoes}`);
  });

  it('given an undo, when it is written, read back and changed, then it keeps the entry it undoes under the signature', async () => {
    // Arrange
    const device = await signingKeys();
    const entry = { ...ENTRY, undoes: '9f8e7d6c-5b4a-4321-8fed-cba987654321' };
    const signature = await signHistoryEntry(device.privateKey, entry);

    // Act
    const read = readHistoryEntry(entry.id, writeHistoryEntry({ ...entry, signature }));

    // Assert
    expect(read).toEqual({ ...entry, signature });
    expect(read === null ? false : await verifyHistoryEntry(device.publicKey, read)).toBe(true);
    expect(await verifyHistoryEntry(device.publicKey, { ...entry, undoes: 'another', signature })).toBe(false);
    expect(await verifyHistoryEntry(device.publicKey, { ...ENTRY, signature })).toBe(false);
  });

  it.each([
    ['a body that is no record', new TextEncoder().encode('not json')],
    ['another format', writeFieldRecord({ format: 2, fields: { item: { v: 'i', t: 1 } } })],
    ['no device', record({ item: 'i', at: 1, changes: {}, signature: 'AA==' })],
    [
      'a change without both values',
      record({ item: 'i', device: 'd', at: 1, changes: { title: { new: 'x' } }, signature: 'AA==' }),
    ],
    ['a signature that is no base64', record({ item: 'i', device: 'd', at: 1, changes: {}, signature: '%%' })],
    [
      'a work item that is no text',
      record({ item: 'i', device: 'd', at: 1, changes: {}, signature: 'AA==', workItem: 3 }),
    ],
    [
      'an undone entry that is no text',
      record({ item: 'i', device: 'd', at: 1, changes: {}, signature: 'AA==', undoes: '' }),
    ],
  ])('given %s, when read as a history entry, then it is none', (_case, body) => {
    expect(readHistoryEntry('e', body)).toBeNull();
  });
});

describe('history entry age (FR-HI-05, AF-03)', () => {
  it('given a time, when the cutoff is asked, then it is the same instant a year earlier, so 364 days are kept and a year and a day are not', () => {
    // Arrange
    const now = new Date('2027-03-01T09:30:00.000Z');
    const day = 86_400_000;

    // Act
    const cutoff = historyCutoff(now);

    // Assert
    expect(cutoff).toBe(new Date('2026-03-01T09:30:00.000Z').getTime());
    expect(now.getTime() - 364 * day >= cutoff).toBe(true);
    expect(now.getTime() - 366 * day >= cutoff).toBe(false);
  });
});
