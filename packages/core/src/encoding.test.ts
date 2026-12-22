import { describe, expect, it } from 'vitest';

import { fromBase64, sameBytes, sha256Hex, toBase64, utf8 } from './encoding';

describe('base64', () => {
  it.each([
    [new Uint8Array([]), ''],
    [new Uint8Array([0]), 'AA=='],
    [new Uint8Array([0, 255, 128, 64]), 'AP+AQA=='],
    [new TextEncoder().encode('Mosaic'), 'TW9zYWlj'],
  ])('given %o, when encoded and decoded, then round-trips through %s', (bytes, text) => {
    // Act
    const encoded = toBase64(bytes);
    const decoded = fromBase64(encoded);

    // Assert
    expect(encoded).toBe(text);
    expect(decoded).toEqual(bytes);
  });

  it('given every byte value, when encoded and decoded, then answers the same bytes', () => {
    // Arrange
    const bytes = Uint8Array.from({ length: 256 }, (_value, index) => index);

    // Act
    const decoded = fromBase64(toBase64(bytes));

    // Assert
    expect(decoded).toEqual(bytes);
  });

  it('given text that is not base64, when decoded, then throws', () => {
    // Act
    const act = () => fromBase64('not base64!');

    // Assert
    expect(act).toThrow();
  });
});

describe('sha256Hex', () => {
  it('given a text, when hashed, then answers its SHA-256 in hexadecimal', async () => {
    // Act
    const hash = await sha256Hex('abc');

    // Assert
    expect(hash).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('sameBytes', () => {
  it.each([
    ['the same bytes', [1, 2, 3], [1, 2, 3], true],
    ['different bytes', [1, 2, 3], [1, 2, 4], false],
    ['a shorter list', [1, 2, 3], [1, 2], false],
    ['two empty lists', [], [], true],
  ])('given %s, when compared, then answers whether they are equal', (_case, a, b, same) => {
    // Act
    const answer = sameBytes(new Uint8Array(a), new Uint8Array(b));

    // Assert
    expect(answer).toBe(same);
  });
});

describe('utf8', () => {
  it("given text, when encoded, then answers its UTF-8 bytes as this realm's Uint8Array", () => {
    // Act
    const bytes = utf8('é:1');

    // Assert
    expect(bytes).toEqual(new Uint8Array([0xc3, 0xa9, 0x3a, 0x31]));
    expect(Object.getPrototypeOf(bytes)).toBe(Uint8Array.prototype);
  });
});
