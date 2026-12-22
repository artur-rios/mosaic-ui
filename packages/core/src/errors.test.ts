import { describe, expect, it } from 'vitest';

import { MosaicError, NotAvailableYetError, isMosaicError } from './errors';

describe('MosaicError', () => {
  it('given a code and a message, when created, then carries both and names its class', () => {
    // Arrange
    const cause = new Error('underlying');

    // Act
    const error = new MosaicError('some-code', 'Something failed.', { cause });

    // Assert
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('some-code');
    expect(error.message).toBe('Something failed.');
    expect(error.name).toBe('MosaicError');
    expect(error.cause).toBe(cause);
  });

  it('given a subclass, when created, then is named after the subclass', () => {
    // Arrange
    class SampleError extends MosaicError {}

    // Act
    const error = new SampleError('sample', 'Sample.');

    // Assert
    expect(error.name).toBe('SampleError');
    expect(error).toBeInstanceOf(MosaicError);
  });
});

describe('NotAvailableYetError', () => {
  it('given a feature and its use case, when created, then names the use case that brings it', () => {
    // Act
    const error = new NotAvailableYetError('Syncing through Dropbox', 'UC-57');

    // Assert
    expect(error.code).toBe('not-available-yet');
    expect(error.useCase).toBe('UC-57');
    expect(error.message).toBe('Syncing through Dropbox is not available yet: it comes with UC-57.');
  });
});

describe('isMosaicError', () => {
  it.each([
    [new MosaicError('code', 'message'), true],
    [new NotAvailableYetError('Something', 'UC-01'), true],
    [new Error('plain'), false],
    ['a string', false],
    [undefined, false],
  ])('given %o, when checked, then answers %s', (value, expected) => {
    // Act
    const result = isMosaicError(value);

    // Assert
    expect(result).toBe(expected);
  });
});
