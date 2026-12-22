import { describe, expect, it } from 'vitest';

import { RemoteBadResponseError } from '../errors';
import {
  decodeContentKeyFile,
  decodeEnvelopes,
  decodeItemFile,
  encodeContentKeyFile,
  encodeEnvelopes,
  encodeItemFile,
  type ItemFile,
} from './folder-files';
import { sampleEnvelopes } from '../../testing/sample-vault';

const item: ItemFile = {
  itemId: '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90',
  baseRevision: '9f0e1d2c3b4a59687766554433221100',
  contentKeyId: '5d2a9e1c-7b44-4c1a-8f3e-2a6b9c0d1e2f',
  deviceId: 'device-1',
  trashedAt: new Date('2027-01-14T09:00:00Z'),
  signature: new Uint8Array([1, 2, 3]),
  content: new Uint8Array([200, 201, 202, 0, 10]),
};

describe('item files', () => {
  it('given an item revision, when encoded and decoded, then answers the same revision', () => {
    // Act
    const decoded = decodeItemFile(encodeItemFile(item));

    // Assert
    expect(decoded).toEqual(item);
  });

  it('given a first revision outside the Trash, when encoded and decoded, then keeps the nulls', () => {
    // Arrange
    const first = { ...item, baseRevision: null, trashedAt: null };

    // Act
    const decoded = decodeItemFile(encodeItemFile(first));

    // Assert
    expect(decoded).toEqual(first);
  });

  it('given an encoded revision, when inspected, then holds the ciphertext as it is after a header', () => {
    // Act
    const bytes = encodeItemFile(item);

    // Assert
    expect([...bytes.slice(bytes.length - item.content.length)]).toEqual([...item.content]);
  });

  it.each([
    ['too short to hold a header', new Uint8Array([0, 0])],
    ['a header longer than the file', new Uint8Array([0, 0, 1, 0, 123])],
    ['a header that is not JSON', new Uint8Array([0, 0, 0, 3, 120, 120, 120])],
    ['a header of another format', withHeader({ format: 2 })],
    ['a header missing a field', withHeader({ format: 1, itemId: 'x' })],
    ['a header with a field of the wrong type', withHeader({ ...header(), deviceId: 5 })],
    ['a header with an invalid date', withHeader({ ...header(), trashedAt: 'not a date' })],
    ['a header whose signature is not base64', withHeader({ ...header(), signature: 'not base64!' })],
  ])('given %s, when decoded, then fails as a bad response', (_case, bytes) => {
    // Act
    const act = () => decodeItemFile(bytes);

    // Assert
    expect(act).toThrow(RemoteBadResponseError);
  });
});

const ENVELOPE_JSON = { wrappedKey: 'AQID', salt: 'AAAAAAAAAAAAAAAAAAAAAA==', opsLimit: 3, memLimit: 268435456 };

function envelopeFile(overrides: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({ format: 1, passphrase: ENVELOPE_JSON, recovery: ENVELOPE_JSON, ...overrides }),
  );
}

describe('envelope files', () => {
  it('given envelopes, when encoded and decoded, then answers the same envelopes', () => {
    // Arrange
    const envelopes = sampleEnvelopes();

    // Act
    const decoded = decodeEnvelopes(encodeEnvelopes(envelopes));

    // Assert
    expect(decoded).toEqual(envelopes);
  });

  it.each([
    ['not JSON', new TextEncoder().encode('nope')],
    ['another format', new TextEncoder().encode('{"format":2}')],
    ['a missing envelope', envelopeFile({ recovery: undefined })],
    ['an envelope that is not an object', envelopeFile({ recovery: 'AA==' })],
    ['a wrapped key that is not base64', envelopeFile({ recovery: { ...ENVELOPE_JSON, wrappedKey: '!' } })],
    ['a missing salt', envelopeFile({ recovery: { ...ENVELOPE_JSON, salt: undefined } })],
    ['an operations limit that is not a number', envelopeFile({ recovery: { ...ENVELOPE_JSON, opsLimit: '3' } })],
    ['a memory limit of 0', envelopeFile({ recovery: { ...ENVELOPE_JSON, memLimit: 0 } })],
    ['a fractional memory limit', envelopeFile({ recovery: { ...ENVELOPE_JSON, memLimit: 1.5 } })],
  ])('given %s, when decoded, then fails as a bad response', (_case, bytes) => {
    // Act
    const act = () => decodeEnvelopes(bytes);

    // Assert
    expect(act).toThrow(RemoteBadResponseError);
  });
});

function keyFile(value: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ format: 1, kind: 'Personal', wrappedKey: 'AQc=', ...value }));
}

describe('content key files', () => {
  it.each(['Personal', 'Project'] as const)(
    'given a %s key, when encoded and decoded, then answers its kind and wrapped key',
    (kind) => {
      // Act
      const decoded = decodeContentKeyFile(encodeContentKeyFile({ kind, wrappedKey: new Uint8Array([1, 7]) }));

      // Assert
      expect(decoded).toEqual({ kind, wrappedKey: new Uint8Array([1, 7]) });
    },
  );

  it.each([
    ['not JSON', new Uint8Array([1, 7])],
    ['another format', keyFile({ format: 2 })],
    ['a missing kind', keyFile({ kind: undefined })],
    ['a kind there is not', keyFile({ kind: 'personal' })],
    ['a wrapped key that is not base64', keyFile({ wrappedKey: '!' })],
    ['a missing wrapped key', keyFile({ wrappedKey: undefined })],
  ])('given %s, when decoded, then fails as a bad response', (_case, bytes) => {
    // Act
    const act = () => decodeContentKeyFile(bytes);

    // Assert
    expect(act).toThrow(RemoteBadResponseError);
  });
});

function header(): Record<string, unknown> {
  return {
    format: 1,
    itemId: item.itemId,
    baseRevision: null,
    contentKeyId: item.contentKeyId,
    deviceId: item.deviceId,
    trashedAt: null,
    signature: 'AQID',
  };
}

function withHeader(value: Record<string, unknown>): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(value));
  const bytes = new Uint8Array(4 + json.length);
  new DataView(bytes.buffer).setUint32(0, json.length);
  bytes.set(json, 4);
  return bytes;
}
