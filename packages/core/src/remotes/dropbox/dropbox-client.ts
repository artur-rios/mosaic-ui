import { Dropbox, DropboxAuth, DropboxResponseError } from 'dropbox';

import { MosaicError } from '../../errors';
import { systemClock, type Clock } from '../../platform/clock';
import type { SecureStorage } from '../../platform/secure-storage';
import {
  DriveFullError,
  DriveNotConnectedError,
  DriveRateLimitedError,
  DriveSignInExpiredError,
  RemoteBadResponseError,
  RemoteUnavailableError,
} from '../errors';
import type { FetchLike } from '../server/server-client';

// Mosaic's requests to Dropbox (UC-57), through the official SDK: the tokens the sign-in kept in secure storage
// (FR-RM-03), refreshed by the SDK when the access token expires (AF-03), and Dropbox's answers read as Mosaic's errors.
// A request limited by Dropbox (429, AF-02) stops every request of this client until the time Dropbox asked to wait has
// passed (FR-SY-26). A refresh Dropbox refuses, or a request refused again once the token was refreshed, is a sign-in
// that expired or was revoked; a refresh that fails on Dropbox's side (a 5xx) or on the network is Dropbox unreachable,
// so the person is not asked to connect again for an outage.

/** What Mosaic asks Dropbox for: its app folder's files and the account's space, nothing else (FR-RM-03). */
export const DROPBOX_SCOPES = ['account_info.read', 'files.content.read', 'files.content.write', 'files.metadata.read'];

/** The tokens of a Dropbox connection, as secure storage keeps them. */
export interface DropboxTokens {
  accessToken: string;
  /** When the access token expires, in milliseconds since the epoch. */
  expiresAt: number;
  refreshToken: string;
  /** The Dropbox account, which tells two connections apart. */
  accountId: string;
}

/** Where a device keeps its Dropbox tokens: its secure storage, and never anywhere else. */
export interface DropboxTokenStore {
  load(): Promise<DropboxTokens | null>;
  save(tokens: DropboxTokens): Promise<void>;
  /** Removes the tokens; answers whether there were any. */
  clear(): Promise<boolean>;
}

/** The name secure storage keeps the tokens under. */
export const DROPBOX_TOKENS_KEY = 'mosaic.dropbox.tokens';

function isTokens(value: unknown): value is DropboxTokens {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { accessToken, expiresAt, refreshToken, accountId } = value as Record<string, unknown>;
  return (
    typeof accessToken === 'string' &&
    typeof expiresAt === 'number' &&
    typeof refreshToken === 'string' &&
    refreshToken !== '' &&
    typeof accountId === 'string'
  );
}

/** The tokens in the device's secure storage (FR-RM-03): the OS keychain, the CLI's, or the web version's. */
export class SecureDropboxTokens implements DropboxTokenStore {
  constructor(private readonly storage: () => Promise<SecureStorage>) {}

  async load(): Promise<DropboxTokens | null> {
    const text = await (await this.storage()).get(DROPBOX_TOKENS_KEY);
    if (text === null) {
      return null;
    }
    try {
      const value: unknown = JSON.parse(text);
      return isTokens(value) ? value : null;
    } catch {
      return null;
    }
  }

  async save(tokens: DropboxTokens): Promise<void> {
    await (await this.storage()).set(DROPBOX_TOKENS_KEY, JSON.stringify(tokens));
  }

  async clear(): Promise<boolean> {
    return (await this.storage()).delete(DROPBOX_TOKENS_KEY);
  }
}

/** A Dropbox route's error (409): its summary, such as `path/not_found/`, which the caller reads. */
export class DropboxRouteError extends MosaicError {
  constructor(readonly summary: string) {
    super('dropbox-route-error', 'Dropbox refused the request.');
  }
}

export interface DropboxClientOptions {
  /** Mosaic's Dropbox app key (VITE_DROPBOX_APP_KEY). */
  appKey: string;
  tokens: DropboxTokenStore;
  /** The platform's fetch: the browser's, the Tauri HTTP plugin's, Node's; a test's fake. */
  fetch: FetchLike;
  clock?: Clock;
}

function retryAfterSeconds(error: DropboxResponseError<unknown>): number {
  const header = Number((error.headers as Headers | undefined)?.get('Retry-After') ?? NaN);
  if (Number.isFinite(header) && header >= 0) {
    return header;
  }
  const body = error.error as { error?: { retry_after?: unknown } } | undefined;
  const inBody = body?.error?.retry_after;
  return typeof inBody === 'number' && inBody >= 0 ? inBody : 1;
}

/** The summary of a 409, or null for another answer. */
function summaryOf(error: DropboxResponseError<unknown>): string | null {
  const summary = (error.error as { error_summary?: unknown } | undefined)?.error_summary;
  return typeof summary === 'string' ? summary : null;
}

