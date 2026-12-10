import { MosaicError } from '../errors';
import { RemoteRefusedError, RemoteUnavailableError } from '../remotes/errors';
import { ServerClient, type FetchLike } from '../remotes/server/server-client';

// Where a subscribed calendar's feed comes from (UC-43 step 3, FR-CA-09, FR-CA-11): the installed apps and the CLI fetch
// it directly from the calendar's provider, never through a Mosaic server; the web version, which a browser keeps from
// fetching another site, asks its server's pass-through (`POST /api/calendar-feed`), which sees the calendar in transit
// and keeps nothing of it. Without a server, the web version cannot fetch one (AF-06).
//
// A direct fetch keeps the pass-through's bounds (the owner's decision of 2026-12-10): at most FEED_MAX_BYTES,
// FEED_TIMEOUT_MS for the whole fetch, its redirects included, and FEED_MAX_REDIRECTS redirects, each to an `http` or
// `https` address. It does not check the network an address is on: the device fetches for itself, and a calendar on
// the User's own network is theirs to reach. Neither the address nor the feed is ever logged or put in a message.

/** The largest feed fetched: 10 MiB, the pass-through's default (`MOSAIC_CALENDAR_FEED_MAX_BYTES`). */
export const FEED_MAX_BYTES = 10 * 1024 * 1024;

/** How long a fetch may take, its redirects and body included: 20 s, the pass-through's default. */
export const FEED_TIMEOUT_MS = 20_000;

/** How many redirects a fetch follows, as the pass-through. */
export const FEED_MAX_REDIRECTS = 3;

/** How long the pass-through is waited for: its own bound, and room for the way there and back. */
const PASS_THROUGH_TIMEOUT_MS = FEED_TIMEOUT_MS + 10_000;

/**
 * Why a feed could not be fetched: the pass-through's reasons (`data.reason`), and the device's own. `no-server` is the
 * web version's without a Mosaic server (AF-06).
 */
export type FeedFailureReason =
  | 'address-invalid'
  | 'address-not-public'
  | 'unreachable'
  | 'error-status'
  | 'too-many-redirects'
  | 'too-large'
  | 'too-slow'
  | 'rate-limited'
  | 'no-server';

const PASS_THROUGH_REASONS = new Set<string>([
  'address-invalid',
  'address-not-public',
  'unreachable',
  'error-status',
  'too-many-redirects',
  'too-large',
  'too-slow',
]);

function minutes(seconds: number): string {
  const count = Math.max(1, Math.ceil(seconds / 60));
  return `${String(count)} minute${count === 1 ? '' : 's'}`;
}

function messageOf(reason: FeedFailureReason, status: number | null, retryAfterSeconds: number | null): string {
  switch (reason) {
    case 'address-invalid':
      return "A calendar's address starts with https:// (or http://): copy the calendar's private iCalendar address.";
    case 'address-not-public':
      return "The server does not fetch calendars on a private or local network: use the calendar's public address, or subscribe in the installed app.";
    case 'unreachable':
      return "The calendar's server could not be reached: check the address and the connection.";
    case 'error-status':
      return `The calendar's server answered with an error${status === null ? '' : ` (${String(status)})`}: check the address, which may have changed.`;
    case 'too-many-redirects':
      return `The calendar's address redirected more than ${String(FEED_MAX_REDIRECTS)} times.`;
    case 'too-large':
      return 'The calendar is larger than Mosaic fetches (10 MB).';
    case 'too-slow':
      return "The calendar's server took too long to answer (more than 20 seconds).";
    case 'rate-limited':
      return `Too many calendar fetches in the last hour: try again in ${minutes(retryAfterSeconds ?? 60)}.`;
    case 'no-server':
      return 'Subscribed calendars cannot be shown on the web without a Mosaic server: the installed apps and the CLI fetch them directly.';
  }
}

/** A feed could not be fetched (AF-01 to AF-04, AF-06): why, in `reason`, and in words for the User. */
export class CalendarFeedError extends MosaicError {
  readonly reason: FeedFailureReason;
  /** The status the calendar's server answered, for `error-status`. */
  readonly status: number | null;
  /** How long to wait, for `rate-limited`. */
  readonly retryAfterSeconds: number | null;

