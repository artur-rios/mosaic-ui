import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { GenericContainer, Network, Wait, type StartedNetwork, type StartedTestContainer } from 'testcontainers';

import { WEB_ORIGIN } from './web-origin';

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
}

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
  // The second server's database (UC-55), in the same PostgreSQL: it migrates it as it starts.
  const created = await postgres.exec(['psql', '-U', 'mosaic', '-d', 'mosaic', '-c', 'CREATE DATABASE mosaic_second']);
  if (created.exitCode !== 0) {
    throw new Error(`The second server's database was not created: ${created.output}`);
  }
  const [api, secondApi] = await Promise.all([
    startApi(apiImage, network, password, scopeId, 'mosaic'),
    // The web app is served from the first server's origin: the second lets it in (MOSAIC_CORS_ORIGINS), as a server
    // a web version moves the vault to must.
    startApi(apiImage, network, password, scopeId, 'mosaic_second', WEB_ORIGIN),
  ]);
  return { network, postgres, heimdall, calendar, api, secondApi };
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
): Promise<StartedTestContainer> {
  return new GenericContainer(apiImage)
    .withNetwork(network)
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
}: ServerEnvironment): Promise<void> {
  // The unreachable journey stops mosaic-api itself: stopping it again is not a failure.
  await Promise.allSettled([api.stop(), secondApi.stop(), calendar.stop(), heimdall.stop(), postgres.stop()]);
  await network.stop();
}
