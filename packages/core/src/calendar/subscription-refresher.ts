import type { SubscriptionRefresh } from './subscriptions';

// When a device refreshes its subscribed calendars (UC-43 step 5, FR-CA-09; the owner's decision of 2026-12-10): when
// the app starts (or the device signs in), every 30 minutes while it is open, and when the User asks (the calendar's
// Refresh, `mosaic calendar refresh`); and a subscription another device added, once sync brings it. Nothing refreshes
// while the app is closed, on Android as elsewhere: no background task is scheduled.

/** How often an open app refreshes its subscribed calendars. */
export const REFRESH_INTERVAL_MS = 30 * 60_000;

export interface SubscriptionRefresherOptions {
  subscriptions: () => {
    refresh(): Promise<SubscriptionRefresh[]>;
    refreshNew(): Promise<SubscriptionRefresh[]>;
  };
  /** Runs `run` every `ms` milliseconds; answers what stops it. An interval by default. */
  every?: (run: () => void, ms: number) => () => void;
  /** Told after each refresh, how it went: the calendar reads its entries again. */
  onRefreshed?: (results: SubscriptionRefresh[]) => void;
}

function interval(run: () => void, ms: number): () => void {
  const handle = setInterval(run, ms);
  return () => {
    clearInterval(handle);
  };
}

/** Refreshes the subscribed calendars while the device is signed in and the app open. */
export class SubscriptionRefresher {
  private stopTimer: (() => void) | null = null;
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly options: SubscriptionRefresherOptions) {}

  /** The device is signed in, the app open: every subscription is refreshed now, then every 30 minutes. */
  async start(): Promise<void> {
    this.stopTimer ??= (this.options.every ?? interval)(() => {
      void this.run((subscriptions) => subscriptions.refresh());
    }, REFRESH_INTERVAL_MS);
    await this.run((subscriptions) => subscriptions.refresh());
  }

  /** Sync brought changes: the subscriptions never fetched on this device are fetched. */
  async changed(): Promise<void> {
    if (this.stopTimer !== null) {
      await this.run((subscriptions) => subscriptions.refreshNew());
    }
  }

  /** The device is signed out: nothing more is refreshed. */
  stop(): void {
    this.stopTimer?.();
    this.stopTimer = null;
  }

  /** Waits for the refreshes started so far. */
  idle(): Promise<void> {
    return this.running;
  }

  private run(
    refresh: (
      subscriptions: ReturnType<SubscriptionRefresherOptions['subscriptions']>,
    ) => Promise<SubscriptionRefresh[]>,
  ): Promise<void> {
    const next = this.running.then(async () => {
      try {
        const results = await refresh(this.options.subscriptions());
        this.options.onRefreshed?.(results);
      } catch {
        // A refresh that cannot run now (records closed, the vault locked) runs again at the next time.
      }
    });
    this.running = next;
    return next;
  }
}
