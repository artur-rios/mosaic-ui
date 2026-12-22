import {
  CalendarSubscriptions,
  MosaicError,
  RecordStoreCalendarFeeds,
  type CalendarColor,
  type CalendarSubscription,
  type SubscriptionRefresh,
} from '@mosaic/core';

import { UsageError } from '../output';
import type { Services } from '../services';
import { requireVault, uploaded } from './note';
import { pulled } from './project';
import { openSync, type OpenedSync } from './sync';

type Warn = (code: string, message: string) => void;

const ACTION = 'use the calendar';

/**
 * A subscribed calendar in `mosaic calendar subscriptions --json` and the other subscription commands (UC-43): kept
 * within a major version (NFR-24). Its private address is a secret: given only with --show-address.
 */
export interface SubscriptionReport {
  id: string;
  name: string;
  color: CalendarColor;
  /** Whether this computer holds its events. */
  fetched: boolean;
  /** When this computer last fetched its feed, ISO 8601; null while never. */
  refreshedAt: string | null;
  /** Whether its events may be out of date: its last refresh failed (AF-05). */
  outOfDate: boolean;
  /** Why its last refresh failed: the error's code; null when it did not. */
  failure: string | null;
  address?: string;
}

export interface SubscribedReport {
  subscription: SubscriptionReport;
  /** Whether the subscription was uploaded: false when it waits for the next sync. */
  synced: boolean;
}

export interface SubscriptionsReport {
  subscriptions: SubscriptionReport[];
}

export interface SubscriptionsRefreshedReport {
  /** How each refresh went, by name: the error null when it succeeded. */
  refreshed: { subscription: SubscriptionReport; error: { code: string; message: string } | null }[];
}

/** `mosaic calendar unsubscribe --json`'s shape (UC-44): kept within a major version (NFR-24). */
export interface UnsubscribedReport {
  /** The subscription removed, as it was. */
  subscription: SubscriptionReport;
  /** Whether the removal was sent: false when it waits for the next sync. */
  synced: boolean;
}

export interface UnsubscribeOptions {
  /** The subscribed calendar: its name, its id or the start of it. */
  subscription: string;
  /** Remove without asking (FR-CL-10). */
  yes?: boolean;
  /** False with --no-input: nobody is asked, so --yes is needed. */
  input: boolean;
}

/** The person asked answered no: nothing was removed (UC-44 AF-01). */
export class SubscriptionRemovalCancelledError extends MosaicError {
  constructor() {
    super('subscription-removal-cancelled', 'Nothing was removed.');
  }
}

export interface SubscribeOptions {
  name: string;
  address: string;
  color?: string;
}

/** The vault's subscribed calendars over a command's sync, their feeds cached in the data folder. */
export function subscriptionsOver(opened: OpenedSync, services: Services): CalendarSubscriptions {
  return new CalendarSubscriptions({
    items: () => Promise.resolve(opened.items),
    sync: opened.engine,
    keys: opened.contentKeys,
    feeds: () => Promise.resolve(new RecordStoreCalendarFeeds(opened.folder.store)),
    source: services.feedSource,
  });
}

export function subscriptionReport(subscription: CalendarSubscription, showAddress = false): SubscriptionReport {
  return {
    id: subscription.id,
    name: subscription.name,
    color: subscription.color,
    fetched: subscription.fetched,
    refreshedAt: subscription.refreshedAt?.toISOString() ?? null,
    outOfDate: subscription.outOfDate,
    failure: subscription.failure,
    ...(showAddress ? { address: subscription.address } : {}),
  };
}

/** The warning a refresh that failed gives: the events kept are those fetched before, or none yet (AF-05). */
export function warnRefreshFailed(warn: Warn, { subscription, error }: SubscriptionRefresh): void {
  if (error === null) {
    return;
  }
  const kept =
    subscription.refreshedAt === null
      ? 'its events are not on this computer yet.'
      : `its events may be out of date: they are as fetched at ${subscription.refreshedAt.toISOString()}.`;
  warn(
    'calendar-subscription-out-of-date',
    `“${subscription.name}” could not be refreshed: ${error.message} Meanwhile ${kept}`,
  );
}

/** Runs `work` over the subscribed calendars after one sync, on a full device only (§7). */
async function overSubscriptions<T>(
  services: Services,
  warn: Warn,
  work: (subscriptions: CalendarSubscriptions, opened: OpenedSync) => Promise<T>,
): Promise<T> {
  const opened = await openSync(services, warn, 'sync the calendar');
  try {
    await requireVault(opened.storage, ACTION);
    await pulled(opened.engine, warn);
    return await work(subscriptionsOver(opened, services), opened);
  } finally {
    opened.close();
  }
}

/**
 * `mosaic calendar subscribe` (UC-43 steps 1 to 4, FR-CA-09, FR-CA-10): the calendar at --address, fetched directly
 * and read, then saved under --name in --color (the first one no subscription has yet by default) and uploaded. A name,
 * color or address that cannot be is refused before anything is fetched (AF-01, AF-02); a feed that cannot be fetched
 * or read saves nothing (AF-03, AF-04).
 */
export function subscribe(services: Services, warn: Warn, options: SubscribeOptions): Promise<SubscribedReport> {
  return overSubscriptions(services, warn, async (subscriptions, opened) => {
    const subscription = await subscriptions.subscribe({
      name: options.name,
      address: options.address,
      color: options.color ?? null,
    });
    return {
      subscription: subscriptionReport(subscription),
      synced: await uploaded(opened.engine, warn, 'added', 'subscription'),
    };
  });
}

