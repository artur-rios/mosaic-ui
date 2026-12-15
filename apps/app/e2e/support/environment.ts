import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { GenericContainer, Network, Wait, type StartedNetwork, type StartedTestContainer } from 'testcontainers';

import { PAID_ORIGIN, WEB_ORIGIN } from './web-origin';

// Images pinned by version and digest: PostgreSQL is the one mosaic-api's own Compose file runs, and the fake
// Heimdall runs on the Node.js image the repository's checks use.
const POSTGRES_IMAGE = 'postgres:19-alpine@sha256:cac45fb483caee3668946088a1c0532db89d5285c28dbfeac889b4068296e06f';
const NODE_IMAGE = 'node:26.14.0-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389';

export interface ServerEnvironment {
  network: StartedNetwork;
  postgres: StartedTestContainer;
  heimdall: StartedTestContainer;
  /** A calendar provider (support/fake-calendar.mjs), whose feeds the subscribed-calendar journeys publish (UC-43). */
  calendar: StartedTestContainer;
  api: StartedTestContainer;
  /** A second mosaic-api, with a database of its own, which the vault moves to (UC-55). */
  secondApi: StartedTestContainer;
  /** A fake of Paddle's API and of its checkout's payment (support/fake-paddle.mjs), the paid server's Paddle (UC-72). */
  paddle: StartedTestContainer;
  /**
   * A third mosaic-api, with a database of its own and payments on, which calls the fake Paddle (UC-72): the journeys
   * that subscribe to a plan use it, so every other journey's server stays without payments.
   */
  paidApi: StartedTestContainer;
}

/** The paid server's Paddle settings: a sandbox with throwaway secrets, and the six prices it sells (UC-72). */
export const E2E_PADDLE = {
  clientToken: 'test_e2e0123456789abcdef',
  prices: {
    SYNC_MONTHLY: 'pri_e2e_sync_monthly',
    SYNC_YEARLY: 'pri_e2e_sync_yearly',
    SYNCPLUS_MONTHLY: 'pri_e2e_syncplus_monthly',
    SYNCPLUS_YEARLY: 'pri_e2e_syncplus_yearly',
    SYNCPRO_MONTHLY: 'pri_e2e_syncpro_monthly',
    SYNCPRO_YEARLY: 'pri_e2e_syncpro_yearly',
  },
} as const;

