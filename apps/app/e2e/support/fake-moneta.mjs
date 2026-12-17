// A stand-in for Moneta in the end-to-end suite (UC-72 to UC-76), run in its own container (support/environment.ts):
// the part of Moneta's App API the paid mosaic-api calls, through MOSAIC_MONETA_TEST_API_URL, which the server honours
// in its E2E environment alone, and Moneta's hosted pages a buyer uses: the checkout and the customer area.
//
// The App API, under /api/v1, answers Moneta's envelope, { success, errors, data }:
//
//   - Every call needs the server's API key as its Bearer token (MONETA_API_KEY); any other is refused with 401.
//   - GET /products answers the three plans' products, each with its monthly and yearly price, priced in US dollars and
//     reais as the requirements' table prices them. A price's id is `price_e2e_<plan>_<monthly|yearly>`.
//   - POST /checkouts (201) opens a checkout for one price, keeping its request body, and answers its address on
//     Moneta's public host (MONETA_PUBLIC_URL): /checkout/{id}. GET /checkouts/{id} answers it.
//   - POST /subscriptions/{id}/change changes its price by Moneta's rule: a longer period applies now, a new period
//     starting with the unused time credited, whatever the plan; the same period with a bigger plan applies now, its
//     end unchanged; a shorter period, or the same period with a smaller plan, is scheduled for the renewal
//     (`scheduledPriceId`); the current price answers "Unchanged" and clears a scheduled change. A change applied now is
//     sent as subscription.updated; a scheduled one sends nothing.
//   - POST /subscriptions/{id}/cancel cancels it: `Immediately` ends it (subscription.canceled), `AtPeriodEnd` sets it
//     to cancel at its period's end (subscription.updated). GET /subscriptions/{id} answers it.
//   - POST /customers/{id}/session-links (201) answers a link of the customer area on the public host, keeping the
//     request body: /customer/session/{token}, back to the body's `returnUrl`.
//
// Events go to the server (MONETA_EVENTS_URL) one at a time, in order, each signed as Moneta signs them, by Standard
// Webhooks: `webhook-signature: v1,<base64 HMAC-SHA256>` of `{id}.{timestamp}.{body}`, keyed by the base64 part of the
// secret (MONETA_WEBHOOK_SECRET). A delivery the server does not answer 2xx is sent again, as Moneta does, a few
// times. Each event's `createdAt` is later than the one before, by the real clock. A subscription event carries the
// whole subscription, its metadata the checkout's, which holds the server's signed reference to the account.
//
// The hosted pages, which the journeys' browser reaches at the public host (support/paid-server.ts routes it here):
//
//   - GET /checkout/{id}: the checkout, a region named "Moneta's checkout" with the price and a Pay button. Paying
//     (POST /checkout/{id}/pay) creates the customer and the subscription, its period a month or a year from now, sends
//     checkout.paid and then subscription.created, and once the server has both, goes back to the checkout's
//     `successUrl` (303). Its "Back to Mosaic" link is the checkout's `cancelUrl`.
//   - GET /customer/session/{token}: the customer area, a region named "Moneta's customer area" with the customer's
//     subscriptions and what can be done to each: "Pay the overdue bill" (past due or suspended: active again,
//     subscription.updated or subscription.reactivated), "Cancel at the end of the period" (subscription.updated) and
//     "Refund the last payment" (refunded in full, the subscription ended at once: subscription.canceled), each
//     answering the customer area again, saying what was done, once the server has the event. Its "Back to Mosaic"
//     link is the session's `returnUrl`.
//
// The journeys' controls, under /_e2e, are not Moneta's: GET /_e2e/checkouts answers the checkouts' request bodies,
// GET /_e2e/checkouts/{id} the id of the subscription its payment created, GET /_e2e/session-links the session links'
// request bodies, GET /_e2e/subscriptions/{id}/changes the bodies of its changes, and POST
// /_e2e/subscriptions/{id}/past-due and /suspend make a renewal's payment fail, as Moneta's dunning does: past due
// (subscription.past_due), then suspended (subscription.suspended). Each answers once the server has the event.
import { Buffer } from 'node:buffer';
import { createHmac, randomBytes } from 'node:crypto';
import { createServer, request as send } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { env, stdout } from 'node:process';
import { URL } from 'node:url';

