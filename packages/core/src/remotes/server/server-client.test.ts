import { describe, expect, it, vi } from 'vitest';

import {
  RemoteBadResponseError,
  RemoteRefusedError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
} from '../errors';
import { InvalidServerAddressError, ServerClient, type FetchLike } from './server-client';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function recordingFetch(response: () => Response | Promise<Response>) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetch: FetchLike = (url, init) => {
    requests.push({ url, init });
    return Promise.resolve(response());
  };
  return { fetch, requests };
}

const asText = (value: unknown) => value;

describe('ServerClient', () => {
  it.each([
    ['https://mosaic-api.example.net', 'https://mosaic-api.example.net/api/about'],
    ['https://mosaic-api.example.net/', 'https://mosaic-api.example.net/api/about'],
    ['https://example.net/mosaic', 'https://example.net/mosaic/api/about'],
    ['http://localhost:8080', 'http://localhost:8080/api/about'],
    ['http://127.0.0.1:8080', 'http://127.0.0.1:8080/api/about'],
    ['http://[::1]:8080', 'http://[::1]:8080/api/about'],
  ])('given the server %s, when a path is requested, then calls %s', async (baseUrl, expected) => {
    // Arrange
    const { fetch, requests } = recordingFetch(() => json(200, {}));
    const client = new ServerClient({ baseUrl, fetch });

    // Act
    await client.request('GET', 'api/about', { authenticated: false, parse: asText });

    // Assert
    expect(requests[0]?.url).toBe(expected);
  });

  it.each([
    ['plain HTTP to another host', 'http://mosaic-api.example.net'],
    ['not a URL', 'mosaic-api'],
    ['another scheme', 'ftp://mosaic-api.example.net'],
    ['credentials in the address', 'https://user:password@mosaic-api.example.net'],
  ])('given %s, when the client is created, then refuses the address', (_case, baseUrl) => {
    // Act
    const act = () => new ServerClient({ baseUrl, fetch: vi.fn() });

    // Assert
    expect(act).toThrow(InvalidServerAddressError);
  });

  it('given an authenticated request, when sent, then carries the session as a bearer token and the body as JSON', async () => {
    // Arrange
    const { fetch, requests } = recordingFetch(() => json(200, { ok: true }));
    const client = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      accessToken: () => Promise.resolve('access-token'),
      fetch,
    });

    // Act
    const result = await client.request('PUT', 'api/things/1', { body: { name: 'x' }, parse: asText });

    // Assert
    expect(result).toEqual({ ok: true });
    const init = requests[0]?.init;
    expect(init?.method).toBe('PUT');
    expect(init?.body).toBe('{"name":"x"}');
    expect(init?.redirect).toBe('error');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer access-token');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('Accept')).toBe('application/json');
  });

  it('given an anonymous request, when sent, then carries no session', async () => {
    // Arrange
    const accessToken = vi.fn(() => Promise.resolve('access-token'));
    const { fetch, requests } = recordingFetch(() => json(200, {}));
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', accessToken, fetch });

    // Act
    await client.request('GET', 'api/about', { authenticated: false, parse: asText });

    // Assert
    expect(new Headers(requests[0]?.init.headers).has('Authorization')).toBe(false);
    expect(accessToken).not.toHaveBeenCalled();
  });

  it('given no session, when an authenticated request is made, then fails as unauthorized without sending it', async () => {
    // Arrange
    const { fetch, requests } = recordingFetch(() => json(200, {}));
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch });

    // Act
    const act = client.request('GET', 'api/vault', { parse: asText });

    // Assert
    await expect(act).rejects.toThrow(RemoteUnauthorizedError);
    expect(requests).toEqual([]);
  });

  it('given an answer without content, when received, then parses undefined', async () => {
    // Arrange
    const { fetch } = recordingFetch(() => new Response(null, { status: 204 }));
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch });

    // Act
    const result = await client.request('DELETE', 'api/sessions/current', { authenticated: false, parse: asText });

    // Assert
    expect(result).toBeUndefined();
  });

  it.each([
    ['500', () => json(500, {}), RemoteUnavailableError],
    ['503', () => new Response('down', { status: 503 }), RemoteUnavailableError],
    ['403', () => json(403, { errors: ['Not allowed.'] }), RemoteRefusedError],
    ['an answer that is not JSON', () => new Response('<html>', { status: 200 }), RemoteBadResponseError],
  ])('given %s, when received, then fails with the matching error', async (_case, response, expected) => {
    // Arrange
    const { fetch } = recordingFetch(response);
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch });

    // Act
    const act = client.request('GET', 'api/about', { authenticated: false, parse: asText });

    // Assert
    await expect(act).rejects.toThrow(expected);
  });

  it('given a 401 to an authenticated request, when received, then fails as unauthorized: the session was refused', async () => {
    // Arrange
    const { fetch } = recordingFetch(() => json(401, { errors: ['Sign in again.'] }));
    const client = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      accessToken: () => Promise.resolve('access-token'),
      fetch,
    });

    // Act
    const act = client.request('GET', 'api/vault', { parse: asText });

    // Assert
    await expect(act).rejects.toThrow(RemoteUnauthorizedError);
  });

  it('given a 401 to an anonymous request, when received, then is a refusal with the server messages: no session was sent', async () => {
    // Arrange
    const { fetch } = recordingFetch(() => json(401, { errors: ['The email or password is wrong.'] }));
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch });

    // Act
    const error = await client
      .request('POST', 'api/auth/login', { authenticated: false, parse: asText })
      .catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(RemoteRefusedError);
    expect(error).toMatchObject({ status: 401, serverErrors: ['The email or password is wrong.'] });
  });

  it('given a refusal in the DataOutput envelope, when received, then keeps the status and the server messages', async () => {
    // Arrange
    const { fetch } = recordingFetch(() => json(413, { data: null, errors: ['Too large.', 7], success: false }));
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch });

    // Act
    const error = await client
      .request('GET', 'api/about', { authenticated: false, parse: asText })
      .catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(RemoteRefusedError);
    expect(error).toMatchObject({ status: 413, serverErrors: ['Too large.'] });
  });

  it('given a refusal whose body is not JSON, when received, then keeps the status alone', async () => {
    // Arrange
    const { fetch } = recordingFetch(() => new Response('Too many requests', { status: 429 }));
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch });

    // Act
    const act = client.request('GET', 'api/about', { authenticated: false, parse: asText });

    // Assert
    await expect(act).rejects.toMatchObject({ status: 429, serverErrors: [] });
  });

  it.each([
    ['a number of seconds', '42', 42],
    ['a date in the future', new Date(Date.now() + 90_000).toUTCString(), 90],
    ['a date in the past', 'Wed, 21 Oct 2015 07:28:00 GMT', 0],
    ['something else', 'soon', null],
  ])(
    'given a refusal whose Retry-After is %s, when received, then keeps how long to wait',
    async (_case, header, expected) => {
      // Arrange
      const { fetch } = recordingFetch(
        () => new Response('{"errors":["Too many attempts."]}', { status: 429, headers: { 'Retry-After': header } }),
      );
      const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch });

      // Act
      const error = await client
        .request('POST', 'api/auth/register', { authenticated: false, parse: asText })
        .catch((caught: unknown) => caught);

      // Assert
      expect(error).toBeInstanceOf(RemoteRefusedError);
      const wait = (error as RemoteRefusedError).retryAfterSeconds;
      if (expected === null || expected === 0) {
        expect(wait).toBe(expected);
      } else {
        expect(wait).toBeGreaterThanOrEqual(expected - 2);
        expect(wait).toBeLessThanOrEqual(expected);
      }
    },
  );

  it('given a refusal without Retry-After, when received, then has no wait', async () => {
    // Arrange
    const { fetch } = recordingFetch(() => json(409, { errors: ['Conflict.'] }));
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch });

    // Act
    const error = await client
      .request('POST', 'api/auth/register', { authenticated: false, parse: asText })
      .catch((caught: unknown) => caught);

    // Assert
    expect((error as RemoteRefusedError).retryAfterSeconds).toBeNull();
  });

  it('given a parser that rejects the answer, when received, then fails as a bad response', async () => {
    // Arrange
    const { fetch } = recordingFetch(() => json(200, { version: 1 }));
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch });

    // Act
    const act = client.request('GET', 'api/about', {
      authenticated: false,
      parse: () => {
        throw new Error('not a version');
      },
    });

    // Assert
    await expect(act).rejects.toThrow(RemoteBadResponseError);
  });

  it('given a network failure, when sent, then fails as unavailable', async () => {
    // Arrange
    const fetch: FetchLike = () => Promise.reject(new TypeError('fetch failed'));
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch });

    // Act
    const act = client.request('GET', 'api/about', { authenticated: false, parse: asText });

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
  });

  it('given a server that does not answer in time, when sent, then fails as a timeout', async () => {
    // Arrange
    const fetch: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason as Error);
        });
      });
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch, timeoutMs: 20 });

    // Act
    const act = client.request('GET', 'api/about', { authenticated: false, parse: asText });

    // Assert
    await expect(act).rejects.toThrow(RemoteTimeoutError);
  });

  it('given a slow body after the headers, when read, then the timeout still bounds it', async () => {
    // Arrange
    const fetch: FetchLike = (_url, init) => {
      const body = new ReadableStream({
        start(controller) {
          init.signal?.addEventListener('abort', () => {
            controller.error(init.signal?.reason);
          });
        },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    };
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', fetch, timeoutMs: 20 });

    // Act
    const act = client.request('GET', 'api/about', { authenticated: false, parse: asText });

    // Assert
    await expect(act).rejects.toThrow(RemoteTimeoutError);
  });

  it('given a base address, when asked for, then answers it without a trailing slash', () => {
    // Act
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net/', fetch: vi.fn() });

    // Assert
    expect(client.baseUrl).toBe('https://mosaic-api.example.net');
  });
});

