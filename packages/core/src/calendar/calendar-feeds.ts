import { eq, notInArray } from 'drizzle-orm';

import type { RecordStore } from '../storage/record-store';
import { calendarFeed } from '../storage/schema';

// The subscribed calendars' feeds on this device (UC-43, §4.13 SubscribedEvent): its own cache, never synced, in the
// device's records (the browser's SQLite on OPFS for the web version). Each row keeps a subscription's feed as last
// fetched and how its last refresh went, so a failed refresh keeps the events, marked possibly out of date (AF-05). A
// subscription removed takes its feed with it (UC-44).

/** A subscription's feed as this device holds it. */
export interface CachedFeed {
  subscriptionId: string;
  /** The feed's text as last fetched; null while never fetched here. */
  feed: string | null;
  refreshedAt: number | null;
  /** When the last refresh failed; null when it succeeded. */
  failedAt: number | null;
  /** Why it failed: the error's code. */
  failure: string | null;
}

/** Where a device keeps its feeds. */
export interface CalendarFeedCache {
  all(): Promise<CachedFeed[]>;
  /** The feed `text` fetched at `at`, any failure before it forgotten. */
  fetched(subscriptionId: string, text: string, at: number): Promise<void>;
  /** A refresh failed at `at` for `failure`: the feed fetched before stays. */
  failed(subscriptionId: string, failure: string, at: number): Promise<void>;
  /** Forgets the feed of `subscriptionId`: it was removed (UC-44). */
  forget(subscriptionId: string): Promise<void>;
  /** Forgets the feeds of every subscription but `kept`. */
  keepOnly(kept: readonly string[]): Promise<void>;
  /** Forgets every feed: at sign-out. */
  clear(): Promise<void>;
}

/** The feeds in the device's records. */
export class RecordStoreCalendarFeeds implements CalendarFeedCache {
  constructor(private readonly store: RecordStore) {}

  async all(): Promise<CachedFeed[]> {
    return this.store.db.select().from(calendarFeed);
  }

  async fetched(subscriptionId: string, text: string, at: number): Promise<void> {
    const row = { feed: text, refreshedAt: at, failedAt: null, failure: null };
    await this.store.db
      .insert(calendarFeed)
      .values({ subscriptionId, ...row })
      .onConflictDoUpdate({ target: calendarFeed.subscriptionId, set: row });
  }

  async failed(subscriptionId: string, failure: string, at: number): Promise<void> {
    await this.store.db
      .insert(calendarFeed)
      .values({ subscriptionId, failedAt: at, failure })
      .onConflictDoUpdate({ target: calendarFeed.subscriptionId, set: { failedAt: at, failure } });
  }

  async forget(subscriptionId: string): Promise<void> {
    await this.store.db.delete(calendarFeed).where(eq(calendarFeed.subscriptionId, subscriptionId));
  }

  async keepOnly(kept: readonly string[]): Promise<void> {
    await (kept.length === 0
      ? this.store.db.delete(calendarFeed)
      : this.store.db.delete(calendarFeed).where(notInArray(calendarFeed.subscriptionId, [...kept])));
  }

  async clear(): Promise<void> {
    await this.store.db.delete(calendarFeed);
  }

  /** The feed of `subscriptionId`; null without one. */
  async one(subscriptionId: string): Promise<CachedFeed | null> {
    const rows = await this.store.db
      .select()
      .from(calendarFeed)
      .where(eq(calendarFeed.subscriptionId, subscriptionId))
      .limit(1);
    return rows[0] ?? null;
  }
}
