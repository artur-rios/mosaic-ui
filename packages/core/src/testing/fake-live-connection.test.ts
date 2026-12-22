import { describe, expect, it, vi } from 'vitest';

import { FakeLiveConnection } from './fake-live-connection';

describe('FakeLiveConnection', () => {
  it('given a new connection, when started and stopped, then reports each state', async () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const states: string[] = [];
    connection.onStateChange((state) => states.push(state));

    // Act
    const initial = connection.state;
    await connection.start();
    const started = connection.state;
    await connection.stop();

    // Assert
    expect(initial).toBe('disconnected');
    expect(started).toBe('connected');
    expect(connection.state).toBe('disconnected');
    expect(states).toEqual(['connecting', 'connected', 'disconnected']);
  });

  it('given a handler for a message, when the message arrives, then the handler gets its payload', () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const handler = vi.fn();
    connection.on('ItemsChanged', handler);

    // Act
    connection.emit('ItemsChanged', { items: [{ itemId: 'item-1', revision: '7' }] });
    connection.emit('KeysChanged', {});

    // Assert
    expect(handler).toHaveBeenCalledExactlyOnceWith({ items: [{ itemId: 'item-1', revision: '7' }] });
  });

  it('given handlers, when unsubscribed, then they get nothing more', () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const messageHandler = vi.fn();
    const stateHandler = vi.fn();
    const offMessage = connection.on('DeviceSignedOut', messageHandler);
    const offState = connection.onStateChange(stateHandler);

    // Act
    offMessage();
    offState();
    connection.emit('DeviceSignedOut', undefined);
    connection.setState('reconnecting');

    // Assert
    expect(messageHandler).not.toHaveBeenCalled();
    expect(stateHandler).not.toHaveBeenCalled();
    expect(connection.state).toBe('reconnecting');
  });
});