describe('ServerClient, renewing the session (UC-05)', () => {
  function answers(...responses: (() => Response)[]) {
    const requests: { url: string; init: RequestInit }[] = [];
    let index = 0;
    const fetch: FetchLike = (url, init) => {
      requests.push({ url, init });
      const respond = responses[Math.min(index, responses.length - 1)] ?? (() => new Response(null, { status: 500 }));
      index += 1;
      return Promise.resolve(respond());
    };
    const bearer = (n: number) => new Headers(requests[n]?.init.headers).get('Authorization');
    return { fetch, requests, bearer };
  }

  it('given the access token is refused, when the session renews, then the request is sent again with the new token and succeeds', async () => {
    // Arrange
    const { fetch, requests, bearer } = answers(
      () => json(401, {}),
      () => json(200, { ok: true }),
    );
    const renewAccessToken = vi.fn(() => Promise.resolve('renewed-token'));
    const client = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      accessToken: () => Promise.resolve('expired-token'),
      renewAccessToken,
      fetch,
    });

    // Act
    const result = await client.request('POST', 'api/things', { body: { name: 'x' }, parse: asText });

    // Assert
    expect(result).toEqual({ ok: true });
    expect(renewAccessToken).toHaveBeenCalledExactlyOnceWith('expired-token');
    expect(requests).toHaveLength(2);
    expect(bearer(0)).toBe('Bearer expired-token');
    expect(bearer(1)).toBe('Bearer renewed-token');
    expect(requests[1]?.init.body).toBe('{"name":"x"}');
  });

  it.each([
    ['no token', null],
    ['the same token', 'expired-token'],
  ])(
    'given the renewal answers %s, when the token is refused, then fails as unauthorized without retrying',
    async (_case, renewed) => {
      // Arrange
      const { fetch, requests } = answers(() => json(401, {}));
      const client = new ServerClient({
        baseUrl: 'https://mosaic-api.example.net',
        accessToken: () => Promise.resolve('expired-token'),
        renewAccessToken: () => Promise.resolve(renewed),
        fetch,
      });

      // Act
      const act = client.request('GET', 'api/things', { parse: asText });

      // Assert
      await expect(act).rejects.toBeInstanceOf(RemoteUnauthorizedError);
      expect(requests).toHaveLength(1);
    },
  );

  it('given the renewed token is refused too, when retried, then fails as unauthorized without renewing again', async () => {
    // Arrange
    const { fetch, requests } = answers(() => json(401, {}));
    const renewAccessToken = vi.fn(() => Promise.resolve('renewed-token'));
    const client = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      accessToken: () => Promise.resolve('expired-token'),
      renewAccessToken,
      fetch,
    });

    // Act
    const act = client.request('GET', 'api/things', { parse: asText });

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnauthorizedError);
    expect(requests).toHaveLength(2);
    expect(renewAccessToken).toHaveBeenCalledOnce();
  });

  it('given the renewal fails, when the token is refused, then the request fails with the renewal error', async () => {
    // Arrange
    const { fetch, requests } = answers(() => json(401, {}));
    const client = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      accessToken: () => Promise.resolve('expired-token'),
      renewAccessToken: () => Promise.reject(new RemoteUnavailableError()),
      fetch,
    });

    // Act
    const act = client.request('GET', 'api/things', { parse: asText });

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
    expect(requests).toHaveLength(1);
  });

  it('given a 401 to an anonymous request, when received, then nothing is renewed', async () => {
    // Arrange
    const { fetch } = answers(() => json(401, { errors: ['The email or password is wrong.'] }));
    const renewAccessToken = vi.fn(() => Promise.resolve('renewed-token'));
    const client = new ServerClient({ baseUrl: 'https://mosaic-api.example.net', renewAccessToken, fetch });

    // Act
    const act = client.request('POST', 'api/auth/login', { authenticated: false, parse: asText });

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteRefusedError);
    expect(renewAccessToken).not.toHaveBeenCalled();
  });

  it('given an exchange that takes server errors, when the server answers 502, then the answer is given with its type', async () => {
    // Arrange
    const { fetch, requests } = recordingFetch(
      () => new Response('{"data":{"reason":"unreachable"}}', { status: 502 }),
    );
    const client = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      accessToken: () => Promise.resolve('token'),
      fetch,
    });

    // Act
    const answer = await client.exchange('POST', 'api/calendar-feed', {
      body: new TextEncoder().encode('{"address":"https://calendar.example/a.ics"}'),
      contentType: 'application/json',
      accept: 'text/calendar, application/json',
      serverErrors: 'answer',
    });

    // Assert
    expect(answer.status).toBe(502);
    const headers = new Headers(requests[0]?.init.headers);
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('Accept')).toBe('text/calendar, application/json');
  });

  it('given an exchange that does not take server errors, when the server answers 502, then it is unavailable', async () => {
    // Arrange
    const { fetch } = recordingFetch(() => new Response('', { status: 502 }));
    const client = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      accessToken: () => Promise.resolve('token'),
      fetch,
    });

    // Act
    const act = client.exchange('GET', 'api/items/1');

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
  });
});
