import { describe, expect, it } from 'vitest';

import { RemoteUnavailableError } from '../remotes/errors';
import { ServerClient, type FetchLike } from '../remotes/server/server-client';
import {
  CalendarFeedError,
  checkFeedAddress,
  directFeedSource,
  FEED_MAX_BYTES,
  FEED_MAX_REDIRECTS,
  FEED_TIMEOUT_MS,
  noServerFeedSource,
  passThroughFeedSource,
} from './feed-sources';

// UC-43 step 3 (FR-CA-09, FR-CA-11): the installed apps and the CLI fetch a feed directly, within the bounds the server's
// pass-through keeps (10 MiB, 20 seconds, 3 redirects); the web version asks the pass-through. Each failure says why
// (AF-03, AF-04); the web version without a server cannot fetch any (AF-06).

const FEED = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n';
const ADDRESS = 'https://calendar.example/private/basic.ics';

function answering(...answers: (() => Response | Promise<Response>)[]) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetch: FetchLike = (url, init) => {
    requests.push({ url, init });
    const answer = answers[Math.min(requests.length - 1, answers.length - 1)];
    return answer === undefined ? Promise.reject(new Error('no answer')) : Promise.resolve(answer());
  };
  return { fetch, requests };
}

const redirect = (status: number, location: string | null) =>
  new Response(null, { status, headers: location === null ? {} : { Location: location } });

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  const error: unknown = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(CalendarFeedError);
  return (error as CalendarFeedError).reason;
}

describe('checking an address', () => {
  it.each([
    [`  ${ADDRESS}\n`, ADDRESS],
    ['http://calendar.example/basic.ics', 'http://calendar.example/basic.ics'],
  ])('given %j, when checked, then it is kept trimmed', (given, expected) => {
    // Act
    const address = checkFeedAddress(given);

    // Assert
    expect(address).toBe(expected);
  });

  it.each(['', 'calendar.example/basic.ics', 'ftp://calendar.example/a.ics', 'file:///etc/passwd', 'javascript:x'])(
    'given %j, when checked, then it is refused as no http or https address (AF-01)',
    (given) => {
      // Act
      const checking = () => checkFeedAddress(given);

      // Assert
      expect(checking).toThrow(CalendarFeedError);
      expect(checking).toThrow('https://');
    },
  );

  it('given a webcal address, when checked, then the refusal says to use its https address', () => {
    // Act
    const checking = () => checkFeedAddress('webcal://calendar.example/basic.ics');

    // Assert
    expect(checking).toThrow('webcal://');
  });
});

describe('fetching a feed directly', () => {
  it('given a feed that answers, when fetched, then its text is answered from one GET that follows no redirect itself', async () => {
    // Arrange
    const { fetch, requests } = answering(() => new Response(FEED, { status: 200 }));

    // Act
    const text = await directFeedSource({ fetch }).fetch(ADDRESS);

    // Assert
    expect(text).toBe(FEED);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.init).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(new Headers(requests[0]?.init.headers).get('Accept')).toContain('text/calendar');
  });

  it('given three redirects, when fetched, then each is followed from where it points', async () => {
    // Arrange
    const { fetch, requests } = answering(
      () => redirect(301, 'https://moved.example/a.ics'),
      () => redirect(302, '/b.ics'),
      () => redirect(307, 'c.ics'),
      () => new Response(FEED),
    );

    // Act
    const text = await directFeedSource({ fetch }).fetch(ADDRESS);

    // Assert
    expect(text).toBe(FEED);
    expect(requests.map(({ url }) => url)).toEqual([
      ADDRESS,
      'https://moved.example/a.ics',
      'https://moved.example/b.ics',
      'https://moved.example/c.ics',
    ]);
  });

  it('given a fourth redirect, when fetched, then it is refused', async () => {
    // Arrange
    const { fetch, requests } = answering(() => redirect(308, ADDRESS));

    // Act
    const reason = await reasonOf(directFeedSource({ fetch }).fetch(ADDRESS));

    // Assert
    expect(reason).toBe('too-many-redirects');
    expect(requests).toHaveLength(FEED_MAX_REDIRECTS + 1);
  });

  it.each([['ftp://calendar.example/a.ics'], [null]])(
    'given a redirect to %j, when fetched, then the feed is unreachable',
    async (location) => {
      // Arrange
      const { fetch } = answering(() => redirect(302, location));

      // Act
      const reason = await reasonOf(directFeedSource({ fetch }).fetch(ADDRESS));

      // Assert
      expect(reason).toBe('unreachable');
    },
  );

  it('given an error status, when fetched, then it says which', async () => {
    // Arrange
    const { fetch } = answering(() => new Response('Not found', { status: 404 }));

    // Act
    const error = await directFeedSource({ fetch })
      .fetch(ADDRESS)
      .catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({ reason: 'error-status', status: 404 });
    expect((error as Error).message).toContain('404');
  });

  it('given a length over the bound, when fetched, then it is too large', async () => {
    // Arrange
    const { fetch } = answering(() => new Response('x', { headers: { 'Content-Length': '2048' } }));

    // Act
    const reason = await reasonOf(directFeedSource({ fetch, maxBytes: 1024 }).fetch(ADDRESS));

    // Assert
    expect(reason).toBe('too-large');
  });

  it('given a body longer than the bound, when fetched, then it stops reading and is too large', async () => {
    // Arrange
    const { fetch } = answering(() => new Response(new Uint8Array(1025)));

    // Act
    const reason = await reasonOf(directFeedSource({ fetch, maxBytes: 1024 }).fetch(ADDRESS));

    // Assert
    expect(reason).toBe('too-large');
  });

  it('given a body at the bound, when fetched, then it is answered', async () => {
    // Arrange
    const { fetch } = answering(() => new Response('a'.repeat(1024)));

    // Act
    const text = await directFeedSource({ fetch, maxBytes: 1024 }).fetch(ADDRESS);

    // Assert
    expect(text).toHaveLength(1024);
  });

  it('given a server that does not answer in time, when fetched, then it is too slow', async () => {
    // Arrange
    const fetch: FetchLike = (_, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'TimeoutError'));
        });
      });

    // Act
    const reason = await reasonOf(directFeedSource({ fetch, timeoutMs: 20 }).fetch(ADDRESS));

    // Assert
    expect(reason).toBe('too-slow');
  });

  it('given a server that cannot be reached, when fetched, then it is unreachable', async () => {
    // Arrange
    const fetch: FetchLike = () => Promise.reject(new TypeError('fetch failed'));

    // Act
    const reason = await reasonOf(directFeedSource({ fetch }).fetch(ADDRESS));

    // Assert
    expect(reason).toBe('unreachable');
  });

  it('given an address that is not http or https, when fetched, then nothing is asked', async () => {
    // Arrange
    const { fetch, requests } = answering(() => new Response(FEED));

    // Act
    const reason = await reasonOf(directFeedSource({ fetch }).fetch('webcal://calendar.example/a.ics'));

    // Assert
    expect(reason).toBe('address-invalid');
    expect(requests).toHaveLength(0);
  });

  it('given the bounds, when read, then they are the pass-through’s defaults', () => {
    // Assert
    expect(FEED_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(FEED_TIMEOUT_MS).toBe(20_000);
    expect(FEED_MAX_REDIRECTS).toBe(3);
  });
});

