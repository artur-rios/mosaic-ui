import { describe, expect, it } from 'vitest';

import { RemoteBadResponseError, RemoteTimeoutError, RemoteUnavailableError } from '../remotes/errors';
import { ServerClient, type FetchLike } from '../remotes/server/server-client';
import { parseServerOffer, ServerOfferClient } from './server-offer';

const PAID = {
  data: {
    paymentsEnabled: true,
    plans: [
      {
        plan: 'Sync',
        storageBytes: 1073741824,
        itemBytes: 52428800,
        prices: [
          {
            period: 'Monthly',
            amounts: [
              { currency: 'BRL', amount: 1990 },
              { currency: 'USD', amount: 400 },
            ],
          },
          {
            period: 'Yearly',
            amounts: [
              { currency: 'BRL', amount: 19900 },
              { currency: 'USD', amount: 4000 },
            ],
          },
        ],
      },
    ],
    limits: null,
  },
};

const FREE = {
  data: { paymentsEnabled: false, plans: [], limits: { quotaBytes: 5, itemBytes: null } },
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
    expect(offer).toEqual({ paymentsEnabled: true, plans: PAID.data.plans, limits: null });
  });

  it('given a server that has not read its catalogue yet, when its answer is read, then its plans have no prices', () => {
    // Act
    const offer = parseServerOffer({ data: { ...PAID.data, plans: [{ ...PAID.data.plans[0], prices: [] }] } });

    // Assert
    expect(offer.plans[0]?.prices).toEqual([]);
  });

  it('given a price in another currency, when the answer is read, then it is kept', () => {
    // Act
    const offer = parseServerOffer({
      data: {
        ...PAID.data,
        plans: [
          { ...PAID.data.plans[0], prices: [{ period: 'Monthly', amounts: [{ currency: 'EUR', amount: 350 }] }] },
        ],
      },
    });

    // Assert
    expect(offer.plans[0]?.prices).toEqual([{ period: 'Monthly', amounts: [{ currency: 'EUR', amount: 350 }] }]);
  });

  it('given a server without payments, when its answer is read, then it has no plans and its limits, null for none', () => {
    // Act
    const offer = parseServerOffer(FREE);

    // Assert
    expect(offer).toEqual({
      paymentsEnabled: false,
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
          plans: [{ ...PAID.data.plans[0], prices: [{ period: 'Weekly', amounts: [] }] }],
        },
      },
    ],
    [
      'an amount that is not a count',
      {
        data: {
          ...PAID.data,
          plans: [
            { ...PAID.data.plans[0], prices: [{ period: 'Monthly', amounts: [{ currency: 'USD', amount: 4.5 }] }] },
          ],
        },
      },
    ],
    [
      'a currency that is no ISO 4217 code',
      {
        data: {
          ...PAID.data,
          plans: [
            { ...PAID.data.plans[0], prices: [{ period: 'Monthly', amounts: [{ currency: 'usd', amount: 4 }] }] },
          ],
        },
      },
    ],
    ['no amounts', { data: { ...PAID.data, plans: [{ ...PAID.data.plans[0], prices: [{ period: 'Monthly' }] }] } }],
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
