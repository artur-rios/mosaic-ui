import {
  AccountView,
  DeviceSessionStore,
  formatByteSize,
  MosaicError,
  PLAN_LABELS,
  RecordStoreAccountCache,
  type AccountCache,
  type AccountDetails,
} from '@mosaic/core';

import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type Services } from '../services';
import { deviceSessionsIn } from './session';

export { forgetAccount } from './account-data';

/**
 * `mosaic account --json`'s shape: kept within a major version (NFR-24). The account's details as the server gives
 * them (`name` and `email` null until a sign-in has copied them, `plan` null on a server without payments, `quotaBytes`
 * null for no limit, `itemBytes` null for no limit, no plan yet or a server that does not say it), whether they are
 * `current` or kept from before because the server cannot be reached (UC-07 AF-01), and when they were received. No
 * token is in it.
 */
export type AccountReport = AccountDetails & { current: boolean; receivedAt: string };

type Warn = (code: string, message: string) => void;

/**
 * The account details kept in the data folder for `mosaic account` offline: each use opens the folder and closes it
 * again. A folder that cannot be used keeps nothing, and the command goes on without it.
 */
function dataFolderCache(services: Services): AccountCache {
  const withCache = async <T>(use: (cache: AccountCache) => Promise<T>): Promise<T> => {
    const folder = await services.openDataFolder();
    try {
      return await use(new RecordStoreAccountCache(folder.store));
    } finally {
      folder.close();
    }
  };
  return {
    load: () => withCache((cache) => cache.load()),
    save: (account) => withCache((cache) => cache.save(account)),
    clear: () => withCache((cache) => cache.clear()),
  };
}

/**
 * `mosaic account` (UC-07): the account's details from the server, with the device session's access token, renewed and
 * the request retried when the server refuses it (AF-02). They are kept in the data folder, so that when the server
 * cannot be reached the last ones received are reported, with a warning that they may be out of date (AF-01). An agent
 * device is refused by the server. Personal data, never logged: it goes to stdout only.
 */
export async function account(services: Services, warn: Warn): Promise<AccountReport> {
  const { sessions: anonymous, signedIn } = services;
  if (anonymous === null || signedIn === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to read the account from: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  const store = new DeviceSessionStore(storage);
  const sessions = deviceSessionsIn(services, storage, (renewalToken) => anonymous().renewSession(renewalToken));
  const view = new AccountView({
    accountId: async () => (await store.load())?.accountId ?? null,
    fetch: () => signedIn(sessions).account(),
    cache: dataFolderCache(services),
  });
  const reading = await view.load();
  if (!reading.current) {
    warn(
      'account-out-of-date',
      `The server cannot be reached: these details were received at ${reading.fetchedAt} and may be out of date.`,
    );
  }
  return { ...reading.details, current: reading.current, receivedAt: reading.fetchedAt };
}

const NOT_KNOWN_YET = 'not known yet: it shows after the next sign-in';

/** The date of an ISO 8601 time, in UTC. */
function day(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

export function formatAccount(report: AccountReport): string {
  const lines = [
    `Name:     ${report.name ?? NOT_KNOWN_YET}`,
    `Email:    ${report.email ?? NOT_KNOWN_YET}`,
    `Created:  ${day(report.createdAt)}`,
  ];
  // A server without payments has no plans (FR-BL-14).
  if (report.plan !== null) {
    const plan = report.plan.plan === null ? 'no plan yet' : PLAN_LABELS[report.plan.plan];
    const { renewsAt } = report.plan;
    // A grant never renews (UC-77): it ends on its day, or has no end.
    const when =
      report.plan.granted === true
        ? `, granted by the server's owner, ${renewsAt === null ? 'no end' : `ends ${day(renewsAt)}`}`
        : renewsAt === null
          ? ''
          : `, renews ${day(renewsAt)}`;
    lines.push(`Plan:     ${plan}${when}`);
  }
  const { storedBytes, quotaBytes } = report.storage;
  lines.push(
    quotaBytes === null
      ? `Storage:  ${formatByteSize(storedBytes)} stored, no limit`
      : `Storage:  ${formatByteSize(storedBytes)} of ${formatByteSize(quotaBytes)} stored`,
  );
  return lines.join('\n');
}
