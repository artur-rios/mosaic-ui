import { parseServerCheckout, ServerClient, type FetchLike } from '@mosaic/core';

// The web host's checkout page (UC-72 step 3), at /checkout: the default payment link Paddle's transactions name, with
// Paddle's transaction in `_ptxn`. It reads Paddle's environment and client token from the server (`GET /api/server`),
// loads Paddle.js and initializes it, and Paddle.js opens the checkout for `_ptxn` itself, as Paddle documents for the
// default payment link: payment-method updates Paddle mails (`_paction`) included. The card or Pix is entered in
// Paddle's frame only (BR-67). Whatever goes wrong, the page says so in plain words: it never fails.

/** Paddle.js v2, from Paddle's CDN: the one script of another origin the page loads (its own CSP, nginx.conf). */
export const PADDLE_JS = 'https://cdn.paddle.com/paddle/v2/paddle.js';

/** The part of Paddle.js the page uses. */
export interface PaddleLike {
  Environment: { set: (environment: string) => void };
  Initialize: (options: { token: string; eventCallback: (event: { name?: string }) => void }) => void;
}

export interface CheckoutPageOptions {
  /** The page's query: `?_ptxn=txn_…`. */
  search: string;
  /** The server the web version is built for (VITE_MOSAIC_API_URL); null for none. */
  serverUrl: string | null;
  fetch: FetchLike;
  /** Loads a script and answers Paddle.js once it is there. */
  loadScript: (src: string) => Promise<PaddleLike>;
  /** Shows a line of text where the page says what is happening. */
  say: (text: string) => void;
}

export const CHECKOUT_TEXT = {
  opening: "Opening Paddle's checkout…",
  completed:
    'Payment received. You can close this tab: Mosaic shows your plan as soon as Paddle confirms it, and sync goes on.',
  closed:
    'The checkout was closed and nothing was paid. Close this tab, and subscribe again from Mosaic when you wish.',
  failed:
    'The payment did not go through, and nothing was charged. Try another card or method in the checkout, or close it.',
  error: 'The checkout could not be shown. Close this tab and try again from Mosaic.',
  nothingToPay: 'There is nothing to pay here. To subscribe, open Mosaic and choose a plan in Account › Plans.',
  noPayments: 'This server takes no payments, so there is nothing to pay here.',
  unreachable: 'The checkout cannot be opened now: the Mosaic server cannot be reached. Try again later.',
  paddleUnreachable: "The checkout cannot be opened now: Paddle's checkout cannot be reached. Try again later.",
} as const;

/** Paddle's transaction identifiers: `txn_` and 26 lowercase letters and digits. */
const TRANSACTION_ID = /^txn_[a-z\d]{26}$/u;

const EVENTS: Readonly<Record<string, string>> = {
  'checkout.completed': CHECKOUT_TEXT.completed,
  'checkout.closed': CHECKOUT_TEXT.closed,
  'checkout.payment.failed': CHECKOUT_TEXT.failed,
  'checkout.error': CHECKOUT_TEXT.error,
};

export async function openCheckoutPage({
  search,
  serverUrl,
  fetch,
  loadScript,
  say,
}: CheckoutPageOptions): Promise<void> {
  const transactions = new URLSearchParams(search).getAll('_ptxn');
  if (transactions.length !== 1 || !TRANSACTION_ID.test(transactions[0] ?? '')) {
    // A visit without a transaction (Paddle's own links name one): nothing for Paddle.js to open.
    say(CHECKOUT_TEXT.nothingToPay);
    return;
  }
  if (serverUrl === null) {
    say(CHECKOUT_TEXT.noPayments);
    return;
  }
  say(CHECKOUT_TEXT.opening);
  let checkout;
  try {
    checkout = await new ServerClient({ baseUrl: serverUrl, fetch }).request('GET', 'api/server', {
      authenticated: false,
      parse: parseServerCheckout,
    });
  } catch {
    say(CHECKOUT_TEXT.unreachable);
    return;
  }
  if (checkout === null) {
    say(CHECKOUT_TEXT.noPayments);
    return;
  }
  let paddle: PaddleLike;
  try {
    paddle = await loadScript(PADDLE_JS);
    if (checkout.environment === 'sandbox') {
      paddle.Environment.set('sandbox');
    }
    paddle.Initialize({
      token: checkout.clientToken,
      eventCallback: (event) => {
        const text = event.name === undefined ? undefined : EVENTS[event.name];
        if (text !== undefined) {
          say(text);
        }
      },
    });
  } catch {
    say(CHECKOUT_TEXT.paddleUnreachable);
  }
}
