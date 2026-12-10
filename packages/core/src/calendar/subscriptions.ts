import { MosaicError } from '../errors';
import { systemClock, type Clock } from '../platform/clock';
import type { ItemChangeInput } from '../sync/sync-engine';
import type { LocalItem } from '../sync/sync-items';
import { randomUuid } from '../vault/content-keys';
import { AGENT_CANNOT_USE_CALENDAR } from '../vault/project-content-keys';
import { feedOccurrencesBetween, parseFeed, type ParsedFeed, type SubscribedOccurrence } from './calendar-feed';
import type { CachedFeed, CalendarFeedCache } from './calendar-feeds';
import { deviceTimeZone } from './event-time';
import { checkFeedAddress, type CalendarFeedSource } from './feed-sources';
import {
  CALENDAR_COLORS,
  isCalendarColor,
  MAX_SUBSCRIPTION_NAME_LENGTH,
  readSubscriptionRecord,
  SUBSCRIPTION_KIND,
  writeSubscriptionRecord,
  type CalendarColor,
  type SubscriptionRecord,
} from './subscription-records';

// The subscribed calendars (UC-43, FR-CA-08 to FR-CA-10): each a record of the vault (subscription-records.ts), synced
// and encrypted, whose events every device fetches and caches on its own (calendar-feeds.ts), never synced. Adding one
// fetches and parses its feed first, and saves nothing when either fails (AF-03); a later refresh that fails keeps the
// feed fetched before, marked possibly out of date with the time of the last good refresh (AF-05). Its events are read
// for the days the calendar shows and are never edited (FR-CA-10).
//
// The calendar is a full device's (§7): an agent device, which holds no personal key, is refused.

/** A subscription's name is empty. */
export class SubscriptionNameRequiredError extends MosaicError {
  readonly field = 'name';

  constructor() {
    super('subscription-name-required', 'A subscribed calendar needs a name.');
  }
}

/** A subscription's name is longer than 100 characters. */
export class SubscriptionNameTooLongError extends MosaicError {
  readonly field = 'name';

  constructor() {
    super(
      'subscription-name-too-long',
      `A subscribed calendar's name has at most ${String(MAX_SUBSCRIPTION_NAME_LENGTH)} characters.`,
    );
  }
}

/** The color is none of the palette's. */
export class CalendarColorInvalidError extends MosaicError {
  readonly field = 'color';

  constructor() {
    super('calendar-color-invalid', `A subscribed calendar's color is one of: ${CALENDAR_COLORS.join(', ')}.`);
  }
}

/** No subscription has that id, or name. */
export class SubscriptionNotFoundError extends MosaicError {
  constructor() {
    super('subscription-not-found', 'No subscribed calendar has that id or name: see `mosaic calendar subscriptions`.');
  }
}

/** The start of an id, or a name, given is several subscriptions'. */
export class SubscriptionAmbiguousError extends MosaicError {
  constructor(given: string, count: number) {
    super('subscription-ambiguous', `${String(count)} subscribed calendars match “${given}”: give more of the id.`);
  }
}

/** A subscribed calendar, and how its feed is on this device. */
export interface CalendarSubscription {
  id: string;
  name: string;
  /** Its private address: a secret, shown only when asked. */
  address: string;
  color: CalendarColor;
  createdAt: Date;
  /** Whether this device holds its feed. */
  fetched: boolean;
  /** When this device last fetched its feed; null while never. */
  refreshedAt: Date | null;
  /** When its last refresh failed; null when it succeeded. */
  failedAt: Date | null;
  /** Why it failed: the error's code. */
  failure: string | null;
  /** Whether the events shown may be out of date: the last refresh failed (AF-05). */
  outOfDate: boolean;
}

/** An occurrence of a subscribed calendar's event, with its calendar. */
export interface SubscribedEventOccurrence extends SubscribedOccurrence {
  subscription: { id: string; name: string; color: CalendarColor; outOfDate: boolean; refreshedAt: Date | null };
}

