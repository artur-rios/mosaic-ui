import { eq } from 'drizzle-orm';

import { systemClock, type Clock } from '../platform/clock';
import { RemoteTimeoutError, RemoteUnavailableError } from '../remotes/errors';
import { NotSignedInError } from './errors';
import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';

/** The hosted server's plans (System Requirements Document §4.9.1). */
export type PlanName = 'Sync' | 'SyncPlus' | 'SyncPro';

const PLAN_NAMES: readonly PlanName[] = ['Sync', 'SyncPlus', 'SyncPro'];

/** The plans' names as people read them. */
export const PLAN_LABELS: Readonly<Record<PlanName, string>> = {
  Sync: 'Sync',
  SyncPlus: 'Sync Plus',
  SyncPro: 'Sync Pro',
};

/** The account's plan on a server that takes payments: none until the account subscribes, or is granted one. */
export interface AccountPlan {
  plan: PlanName | null;
  /** When the plan renews or ends; null without a plan, or for a grant with no end. */
  renewsAt: string | null;
}

/** What the account stores on the server, against its quota, and the largest item it may upload. */
export interface AccountStorage {
  storedBytes: number;
  /** The most it may store; null for no limit, or no plan yet. */
  quotaBytes: number | null;
  /**
   * The largest item it may upload, in bytes of encrypted content (FR-SY-13), which a file added to a note is checked
   * against before it is copied (UC-23 AF-01); null for no limit, no plan yet, or a server that does not say it.
   */
  itemBytes: number | null;
}

/**
 * The account's details (UC-07, FR-AC-14), as `GET /api/accounts/me` answers them. The name and email are personal
 * data: kept on the device only to show them offline, removed when it signs out, never logged.
 */
export interface AccountDetails {
  /** The identity's name, as Heimdall held it at the last sign-in; null until a sign-in has read it. */
  name: string | null;
  /** The identity's email, as Heimdall held it at the last sign-in; null until a sign-in has read it. */
  email: string | null;
  createdAt: string;
  /** Null on a server without payments, which has no plans (FR-BL-14). */
  plan: AccountPlan | null;
  storage: AccountStorage;
}

function record(json: unknown, what: string): Record<string, unknown> {
  if (typeof json !== 'object' || json === null) {
    throw new TypeError(`The answer has no ${what}.`);
  }
  return json as Record<string, unknown>;
}

function optionalText(object: Record<string, unknown>, name: string): string | null {
  const value = object[name];
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new TypeError(`The answer's ${name} is not text.`);
  }
  return value;
}

function count(object: Record<string, unknown>, name: string, optional: boolean): number | null {
  const value = object[name];
  if (optional && (value === null || value === undefined)) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`The answer's ${name} is not a count.`);
  }
  return value;
}

function planOf(json: unknown): AccountPlan | null {
  if (json === null || json === undefined) {
    return null;
  }
  const plan = record(json, 'plan');
  const name = optionalText(plan, 'plan');
  if (name !== null && !PLAN_NAMES.includes(name as PlanName)) {
    throw new TypeError('The answer names an unknown plan.');
  }
  return { plan: name as PlanName | null, renewsAt: optionalText(plan, 'renewsAt') };
}

function detailsOf(data: Record<string, unknown>): AccountDetails {
  const createdAt = optionalText(data, 'createdAt');
  if (createdAt === null) {
    throw new TypeError('The answer has no creation date.');
  }
  const storage = record(data.storage, 'storage');
  return {
    name: optionalText(data, 'name'),
    email: optionalText(data, 'email'),
    createdAt,
    plan: planOf(data.plan),
    storage: {
      storedBytes: count(storage, 'storedBytes', false) ?? 0,
      quotaBytes: count(storage, 'quotaBytes', true),
      // A server older than UC-23 does not say it: not known, as no limit is.
      itemBytes: count(storage, 'itemBytes', true),
    },
  };
}

/** Reads `GET /api/accounts/me`'s answer; TypeError when it is not what the contract says. */
export function parseAccount(json: unknown): AccountDetails {
  return detailsOf(record(record(json, 'answer').data, 'data'));
}

/** Account details kept on the device: whose they are, and when the server gave them. */
export interface CachedAccount {
  accountId: string;
  details: AccountDetails;
  fetchedAt: string;
}

/** Where the device keeps the account details it last received, to show them offline (UC-07 AF-01). */
export interface AccountCache {
  load(): Promise<CachedAccount | null>;
  save(account: CachedAccount): Promise<void>;
  /** Forgets them: signing out (UC-06) leaves nothing of the account on the device. */
  clear(): Promise<void>;
}

/** The record store's key the account details are kept under. */
export const ACCOUNT_CACHE_KEY = 'account.details';

/**
 * The account details kept in the device's own database (its `app_setting` table): no token and no key, which stay in
 * secure storage.
 */
export class RecordStoreAccountCache implements AccountCache {
  constructor(private readonly store: RecordStore) {}

