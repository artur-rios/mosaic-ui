import { describe, expect, it } from 'vitest';

import { decodeResult, decodeValue, encodeParam } from './sql-wire';

describe('encodeParam', () => {
  it.each([
    [null, null],
    [undefined, null],
    [42, 42],
    [1.5, 1.5],
    ['text', 'text'],
    [true, 1],
    [false, 0],
    [12345678901234567890n, { bigint: '12345678901234567890' }],
    [new Uint8Array([0, 255]), { blob: 'AP8=' }],
  ])('given %o, when encoded, then answers %o', (value, wire) => {
    // Act
    const encoded = encodeParam(value);

    // Assert
    expect(encoded).toEqual(wire);
  });

  it('given a value SQLite cannot hold, when encoded, then refuses it', () => {
    // Act
    const act = () => encodeParam({ not: 'bindable' });

    // Assert
    expect(act).toThrow(TypeError);
  });
});

describe('decodeValue', () => {
  it.each([
    [null, null],
    [7, 7],
    ['a', 'a'],
    [{ bigint: '9007199254740993' }, 9007199254740993n],
    [{ blob: 'AP8=' }, new Uint8Array([0, 255])],
  ])('given the wire value %o, when decoded, then answers %o', (wire, value) => {
    // Act
    const decoded = decodeValue(wire);

    // Assert
    expect(decoded).toEqual(value);
  });
});

describe('decodeResult', () => {
  it('given rows, a row or nothing, when decoded, then answers the same shape with decoded values', () => {
    // Act
    const rows = decodeResult([[{ blob: 'AQ==' }, 1]]);
    const row = decodeResult(['x', null]);
    const nothing = decodeResult(null);

    // Assert
    expect(rows).toEqual([[new Uint8Array([1]), 1]]);
    expect(row).toEqual(['x', null]);
    expect(nothing).toBeUndefined();
  });
});
