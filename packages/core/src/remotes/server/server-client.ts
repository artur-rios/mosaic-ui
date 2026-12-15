import { SERVER_MESSAGES } from '../../accounts/server-messages';
import { MosaicError } from '../../errors';
import {
  RemoteBadResponseError,
  RemoteRefusedError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  VaultDeletedError,
  VaultMovedError,
} from '../errors';
import { movedIn } from './server-move';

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

/** A request whose body and answer are bytes: an item's ciphertext (UC-15). */
export interface ExchangeOptions {
  /** The body, sent as `application/octet-stream`. */
  body?: Uint8Array;
  /** Further headers, such as the item's `Mosaic-*` ones. */
  headers?: Readonly<Record<string, string>>;
  /** How long this request may take, its answer included: an item's upload or download can be large. */
  timeoutMs?: number;
  /** The body's type: `application/octet-stream` by default. */
  contentType?: string;
  /** What the answer may be: `application/json` by default. */
  accept?: string;
  /**
   * `answer` gives a server error (5xx) to the caller as any other answer, for an endpoint whose 5xx says something of
   * its own (the calendar pass-through's 502 and 504, UC-43); by default it fails as unavailable.
   */
  serverErrors?: 'answer' | 'unavailable';
}

/** An answer as it came, for the caller to read: its status, headers and body's bytes. */
export interface Exchange {
  status: number;
  headers: Headers;
  body: Uint8Array;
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

/** The deletion a 410 answer tells of (UC-76): the vault-deleted message, with when; null for any other answer. */
function deletedIn(status: number, text: string): VaultDeletedError | null {
  if (status !== 410 || !serverErrors(text).includes(SERVER_MESSAGES.vaultDeleted)) {
    return null;
  }
  try {
    const at = (JSON.parse(text) as { data?: { vaultDeletedAt?: unknown } | null } | null)?.data?.vaultDeletedAt;
    const date = typeof at === 'string' ? new Date(at) : null;
    return new VaultDeletedError(date === null || Number.isNaN(date.getTime()) ? null : date);
  } catch {
    return new VaultDeletedError(null);
  }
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
    const body = options.body === undefined ? null : JSON.stringify(options.body);
    const answer = await this.authorized(authenticated, (token) =>
      this.send(method, path, { body, contentType: body === null ? null : 'application/json' }, token, this.timeoutMs),
    );

    const text = new TextDecoder().decode(answer.body);
    if (answer.status < 200 || answer.status >= 300) {
      // The vault was moved (UC-55 step 5): every sync and write of this server answers so.
      const moved = movedIn(answer.status, text);
      if (moved !== null) {
        throw new VaultMovedError(moved);
      }
      // The vault was deleted after its subscription ended (UC-76 step 3): its feed, envelopes and keys answer so.
      const deleted = deletedIn(answer.status, text);
      if (deleted !== null) {
        throw deleted;
      }
      throw new RemoteRefusedError(
        answer.status,
        serverErrors(text),
        retryAfterSeconds(answer.headers.get('Retry-After')),
      );
    }
    try {
      return options.parse(text === '' ? undefined : JSON.parse(text));
    } catch (error) {
      throw new RemoteBadResponseError({ cause: error });
    }
  }

  /**
   * Sends an authenticated request whose body is bytes (an item's ciphertext) and answers what came back, whatever its
   * status below 500, for the caller to read: the item endpoints answer bytes, and their refusals carry data the caller
   * acts on (UC-15 AF-01, AF-04). A refused access token is renewed and the request sent once more (AF-06), and a
   * server error (unless `serverErrors` is `answer`) or no answer fails it as for `request`.
   */
  exchange(method: string, path: string, options: ExchangeOptions = {}): Promise<Exchange> {
    const body = options.body ?? null;
    const headers = { ...(options.accept === undefined ? {} : { Accept: options.accept }), ...options.headers };
    return this.authorized(
      true,
      (token) =>
        this.send(
          method,
          path,
          { body, contentType: body === null ? null : (options.contentType ?? 'application/octet-stream'), headers },
          token,
          options.timeoutMs ?? this.timeoutMs,
        ),
      options.serverErrors === 'answer',
    );
  }

  /** The refusal `answer` stands for, with the server's messages and its `Retry-After`. */
  static refusal(answer: Exchange): RemoteRefusedError {
    return new RemoteRefusedError(
      answer.status,
      serverErrors(new TextDecoder().decode(answer.body)),
      retryAfterSeconds(answer.headers.get('Retry-After')),
    );
  }

  /**
   * Sends with the device session's access token when `authenticated`; a 401 to it is sent once more with the renewed
   * token (UC-05 step 4), when there is one. A server error fails as unavailable.
   */
  private async authorized(
    authenticated: boolean,
    send: (token: string | null) => Promise<Exchange>,
    answerServerErrors = false,
  ): Promise<Exchange> {
    let token: string | null = null;
    if (authenticated) {
      token = await this.accessToken();
      if (token === null) {
        throw new RemoteUnauthorizedError();
      }
    }

    let answer = await send(token);
    // A 401 refuses the device session; an anonymous request sent none, so its 401 is a refusal like any other,
    // whose messages say why (a sign-in's wrong credentials).
    if (answer.status === 401 && token !== null) {
      const renewed = await this.renewAccessToken(token);
      if (renewed === null || renewed === token) {
        throw new RemoteUnauthorizedError();
      }
      answer = await send(renewed);
      if (answer.status === 401) {
        throw new RemoteUnauthorizedError();
      }
    }
    if (answer.status >= 500 && !answerServerErrors) {
      throw new RemoteUnavailableError();
    }
    return answer;
  }

  private async send(
    method: string,
    path: string,
    request: {
      body: string | Uint8Array | null;
      contentType: string | null;
      headers?: Readonly<Record<string, string>>;
    },
    token: string | null,
    timeoutMs: number,
  ): Promise<Exchange> {
    const headers = new Headers({ Accept: 'application/json', ...request.headers });
    if (token !== null) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    if (request.contentType !== null) {
      headers.set('Content-Type', request.contentType);
    }

    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await this.fetch(new URL(path, this.root).href, {
        method,
        headers,
        // A Uint8Array is a fetch body; TypeScript's DOM types want its buffer typed as an ArrayBuffer.
        body: request.body as BodyInit | null,
        redirect: 'error',
        signal,
      });
      return {
        status: response.status,
        headers: response.headers,
        body: new Uint8Array(await response.arrayBuffer()),
      };
    } catch (error) {
      if (signal.aborted) {
        throw new RemoteTimeoutError({ cause: error });
      }
      throw new RemoteUnavailableError({ cause: error });
    }
  }
}
