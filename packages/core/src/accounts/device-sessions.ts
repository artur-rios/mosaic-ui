import { systemClock, type Clock } from '../platform/clock';
import { RemoteTimeoutError, RemoteUnavailableError } from '../remotes/errors';
import type { DeviceSession } from './accounts-client';
import type { DeviceSessionStore } from './device-session-store';
import { NotSignedInError, SessionEndedError, TooManyAttemptsError } from './errors';

/** Runs `task` while no other holder of the same lock runs one: the renewals of every tab of one browser, say. */
export type ExclusiveLock = <T>(task: () => Promise<T>) => Promise<T>;

/** How long before its access token expires a session is renewed, so a request never leaves with a dying token. */
export const DEFAULT_RENEWAL_MARGIN_MS = 30_000;

export interface DeviceSessionsOptions {
  store: Pick<DeviceSessionStore, 'load' | 'save' | 'clear'>;
  /** Exchanges a renewal token for a new session: the server's `POST /api/sessions/renew` (AccountsClient). */
  renew: (renewalToken: string) => Promise<DeviceSession>;
  clock?: Clock;
  marginMs?: number;
  /**
   * Serializes renewals with other holders of the session beyond this object, such as the browser's other tabs; none
   * by default. Renewals within this object are always serialized.
   */
  lock?: ExclusiveLock;
  /**
   * Removes what else the device holds for the account once a renewal finds the session ended, after the stored
   * session: its keys and its local copies, as signing out does (UC-06 step 3). The session ends this way when the
   * account is closed from another device (UC-08 step 5), which leaves nothing of the account to come back to. A
   * failure here does not stop the session reading as ended.
   */
  forget?: () => Promise<void>;
  /**
   * Told once the session is found ended, after the stored session is removed, with why: a renewal found it ended (AF-01,
   * AF-02), or the server said so live (`end`).
   */
  onEnded?: (reason: SessionEndReason) => void;
}

/**
 * Why the device's session ended under it: a renewal found it ended (UC-05 AF-01, AF-02), another device removed it
 * (UC-14 step 5), or the account was closed from another device (UC-08 step 5).
 */
export type SessionEndReason = 'ended' | 'removed' | 'account-closed';

const runNow: ExclusiveLock = (task) => task();

/**
 * A renewal that could not happen now, the session still working: the server unreachable or slow, unable to renew
 * it (AF-03), or limiting renewals (NFR-08).
 */
function isDeferred(error: unknown): boolean {
  return (
    error instanceof RemoteUnavailableError ||
    error instanceof RemoteTimeoutError ||
    error instanceof TooManyAttemptsError
  );
}

/**
 * The device's session as the requests use it (UC-05): the access token to send, renewed with the single-use renewal
 * token when it is about to expire or the server refuses it, and the renewed session stored in place of the old one.
 *
 * A renewal token works once (NFR-09), and the server ends the session when a used one is presented again, so two
 * renewals must never leave with the same token. Renewals are therefore serialized: requests that need one at the same
 * time share it, and a renewal re-reads the stored session under the lock first, taking it as it is when another
 * holder has renewed it meanwhile. When the server cannot be reached, or Heimdall cannot answer (AF-03), the session
 * is kept and the request fails as unavailable, so the app keeps working offline. When the server limits renewals
 * (429, NFR-08), the same goes, and no renewal is sent again until its `Retry-After` is over. When the session has
 * ended, it is removed, with whatever `forget` removes, and `onEnded` told, so the app asks to sign in again.
 */
export class DeviceSessions {
  private readonly clock: Clock;
  private readonly marginMs: number;
  private readonly lock: ExclusiveLock;
  private renewing: Promise<DeviceSession> | undefined;
  /** Until when the server asked to wait before renewing again (ms since the epoch), after a 429. */
  private waitUntil = 0;

  constructor(private readonly options: DeviceSessionsOptions) {
    this.clock = options.clock ?? systemClock;
    this.marginMs = options.marginMs ?? DEFAULT_RENEWAL_MARGIN_MS;
    this.lock = options.lock ?? runNow;
  }

  /**
   * The access token a request carries: the stored one, renewed first when it expires within the margin; the stored
   * one still when the server cannot be reached to renew it. Null when the device holds no session.
   */
  async accessToken(): Promise<string | null> {
    const session = await this.options.store.load();
    if (session === null) {
      return null;
    }
    if (!this.expiresSoon(session)) {
      return session.accessToken;
    }
    try {
      return (await this.renewFrom(session.renewalToken)).accessToken;
    } catch (error) {
      if (isDeferred(error)) {
        return session.accessToken;
      }
      throw error;
    }
  }

  /**
   * The server refused `token` (a 401): the access token to retry with, renewed unless the stored session has moved
   * on since `token` was sent. Null when the device holds no session.
   */
  async refused(token: string): Promise<string | null> {
    const session = await this.options.store.load();
    if (session === null) {
      return null;
    }
    if (session.accessToken !== token) {
      return session.accessToken;
    }
    return (await this.renewFrom(session.renewalToken)).accessToken;
  }

  /**
   * Ends the session on this device because the server said it ended, live through the sync hub (UC-14 step 5, UC-08
   * step 5): the stored session is removed with whatever `forget` removes, and `onEnded` told `reason`, as a renewal that
   * finds it ended does. Nothing happens when the device holds no session any more: it was told already.
   */
  async end(reason: SessionEndReason): Promise<void> {
    await this.lock(async () => {
      if ((await this.options.store.load()) === null) {
        return;
      }
      await this.options.store.clear();
      // What could not be removed stays until the next sign-out; the session has ended all the same.
      await this.options.forget?.().catch(() => undefined);
      this.options.onEnded?.(reason);
    });
  }

  /** Renews the stored session now, whatever its access token's expiry; NotSignedInError when there is none. */
  async renew(): Promise<DeviceSession> {
    const session = await this.options.store.load();
    if (session === null) {
      throw new NotSignedInError();
    }
    return this.renewFrom(session.renewalToken);
  }

  private expiresSoon(session: DeviceSession): boolean {
    const expiresAt = Date.parse(session.accessTokenExpiresAt);
    return Number.isNaN(expiresAt) || expiresAt - this.marginMs <= this.clock.now().getTime();
  }

  /**
   * Renews the session whose renewal token was `stale` when the caller read it; one renewal at a time, and none while
   * the server's wait after a 429 lasts.
   */
  private renewFrom(stale: string): Promise<DeviceSession> {
    const waitMs = this.waitUntil - this.clock.now().getTime();
    if (waitMs > 0) {
      return Promise.reject(new TooManyAttemptsError(Math.ceil(waitMs / 1000)));
    }
    this.renewing ??= this.lock(async () => {
      const current = await this.options.store.load();
      if (current === null) {
        throw new NotSignedInError();
      }
      if (current.renewalToken !== stale) {
        return current;
      }
      try {
        const renewed = await this.options.renew(current.renewalToken);
        await this.options.store.save(renewed);
        return renewed;
      } catch (error) {
        if (error instanceof SessionEndedError) {
          await this.options.store.clear();
          // What could not be removed stays until the next sign-out; the session has ended all the same.
          await this.options.forget?.().catch(() => undefined);
          this.options.onEnded?.('ended');
        } else if (error instanceof TooManyAttemptsError) {
          this.waitUntil = this.clock.now().getTime() + error.retryAfterSeconds * 1000;
        }
        throw error;
      }
    }).finally(() => {
      this.renewing = undefined;
    });
    return this.renewing;
  }
}
