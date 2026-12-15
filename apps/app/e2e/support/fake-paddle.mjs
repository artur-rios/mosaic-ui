// A stand-in for Paddle in the end-to-end suite (UC-72), run in its own container (support/environment.ts): the part
// of Paddle Billing's API the paid mosaic-api calls, through MOSAIC_PADDLE_TEST_API_URL, which the server honours in
// its E2E environment alone, and the payment a buyer makes in Paddle's checkout.
//
//   - Every API call needs the server's API key as its Bearer token (PADDLE_API_KEY); any other is refused with 403.
//   - GET /event-types answers 200: the server's check that Paddle can be reached.
//   - POST /transactions creates a draft transaction for the one price it names, keeping its custom data, and
//     answers its checkout address as Paddle does: the default payment link (PADDLE_CHECKOUT_URL) with `_ptxn` set.
//   - POST /subscriptions/{id}/cancel answers 200.
//   - PATCH /subscriptions/{id}/preview previews a change of its price (UC-73), the same every time: 700 US cents
//     charged now for `prorated_immediately`, nothing for `do_not_bill`, and the new price's catalog amount from the
//     renewal, at the period's end.
//   - PATCH /subscriptions/{id} changes its price, and notifies the server of it, as Paddle does, with
//     subscription.updated: the period unchanged.
//   - POST /customers/{id}/portal-sessions creates a session of the customer portal (UC-74) for the subscriptions it
//     names, which must be the customer's, answering its links as Paddle does: the overview, and each subscription's
//     links to cancel it and to update its payment method, on the sandbox portal's host, each with its own token.
//
// The customer portal (the journeys' page at the sandbox portal's address) cancels with POST /_e2e/portal/cancel
// {url}, which is not Paddle's: for a link to cancel that a session gave, Paddle schedules the cancellation at the
// period's end and notifies the server with subscription.updated, the subscription still active. GET
// /_e2e/portal-sessions answers the sessions' request bodies.
//
// The checkout (the journeys' fake Paddle.js) pays a transaction with POST /transactions/{id}/pay, which is not
// Paddle's: Paddle then notifies the server as its notification destination does, signed with the destination's
// secret (PADDLE_NOTIFICATION_SECRET) as `Paddle-Signature: ts=…;h1=…`, with transaction.completed and then
// subscription.created, each carrying the transaction's custom data. A subscription's period runs a month from now.
// GET /_e2e/transactions answers the transactions' request bodies, and GET /_e2e/transactions/{id}/patches the bodies
// of the PATCHes of the subscription its payment created, for the journeys to read what Mosaic sent.
//
// A refund (UC-76) is asked with POST /_e2e/subscriptions/{id}/refund, which is not Paddle's: Paddle approves a full
// refund of the subscription's first transaction and notifies the server with adjustment.created, as it does when its
// support refunds a buyer. GET /_e2e/transactions/{id}/subscription answers the id of the subscription a transaction's
// payment created.
import { Buffer } from 'node:buffer';
import { createHmac, randomBytes } from 'node:crypto';
import { createServer, request as send } from 'node:http';
import { env, stdout } from 'node:process';
import { URL } from 'node:url';

const API_KEY = env.PADDLE_API_KEY ?? '';
const SECRET = env.PADDLE_NOTIFICATION_SECRET ?? '';
const CHECKOUT_URL = env.PADDLE_CHECKOUT_URL ?? '';
const NOTIFICATIONS_URL = env.PADDLE_NOTIFICATIONS_URL ?? '';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** A Paddle identifier: the prefix and 26 lowercase letters and digits. */
function newId(prefix) {
  return `${prefix}_${[...randomBytes(26)].map((byte) => ALPHABET[byte % ALPHABET.length]).join('')}`;
}

/** Paddle's timestamps: RFC 3339 with microseconds. */
function timestamp(date) {
  return date.toISOString().replace(/\.(\d{3})Z$/u, '.$1000Z');
}

/** The transactions created, by id: their request bodies, and whether they were paid. */
const transactions = new Map();

