import {
  CalendarFeedError,
  isMosaicError,
  SubscriptionNotFoundError,
  VaultLockedError,
  type CalendarColor,
  type CalendarSubscription,
  type CalendarSubscriptions,
  type SubscribeInput,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/** What the store needs of the vault's subscribed calendars. */
export type SubscriptionsService = Pick<
  CalendarSubscriptions,
  'list' | 'nextColor' | 'subscribe' | 'refresh' | 'unsubscribe'
>;

/** Where a refusal of the form is said: under its field, or over the form. */
export interface SubscriptionProblem {
  field: 'name' | 'address' | 'color' | 'form';
  message: string;
}

const LOCKED = "The vault's keys are not on this device: unlock the vault to subscribe to a calendar.";
const UNAVAILABLE = 'The calendar cannot be subscribed right now. Try again.';

const FIELD_OF: Readonly<Record<string, SubscriptionProblem['field']>> = {
  'subscription-name-required': 'name',
  'subscription-name-too-long': 'name',
  'calendar-color-invalid': 'color',
};

/** Where to say `error`, a refusal of subscribing (AF-01 to AF-04, AF-06), and in what words. */
function problemOf(error: unknown): SubscriptionProblem {
  if (error instanceof VaultLockedError) {
    return { field: 'form', message: LOCKED };
  }
  if (error instanceof CalendarFeedError) {
    return {
      field: error.reason === 'rate-limited' || error.reason === 'no-server' ? 'form' : 'address',
      message: error.message,
    };
  }
  if (isMosaicError(error)) {
    return {
      field: FIELD_OF[error.code] ?? (error.code.startsWith('calendar-feed-') ? 'address' : 'form'),
      message: error.message,
    };
  }
  return { field: 'form', message: UNAVAILABLE };
}

/** Why a removal did not happen (UC-44), in words. */
function removeProblemOf(error: unknown): string {
  if (error instanceof VaultLockedError) {
    return "The vault's keys are not on this device: unlock the vault to remove a subscribed calendar.";
  }
  if (error instanceof SubscriptionNotFoundError) {
    return 'That calendar is no longer subscribed.';
  }
  return 'The calendar cannot be removed right now. Try again.';
}

export interface SubscriptionsState {
  /** Whether there are subscribed calendars here: not without a vault to sync (no server, until UC-54). */
  available: boolean;
  /**
   * Where the feeds come from: `server` on the web, which the form says first (FR-CA-12); `none` on the web without a
   * server, which cannot subscribe (AF-06).
   */
  feeds: 'direct' | 'server' | 'none';
  /** The subscribed calendars, by name, once read; null before. */
  subscriptions: CalendarSubscription[] | null;
  /** The color the form preselects: the first one no subscription has yet. */
  nextColor: CalendarColor;
  /** Why the list could not be read; null when it was. */
  loadProblem: string | null;
  /** Whether a calendar is being subscribed: its feed fetched and read. */
  saving: boolean;
  formProblem: SubscriptionProblem | null;
  /** The name of the calendar last subscribed, which the form says; null before, or after a refusal. */
  added: string | null;
  /** Whether the subscriptions are being refreshed. */
  refreshing: boolean;
  /** How the last Refresh went, in words; null before. */
  refreshResult: string | null;
  /** The id of the subscription being removed (UC-44); null when none is. */
  removing: string | null;
  /** The name of the calendar last removed, which the dialog says; null before, or after a refusal. */
  removed: string | null;
  /** Why the last removal did not happen; null when it did. */
  removeProblem: string | null;
  load: () => Promise<void>;
  /** Subscribes to a calendar (UC-43 steps 1 to 4): answers whether it was. */
  subscribe: (input: SubscribeInput) => Promise<boolean>;
  /** Fetches every subscribed calendar again (step 5): one that fails keeps its events, marked (AF-05). */
  refresh: () => Promise<void>;
  /**
   * Removes the subscription `id` once the User confirmed (UC-44): deleted at once, its events gone from the calendar;
   * answers whether it was. One removal at a time.
   */
  remove: (id: string) => Promise<boolean>;
  /** The device signed out: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface SubscriptionsStoreOptions {
  subscriptions: (() => SubscriptionsService) | null;
  feeds: SubscriptionsState['feeds'];
  /** The sync, after which the list is read again: another device's subscription shows live. */
  sync: ProjectsSyncSource | null;
  /** The subscriptions changed here: the calendar reads its entries again. */
  onChanged?: () => void;
}

function refreshResultOf(results: Awaited<ReturnType<SubscriptionsService['refresh']>>): string {
  const failed = results.filter(({ error }) => error !== null).map(({ subscription }) => `“${subscription.name}”`);
  const count = results.length;
  if (failed.length === 0) {
    return count === 1 ? 'Refreshed the calendar.' : `Refreshed ${String(count)} calendars.`;
  }
  const which = `${failed.join(', ')} could not be refreshed.`;
  return count === 1
    ? `The calendar could not be refreshed.`
    : `Refreshed ${String(count - failed.length)} of ${String(count)} calendars: ${which}`;
}

/** The subscribed calendars on screen (UC-43): their list, the form that adds one, Refresh, and Remove (UC-44). */
export function createSubscriptionsStore({
  subscriptions,
  feeds,
  sync,
  onChanged,
}: SubscriptionsStoreOptions): StoreApi<SubscriptionsState> {
  let readings = 0;

  const store = createStore<SubscriptionsState>()((set, get) => ({
    available: subscriptions !== null,
    feeds,
    subscriptions: null,
    nextColor: 'blue',
    loadProblem: null,
    saving: false,
    formProblem: null,
    added: null,
    refreshing: false,
    refreshResult: null,
    removing: null,
    removed: null,
    removeProblem: null,

    async load() {
      if (subscriptions === null) {
        return;
      }
      const reading = ++readings;
      try {
        const service = subscriptions();
        const [list, nextColor] = await Promise.all([service.list(), service.nextColor()]);
        if (reading === readings) {
          set({ subscriptions: list, nextColor, loadProblem: null });
        }
      } catch (error) {
        if (reading === readings) {
          set({
            subscriptions: null,
            loadProblem:
              error instanceof VaultLockedError
                ? "The vault's keys are not on this device: unlock the vault to see the subscribed calendars."
                : 'The subscribed calendars cannot be read right now. Try again.',
          });
        }
      }
    },

    async subscribe(input) {
      if (subscriptions === null || get().saving) {
        return false;
      }
      set({ saving: true, formProblem: null, added: null });
      try {
        const added = await subscriptions().subscribe(input);
        set({ added: added.name });
        onChanged?.();
        return true;
      } catch (error) {
        set({ formProblem: problemOf(error) });
        return false;
      } finally {
        set({ saving: false });
        await get().load();
      }
    },

    async refresh() {
      if (subscriptions === null || get().refreshing) {
        return;
      }
      set({ refreshing: true, refreshResult: null });
      try {
        set({ refreshResult: refreshResultOf(await subscriptions().refresh()) });
        onChanged?.();
      } catch {
        set({ refreshResult: 'The calendars cannot be refreshed right now. Try again.' });
      } finally {
        set({ refreshing: false });
        await get().load();
      }
    },

    async remove(id) {
      if (subscriptions === null || get().removing !== null) {
        return false;
      }
      set({ removing: id, removed: null, removeProblem: null });
      try {
        const removed = await subscriptions().unsubscribe(id);
        set({ removed: removed.name });
        onChanged?.();
        return true;
      } catch (error) {
        set({ removeProblem: removeProblemOf(error) });
        return false;
      } finally {
        set({ removing: null });
        await get().load();
      }
    },

    forget() {
      readings += 1;
      set({
        subscriptions: null,
        loadProblem: null,
        formProblem: null,
        added: null,
        refreshResult: null,
        removed: null,
        removeProblem: null,
      });
    },
  }));

  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    void store.getState().load();
  });
  return store;
}
