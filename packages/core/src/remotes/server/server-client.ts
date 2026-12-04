import { MosaicError } from '../../errors';
import {
  RemoteBadResponseError,
  RemoteRefusedError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
} from '../errors';

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ServerClientOptions {
  /** The server's address: the hosted one by default, a self-hoster's from the settings. */
  baseUrl: string;
  /** The device session's access token, or null when the device is not signed in. */
  accessToken?: () => Promise<string | null>;
  /**
   * Called when the server refuses an access token (401): the token to retry the request with once, renewed
   * (UC-05), or null to give up. Without it, a refused token fails the request at once.
   */
  renewAccessToken?: (refused: string) => Promise<string | null>;
  /** How long a request may take, its answer's body included. */
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface RequestOptions<T> {
  body?: unknown;
  /** Whether the request carries the device session (default true): the anonymous endpoints do not. */
  authenticated?: boolean;
  /** Turns the answer's JSON into the caller's type, throwing when it is not what the contract says. */
  parse: (json: unknown) => T;
}

export const DEFAULT_TIMEOUT_MS = 15_000;

/** The server's address is not an HTTPS URL (plain HTTP is allowed only to this computer, for development). */
export class InvalidServerAddressError extends MosaicError {
  constructor() {
    super('invalid-server-address', 'The server address must be an https:// URL.');
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function parseBaseUrl(baseUrl: string): URL {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new InvalidServerAddressError();
  }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!secure || url.username !== '' || url.password !== '') {
    throw new InvalidServerAddressError();
  }
  return url;
}

function serverErrors(body: string): string[] {
  try {
    const parsed: unknown = JSON.parse(body);
    const errors = (parsed as { errors?: unknown } | null)?.errors;
    return Array.isArray(errors) ? errors.filter((error): error is string => typeof error === 'string') : [];
  } catch {
    return [];
  }
}

/** A `Retry-After` header in seconds: a delay, or a date from now (0 once past); null when absent or unreadable. */
function retryAfterSeconds(header: string | null): number | null {
  if (header === null || header.trim() === '') {
    return null;
  }
  if (/^\d+$/u.test(header.trim())) {
    return Number(header.trim());
  }
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

/**
 * The HTTP plumbing of the server remote (NFR-05): every request goes over HTTPS to the configured server, with the
 * device session as a bearer token, a bound on its time, no redirects (a token never follows one elsewhere), and
 * typed errors instead of statuses. Neither a request nor an answer is ever logged or put in an error message.
 */
export class ServerClient {
  readonly baseUrl: string;
  private readonly root: URL;
  private readonly accessToken: () => Promise<string | null>;
  private readonly renewAccessToken: (refused: string) => Promise<string | null>;
  private readonly timeoutMs: number;
  private readonly fetch: FetchLike;

  constructor(options: ServerClientOptions) {
    this.root = parseBaseUrl(options.baseUrl.endsWith('/') ? options.baseUrl : `${options.baseUrl}/`);
    this.baseUrl = this.root.href.replace(/\/$/u, '');
    this.accessToken = options.accessToken ?? (() => Promise.resolve(null));
    this.renewAccessToken = options.renewAccessToken ?? (() => Promise.resolve(null));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  }

  /**
   * Sends a request to `path`, relative to the server's address (`api/about`), and parses its JSON answer. An
   * authenticated request the server refuses (401) is sent once more with the renewed access token (UC-05 step 4),
   * when there is one; a renewal that fails fails the request with its own error.
   */
  async request<T>(method: string, path: string, options: RequestOptions<T>): Promise<T> {
    const authenticated = options.authenticated !== false;
    let token: string | null = null;
    if (authenticated) {
      token = await this.accessToken();
      if (token === null) {
        throw new RemoteUnauthorizedError();
      }
    }

    let answer = await this.send(method, path, options, token);
    // A 401 refuses the device session; an anonymous request sent none, so its 401 is a refusal like any other,
    // whose messages say why (a sign-in's wrong credentials).
    if (answer.status === 401 && token !== null) {
      const renewed = await this.renewAccessToken(token);
      if (renewed === null || renewed === token) {
        throw new RemoteUnauthorizedError();
      }
      answer = await this.send(method, path, options, renewed);
      if (answer.status === 401) {
        throw new RemoteUnauthorizedError();
      }
    }

    const { status, text, retryAfter } = answer;
    if (status >= 500) {
      throw new RemoteUnavailableError();
    }
    if (status < 200 || status >= 300) {
      throw new RemoteRefusedError(status, serverErrors(text), retryAfterSeconds(retryAfter));
    }
    try {
      return options.parse(text === '' ? undefined : JSON.parse(text));
    } catch (error) {
      throw new RemoteBadResponseError({ cause: error });
    }
  }

  private async send(
    method: string,
    path: string,
    options: RequestOptions<unknown>,
    token: string | null,
  ): Promise<{ status: number; text: string; retryAfter: string | null }> {
    const headers = new Headers({ Accept: 'application/json' });
    if (token !== null) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json');
    }

    const signal = AbortSignal.timeout(this.timeoutMs);
    try {
      const response = await this.fetch(new URL(path, this.root).href, {
        method,
        headers,
        body: options.body === undefined ? null : JSON.stringify(options.body),
        redirect: 'error',
        signal,
      });
      return {
        status: response.status,
        retryAfter: response.headers.get('Retry-After'),
        text: await response.text(),
      };
    } catch (error) {
      if (signal.aborted) {
        throw new RemoteTimeoutError({ cause: error });
      }
      throw new RemoteUnavailableError({ cause: error });
    }
  }
}
