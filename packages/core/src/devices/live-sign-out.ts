import type { SessionEndReason } from '../accounts/device-sessions';
import type { LiveConnection, Unsubscribe } from '../remotes/live-connection';

/** How long the device waits before connecting again after the hub could not be reached or dropped it for good. */
export const DEFAULT_LIVE_RETRY_MS = 30_000;

/** Why the hub's `DeviceSignedOut` says the device was signed out (System Requirements Document §5.8). */
export function sessionEndReasonOf(payload: unknown): SessionEndReason {
  const reason = typeof payload === 'object' && payload !== null ? (payload as { reason?: unknown }).reason : undefined;
  switch (reason) {
    case 'DeviceRemoved':
      return 'removed';
    case 'AccountClosed':
      return 'account-closed';
    default:
      return 'ended';
  }
}

export interface LiveSignOutOptions {
  /** The live connection to the server's sync hub. */
  connection: LiveConnection;
  /** The device's session: ended when the hub says so, renewed when the hub refuses its access token. */
  sessions: { end: (reason: SessionEndReason) => Promise<void>; renew: () => Promise<unknown> };
  retryMs?: number;
}

function refusedToken(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { statusCode?: unknown }).statusCode === 401;
}

/**
 * Keeps a signed-in device connected live to its server and signs it out when the server says so (UC-14 step 5, UC-08
 * step 5, FR-DV-03): on `DeviceSignedOut` the session ends at once, which removes its tokens, its keys and the account
 * data it kept, as a renewal that finds the session ended does. When the hub refuses the access token, the session may
 * have ended while the device was offline, so it is renewed: a renewal that finds it ended does the same. When the hub
 * cannot be reached, or drops the device after its own reconnection attempts, the device connects again later.
 */
export class LiveSignOut {
  private readonly retryMs: number;
  private started = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private subscriptions: Unsubscribe[] = [];

  constructor(private readonly options: LiveSignOutOptions) {
    this.retryMs = options.retryMs ?? DEFAULT_LIVE_RETRY_MS;
  }

  /** Connects, and keeps connecting until stopped; starting again changes nothing. */
  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    const { connection, sessions } = this.options;
    this.subscriptions = [
      connection.on('DeviceSignedOut', (payload) => {
        void sessions.end(sessionEndReasonOf(payload)).catch(() => undefined);
      }),
      connection.onStateChange((state) => {
        if (state === 'disconnected') {
          this.retryLater();
        }
      }),
    ];
    this.connect();
  }

  /** Disconnects, and stops connecting again. */
  async stop(): Promise<void> {
    this.started = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const unsubscribe of this.subscriptions.splice(0)) {
      unsubscribe();
    }
    await this.options.connection.stop().catch(() => undefined);
  }

  private connect(): void {
    this.options.connection.start().catch((error: unknown) => {
      if (refusedToken(error)) {
        // A renewal that finds the session ended removes it and tells the app; one that renews it lets the retry work.
        void this.options.sessions.renew().catch(() => undefined);
      }
      this.retryLater();
    });
  }

  private retryLater(): void {
    if (!this.started || this.timer !== undefined) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.started && this.options.connection.state === 'disconnected') {
        this.connect();
      }
    }, this.retryMs);
  }
}