/** A subscription, as the User gives it (UC-43 step 1). */
export interface SubscribeInput {
  name: string;
  address: string;
  /** A color of the palette: the first one no subscription has yet when absent. */
  color?: string | null;
}

/** How a subscription's refresh went: it as it is now, and the error, null when it succeeded. */
export interface SubscriptionRefresh {
  subscription: CalendarSubscription;
  error: Error | null;
}

export interface CalendarSubscriptionsOptions {
  items: () => Promise<{ ofKind(kind: string): Promise<LocalItem[]> }>;
  /** What saves the subscriptions: the SyncEngine. */
  sync: { save(change: ItemChangeInput): Promise<LocalItem> };
  /** Refuses an agent device what it may not do (§7): ProjectContentKeys. */
  keys: { requireFullDevice(refusal: string): Promise<void> };
  /** This device's cache of the feeds. */
  feeds: () => Promise<CalendarFeedCache>;
  /** Where feeds come from: directly, or through the server's pass-through on the web. */
  source: () => CalendarFeedSource;
  clock?: Clock;
  /** The time zone of the device's clock: its own when absent. */
  timeZone?: string | (() => string | undefined);
  newId?: () => string;
}

interface Held {
  item: LocalItem;
  record: SubscriptionRecord;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function checkName(name: string): string {
  const kept = name.trim();
  if (kept === '') {
    throw new SubscriptionNameRequiredError();
  }
  if (Array.from(kept).length > MAX_SUBSCRIPTION_NAME_LENGTH) {
    throw new SubscriptionNameTooLongError();
  }
  return kept;
}

const codeOf = (error: unknown): string => (error instanceof MosaicError ? error.code : 'calendar-feed-unreachable');

/** The vault's subscribed calendars, and their events on this device (UC-43). */
export class CalendarSubscriptions {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private refreshing: Promise<unknown> = Promise.resolve();
  /** Each feed parsed once for each time it was fetched. */
  private readonly parsed = new Map<string, { refreshedAt: number; feed: ParsedFeed | null }>();

  constructor(private readonly options: CalendarSubscriptionsOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
  }

  /** Whether feeds pass through the Mosaic server (the web version): the app says so before one is added (FR-CA-12). */
  get throughServer(): boolean {
    return this.options.source().throughServer;
  }

  private zone(): string {
    const { timeZone } = this.options;
    return (typeof timeZone === 'function' ? timeZone() : timeZone) ?? deviceTimeZone();
  }

  /** Runs `work` once every fetch before it ended, so two refreshes never write one feed at once. */
  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.refreshing.then(work, work);
    this.refreshing = next.catch(() => undefined);
    return next;
  }

  /** The subscriptions, by name, with how their feeds are on this device. */
  async list(): Promise<CalendarSubscription[]> {
    const cached = await this.cached();
    return (await this.held()).map((each) => this.subscriptionOf(each, cached.get(each.item.itemId)));
  }

  /** The subscription `given` names: its id, the start of it, or its name, in any case. */
  async find(given: string): Promise<CalendarSubscription> {
    const wanted = given.trim().toLowerCase();
    const all = await this.list();
    const exact = all.filter((each) => each.id.toLowerCase() === wanted || each.name.toLowerCase() === wanted);
    const found = exact.length > 0 ? exact : all.filter((each) => each.id.toLowerCase().startsWith(wanted));
    const [only] = found;
    if (wanted === '' || only === undefined) {
      throw new SubscriptionNotFoundError();
    }
    if (found.length > 1) {
      throw new SubscriptionAmbiguousError(given.trim(), found.length);
    }
    return only;
  }

  /** The first color of the palette no subscription has yet; the first again once all are taken. */
  async nextColor(): Promise<CalendarColor> {
    const taken = new Set((await this.held()).map(({ record }) => record.color));
    return CALENDAR_COLORS.find((color) => !taken.has(color)) ?? CALENDAR_COLORS[0];
  }