  constructor(
    reason: FeedFailureReason,
    details: { status?: number | null; retryAfterSeconds?: number | null; address?: string } = {},
  ) {
    const status = details.status ?? null;
    const retryAfterSeconds = details.retryAfterSeconds ?? null;
    const webcal = reason === 'address-invalid' && details.address?.trim().toLowerCase().startsWith('webcal://');
    super(
      `calendar-feed-${reason}`,
      webcal === true
        ? "Use the calendar's https:// address: a webcal:// address is the same one, written for other apps."
        : messageOf(reason, status, retryAfterSeconds),
    );
    this.reason = reason;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Where feeds come from. */
export interface CalendarFeedSource {
  /** Whether a feed passes through the Mosaic server (the web version): the app says so first (FR-CA-12). */
  readonly throughServer: boolean;
  /** The feed at `address`, as text. CalendarFeedError when it cannot be fetched; RemoteUnavailableError, the server. */
  fetch(address: string): Promise<string>;
}

/** `address`, trimmed, when it is an absolute `http` or `https` address; CalendarFeedError `address-invalid` otherwise. */
export function checkFeedAddress(address: string): string {
  const trimmed = address.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new CalendarFeedError('address-invalid', { address: trimmed });
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.hostname === '') {
    throw new CalendarFeedError('address-invalid', { address: trimmed });
  }
  return trimmed;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** `location` read from `base`; null when it is no address. (URL.parse is too new for some systems' web views.) */
function urlOf(location: string, base: string): URL | null {
  try {
    return new URL(location, base);
  } catch {
    return null;
  }
}

/** Reads `response`'s body up to `maxBytes`; null past it, read no further. */
async function boundedText(response: Response, maxBytes: number): Promise<string | null> {
  const length = Number(response.headers.get('Content-Length'));
  if (Number.isFinite(length) && length > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  const decoder = new TextDecoder();
  if (response.body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.byteLength > maxBytes ? null : decoder.decode(bytes);
  }
  const reader = response.body.getReader();
  const chunks: string[] = [];
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      chunks.push(decoder.decode());
      return chunks.join('');
    }
    read += value.byteLength;
    if (read > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(decoder.decode(value, { stream: true }));
  }
}

export interface DirectFeedSourceOptions {
  /** The platform's fetch: Tauri's HTTP plugin, or Node's. It must not follow redirects itself. */
  fetch: FetchLike;
  maxBytes?: number;
  timeoutMs?: number;
}

/** The installed apps' and the CLI's feeds: fetched directly from the calendar's provider (FR-CA-09). */
export function directFeedSource(options: DirectFeedSourceOptions): CalendarFeedSource {
  const maxBytes = options.maxBytes ?? FEED_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? FEED_TIMEOUT_MS;
  return {
    throughServer: false,
    async fetch(address) {
      let current = checkFeedAddress(address);
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        for (let redirects = 0; ; redirects += 1) {
          const response = await options.fetch(current, {
            method: 'GET',
            headers: { Accept: 'text/calendar, */*;q=0.1' },
            redirect: 'manual',
            credentials: 'omit',
            signal,
          });
          if (REDIRECTS.has(response.status)) {
            await response.body?.cancel().catch(() => undefined);
            if (redirects === FEED_MAX_REDIRECTS) {
              throw new CalendarFeedError('too-many-redirects');
            }
            const location = response.headers.get('Location');
            const next = location === null ? null : urlOf(location, current);
            if (next === null || (next.protocol !== 'http:' && next.protocol !== 'https:')) {
              throw new CalendarFeedError('unreachable');
            }
            current = next.href;
            continue;
          }
          if (!response.ok) {
            await response.body?.cancel().catch(() => undefined);
            throw new CalendarFeedError('error-status', { status: response.status });
          }
          const text = await boundedText(response, maxBytes);
          if (text === null) {
            throw new CalendarFeedError('too-large');
          }
          return text;
        }
      } catch (error) {
        if (error instanceof CalendarFeedError) {
          throw error;
        }
        throw new CalendarFeedError(signal.aborted ? 'too-slow' : 'unreachable');
      }
    },
  };
}

function reasonOf(body: Uint8Array): { reason: string | null; status: number | null } {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body)) as {
      data?: { reason?: unknown; status?: unknown } | null;
    };
    const reason = parsed.data?.reason;
    const status = parsed.data?.status;
    return {
      reason: typeof reason === 'string' ? reason : null,
      status: typeof status === 'number' ? status : null,
    };
  } catch {
    return { reason: null, status: null };
  }
}

/**
 * The web version's feeds: fetched by its server's pass-through (FR-CA-11), whose refusals say why. A 5xx without a
 * reason is a proxy's for a server that is down: RemoteUnavailableError, as any request's.
 */
export function passThroughFeedSource(client: () => ServerClient): CalendarFeedSource {
  return {
    throughServer: true,
    async fetch(address) {
      const checked = checkFeedAddress(address);
      const answer = await client().exchange('POST', 'api/calendar-feed', {
        body: new TextEncoder().encode(JSON.stringify({ address: checked })),
        contentType: 'application/json',
        accept: 'text/calendar, application/json',
        timeoutMs: PASS_THROUGH_TIMEOUT_MS,
        serverErrors: 'answer',
      });
      if (answer.status >= 200 && answer.status < 300) {
        return new TextDecoder().decode(answer.body);
      }
      if (answer.status === 429) {
        throw new CalendarFeedError('rate-limited', {
          retryAfterSeconds: ServerClient.refusal(answer).retryAfterSeconds,
        });
      }
      const { reason, status } = reasonOf(answer.body);
      if (reason !== null && PASS_THROUGH_REASONS.has(reason)) {
        throw new CalendarFeedError(reason as FeedFailureReason, { status, address: checked });
      }
      if (answer.status >= 500) {
        throw new RemoteUnavailableError();
      }
      throw new RemoteRefusedError(answer.status);
    },
  };
}

/** The web version without a Mosaic server (AF-06): no feed can be fetched. */
export const noServerFeedSource: CalendarFeedSource = {
  throughServer: true,
  fetch: () => Promise.reject(new CalendarFeedError('no-server')),
};