const API_KEY = env.MONETA_API_KEY ?? '';
const WEBHOOK_KEY = Buffer.from((env.MONETA_WEBHOOK_SECRET ?? '').replace(/^whsec_/u, ''), 'base64');
const PUBLIC_URL = (env.MONETA_PUBLIC_URL ?? '').replace(/\/$/u, '');
const EVENTS_URL = env.MONETA_EVENTS_URL ?? '';

/** How many times a delivery is sent before it is given up, and how long apart. */
const DELIVERY_ATTEMPTS = 10;
const DELIVERY_PAUSE_MS = 500;

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** A Moneta identifier: the prefix and 24 lowercase letters and digits. */
function newId(prefix) {
  return `${prefix}_${[...randomBytes(24)].map((byte) => ALPHABET[byte % ALPHABET.length]).join('')}`;
}

/** The plans, smallest first, their names, and their prices in US cents and centavos: monthly, then yearly. */
const PLANS = ['sync', 'syncplus', 'syncpro'];
const NAMES = { sync: 'Sync', syncplus: 'Sync Plus', syncpro: 'Sync Pro' };
const AMOUNTS = {
  sync: { monthly: [400, 1990], yearly: [4000, 19900] },
  syncplus: { monthly: [800, 3990], yearly: [8000, 39900] },
  syncpro: { monthly: [1500, 7490], yearly: [15000, 74900] },
};
const PERIODS = ['monthly', 'yearly'];

function priceId(plan, period) {
  return `price_e2e_${plan}_${period}`;
}

/** The plan and period of `price`, or null for a price the catalogue does not hold. */
function priceOf(price) {
  const [, plan, period] = /^price_e2e_([a-z]+)_([a-z]+)$/u.exec(price ?? '') ?? [];
  return PLANS.includes(plan) && PERIODS.includes(period) ? { plan, period } : null;
}

function priceText(price) {
  const { plan, period } = priceOf(price);
  const [usd, brl] = AMOUNTS[plan][period];
  return `${NAMES[plan]}, ${period}: US$ ${(usd / 100).toFixed(2)} or R$ ${(brl / 100).toFixed(2)}`;
}

function catalogue() {
  return PLANS.map((plan) => ({
    id: `prod_e2e_${plan}`,
    name: NAMES[plan],
    prices: PERIODS.map((period) => ({
      id: priceId(plan, period),
      amounts: [
        { currency: 'USD', amount: AMOUNTS[plan][period][0] },
        { currency: 'BRL', amount: AMOUNTS[plan][period][1] },
      ],
    })),
  }));
}

/** A period's end from `from`: a month or a year on. */
function periodEnd(from, period) {
  const ends = new Date(from);
  if (period === 'yearly') {
    ends.setUTCFullYear(ends.getUTCFullYear() + 1);
  } else {
    ends.setUTCMonth(ends.getUTCMonth() + 1);
  }
  return ends;
}

/** The checkouts, by id: their request bodies, state, and the subscription their payment created. */
const checkouts = new Map();
/** The subscriptions, by id. */
const subscriptions = new Map();
/** The customer area's sessions, by token: the customer and the address back. */
const sessions = new Map();
/** Every session link's request body, in order. */
const sessionLinks = [];

function checkoutObject(id, checkout) {
  return {
    id,
    url: `${PUBLIC_URL}/checkout/${id}`,
    state: checkout.state,
    priceId: checkout.body.priceId,
    quantity: checkout.body.quantity ?? 1,
    customerId: checkout.customerId,
    currency: 'USD',
    total: AMOUNTS[priceOf(checkout.body.priceId).plan][priceOf(checkout.body.priceId).period][0],
    expiresAt: checkout.expiresAt,
    subscriptionId: checkout.subscriptionId,
    metadata: checkout.body.metadata ?? {},
  };
}