/** The subscriptions created by paying, by id: their transaction, price, period, custom data and PATCH bodies. */
const subscriptions = new Map();

/** The customer portal's sessions created: their request bodies, and the links they gave, by token. */
const portalSessions = [];
const portalLinks = new Map();

/** The customer every payment makes: Paddle's id of the buyer. */
const CUSTOMER = 'ctm_01hv6y1jedq4p1n0yqn5ba3ky4';

/** The sandbox customer portal's host, where a session's links go. */
const PORTAL = 'https://sandbox-customer-portal.paddle.com';

/** A link of the portal's session `session`, for `action` on `subscriptionId` (or none), with its own token. */
function portalLink(session, action, subscriptionId) {
  const url = new URL(`${PORTAL}/${session}`);
  url.searchParams.set('action', action);
  if (subscriptionId !== null) {
    url.searchParams.set('subscription_id', subscriptionId);
  }
  const token = newId('pga');
  url.searchParams.set('token', token);
  portalLinks.set(token, { action, subscriptionId });
  return url.toString();
}

/** The catalog's monthly price in US cents of each plan (a year costs ten months), as the prices' ids name them. */
const MONTHLY_CENTS = { sync: 400, syncplus: 800, syncpro: 1500 };

/** The amount of `price` (`pri_e2e_<plan>_<period>`) in US cents. */
function centsOf(price) {
  const [, plan, period] = /^pri_e2e_([a-z]+)_([a-z]+)$/u.exec(price) ?? [];
  const monthly = MONTHLY_CENTS[plan] ?? 0;
  return period === 'yearly' ? monthly * 10 : monthly;
}

/** The subscription entity as the subscription.* events carry it. */
function subscriptionEntity(id, subscription) {
  return {
    id,
    status: 'active',
    customer_id: CUSTOMER,
    transaction_id: subscription.transactionId,
    first_billed_at: subscription.period.starts_at,
    canceled_at: null,
    paused_at: null,
    current_billing_period: subscription.period,
    scheduled_change: subscription.scheduledChange ?? null,
    items: [{ status: 'active', quantity: 1, price: { id: subscription.price } }],
    custom_data: subscription.customData,
  };
}

function answer(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(body === undefined ? '' : JSON.stringify(body));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

/** Posts `eventType` with `data` to the server, signed as Paddle signs a notification. */
async function notify(eventType, data) {
  const now = new Date();
  const body = JSON.stringify({
    event_id: newId('evt'),
    event_type: eventType,
    occurred_at: timestamp(now),
    notification_id: newId('ntf'),
    data,
  });
  const ts = String(Math.floor(now.getTime() / 1000));
  const h1 = createHmac('sha256', SECRET).update(`${ts}:${body}`).digest('hex');
  const status = await new Promise((resolve, reject) => {
    const posted = send(
      NOTIFICATIONS_URL,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'paddle-signature': `ts=${ts};h1=${h1}` },
      },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode ?? 0));
      },
    );
    posted.on('error', reject);
    posted.end(body);
  });
  if (status < 200 || status > 299) {
    throw new Error(`The server answered ${String(status)} to ${eventType}`);
  }
}

/** Pays `transaction`: Paddle completes it and creates its subscription, and notifies the server of both. */
async function pay(id, transaction) {
  const now = new Date();
  const ends = new Date(now);
  ends.setUTCMonth(ends.getUTCMonth() + 1);
  const subscriptionId = newId('sub');
  const price = transaction.body.items[0].price_id;
  const customData = transaction.body.custom_data ?? null;
  const period = { starts_at: timestamp(now), ends_at: timestamp(ends) };
  await notify('transaction.completed', {
    id,
    status: 'completed',
    subscription_id: subscriptionId,
    customer_id: CUSTOMER,
    origin: 'web',
    billed_at: timestamp(now),
    billing_period: period,
    items: [{ quantity: 1, price: { id: price } }],
    payments: [{ status: 'captured', method_details: { type: 'card' } }],
    custom_data: customData,
  });
  const subscription = { transactionId: id, price, period, customData, patches: [] };
  subscriptions.set(subscriptionId, subscription);
  await notify('subscription.created', subscriptionEntity(subscriptionId, subscription));
}