describe('fetching a feed through the pass-through', () => {
  function server(answer: () => Response) {
    const { fetch, requests } = answering(answer);
    const client = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      accessToken: () => Promise.resolve('token'),
      fetch,
    });
    return { source: passThroughFeedSource(() => client), requests };
  }

  const refusal = (status: number, reason: string | null, extra: Record<string, unknown> = {}, headers = {}) =>
    new Response(JSON.stringify({ data: reason === null ? null : { reason, ...extra }, errors: ['No.'] }), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });

  it('given a feed, when fetched, then the server is asked for its address and its text is answered', async () => {
    // Arrange
    const { source, requests } = server(() => new Response(FEED, { headers: { 'Content-Type': 'text/calendar' } }));

    // Act
    const text = await source.fetch(ADDRESS);

    // Assert
    expect(text).toBe(FEED);
    expect(source.throughServer).toBe(true);
    expect(requests[0]?.url).toBe('https://mosaic-api.example.net/api/calendar-feed');
    expect(requests[0]?.init.method).toBe('POST');
    expect(new TextDecoder().decode(requests[0]?.init.body as Uint8Array)).toBe(JSON.stringify({ address: ADDRESS }));
  });

  it.each([
    [400, 'address-invalid'],
    [422, 'address-not-public'],
    [502, 'unreachable'],
    [502, 'too-many-redirects'],
    [502, 'too-large'],
    [504, 'too-slow'],
  ])('given the server refuses %i %s, when fetched, then the same reason is given', async (status, reason) => {
    // Arrange
    const { source } = server(() => refusal(status, reason));

    // Act
    const given = await reasonOf(source.fetch(ADDRESS));

    // Assert
    expect(given).toBe(reason);
  });

  it('given the calendar’s server answered an error, when fetched, then its status is given', async () => {
    // Arrange
    const { source } = server(() => refusal(502, 'error-status', { status: 410 }));

    // Act
    const error = await source.fetch(ADDRESS).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({ reason: 'error-status', status: 410 });
  });

  it('given the account spent its budget, when fetched, then it says when to try again', async () => {
    // Arrange
    const { source } = server(() => refusal(429, null, {}, { 'Retry-After': '1200' }));

    // Act
    const error = await source.fetch(ADDRESS).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({ reason: 'rate-limited', retryAfterSeconds: 1200 });
    expect((error as Error).message).toContain('20 minutes');
  });

  it.each([502, 503, 504])(
    'given a %i without a reason, as a proxy answers for a server that is down, when fetched, then the server is unavailable',
    async (status) => {
      // Arrange
      const { source } = server(() => new Response('<html>Bad gateway</html>', { status }));

      // Act
      const act = source.fetch(ADDRESS);

      // Assert
      await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
    },
  );

  it('given an address that is not http or https, when fetched, then the server is not asked', async () => {
    // Arrange
    const { source, requests } = server(() => new Response(FEED));

    // Act
    const reason = await reasonOf(source.fetch('webcal://calendar.example/a.ics'));

    // Assert
    expect(reason).toBe('address-invalid');
    expect(requests).toHaveLength(0);
  });
});

describe('the web version without a server', () => {
  it('given no server, when a feed is fetched, then it says subscribed calendars cannot be shown on the web (AF-06)', async () => {
    // Act
    const error = await noServerFeedSource.fetch(ADDRESS).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({ reason: 'no-server' });
    expect((error as Error).message).toContain('cannot be shown on the web');
  });
});