function subscriptionObject(id, subscription) {
  return {
    id,
    customerId: subscription.customerId,
    priceId: subscription.priceId,
    scheduledPriceId: subscription.scheduledPriceId,
    quantity: 1,
    state: subscription.state,
    currentPeriodEnd: subscription.currentPeriodEnd.toISOString(),
    trialEnd: null,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    metadata: subscription.metadata,
  };
}

/** The last event's time: each one is later, so the server applies them in the order they were made. */
let lastCreatedAt = 0;

function createdAt() {
  lastCreatedAt = Math.max(Date.now(), lastCreatedAt + 1);
  return new Date(lastCreatedAt).toISOString();
}

/** Posts one signed delivery of `body`; its status. */
function post(id, body) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', WEBHOOK_KEY).update(`${id}.${timestamp}.${body}`).digest('base64');
  return new Promise((resolve) => {
    const posted = send(
      EVENTS_URL,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'webhook-id': id,
          'webhook-timestamp': timestamp,
          'webhook-signature': `v1,${signature}`,
        },
      },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode ?? 0));
      },
    );
    posted.on('error', () => resolve(0));
    posted.end(body);
  });
}

/** The deliveries, one after the other. */
let deliveries = Promise.resolve();

/**
 * Sends the event `type` of `data` to the server, after every event before it, as often as it takes to be answered
 * 2xx, up to DELIVERY_ATTEMPTS times. Resolves to whether it was delivered.
 */
function deliver(type, data) {
  const id = newId('evt');
  const body = JSON.stringify({ id, type, createdAt: createdAt(), data });
  const delivered = deliveries.then(async () => {
    for (let attempt = 1; attempt <= DELIVERY_ATTEMPTS; attempt++) {
      const status = await post(id, body);
      if (status >= 200 && status <= 299) {
        return true;
      }
      await sleep(DELIVERY_PAUSE_MS);
    }
    stdout.write(`fake Moneta gave up delivering ${type}\n`);
    return false;
  });
  deliveries = delivered;
  return delivered;
}

function deliverSubscription(type, id) {
  return deliver(type, subscriptionObject(id, subscriptions.get(id)));
}

function answer(response, status, data, errors = []) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ success: errors.length === 0, errors, data: data ?? null }));
}

function refuse(response, status, code) {
  answer(response, status, null, [code]);
}

