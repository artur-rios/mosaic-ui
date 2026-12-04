import { HubConnectionBuilder, HubConnectionState } from '@microsoft/signalr';

import type { LiveConnection, LiveConnectionState, LiveMessage, Unsubscribe } from '../live-connection';

/** The part of SignalR's HubConnection the live connection uses, so tests can stand in for the hub. */
export interface HubConnectionLike {
  readonly state: HubConnectionState;
  start(): Promise<void>;
  stop(): Promise<void>;
  on(method: string, handler: (...args: unknown[]) => void): void;
  off(method: string, handler: (...args: unknown[]) => void): void;
  onclose(callback: (error?: Error) => void): void;
  onreconnecting(callback: (error?: Error) => void): void;
  onreconnected(callback: (connectionId?: string) => void): void;
}

export type HubConnectionFactory = (url: string, accessTokenFactory: () => Promise<string>) => HubConnectionLike;

export interface ServerLiveConnectionOptions {
  baseUrl: string;
  /** The device session's access token, or null when the device is not signed in. */
  accessToken: () => Promise<string | null>;
  build?: HubConnectionFactory;
}

/** The sync hub's address on a server (System Requirements Document §5.8). */
export function syncHubUrl(baseUrl: string): string {
  return new URL('hubs/sync', baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).href;
}

const buildSignalRConnection: HubConnectionFactory = (url, accessTokenFactory) =>
  new HubConnectionBuilder().withUrl(url, { accessTokenFactory }).withAutomaticReconnect().build();

/**
 * The live connection to a Mosaic server's sync hub, through SignalR: authenticated by the device session's
 * access token (the hub refuses a connection without one), reconnecting on its own after a drop.
 */
export function createServerLiveConnection(options: ServerLiveConnectionOptions): LiveConnection {
  const build = options.build ?? buildSignalRConnection;
  const hub = build(syncHubUrl(options.baseUrl), async () => (await options.accessToken()) ?? '');
  const stateHandlers = new Set<(state: LiveConnectionState) => void>();
  let state: LiveConnectionState = 'disconnected';

  const setState = (next: LiveConnectionState) => {
    state = next;
    for (const handler of stateHandlers) {
      handler(next);
    }
  };

  hub.onreconnecting(() => {
    setState('reconnecting');
  });
  hub.onreconnected(() => {
    setState('connected');
  });
  hub.onclose(() => {
    setState('disconnected');
  });

  return {
    get state() {
      return state;
    },
    async start() {
      setState('connecting');
      try {
        await hub.start();
      } catch (error) {
        setState('disconnected');
        throw error;
      }
      setState('connected');
    },
    stop: () => hub.stop(),
    on(message: LiveMessage, handler: (payload: unknown) => void): Unsubscribe {
      const listener = (payload: unknown) => {
        handler(payload);
      };
      hub.on(message, listener);
      return () => {
        hub.off(message, listener);
      };
    },
    onStateChange(handler) {
      stateHandlers.add(handler);
      return () => stateHandlers.delete(handler);
    },
  };
}