/** A random value made for this run only: the database's password and the server's signing key. */
function throwaway(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

/**
 * mosaic-api as it runs in production, with what it needs: PostgreSQL and a fake Heimdall in Mosaic's scope, on a
 * network of their own. The server migrates its database as its image starts, and is ready once /healthcheck answers 200.
 */
/** Heimdall's token issuer and audience, as the fake signs them and mosaic-api checks them. */
const HEIMDALL_ISSUER = 'heimdall-e2e';
const HEIMDALL_AUDIENCE = 'heimdall-e2e-persons';

export async function startServerEnvironment(apiImage: string): Promise<ServerEnvironment> {
  const password = throwaway(24);
  const scopeId = randomUUID();
  const network = await new Network().start();
  const postgres = await new GenericContainer(POSTGRES_IMAGE)
    .withNetwork(network)
    .withNetworkAliases('postgres')
    .withEnvironment({ POSTGRES_USER: 'mosaic', POSTGRES_PASSWORD: password, POSTGRES_DB: 'mosaic' })
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/u, 2))
    .start();
  const heimdall = await new GenericContainer(NODE_IMAGE)
    .withNetwork(network)
    .withNetworkAliases('heimdall')
    .withCopyContentToContainer([
      { content: await readFile(join(import.meta.dirname, 'fake-heimdall.mjs')), target: '/fake-heimdall.mjs' },
    ])
    .withEnvironment({
      HEIMDALL_SCOPE_ID: scopeId,
      HEIMDALL_TOKEN_ISSUER: HEIMDALL_ISSUER,
      HEIMDALL_TOKEN_AUDIENCE: HEIMDALL_AUDIENCE,
      // Mosaic's scope sends its password-reset links to the web version's page (IR-19).
      HEIMDALL_PASSWORD_RESET_URL: `${WEB_ORIGIN}/reset-password`,
    })
    // The journeys read the links it "mails" from its mailbox (support/mailbox.ts).
    .withExposedPorts(8080)
    .withCommand(['node', '/fake-heimdall.mjs'])
    .withWaitStrategy(Wait.forLogMessage('fake Heimdall listening'))
    .start();
  const calendar = await new GenericContainer(NODE_IMAGE)
    .withNetwork(network)
    .withNetworkAliases('calendar')
    .withCopyContentToContainer([
      { content: await readFile(join(import.meta.dirname, 'fake-calendar.mjs')), target: '/fake-calendar.mjs' },
    ])
    .withExposedPorts(8080)
    .withCommand(['node', '/fake-calendar.mjs'])
    .withWaitStrategy(Wait.forLogMessage('fake calendar listening'))
    .start();
  // The paid server's Paddle (UC-72): its API key and notification secret are this run's own.
  const paddleApiKey = throwaway(24);
  const notificationSecret = throwaway(24);
  const paddle = await new GenericContainer(NODE_IMAGE)
    .withNetwork(network)
    .withNetworkAliases('paddle')
    .withCopyContentToContainer([
      { content: await readFile(join(import.meta.dirname, 'fake-paddle.mjs')), target: '/fake-paddle.mjs' },
    ])
    .withEnvironment({
      PADDLE_API_KEY: paddleApiKey,
      PADDLE_NOTIFICATION_SECRET: notificationSecret,
      // The default payment link: the paid server's web version's checkout page.
      PADDLE_CHECKOUT_URL: `${PAID_ORIGIN}/checkout`,
      PADDLE_NOTIFICATIONS_URL: 'http://paid-api:8080/api/paddle/notifications',
    })
    // The journeys pay through it, and read what Mosaic sent it.
    .withExposedPorts(8080)
    .withCommand(['node', '/fake-paddle.mjs'])
    .withWaitStrategy(Wait.forLogMessage('fake Paddle listening'))
    .start();
  // The second and the paid servers' databases (UC-55, UC-72), in the same PostgreSQL: each migrates its own as it
  // starts.
  for (const database of ['mosaic_second', 'mosaic_paid']) {
    const created = await postgres.exec(['psql', '-U', 'mosaic', '-d', 'mosaic', '-c', `CREATE DATABASE ${database}`]);
    if (created.exitCode !== 0) {
      throw new Error(`The database ${database} was not created: ${created.output}`);
    }
  }
  const [api, secondApi, paidApi] = await Promise.all([
    startApi(apiImage, network, password, scopeId, 'mosaic'),
    // The web app is served from the first server's origin: the second lets it in (MOSAIC_CORS_ORIGINS), as a server
    // a web version moves the vault to must.
    startApi(apiImage, network, password, scopeId, 'mosaic_second', WEB_ORIGIN),
    startApi(apiImage, network, password, scopeId, 'mosaic_paid', undefined, {
      alias: 'paid-api',
      environment: {
        MOSAIC_PAYMENTS_ENABLED: 'true',
        MOSAIC_PADDLE_ENVIRONMENT: 'sandbox',
        MOSAIC_PADDLE_API_KEY: paddleApiKey,
        MOSAIC_PADDLE_NOTIFICATION_SECRET: notificationSecret,
        MOSAIC_PADDLE_CLIENT_TOKEN: E2E_PADDLE.clientToken,
        ...Object.fromEntries(
          Object.entries(E2E_PADDLE.prices).map(([name, price]) => [`MOSAIC_PADDLE_PRICE_${name}`, price]),
        ),
        // The fake Paddle, which the server calls in the E2E environment alone (it refuses to start with it elsewhere).
        MOSAIC_PADDLE_TEST_API_URL: 'http://paddle:8080/',
        // A notification is signed as the fake sends it; a run under CI's load may deliver it a few seconds late.
        MOSAIC_PADDLE_SIGNATURE_TOLERANCE_SECONDS: '300',
      },
    }),
  ]);
  return { network, postgres, heimdall, calendar, api, secondApi, paddle, paidApi };
}

