import { HubConnectionState } from '@microsoft/signalr';
import { describe, expect, it, vi } from 'vitest';

import type { LiveConnectionState } from '../live-connection';
import { createServerLiveConnection, syncHubUrl, type HubConnectionLike } from './server-live-connection';

class FakeHub implements HubConnectionLike {
  state = HubConnectionState.Disconnected;
  readonly handlers = new Map<string, ((...args: unknown[]) => void)[]>();
  closed?: (error?: Error) => void;
  reconnecting?: (error?: Error) => void;
  reconnected?: (connectionId?: string) => void;

  start = vi.fn(() => {
    this.state = HubConnectionState.Connected;
    return Promise.resolve();
  });

  stop = vi.fn(() => {
    this.state = HubConnectionState.Disconnected;
    this.closed?.();
    return Promise.resolve();
  });

  on(method: string, handler: (...args: unknown[]) => void): void {
    this.handlers.set(method, [...(this.handlers.get(method) ?? []), handler]);
  }

  off(method: string, handler: (...args: unknown[]) => void): void {
    this.handlers.set(
      method,
      (this.handlers.get(method) ?? []).filter((existing) => existing !== handler),
    );
  }

  onclose(callback: (error?: Error) => void): void {
    this.closed = callback;
  }

  onreconnecting(callback: (error?: Error) => void): void {
    this.reconnecting = callback;
  }

  onreconnected(callback: (connectionId?: string) => void): void {
    this.reconnected = callback;
  }

  receive(method: string, ...args: unknown[]): void {
    for (const handler of this.handlers.get(method) ?? []) {
      handler(...args);
    }
  }
}

function connectionOverFakeHub() {
  const hub = new FakeHub();
  const build = vi.fn(() => hub);
  const accessToken = vi.fn(() => Promise.resolve('access-token'));
  const connection = createServerLiveConnection({ baseUrl: 'https://mosaic-api.example.net', accessToken, build });
  return { hub, build, accessToken, connection };
}

describe('syncHubUrl', () => {
  it.each([
    ['https://mosaic-api.example.net', 'https://mosaic-api.example.net/hubs/sync'],
    ['https://mosaic-api.example.net/', 'https://mosaic-api.example.net/hubs/sync'],
    ['https://example.net/mosaic', 'https://example.net/mosaic/hubs/sync'],
  ])('given the server %s, when the hub is addressed, then answers %s', (baseUrl, expected) => {
    // Act
    const url = syncHubUrl(baseUrl);

    // Assert
    expect(url).toBe(expected);
  });
});

describe('createServerLiveConnection', () => {
  it('given a server, when created, then builds a hub connection to its sync hub with the session token', async () => {
    // Arrange
    const { build, accessToken } = connectionOverFakeHub();

    // Act
    const [url, tokenFactory] = build.mock.calls[0] as unknown as [string, () => Promise<string>];
    const token = await tokenFactory();

    // Assert
    expect(url).toBe('https://mosaic-api.example.net/hubs/sync');
    expect(token).toBe('access-token');
    expect(accessToken).toHaveBeenCalledOnce();
  });

  it('given no session, when the hub asks for a token, then gets an empty one, which the server refuses', async () => {
    // Arrange
    const build = vi.fn(() => new FakeHub());
    createServerLiveConnection({
      baseUrl: 'https://mosaic-api.example.net',
      accessToken: () => Promise.resolve(null),
      build,
    });

    // Act
    const [, tokenFactory] = build.mock.calls[0] as unknown as [string, () => Promise<string>];

    // Assert
    expect(await tokenFactory()).toBe('');
  });

  it('given the default builder, when created, then makes a SignalR connection to the sync hub', () => {
    // Act
    const connection = createServerLiveConnection({
      baseUrl: 'https://mosaic-api.example.net',
      accessToken: () => Promise.resolve('access-token'),
    });

    // Assert
    expect(connection.state).toBe('disconnected');
  });

  it('given a fetch, when started, then reaches the hub through it with the session token, by long polling', async () => {
    // Arrange
    const sent: { url: string; init: RequestInit }[] = [];
    const connection = createServerLiveConnection({
      baseUrl: 'https://mosaic-api.example.net',
      accessToken: () => Promise.resolve('access-token'),
      fetch: (url, init) => {
        sent.push({ url, init });
        return Promise.resolve(new Response('', { status: 401, statusText: 'Unauthorized' }));
      },
    });

    // Act
    const act = connection.start();

    // Assert
    await expect(act).rejects.toThrow(/401/u);
    expect(sent[0]?.url).toMatch(/^https:\/\/mosaic-api\.example\.net\/hubs\/sync\/negotiate/u);
    expect(new Headers(sent[0]?.init.headers).get('authorization')).toBe('Bearer access-token');
  });

  it('given a connection, when started, stopped and dropped, then reports each state', async () => {
    // Arrange
    const { hub, connection } = connectionOverFakeHub();
    const states: LiveConnectionState[] = [];
    connection.onStateChange((state) => states.push(state));

    // Act
    await connection.start();
    hub.reconnecting?.(new Error('dropped'));
    hub.reconnected?.('id');
    await connection.stop();

    // Assert
    expect(states).toEqual(['connecting', 'connected', 'reconnecting', 'connected', 'disconnected']);
    expect(connection.state).toBe('disconnected');
  });

  it('given a connection that fails to start, when started, then rejects and reports disconnected', async () => {
    // Arrange
    const { hub, connection } = connectionOverFakeHub();
    hub.start.mockRejectedValueOnce(new Error('refused'));

    // Act
    const act = connection.start();

    // Assert
    await expect(act).rejects.toThrow('refused');
    expect(connection.state).toBe('disconnected');
  });

  it('given handlers, when the hub sends messages, then each gets its payload until it unsubscribes', () => {
    // Arrange
    const { hub, connection } = connectionOverFakeHub();
    const handler = vi.fn();
    const stateHandler = vi.fn();
    const off = connection.on('ItemsChanged', handler);
    const offState = connection.onStateChange(stateHandler);

    // Act
    hub.receive('ItemsChanged', { items: [] });
    off();
    offState();
    hub.receive('ItemsChanged', { items: ['late'] });
    hub.reconnecting?.();

    // Assert
    expect(handler).toHaveBeenCalledExactlyOnceWith({ items: [] });
    expect(stateHandler).not.toHaveBeenCalled();
  });
});