  /**
   * Subscribes to a calendar (UC-43 steps 1 to 4, FR-CA-08): its name (at most 100 characters), its `http` or `https`
   * address (AF-01) and a color of the palette, the next one free when absent. The feed is fetched, directly or through
   * the server, and parsed; only then is the subscription saved, encrypted with the personal key, and the feed cached.
   * A feed that cannot be fetched (CalendarFeedError) or read (FeedNotCalendarError, FeedTooManyEventsError) saves
   * nothing (AF-03, AF-04). AgentDeviceRefusedError on an agent device (§7).
   */
  async subscribe(input: SubscribeInput): Promise<CalendarSubscription> {
    await this.options.keys.requireFullDevice(AGENT_CANNOT_USE_CALENDAR);
    const name = checkName(input.name);
    if (input.color != null && !isCalendarColor(input.color)) {
      throw new CalendarColorInvalidError();
    }
    const address = checkFeedAddress(input.address);
    const color = input.color ?? (await this.nextColor());
    const text = await this.options.source().fetch(address);
    const feed = parseFeed(text);
    const now = this.clock.now().getTime();
    const record: SubscriptionRecord = { name, address, color, createdAt: now };
    const item = await this.options.sync.save({
      itemId: this.newId(),
      kind: SUBSCRIPTION_KIND,
      name: SUBSCRIPTION_KIND,
      body: writeSubscriptionRecord(record, now),
    });
    const cache = await this.options.feeds();
    await cache.fetched(item.itemId, text, now);
    this.parsed.set(item.itemId, { refreshedAt: now, feed });
    const row: CachedFeed = {
      subscriptionId: item.itemId,
      feed: text,
      refreshedAt: now,
      failedAt: null,
      failure: null,
    };
    return this.subscriptionOf({ item, record: readSubscriptionRecord(item.body) ?? record }, row);
  }

  /**
   * Refreshes the feed of the subscription `id`, or of every one (UC-43 step 5, FR-CA-09): fetched and parsed again and
   * cached, or, when that fails, the feed fetched before kept and marked possibly out of date (AF-05). Answers how each
   * went, by name; a subscription gone from the vault takes its feed with it. SubscriptionNotFoundError for an `id` no
   * subscription has.
   */
  refresh(id?: string): Promise<SubscriptionRefresh[]> {
    return this.oneAtATime(async () => {
      const held = await this.held();
      const cache = await this.options.feeds();
      if (id === undefined) {
        await cache.keepOnly(held.map(({ item }) => item.itemId));
      }
      const chosen = id === undefined ? held : held.filter(({ item }) => item.itemId === id);
      if (id !== undefined && chosen.length === 0) {
        throw new SubscriptionNotFoundError();
      }
      return this.refreshAll(chosen, cache);
    });
  }

  /** Refreshes the subscriptions this device never fetched: those another device added, once sync brings them. */
  refreshNew(): Promise<SubscriptionRefresh[]> {
    return this.oneAtATime(async () => {
      const cache = await this.options.feeds();
      const known = new Set((await cache.all()).map(({ subscriptionId }) => subscriptionId));
      return this.refreshAll(
        (await this.held()).filter(({ item }) => !known.has(item.itemId)),
        cache,
      );
    });
  }

  /**
   * Refreshes the subscriptions this device never fetched, and those whose last refresh, good or failed, is older than
   * `maxAgeMs`: what a command that does not stay open (the CLI's `mosaic calendar`) runs before it reads them, so a
   * feed is fetched at most as often as an open app fetches it.
   */
  refreshDue(maxAgeMs: number): Promise<SubscriptionRefresh[]> {
    return this.oneAtATime(async () => {
      const cache = await this.options.feeds();
      const since = this.clock.now().getTime() - maxAgeMs;
      const rows = new Map((await cache.all()).map((row) => [row.subscriptionId, row]));
      const due = (await this.held()).filter(({ item }) => {
        const row = rows.get(item.itemId);
        return row === undefined || Math.max(row.refreshedAt ?? 0, row.failedAt ?? 0) <= since;
      });
      return this.refreshAll(due, cache);
    });
  }