/** Whether Dropbox refused the refresh token itself: it expired, or the User revoked Mosaic's access. */
function refreshRefused(error: DropboxResponseError<unknown>): boolean {
  const code = (error.error as { error?: unknown } | undefined)?.error;
  return error.status === 400 && (code === 'invalid_grant' || code === 'invalid_client');
}

/** A Dropbox connection: every request goes through `call`, which reads Dropbox's answers as Mosaic's errors. */
export class DropboxClient {
  private readonly clock: Clock;
  /** Nothing is asked of Dropbox before this time, in milliseconds since the epoch (AF-02). */
  private pausedUntil = 0;
  private held: { tokens: DropboxTokens; auth: DropboxAuth; dropbox: Dropbox } | null = null;

  constructor(private readonly options: DropboxClientOptions) {
    this.clock = options.clock ?? systemClock;
  }

  /** The account this device is connected to; null when it is not connected. */
  async accountId(): Promise<string | null> {
    return (await this.options.tokens.load())?.accountId ?? null;
  }

  /** Waits, from now, at least `seconds` before anything is asked of Dropbox again (AF-02: a long poll's backoff). */
  pause(seconds: number): Date {
    this.pausedUntil = Math.max(this.pausedUntil, this.clock.now().getTime() + seconds * 1000);
    return new Date(this.pausedUntil);
  }

  /** Forgets the connection held, so the next request reads the tokens again (after a sign-in or a disconnection). */
  forget(): void {
    this.held = null;
  }

  /**
   * Runs `work` with the SDK: refreshes an expired access token first (the SDK does), and once more when Dropbox refuses
   * the one it held; keeps the token refreshed. Answers its result, or fails with Mosaic's error for Dropbox's answer.
   */
  async call<T>(work: (dropbox: Dropbox) => Promise<{ result: T }>): Promise<T> {
    const now = this.clock.now().getTime();
    if (now < this.pausedUntil) {
      throw new DriveRateLimitedError('Dropbox', new Date(this.pausedUntil));
    }
    const held = await this.connection();
    for (let attempt = 1; ; attempt += 1) {
      try {
        const { result } = await work(held.dropbox);
        await this.keepRefreshed(held);
        return result;
      } catch (error) {
        if (error instanceof DropboxResponseError && error.status === 401 && attempt === 1) {
          // The access token was refused: refreshed, and the request asked once more.
          held.auth.setAccessTokenExpiresAt(new Date(0));
          continue;
        }
        throw this.mosaicError(error);
      }
    }
  }

  private async connection(): Promise<{ tokens: DropboxTokens; auth: DropboxAuth; dropbox: Dropbox }> {
    if (this.held !== null) {
      return this.held;
    }
    const tokens = await this.options.tokens.load();
    if (tokens === null) {
      throw new DriveNotConnectedError('Dropbox');
    }
    const auth = new DropboxAuth({
      clientId: this.options.appKey,
      accessToken: tokens.accessToken,
      accessTokenExpiresAt: new Date(tokens.expiresAt),
      refreshToken: tokens.refreshToken,
      fetch: this.options.fetch,
    });
    this.held = { tokens, auth, dropbox: new Dropbox({ auth }) };
    return this.held;
  }

  private async keepRefreshed(held: { tokens: DropboxTokens; auth: DropboxAuth }): Promise<void> {
    const accessToken = held.auth.getAccessToken();
    if (accessToken === held.tokens.accessToken) {
      return;
    }
    held.tokens = {
      ...held.tokens,
      accessToken,
      expiresAt: held.auth.getAccessTokenExpiresAt().getTime(),
    };
    // A token that could not be kept is refreshed again at the next start.
    await this.options.tokens.save(held.tokens).catch(() => undefined);
  }

  private mosaicError(error: unknown): Error {
    if (error instanceof MosaicError) {
      return error;
    }
    if (!(error instanceof DropboxResponseError)) {
      // The network: offline, or Dropbox unreachable.
      return new RemoteUnavailableError({ cause: error });
    }
    if (error.status === 401 || refreshRefused(error)) {
      this.held = null;
      return new DriveSignInExpiredError('Dropbox', { cause: error });
    }
    if (error.status === 429) {
      return new DriveRateLimitedError('Dropbox', this.pause(retryAfterSeconds(error)));
    }
    if (error.status === 409) {
      const summary = summaryOf(error) ?? '';
      if (summary.includes('insufficient_space')) {
        return new DriveFullError('Dropbox');
      }
      return new DropboxRouteError(summary);
    }
    if (error.status >= 500) {
      return new RemoteUnavailableError({ cause: error });
    }
    return new RemoteBadResponseError({ cause: error });
  }
}