/** `mosaic calendar subscriptions` (UC-43): the subscribed calendars after one sync, by name. */
export function subscriptions(
  services: Services,
  warn: Warn,
  options: { showAddress?: boolean },
): Promise<SubscriptionsReport> {
  return overSubscriptions(services, warn, async (all) => ({
    subscriptions: (await all.list()).map((each) => subscriptionReport(each, options.showAddress === true)),
  }));
}

/**
 * `mosaic calendar refresh` (UC-43 step 5): every subscribed calendar's feed fetched again after one sync, or the one
 * given by id or name. A refresh that fails keeps the events fetched before, marked possibly out of date, a warning
 * saying so (AF-05); the one given that fails is refused, saying why.
 */
export function refreshSubscriptions(
  services: Services,
  warn: Warn,
  options: { subscription?: string },
): Promise<SubscriptionsRefreshedReport> {
  return overSubscriptions(services, warn, async (subscriptions) => {
    const given = options.subscription === undefined ? undefined : (await subscriptions.find(options.subscription)).id;
    const results = await subscriptions.refresh(given);
    const failed = results.find(({ error }) => error !== null)?.error;
    if (given !== undefined && failed != null) {
      throw failed;
    }
    results.forEach((result) => {
      warnRefreshFailed(warn, result);
    });
    return {
      refreshed: [...results]
        .sort((a, b) => a.subscription.name.localeCompare(b.subscription.name))
        .map(({ subscription, error }) => ({
          subscription: subscriptionReport(subscription),
          error:
            error === null
              ? null
              : error instanceof MosaicError
                ? { code: error.code, message: error.message }
                : { code: 'calendar-feed-unreachable', message: "The calendar's server could not be reached." },
        })),
    };
  });
}

/**
 * Asks whether to remove `name` at a terminal (FR-CL-10): a removed subscription is deleted at once, not kept in the
 * Trash. Without a terminal, or with --no-input, fails naming --yes; an answer other than yes cancels (AF-01).
 */
async function confirmRemoval(services: Services, input: boolean, name: string): Promise<void> {
  if (!input || !services.terminal.interactive) {
    throw new UsageError(`Removing “${name}” asks you to confirm. Pass --yes to remove it without asking.`);
  }
  const answer = await services.terminal.ask(
    `Remove the subscribed calendar “${name}”? Its events leave the calendar on every device. It is not kept in the Trash, and cannot be restored: subscribe again to get it back. [y/N] `,
  );
  if (!/^y(es)?$/iu.test(answer.trim())) {
    throw new SubscriptionRemovalCancelledError();
  }
}

/**
 * `mosaic calendar unsubscribe` (UC-44, FR-CA-13): the subscribed calendar given by name, id or the start of it, removed
 * after one sync once a person at a terminal confirmed it, or with --yes; cancelled, nothing changes (AF-01). It is
 * deleted at once, never kept in the Trash (the owner's decision of 2026-12-10), its events and this computer's copy of
 * its feed with it; one sync then sends the deletion, and every other device removes it at its next sync. Unreachable,
 * the removal waits on this computer. An unknown subscription is refused, exit 2; an agent device, exit 8.
 */
export function unsubscribe(services: Services, warn: Warn, options: UnsubscribeOptions): Promise<UnsubscribedReport> {
  return overSubscriptions(services, warn, async (subscriptions, opened) => {
    const found = await subscriptions.find(options.subscription);
    if (options.yes !== true) {
      await confirmRemoval(services, options.input, found.name);
    }
    const removed = await subscriptions.unsubscribe(found.id);
    return {
      subscription: subscriptionReport(removed),
      synced: await uploaded(opened.engine, warn, 'removed', 'subscription'),
    };
  });
}

function stateOf(subscription: SubscriptionReport): string {
  if (subscription.refreshedAt === null) {
    return 'not fetched on this computer yet';
  }
  return subscription.outOfDate
    ? `possibly out of date: last refreshed ${subscription.refreshedAt}`
    : `refreshed ${subscription.refreshedAt}`;
}

export function formatSubscribed(report: SubscribedReport): string {
  const { name, color } = report.subscription;
  return report.synced
    ? `Subscribed to “${name}” (${color}), and uploaded the subscription.`
    : `Subscribed to “${name}” (${color}): the subscription uploads at the next sync.`;
}

export function formatSubscriptions(report: SubscriptionsReport): string {
  if (report.subscriptions.length === 0) {
    return 'No calendar is subscribed: add one with `mosaic calendar subscribe`.';
  }
  return report.subscriptions
    .map((each) => {
      const address = each.address === undefined ? '' : `\n    ${each.address}`;
      return `${each.id.slice(0, 8)}  ${each.name} (${each.color}): ${stateOf(each)}${address}`;
    })
    .join('\n');
}

export function formatSubscriptionsRefreshed(report: SubscriptionsRefreshedReport): string {
  if (report.refreshed.length === 0) {
    return 'No calendar is subscribed: add one with `mosaic calendar subscribe`.';
  }
  return report.refreshed
    .map(({ subscription, error }) =>
      error === null
        ? `Refreshed “${subscription.name}”.`
        : `“${subscription.name}” could not be refreshed: ${error.message}`,
    )
    .join('\n');
}

export function formatUnsubscribed(report: UnsubscribedReport): string {
  const { name } = report.subscription;
  return report.synced
    ? `Removed the subscribed calendar “${name}” and its events: the other devices remove them at their next sync.`
    : `Removed the subscribed calendar “${name}” and its events here: the removal is sent at the next sync.`;
}
