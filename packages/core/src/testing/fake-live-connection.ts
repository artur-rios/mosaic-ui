import type { LiveConnection, LiveConnectionState, LiveMessage, Unsubscribe } from '../remotes/live-connection';

/** A LiveConnection driven by the test: it connects at once, and messages arrive when the test emits them. */
export class FakeLiveConnection implements LiveConnection {
  private current: LiveConnectionState = 'disconnected';
  private readonly messageHandlers = new Map<LiveMessage, Set<(payload: unknown) => void>>();
  private readonly stateHandlers = new Set<(state: LiveConnectionState) => void>();

  get state(): LiveConnectionState {
    return this.current;
  }

  start(): Promise<void> {
    this.setState('connecting');
    this.setState('connected');
    return Promise.resolve();
  }

  stop(): Promise<void> {
    this.setState('disconnected');
    return Promise.resolve();
  }

  on(message: LiveMessage, handler: (payload: unknown) => void): Unsubscribe {
    const handlers = this.messageHandlers.get(message) ?? new Set();
    handlers.add(handler);
    this.messageHandlers.set(message, handlers);
    return () => handlers.delete(handler);
  }

  onStateChange(handler: (state: LiveConnectionState) => void): Unsubscribe {
    this.stateHandlers.add(handler);
    return () => this.stateHandlers.delete(handler);
  }

  /** Delivers a message from the server to its handlers. */
  emit(message: LiveMessage, payload: unknown): void {
    for (const handler of this.messageHandlers.get(message) ?? []) {
      handler(payload);
    }
  }

  setState(state: LiveConnectionState): void {
    this.current = state;
    for (const handler of this.stateHandlers) {
      handler(state);
    }
  }
}
