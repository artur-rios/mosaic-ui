import { describe, expect, it } from 'vitest';

import { MosaicError } from '../errors';
import {
  RemoteBadResponseError,
  RemoteConflictError,
  RemoteRefusedError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
} from './errors';

describe('remote errors', () => {
  it.each<[MosaicError, string, string]>([
    [
      new RemoteConflictError('42'),
      'remote-conflict',
      'The item changed on the remote since this change was based on it.',
    ],
    [new RemoteUnavailableError(), 'remote-unavailable', 'The remote cannot be reached.'],
    [new RemoteTimeoutError(), 'remote-timeout', 'The remote did not answer in time.'],
    [new RemoteUnauthorizedError(), 'remote-unauthorized', 'The remote refused the session: sign in again.'],
    [new RemoteRefusedError(413), 'remote-refused', 'The remote refused the request (413).'],
    [new RemoteBadResponseError(), 'remote-bad-response', 'The remote answered with something unexpected.'],
  ])('given %o, when created, then has its code and message', (error, code, message) => {
    // Assert
    expect(error).toBeInstanceOf(MosaicError);
    expect(error.code).toBe(code);
    expect(error.message).toBe(message);
  });

  it('given a conflict, when created, then names the current revision', () => {
    // Act
    const error = new RemoteConflictError(null);

    // Assert
    expect(error.currentRevision).toBeNull();
  });

  it('given a refusal, when created, then keeps the status and the server messages', () => {
    // Act
    const error = new RemoteRefusedError(429, ['Too many requests.']);

    // Assert
    expect(error.status).toBe(429);
    expect(error.serverErrors).toEqual(['Too many requests.']);
    expect(error.retryAfterSeconds).toBeNull();
  });

  it('given a refusal that says how long to wait, when created, then keeps the wait', () => {
    // Act
    const error = new RemoteRefusedError(429, [], 30);

    // Assert
    expect(error.retryAfterSeconds).toBe(30);
  });
});