  private async refreshAll(chosen: Held[], cache: CalendarFeedCache): Promise<SubscriptionRefresh[]> {
    const errors = new Map<string, Error>();
    for (const { item, record } of chosen) {
      try {
        const text = await this.options.source().fetch(record.address);
        const feed = parseFeed(text);
        const now = this.clock.now().getTime();
        await cache.fetched(item.itemId, text, now);
        this.parsed.set(item.itemId, { refreshedAt: now, feed });
      } catch (error) {
        errors.set(item.itemId, error instanceof Error ? error : new Error(String(error)));
        await cache.failed(item.itemId, codeOf(error), this.clock.now().getTime());
      }
    }
    const cached = await this.cached();
    return chosen.map((each) => ({
      subscription: this.subscriptionOf(each, cached.get(each.item.itemId)),
      error: errors.get(each.item.itemId) ?? null,
    }));
  }

  /**
   * The occurrences of the subscribed calendars' events on the days from `from` to `to` (YYYY-MM-DD, both included, on
   * this device's calendar), each with its calendar, from this device's cache (FR-CA-09); those of a subscription not
   * fetched here yet are not there.
   */
  async between(from: string, to: string): Promise<SubscribedEventOccurrence[]> {
    const zone = this.zone();
    const cached = await this.cached();
    const occurrences: SubscribedEventOccurrence[] = [];
    for (const held of await this.held()) {
      const row = cached.get(held.item.itemId);
      const feed = this.feedOf(row);
      if (feed === null || row === undefined) {
        continue;
      }
      const { id, name, color, outOfDate, refreshedAt } = this.subscriptionOf(held, row);
      for (const occurrence of feedOccurrencesBetween(feed, from, to, zone)) {
        occurrences.push({ ...occurrence, subscription: { id, name, color, outOfDate, refreshedAt } });
      }
    }
    return occurrences;
  }

  /** Forgets every feed this device holds: at sign-out. */
  async clear(): Promise<void> {
    this.parsed.clear();
    await (await this.options.feeds()).clear();
  }

  /** The feed `row` holds, parsed once for each time it was fetched; null without one, or one that no longer reads. */
  private feedOf(row: CachedFeed | undefined): ParsedFeed | null {
    if (row?.feed == null || row.refreshedAt === null) {
      return null;
    }
    const known = this.parsed.get(row.subscriptionId);
    if (known?.refreshedAt === row.refreshedAt) {
      return known.feed;
    }
    let feed: ParsedFeed | null;
    try {
      feed = parseFeed(row.feed);
    } catch {
      feed = null;
    }
    this.parsed.set(row.subscriptionId, { refreshedAt: row.refreshedAt, feed });
    return feed;
  }

  private async cached(): Promise<Map<string, CachedFeed>> {
    return new Map((await (await this.options.feeds()).all()).map((row) => [row.subscriptionId, row]));
  }

  /** The subscriptions out of the Trash this version reads, by name. */
  private async held(): Promise<Held[]> {
    const held: Held[] = [];
    for (const item of await (await this.options.items()).ofKind(SUBSCRIPTION_KIND)) {
      const record = item.trashedAt === null && item.deleting !== true ? readSubscriptionRecord(item.body) : null;
      if (record !== null) {
        held.push({ item, record });
      }
    }
    return held.sort(
      (a, b) =>
        byText(a.record.name.toLowerCase(), b.record.name.toLowerCase()) || byText(a.item.itemId, b.item.itemId),
    );
  }

  private subscriptionOf({ item, record }: Held, row: CachedFeed | undefined): CalendarSubscription {
    const refreshedAt = row?.refreshedAt ?? null;
    const failedAt = row?.failedAt ?? null;
    return {
      id: item.itemId,
      name: record.name,
      address: record.address,
      color: isCalendarColor(record.color) ? record.color : CALENDAR_COLORS[0],
      createdAt: new Date(record.createdAt),
      fetched: row?.feed != null,
      refreshedAt: refreshedAt === null ? null : new Date(refreshedAt),
      failedAt: failedAt === null ? null : new Date(failedAt),
      failure: row?.failure ?? null,
      outOfDate: failedAt !== null,
    };
  }
}
