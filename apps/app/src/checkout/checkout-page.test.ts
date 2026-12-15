import { describe, expect, it, vi } from 'vitest';

import { CHECKOUT_TEXT, openCheckoutPage, PADDLE_JS, type CheckoutPageOptions, type PaddleLike } from './checkout-page';

const TXN = 'txn_01hv8wptq8987qeep44cyrewp9';
const SERVER = 'https://mosaic-api.example.com';

function answer(status: number, body: unknown): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

const PAID = {
  data: {
    paymentsEnabled: true,
    usdBeforeTax: true,
    plans: [],
    limits: null,
    checkout: { environment: 'sandbox', clientToken: 'test_7d279f61a3499fed520f7cd8c08' },
  },
};

function page(overrides: Partial<CheckoutPageOptions> = {}) {
  const said: string[] = [];
  const environments: string[] = [];
  let initialized: Parameters<PaddleLike['Initialize']>[0] | null = null;
  const paddle: PaddleLike = {
    Environment: {
      set: (environment) => {
        environments.push(environment);
      },
    },
    Initialize: (options) => {
      initialized = options;
    },
  };
  const loadScript = vi.fn(() => Promise.resolve(paddle));
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => answer(200, PAID));
  const options: CheckoutPageOptions = {
    search: `?_ptxn=${TXN}`,
    serverUrl: SERVER,
    fetch,
    loadScript,
    say: (text) => said.push(text),
    ...overrides,
  };
  return { options, said, environments, loadScript, fetch, initialized: () => initialized };
}

describe('openCheckoutPage', () => {
  it("given Paddle's transaction in the address, when the page opens, then Paddle.js is loaded in the server's environment with its client token, and opens the checkout itself (UC-72 step 3)", async () => {
    // Arrange
    const { options, environments, loadScript, fetch, initialized } = page();

    // Act
    await openCheckoutPage(options);

    // Assert
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${SERVER}/api/server`]);
    expect(loadScript).toHaveBeenCalledWith(PADDLE_JS);
    expect(environments).toEqual(['sandbox']);
    expect(initialized()?.token).toBe('test_7d279f61a3499fed520f7cd8c08');
  });

  it('given the production environment, when the page opens, then the environment is left as Paddle sets it', async () => {
    // Arrange
    const production = { data: { ...PAID.data, checkout: { environment: 'production', clientToken: 'live_abc123' } } };
    const { options, environments, initialized } = page({ fetch: () => answer(200, production) });

    // Act
    await openCheckoutPage(options);

    // Assert
    expect(environments).toEqual([]);
    expect(initialized()?.token).toBe('live_abc123');
  });

  it.each([
    ['checkout.completed', CHECKOUT_TEXT.completed],
    ['checkout.closed', CHECKOUT_TEXT.closed],
    ['checkout.payment.failed', CHECKOUT_TEXT.failed],
    ['checkout.error', CHECKOUT_TEXT.error],
  ])(
    'given the checkout open, when Paddle tells %s, then the page says so plainly (AF-01, AF-02)',
    async (name, text) => {
      // Arrange
      const { options, said, initialized } = page();
      await openCheckoutPage(options);

      // Act
      initialized()?.eventCallback({ name });

      // Assert
      expect(said.at(-1)).toBe(text);
    },
  );

  it.each([
    ['no transaction', ''],
    ['a malformed transaction', '?_ptxn=txn_X'],
    ['two transactions', `?_ptxn=${TXN}&_ptxn=${TXN}`],
  ])(
    'given %s in the address, when the page opens, then it says there is nothing to pay here and loads nothing',
    async (_, search) => {
      // Arrange
      const { options, said, loadScript, fetch } = page({ search });

      // Act
      await openCheckoutPage(options);

      // Assert
      expect(said).toEqual([CHECKOUT_TEXT.nothingToPay]);
      expect(fetch).not.toHaveBeenCalled();
      expect(loadScript).not.toHaveBeenCalled();
    },
  );

  it.each<[string, Partial<CheckoutPageOptions>, string]>([
    ['no server in the build', { serverUrl: null }, CHECKOUT_TEXT.noPayments],
    [
      'a server without payments',
      { fetch: () => answer(200, { data: { paymentsEnabled: false, plans: [], limits: {} } }) },
      CHECKOUT_TEXT.noPayments,
    ],
    ['the server out of reach', { fetch: () => Promise.reject(new TypeError('offline')) }, CHECKOUT_TEXT.unreachable],
    [
      'an answer the page cannot read',
      { fetch: () => answer(200, { data: { checkout: { environment: 'x' } } }) },
      CHECKOUT_TEXT.unreachable,
    ],
    [
      'Paddle.js out of reach',
      { loadScript: () => Promise.reject(new Error('blocked')) },
      CHECKOUT_TEXT.paddleUnreachable,
    ],
  ])('given %s, when the page opens, then it says so and never fails', async (_, overrides, text) => {
    // Arrange
    const { options, said } = page(overrides);

    // Act
    await openCheckoutPage(options);

    // Assert
    expect(said.at(-1)).toBe(text);
  });
});
