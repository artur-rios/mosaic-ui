import { describe, expect, it } from 'vitest';

import { RemoteBadResponseError, RemoteTimeoutError, RemoteUnavailableError } from '../remotes/errors';
import { ServerClient, type FetchLike } from '../remotes/server/server-client';
import { parseServerCheckout, parseServerOffer, ServerOfferClient } from './server-offer';

const PAID = {
  data: {
    paymentsEnabled: true,
    usdBeforeTax: true,
    plans: [
      {
        plan: 'Sync',
        storageBytes: 1073741824,
        itemBytes: 52428800,
        prices: [
          { period: 'Monthly', usdCents: 400, brlCents: 1990 },
          { period: 'Yearly', usdCents: 4000, brlCents: 19900 },
        ],
      },
    ],
    limits: null,
  },
};

const FREE = {
  data: { paymentsEnabled: false, usdBeforeTax: true, plans: [], limits: { quotaBytes: 5, itemBytes: null } },
};

function client(fetch: FetchLike): ServerOfferClient {
  return new ServerOfferClient(new ServerClient({ baseUrl: 'https://mosaic.example.com', fetch }));
}

function answering(status: number, body: unknown): FetchLike {
  return () => Promise.resolve(new Response(JSON.stringify(body), { status }));
}

describe('parseServerOffer', () => {
  it('given a server with payments, when its answer is read, then it has the plans and no limits', () => {
    // Act
    const offer = parseServerOffer(PAID);

    // Assert
    expect(offer).toEqual({
      paymentsEnabled: true,
      usdBeforeTax: true,
      plans: [
        {
          plan: 'Sync',
          storageBytes: 1073741824,
          itemBytes: 52428800,
          prices: [
            { period: 'Monthly', usdCents: 400, brlCents: 1990 },
            { period: 'Yearly', usdCents: 4000, brlCents: 19900 },
          ],
        },
      ],
      limits: null,
    });
  });

  it('given a server without payments, when its answer is read, then it has no plans and its limits, null for none', () => {
    // Act
    const offer = parseServerOffer(FREE);

    // Assert
    expect(offer).toEqual({
      paymentsEnabled: false,
      usdBeforeTax: true,
      plans: [],
      limits: { quotaBytes: 5, itemBytes: null },
    });
  });

  it.each([
    ['no data', {}],
    ['no payments flag', { data: { plans: [], limits: null } }],
    ['an unknown plan', { data: { ...PAID.data, plans: [{ ...PAID.data.plans[0], plan: 'Gold' }] } }],
    [
      'an unknown period',
      {
        data: {
          ...PAID.data,
          plans: [{ ...PAID.data.plans[0], prices: [{ period: 'Weekly', usdCents: 1, brlCents: 1 }] }],
        },
      },
    ],
    [
      'a price that is not a count',
      {
        data: {
          ...PAID.data,
          plans: [{ ...PAID.data.plans[0], prices: [{ period: 'Monthly', usdCents: 4.5, brlCents: 1 }] }],
        },
      },
    ],
    ['no limits without payments', { data: { paymentsEnabled: false, plans: [], limits: null } }],
  ])('given %s, when the answer is read, then it is refused', (_, json) => {
    // Act
    const reading = () => parseServerOffer(json);

    // Assert
    expect(reading).toThrow(TypeError);
  });
});

describe('ServerOfferClient', () => {
  it('given a server, when its offer is read, then it asks GET /api/server without a token', async () => {
    // Arrange
    const asked: string[] = [];
    const fetch: FetchLike = (url, init) => {
      asked.push(
        `${init.method ?? 'GET'} ${url} ${new Headers(init.headers).has('Authorization') ? 'token' : 'anonymous'}`,
      );
      return answering(200, FREE)(url, init);
    };

    // Act
    const offer = await client(fetch).read();

    // Assert
    expect(offer.paymentsEnabled).toBe(false);
    expect(asked).toEqual(['GET https://mosaic.example.com/api/server anonymous']);
  });

  it('given no connection, when the offer is read, then the server is unavailable (AF-02)', async () => {
    // Arrange
    const fetch: FetchLike = () => Promise.reject(new TypeError('fetch failed'));

    // Act
    const reading = client(fetch).read();

    // Assert
    await expect(reading).rejects.toBeInstanceOf(RemoteUnavailableError);
  });

  it('given a server that does not answer in time, when the offer is read, then it timed out (AF-02)', async () => {
    // Arrange
    const fetch: FetchLike = (_, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    const slow = new ServerOfferClient(
      new ServerClient({ baseUrl: 'https://mosaic.example.com', fetch, timeoutMs: 10 }),
    );

    // Act
    const reading = slow.read();

    // Assert
    await expect(reading).rejects.toBeInstanceOf(RemoteTimeoutError);
  });

  it('given an answer that is not an offer, when it is read, then it is a bad response', async () => {
    // Act
    const reading = client(answering(200, { data: { plans: 'none' } })).read();

    // Assert
    await expect(reading).rejects.toBeInstanceOf(RemoteBadResponseError);
  });
});

describe('parseServerCheckout', () => {
  it("given a server with payments, when its answer is read, then it has Paddle's environment and client token", () => {
    // Act
    const checkout = parseServerCheckout({
      data: { ...PAID.data, checkout: { environment: 'sandbox', clientToken: 'test_7d279f61a3499fed520f7cd8c08' } },
    });

    // Assert
    expect(checkout).toEqual({ environment: 'sandbox', clientToken: 'test_7d279f61a3499fed520f7cd8c08' });
  });

  it('given a server without payments, when its answer is read, then there is no checkout', () => {
    expect(parseServerCheckout(FREE)).toBeNull();
    expect(parseServerCheckout({ data: { ...FREE.data, checkout: null } })).toBeNull();
  });

  it.each([
    ['an unknown environment', { environment: 'staging', clientToken: 'test_abc' }],
    ['a token of another kind', { environment: 'production', clientToken: 'pdl_live_apikey_01' }],
    ['a token with markup', { environment: 'production', clientToken: 'live_<script>' }],
    ['no token', { environment: 'production' }],
  ])('given %s, when the answer is read, then it is refused', (_, checkout) => {
    expect(() => parseServerCheckout({ data: { ...PAID.data, checkout } })).toThrow(TypeError);
  });
});