function page(response, status, title, body) {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
  response.end(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>${title}</title></head>
  <body><main>${body}</main></body>
</html>`);
}

function seeOther(response, location) {
  response.writeHead(303, { location });
  response.end();
}

function escape(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

async function readJson(request) {
  try {
    return JSON.parse((await readBody(request)) || '{}');
  } catch {
    return null;
  }
}

/** Pays the checkout `id`: its customer and subscription are created, and the server told of both. */
async function pay(id, checkout) {
  const now = new Date();
  const subscriptionId = newId('sub');
  checkout.state = 'Paid';
  checkout.customerId = checkout.body.customerId ?? newId('cus');
  checkout.subscriptionId = subscriptionId;
  subscriptions.set(subscriptionId, {
    checkoutId: id,
    customerId: checkout.customerId,
    priceId: checkout.body.priceId,
    scheduledPriceId: null,
    state: 'Active',
    currentPeriodEnd: periodEnd(now, priceOf(checkout.body.priceId).period),
    cancelAtPeriodEnd: false,
    metadata: checkout.body.metadata ?? {},
    changes: [],
  });
  const paid = deliver('checkout.paid', checkoutObject(id, checkout));
  const created = deliverSubscription('subscription.created', subscriptionId);
  return (await paid) && (await created);
}

/** When changing `subscription` to `price` applies, by Moneta's rule: "Now", "Renewal" or "Unchanged". */
function timingOf(subscription, price) {
  if (price === subscription.priceId) {
    return 'Unchanged';
  }
  const from = priceOf(subscription.priceId);
  const to = priceOf(price);
  if (to.period !== from.period) {
    return PERIODS.indexOf(to.period) > PERIODS.indexOf(from.period) ? 'Now' : 'Renewal';
  }
  return PLANS.indexOf(to.plan) > PLANS.indexOf(from.plan) ? 'Now' : 'Renewal';
}

function change(id, subscription, price) {
  const timing = timingOf(subscription, price);
  subscription.scheduledPriceId = timing === 'Renewal' ? price : null;
  if (timing === 'Now') {
    const longer = priceOf(price).period !== priceOf(subscription.priceId).period;
    subscription.priceId = price;
    if (longer) {
      subscription.currentPeriodEnd = periodEnd(new Date(), priceOf(price).period);
    }
    void deliverSubscription('subscription.updated', id);
  }
}

function checkoutPage(id, checkout) {
  if (checkout.state !== 'Open') {
    return `<section aria-label="Moneta's checkout"><p role="status">This checkout is closed.</p></section>`;
  }
  return `<section aria-label="Moneta's checkout">
  <h1>Pay for your subscription</h1>
  <p>${escape(priceText(checkout.body.priceId))}, by card.</p>
  <form method="post" action="/checkout/${id}/pay"><button type="submit">Pay</button></form>
  <a href="${escape(checkout.body.cancelUrl)}">Back to Mosaic</a>
</section>`;
}

const DONE = {
  pay: 'The overdue bill was paid.',
  cancel: 'The subscription cancels at the end of the period.',
  refund: 'The last payment was refunded, and the subscription ended.',
};

function customerAreaPage(token, session, done) {
  const owned = [...subscriptions.entries()].filter(
    ([, subscription]) => subscription.customerId === session.customerId,
  );
  const items = owned
    .map(([id, subscription]) => {
      const { plan, period } = priceOf(subscription.priceId);
      const actions = [];
      if (subscription.state === 'PastDue' || subscription.state === 'Suspended') {
        actions.push(['pay', 'Pay the overdue bill']);
      }
      if (subscription.state === 'Active' && !subscription.cancelAtPeriodEnd) {
        actions.push(['cancel', 'Cancel at the end of the period']);
      }
      if (subscription.state !== 'Canceled') {
        actions.push(['refund', 'Refund the last payment']);
      }
      const forms = actions
        .map(
          ([action, label]) =>
            `<form method="post" action="/customer/session/${token}/subscriptions/${id}/${action}"><button type="submit">${label}</button></form>`,
        )
        .join('');
      const state = subscription.cancelAtPeriodEnd
        ? `${subscription.state}, cancels at the end of the period`
        : subscription.state;
      return `<li><p>${NAMES[plan]}, ${period}: ${escape(state)}</p>${forms}</li>`;
    })
    .join('');
  return `<section aria-label="Moneta's customer area">
  <h1>Your subscriptions</h1>
  <p role="status">${done === null ? '' : escape(DONE[done] ?? '')}</p>
  <ul>${items}</ul>
  <a href="${escape(session.returnUrl ?? '/')}">Back to Mosaic</a>
</section>`;
}

/** The customer area's action `action` on the subscription `id`; whether the server has its event. */
async function act(action, id, subscription) {
  switch (action) {
    case 'pay': {
      const suspended = subscription.state === 'Suspended';
      subscription.state = 'Active';
      return deliverSubscription(suspended ? 'subscription.reactivated' : 'subscription.updated', id);
    }
    case 'cancel':
      subscription.cancelAtPeriodEnd = true;
      return deliverSubscription('subscription.updated', id);
    default:
      subscription.state = 'Canceled';
      subscription.scheduledPriceId = null;
      return deliverSubscription('subscription.canceled', id);
  }
}

/** The App API, under /api/v1. */
async function api(request, response, path) {
  if (request.headers.authorization !== `Bearer ${API_KEY}`) {
    refuse(response, 401, 'unauthorized');
    return;
  }
  if (request.method === 'GET' && path === '/products') {
    answer(response, 200, catalogue());
    return;
  }
  if (request.method === 'POST' && path === '/checkouts') {
    const body = await readJson(request);
    if (body === null || priceOf(body.priceId) === null || typeof body.successUrl !== 'string') {
      refuse(response, 422, 'checkout-invalid');
      return;
    }
    const id = newId('chk');
    const checkout = {
      body,
      state: 'Open',
      customerId: body.customerId ?? null,
      subscriptionId: null,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
    checkouts.set(id, checkout);
    answer(response, 201, checkoutObject(id, checkout));
    return;
  }
  const checkoutRead = /^\/checkouts\/(chk_[a-z0-9]{24})$/u.exec(path);
  if (request.method === 'GET' && checkoutRead !== null) {
    const checkout = checkouts.get(checkoutRead[1]);
    if (checkout === undefined) {
      refuse(response, 404, 'not-found');
      return;
    }
    answer(response, 200, checkoutObject(checkoutRead[1], checkout));
    return;
  }
  const subscriptionCall = /^\/subscriptions\/(sub_[a-z0-9]{24})(\/change|\/cancel)?$/u.exec(path);
  const subscription = subscriptionCall === null ? undefined : subscriptions.get(subscriptionCall[1]);
  if (subscriptionCall !== null && subscription === undefined) {
    refuse(response, 404, 'not-found');
    return;
  }
  if (subscriptionCall !== null && request.method === 'GET' && subscriptionCall[2] === undefined) {
    answer(response, 200, subscriptionObject(subscriptionCall[1], subscription));
    return;
  }
  if (subscriptionCall !== null && request.method === 'POST' && subscriptionCall[2] === '/change') {
    const body = await readJson(request);
    if (body === null || priceOf(body.priceId) === null) {
      refuse(response, 422, 'price-invalid');
      return;
    }
    if (subscription.state !== 'Active') {
      refuse(response, 409, 'subscription-not-active');
      return;
    }
    subscription.changes.push(body);
    change(subscriptionCall[1], subscription, body.priceId);
    answer(response, 200, subscriptionObject(subscriptionCall[1], subscription));
    return;
  }
  if (subscriptionCall !== null && request.method === 'POST' && subscriptionCall[2] === '/cancel') {
    const body = await readJson(request);
    if (body === null || !['Immediately', 'AtPeriodEnd'].includes(body.timing)) {
      refuse(response, 422, 'timing-invalid');
      return;
    }
    if (subscription.state === 'Canceled') {
      refuse(response, 409, 'subscription-canceled');
      return;
    }
    if (body.timing === 'Immediately') {
      subscription.state = 'Canceled';
      subscription.scheduledPriceId = null;
    } else {
      subscription.cancelAtPeriodEnd = true;
    }
    answer(response, 200, subscriptionObject(subscriptionCall[1], subscription));
    void deliverSubscription(
      body.timing === 'Immediately' ? 'subscription.canceled' : 'subscription.updated',
      subscriptionCall[1],
    );
    return;
  }
  const sessionLink = /^\/customers\/(cus_[a-z0-9]{24})\/session-links$/u.exec(path);
  if (request.method === 'POST' && sessionLink !== null) {
    const body = await readJson(request);
    if (![...subscriptions.values()].some((held) => held.customerId === sessionLink[1])) {
      refuse(response, 404, 'not-found');
      return;
    }
    sessionLinks.push(body);
    const token = randomBytes(24).toString('base64url');
    sessions.set(token, { customerId: sessionLink[1], returnUrl: body?.returnUrl ?? null });
    answer(response, 201, {
      url: `${PUBLIC_URL}/customer/session/${token}`,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    });
    return;
  }
  refuse(response, 404, 'not-found');
}

/** The journeys' controls, under /_e2e. */
async function controls(request, response, path) {
  if (request.method === 'GET' && path === '/_e2e/checkouts') {
    answer(
      response,
      200,
      [...checkouts.values()].map((checkout) => checkout.body),
    );
    return;
  }
  if (request.method === 'GET' && path === '/_e2e/session-links') {
    answer(response, 200, sessionLinks);
    return;
  }
  const checkoutOf = /^\/_e2e\/checkouts\/(chk_[a-z0-9]{24})$/u.exec(path);
  if (request.method === 'GET' && checkoutOf !== null) {
    const checkout = checkouts.get(checkoutOf[1]);
    if (checkout === undefined) {
      refuse(response, 404, 'not-found');
      return;
    }
    answer(response, 200, { subscriptionId: checkout.subscriptionId });
    return;
  }
  const subscriptionOf = /^\/_e2e\/subscriptions\/(sub_[a-z0-9]{24})\/(changes|past-due|suspend)$/u.exec(path);
  const subscription = subscriptionOf === null ? undefined : subscriptions.get(subscriptionOf[1]);
  if (subscriptionOf === null || subscription === undefined) {
    refuse(response, 404, 'not-found');
    return;
  }
  if (request.method === 'GET' && subscriptionOf[2] === 'changes') {
    answer(response, 200, subscription.changes);
    return;
  }
  if (request.method === 'POST' && subscriptionOf[2] !== 'changes') {
    const pastDue = subscriptionOf[2] === 'past-due';
    subscription.state = pastDue ? 'PastDue' : 'Suspended';
    const delivered = await deliverSubscription(
      pastDue ? 'subscription.past_due' : 'subscription.suspended',
      subscriptionOf[1],
    );
    if (delivered) {
      answer(response, 200, subscriptionObject(subscriptionOf[1], subscription));
    } else {
      refuse(response, 502, 'not-delivered');
    }
    return;
  }
  refuse(response, 404, 'not-found');
}

/** Moneta's hosted pages: the checkout and the customer area. */
async function hosted(request, response, url) {
  const checkoutPath = /^\/checkout\/(chk_[a-z0-9]{24})(\/pay)?$/u.exec(url.pathname);
  const checkout = checkoutPath === null ? undefined : checkouts.get(checkoutPath[1]);
  if (checkoutPath !== null && checkout !== undefined) {
    if (request.method === 'GET' && checkoutPath[2] === undefined) {
      page(response, 200, 'Checkout', checkoutPage(checkoutPath[1], checkout));
      return;
    }
    if (request.method === 'POST' && checkoutPath[2] === '/pay') {
      await readBody(request);
      if (checkout.state !== 'Open') {
        page(response, 409, 'Checkout', checkoutPage(checkoutPath[1], checkout));
        return;
      }
      if (await pay(checkoutPath[1], checkout)) {
        seeOther(response, checkout.body.successUrl);
      } else {
        page(response, 502, 'Checkout', '<p role="alert">The payment was taken, but Mosaic was not told.</p>');
      }
      return;
    }
  }
  const area =
    /^\/customer\/session\/([A-Za-z0-9_-]{32})(?:\/subscriptions\/(sub_[a-z0-9]{24})\/(pay|cancel|refund))?$/u.exec(
      url.pathname,
    );
  const session = area === null ? undefined : sessions.get(area[1]);
  if (area !== null && session !== undefined) {
    if (request.method === 'GET' && area[2] === undefined) {
      page(response, 200, 'Customer area', customerAreaPage(area[1], session, null));
      return;
    }
    const subscription = area[2] === undefined ? undefined : subscriptions.get(area[2]);
    if (request.method === 'POST' && subscription?.customerId === session.customerId) {
      await readBody(request);
      if (await act(area[3], area[2], subscription)) {
        page(response, 200, 'Customer area', customerAreaPage(area[1], session, area[3]));
      } else {
        page(response, 502, 'Customer area', '<p role="alert">Mosaic was not told.</p>');
      }
      return;
    }
  }
  page(response, 404, 'Not found', '<p>Not found.</p>');
}

const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? '/', 'http://moneta');
    if (url.pathname.startsWith('/api/v1/')) {
      await api(request, response, url.pathname.slice('/api/v1'.length));
    } else if (url.pathname.startsWith('/_e2e/')) {
      await controls(request, response, url.pathname);
    } else {
      await hosted(request, response, url);
    }
  })().catch((error) => {
    stdout.write(`fake Moneta failed: ${String(error)}\n`);
    if (!response.headersSent) {
      response.writeHead(500);
    }
    response.end();
  });
});

server.listen(8080, () => {
  stdout.write('fake Moneta listening\n');
});