/** The one price a PATCH's `items` names, or null when it names another number of them. */
function patchedPrice(body) {
  return Array.isArray(body.items) && body.items.length === 1 && typeof body.items[0]?.price_id === 'string'
    ? body.items[0].price_id
    : null;
}

const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? '/', 'http://paddle');
    const paying = /^\/transactions\/(txn_[a-z0-9]{26})\/pay$/u.exec(url.pathname);
    if (request.method === 'POST' && paying !== null) {
      const transaction = transactions.get(paying[1]);
      if (transaction === undefined || transaction.paid) {
        answer(response, 404, { error: { code: 'not_found' } });
        return;
      }
      transaction.paid = true;
      await pay(paying[1], transaction);
      answer(response, 200, { data: { id: paying[1], status: 'completed' } });
      return;
    }
    const patchesOf = /^\/_e2e\/transactions\/(txn_[a-z0-9]{26})\/patches$/u.exec(url.pathname);
    if (request.method === 'GET' && patchesOf !== null) {
      const subscription = [...subscriptions.values()].find((candidate) => candidate.transactionId === patchesOf[1]);
      answer(response, 200, { data: subscription?.patches ?? [] });
      return;
    }
    const subscriptionOf = /^\/_e2e\/transactions\/(txn_[a-z0-9]{26})\/subscription$/u.exec(url.pathname);
    if (request.method === 'GET' && subscriptionOf !== null) {
      const found = [...subscriptions.entries()].find(([, candidate]) => candidate.transactionId === subscriptionOf[1]);
      answer(response, found === undefined ? 404 : 200, { data: found === undefined ? null : { id: found[0] } });
      return;
    }
    const refunding = /^\/_e2e\/subscriptions\/(sub_[a-z0-9]{26})\/refund$/u.exec(url.pathname);
    if (request.method === 'POST' && refunding !== null) {
      const subscription = subscriptions.get(refunding[1]);
      if (subscription === undefined) {
        answer(response, 404, { error: { code: 'not_found' } });
        return;
      }
      const adjustment = {
        id: newId('adj'),
        action: 'refund',
        type: 'full',
        status: 'approved',
        transaction_id: subscription.transactionId,
        subscription_id: refunding[1],
        customer_id: CUSTOMER,
        reason: 'The buyer asked for a refund.',
        currency_code: 'USD',
        totals: { total: String(centsOf(subscription.price)), currency_code: 'USD' },
        created_at: timestamp(new Date()),
      };
      await notify('adjustment.created', adjustment);
      answer(response, 200, { data: adjustment });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/_e2e/portal-sessions') {
      answer(response, 200, { data: portalSessions });
      return;
    }
    if (request.method === 'POST' && url.pathname === '/_e2e/portal/cancel') {
      const body = JSON.parse(await readBody(request));
      const link = portalLinks.get(new URL(String(body.url)).searchParams.get('token') ?? '');
      const subscription = link === undefined ? undefined : subscriptions.get(link.subscriptionId ?? '');
      if (link?.action !== 'cancel_subscription' || subscription === undefined) {
        answer(response, 404, { error: { code: 'not_found' } });
        return;
      }
      subscription.scheduledChange = { action: 'cancel', effective_at: subscription.period.ends_at, resume_at: null };
      await notify('subscription.updated', subscriptionEntity(link.subscriptionId, subscription));
      answer(response, 200, { data: { scheduled_change: subscription.scheduledChange } });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/_e2e/transactions') {
      answer(response, 200, { data: [...transactions.values()].map((transaction) => transaction.body) });
      return;
    }
    if (request.headers.authorization !== `Bearer ${API_KEY}`) {
      answer(response, 403, { error: { type: 'request_error', code: 'forbidden' } });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/event-types') {
      answer(response, 200, { data: [] });
      return;
    }
    if (request.method === 'POST' && url.pathname === '/transactions') {
      const body = JSON.parse(await readBody(request));
      if (!Array.isArray(body.items) || body.items.length !== 1 || typeof body.items[0]?.price_id !== 'string') {
        answer(response, 400, { error: { type: 'request_error', code: 'invalid_field' } });
        return;
      }
      const id = newId('txn');
      transactions.set(id, { body, paid: false });
      const checkout = new URL(CHECKOUT_URL);
      checkout.searchParams.set('_ptxn', id);
      answer(response, 201, {
        data: { id, status: 'draft', custom_data: body.custom_data ?? null, checkout: { url: checkout.toString() } },
      });
      return;
    }
    const portal = /^\/customers\/(ctm_[a-z0-9]{26})\/portal-sessions$/u.exec(url.pathname);
    if (request.method === 'POST' && portal !== null) {
      const body = JSON.parse(await readBody(request));
      const ids = Array.isArray(body.subscription_ids) ? body.subscription_ids : [];
      if (portal[1] !== CUSTOMER || ids.some((id) => !subscriptions.has(id))) {
        answer(response, 404, { error: { type: 'request_error', code: 'entity_not_found' } });
        return;
      }
      portalSessions.push(body);
      const session = newId('cpls');
      const path = newId('cpl');
      answer(response, 201, {
        data: {
          id: session,
          customer_id: CUSTOMER,
          urls: {
            general: { overview: portalLink(path, 'overview', null) },
            subscriptions: ids.map((id) => ({
              id,
              cancel_subscription: portalLink(path, 'cancel_subscription', id),
              update_subscription_payment_method: portalLink(path, 'update_subscription_payment_method', id),
            })),
          },
          created_at: timestamp(new Date()),
        },
      });
      return;
    }
    const patching = /^\/subscriptions\/(sub_[a-z0-9]{26})(\/preview)?$/u.exec(url.pathname);
    if (request.method === 'PATCH' && patching !== null) {
      const subscription = subscriptions.get(patching[1]);
      const body = JSON.parse(await readBody(request));
      const price = patchedPrice(body);
      if (subscription === undefined) {
        answer(response, 404, { error: { type: 'request_error', code: 'entity_not_found' } });
        return;
      }
      if (price === null) {
        answer(response, 400, { error: { type: 'request_error', code: 'invalid_field' } });
        return;
      }
      const now = body.proration_billing_mode === 'prorated_immediately';
      if (patching[2] === '/preview') {
        answer(response, 200, {
          data: {
            currency_code: 'USD',
            next_billed_at: subscription.period.ends_at,
            update_summary: {
              result: { action: now ? 'charge' : 'credit', amount: now ? '700' : '0', currency_code: 'USD' },
            },
            recurring_transaction_details: { totals: { grand_total: String(centsOf(price)), currency_code: 'USD' } },
          },
        });
        return;
      }
      subscription.patches.push(body);
      subscription.price = price;
      const updatedAt = timestamp(new Date());
      answer(response, 200, { data: { ...subscriptionEntity(patching[1], subscription), updated_at: updatedAt } });
      // Answered already: a notification the server refuses is only logged.
      await notify('subscription.updated', subscriptionEntity(patching[1], subscription)).catch((error) => {
        stdout.write(`fake Paddle could not notify: ${String(error)}\n`);
      });
      return;
    }
    if (request.method === 'POST' && /^\/subscriptions\/sub_[a-z0-9]{26}\/cancel$/u.test(url.pathname)) {
      answer(response, 200, { data: { status: 'canceled' } });
      return;
    }
    answer(response, 404, { error: { type: 'request_error', code: 'not_found' } });
  })().catch((error) => {
    stdout.write(`fake Paddle failed: ${String(error)}\n`);
    answer(response, 500, { error: { code: 'internal_error' } });
  });
});

server.listen(8080, () => {
  stdout.write('fake Paddle listening\n');
});
