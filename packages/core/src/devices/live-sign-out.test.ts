import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LiveConnection, LiveConnectionState, LiveMessage, Unsubscribe } from '../remotes/live-connection';
import { FakeLiveConnection } from '../testing/fake-live-connection';
import { LiveSignOut, sessionEndReasonOf } from './live-sign-out';

/** A live connection whose start fails as the hub refuses it, as many times as asked. */
class RefusedConnection implements LiveConnection {
  starts = 0;
  private readonly inner = new FakeLiveConnection();

  constructor(
    private readonly failures: number,
    private readonly statusCode: number | undefined,
  ) {}

  get state(): LiveConnectionState {
    return this.inner.state;
  }

  start(): Promise<void> {
    this.starts += 1;
    if (this.starts <= this.failures) {
      this.inner.setState('disconnected');
      return Promise.reject(Object.assign(new Error('refused'), { statusCode: this.statusCode }));
    }
    return this.inner.start();
  }

  stop(): Promise<void> {
    return this.inner.stop();
  }

  emit(message: LiveMessage, payload: unknown): void {
    this.inner.emit(message, payload);
  }

  on(message: LiveMessage, handler: (payload: unknown) => void): Unsubscribe {
    return this.inner.on(message, handler);
  }

  onStateChange(handler: (state: LiveConnectionState) => void): Unsubscribe {
    return this.inner.onStateChange(handler);
  }
}

function sessions() {
  return {
    end: vi.fn(() => Promise.resolve()),
    renew: vi.fn(() => Promise.reject(new Error('ended'))),
  };
}

describe('LiveSignOut', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('given the device connected, when the hub says it was removed, then its session ends as removed', async () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const session = sessions();
    const live = new LiveSignOut({ connection, sessions: session });
    live.start();
    await vi.runOnlyPendingTimersAsync();

    // Act
    connection.emit('DeviceSignedOut', { reason: 'DeviceRemoved' });

    // Assert
    expect(connection.state).toBe('connected');
    expect(session.end).toHaveBeenCalledWith('removed');
  });

  it('given the device connected, when the hub says the account closed, then its session ends as closed', () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const session = sessions();
    new LiveSignOut({ connection, sessions: session }).start();

    // Act
    connection.emit('DeviceSignedOut', { reason: 'AccountClosed' });

    // Assert
    expect(session.end).toHaveBeenCalledWith('account-closed');
  });

  it.each([
    [{ reason: 'DeviceRemoved' }, 'removed'],
    [{ reason: 'AccountClosed' }, 'account-closed'],
    [{ reason: 'Other' }, 'ended'],
    [null, 'ended'],
    ['DeviceRemoved', 'ended'],
  ])('given the payload %j, when its reason is read, then it is %s', (payload, reason) => {
    // Act
    const read = sessionEndReasonOf(payload);

    // Assert
    expect(read).toBe(reason);
  });

  it('given the hub refuses the access token, when the device connects, then a renewal checks whether the session ended', async () => {
    // Arrange: removed while it was offline, the device finds out at its renewal (AF-03).
    const connection = new RefusedConnection(1, 401);
    const session = sessions();

    // Act
    new LiveSignOut({ connection, sessions: session }).start();
    await vi.advanceTimersByTimeAsync(0);

    // Assert
    expect(session.renew).toHaveBeenCalledOnce();
    expect(session.end).not.toHaveBeenCalled();
  });

  it('given the server cannot be reached, when the device connects, then it tries again later without renewing', async () => {
    // Arrange
    const connection = new RefusedConnection(1, undefined);
    const session = sessions();
    new LiveSignOut({ connection, sessions: session, retryMs: 1000 }).start();
    await vi.advanceTimersByTimeAsync(0);

    // Act
    await vi.advanceTimersByTimeAsync(1000);

    // Assert
    expect(connection.starts).toBe(2);
    expect(connection.state).toBe('connected');
    expect(session.renew).not.toHaveBeenCalled();
  });

  it('given the connection dropped for good, when the retry comes, then it connects again', async () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const start = vi.spyOn(connection, 'start');
    new LiveSignOut({ connection, sessions: sessions(), retryMs: 1000 }).start();
    await vi.advanceTimersByTimeAsync(0);

    // Act
    connection.setState('disconnected');
    await vi.advanceTimersByTimeAsync(1000);

    // Assert
    expect(start).toHaveBeenCalledTimes(2);
    expect(connection.state).toBe('connected');
  });

  it('given it stopped, when the hub would have said anything or the retry would have come, then nothing happens', async () => {
    // Arrange
    const connection = new RefusedConnection(1, undefined);
    const session = sessions();
    const live = new LiveSignOut({ connection, sessions: session, retryMs: 1000 });
    live.start();
    await vi.advanceTimersByTimeAsync(0);

    // Act
    await live.stop();
    connection.emit('DeviceSignedOut', { reason: 'DeviceRemoved' });
    await vi.advanceTimersByTimeAsync(5000);

    // Assert
    expect(connection.starts).toBe(1);
    expect(connection.state).toBe('disconnected');
    expect(session.end).not.toHaveBeenCalled();
  });

  it('given it started, when it is started again, then it connects once', async () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const start = vi.spyOn(connection, 'start');
    const live = new LiveSignOut({ connection, sessions: sessions() });

    // Act
    live.start();
    live.start();
    await vi.advanceTimersByTimeAsync(0);

    // Assert
    expect(start).toHaveBeenCalledOnce();
  });
});