  async load(): Promise<CachedAccount | null> {
    const row = await this.store.db
      .select({ value: appSetting.value })
      .from(appSetting)
      .where(eq(appSetting.key, ACCOUNT_CACHE_KEY))
      .get();
    if (row === undefined) {
      return null;
    }
    try {
      const kept = record(JSON.parse(row.value), 'kept account');
      const accountId = optionalText(kept, 'accountId');
      const fetchedAt = optionalText(kept, 'fetchedAt');
      return accountId === null || fetchedAt === null
        ? null
        : { accountId, details: detailsOf(record(kept.details, 'details')), fetchedAt };
    } catch {
      // Something else than this version keeps: as good as nothing kept.
      return null;
    }
  }

  async save(account: CachedAccount): Promise<void> {
    const value = JSON.stringify(account);
    await this.store.db
      .insert(appSetting)
      .values({ key: ACCOUNT_CACHE_KEY, value })
      .onConflictDoUpdate({ target: appSetting.key, set: { value } });
  }

  async clear(): Promise<void> {
    await this.store.db.delete(appSetting).where(eq(appSetting.key, ACCOUNT_CACHE_KEY));
  }
}

/**
 * The account as a screen or a command shows it (UC-07): the details, when the server gave them, and whether they are
 * current, or the ones kept from before because the device is offline (AF-01), which may be out of date.
 */
export interface AccountReading {
  details: AccountDetails;
  fetchedAt: string;
  current: boolean;
}

export interface AccountViewOptions {
  /** The account the device is signed in to, from its stored session; null when it holds none. */
  accountId: () => Promise<string | null>;
  /** Asks the server for the account: AccountsClient.account, which renews a refused session and retries (AF-02). */
  fetch: () => Promise<AccountDetails>;
  cache: AccountCache;
  clock?: Clock;
}

/** The device cannot reach the server now: it is offline, or the server is down or slow. */
function isOffline(error: unknown): boolean {
  return error instanceof RemoteUnavailableError || error instanceof RemoteTimeoutError;
}

/**
 * Viewing the account (UC-07), the same in the app and the CLI: the server's details, kept on the device each time,
 * or, offline, the ones kept last for the same account, said to be possibly out of date (AF-01). A refusal (the
 * session ended, an agent device) shows nothing kept: it is the server's answer, not the device being offline.
 * NotSignedInError when the device holds no session.
 */
export class AccountView {
  private readonly clock: Clock;
  /** The last load: whose account it read, and its details; what itemLimit answers from first. */
  private last: Promise<{ accountId: string; details: AccountDetails }> | null = null;

  constructor(private readonly options: AccountViewOptions) {
    this.clock = options.clock ?? systemClock;
  }

  async load(): Promise<AccountReading> {
    const loading = this.read();
    this.last = loading.then(({ accountId, reading }) => ({ accountId, details: reading.details }));
    // A load that fails leaves nothing to answer from: itemLimit reads what was kept instead.
    this.last.catch(() => undefined);
    return (await loading).reading;
  }

  /**
   * The account's item limit (UC-23 AF-01), from its details as this device last had them: the last load's, waiting
   * for one in progress, else the ones kept for the signed-in account. It never asks the server, so a file added offline
   * is not held up. Null when not known: nothing loaded or kept, another account's, or details that cannot be read;
   * the item limit the server says when it refuses an upload stands in then (UC-15 AF-05).
   */
  async itemLimit(): Promise<number | null> {
    const accountId = await this.options.accountId().catch(() => null);
    if (accountId === null) {
      return null;
    }
    const loaded = await this.last?.catch(() => null);
    if (loaded?.accountId === accountId) {
      return loaded.details.storage.itemBytes;
    }
    const kept = await this.options.cache.load().catch(() => null);
    return kept?.accountId === accountId ? kept.details.storage.itemBytes : null;
  }

  private async read(): Promise<{ accountId: string; reading: AccountReading }> {
    const accountId = await this.options.accountId();
    if (accountId === null) {
      throw new NotSignedInError();
    }
    let details: AccountDetails;
    try {
      details = await this.options.fetch();
    } catch (error) {
      if (!isOffline(error)) {
        throw error;
      }
      const kept = await this.options.cache.load().catch(() => null);
      // Another account's details, kept before this one signed in, are not this account's.
      if (kept?.accountId !== accountId) {
        throw error;
      }
      return { accountId, reading: { details: kept.details, fetchedAt: kept.fetchedAt, current: false } };
    }
    // A device that signed out meanwhile keeps nothing of the account (UC-06): they are not this device's any longer.
    if ((await this.options.accountId().catch(() => null)) !== accountId) {
      throw new NotSignedInError();
    }
    const fetchedAt = this.clock.now().toISOString();
    // Keeping them is for later: failing to keep them does not stop showing them now.
    await this.options.cache.save({ accountId, details, fetchedAt }).catch(() => undefined);
    return { accountId, reading: { details, fetchedAt, current: true } };
  }
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** A size in bytes as people read it, in powers of 1024 as the plans count them: `1.5 KB`, `5 GB`. */
export function formatByteSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = unit === 0 ? value : Math.round(value * 10) / 10;
  return `${String(rounded)} ${UNITS[unit] ?? 'B'}`;
}