/**
 * One mosaic-api, on `database`, with the environment's PostgreSQL and fake Heimdall, and a signing key of its own;
 * letting the web version at `corsOrigin` call it from the browser.
 */
function startApi(
  apiImage: string,
  network: StartedNetwork,
  password: string,
  scopeId: string,
  database: string,
  corsOrigin?: string,
  paid?: { alias: string; environment: Record<string, string> },
): Promise<StartedTestContainer> {
  return new GenericContainer(apiImage)
    .withNetwork(network)
    .withNetworkAliases(...(paid === undefined ? [] : [paid.alias]))
    .withExposedPorts(8080)
    .withEnvironment({
      MOSAIC_DATA_CONNECTIONSTRING: `Host=postgres;Port=5432;Database=${database};Username=mosaic;Password=${password}`,
      MOSAIC_DATA_DATABASETYPE: 'PostgreSql',
      MOSAIC_HEIMDALL_BASE_URL: 'http://heimdall:8080/',
      MOSAIC_HEIMDALL_SCOPE_ID: scopeId,
      MOSAIC_HEIMDALL_JWKS_URL: 'http://heimdall:8080/.well-known/jwks.json',
      MOSAIC_HEIMDALL_TOKEN_ISSUER: HEIMDALL_ISSUER,
      MOSAIC_HEIMDALL_TOKEN_AUDIENCE: HEIMDALL_AUDIENCE,
      MOSAIC_AUTH_SIGNING_KEY: throwaway(48),
      MOSAIC_AUTH_ISSUER: 'mosaic-e2e',
      MOSAIC_AUTH_AUDIENCE: 'mosaic-e2e',
      MOSAIC_PAYMENTS_ENABLED: 'false',
      // A self-hosted quota, so the account screen (UC-07) shows the storage against a limit: 5 GiB.
      MOSAIC_QUOTA_ACCOUNT_BYTES: '5368709120',
      // A small item limit, so adding an attachment (UC-23 AF-01) meets it with a file of a few megabytes: 2 MiB.
      MOSAIC_QUOTA_ITEM_BYTES: '2097152',
      // The shortest access token the server allows, so the renewal journeys (UC-05) see one expire.
      MOSAIC_AUTH_ACCESS_TOKEN_SECONDS: '60',
      // Every journey reaches the server from the same address: its per-address budget is not what they test.
      MOSAIC_RATE_LIMIT_ADDRESS_PERMIT_LIMIT: '1000',
      MOSAIC_RATE_LIMIT_RENEWAL_PERMIT_LIMIT: '1000',
      MOSAIC_RATE_LIMIT_PAIRING_PERMIT_LIMIT: '1000',
      // The calendar pass-through (UC-43) fetches public addresses only; the fake provider is on this network, so the
      // E2E environment, and it alone, lets its name through. The server refuses to start with it anywhere else.
      ASPNETCORE_ENVIRONMENT: 'E2E',
      MOSAIC_CALENDAR_FEED_TEST_HOSTS: 'calendar',
      ...(corsOrigin === undefined ? {} : { MOSAIC_CORS_ORIGINS: corsOrigin }),
      ...paid?.environment,
    })
    .withWaitStrategy(Wait.forHttp('/healthcheck', 8080).forStatusCode(200))
    .withStartupTimeout(180_000)
    .start();
}

export async function stopServerEnvironment({
  network,
  postgres,
  heimdall,
  calendar,
  api,
  secondApi,
  paddle,
  paidApi,
}: ServerEnvironment): Promise<void> {
  // The unreachable journey stops mosaic-api itself: stopping it again is not a failure. Stopping PostgreSQL removes
  // its container, and the three servers' databases with it.
  await Promise.allSettled([
    api.stop(),
    secondApi.stop(),
    paidApi.stop(),
    paddle.stop(),
    calendar.stop(),
    heimdall.stop(),
    postgres.stop(),
  ]);
  await network.stop();
}
