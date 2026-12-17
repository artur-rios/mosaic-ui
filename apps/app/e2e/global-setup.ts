// The end-to-end suite's environment (IR-15), started once before the journeys and stopped after them: mosaic-api
// built from source in a container, with PostgreSQL and a fake Heimdall, and the web app built for production and
// served on a loopback origin that also forwards the server's paths to mosaic-api. The journeys reach the
// mosaic-api container by its id (MOSAIC_E2E_API_CONTAINER), to stop it, the fake Heimdall's mailbox by its
// address (MOSAIC_E2E_HEIMDALL_URL), to open the links it mails, and the fake calendar provider by its address
// (MOSAIC_E2E_CALENDAR_URL), to publish the feeds they subscribe to (UC-43). The suite's fake Dropbox (UC-57) answers on
// its own loopback port, which the app is built to reach in place of Dropbox's API: support/fake-dropbox.ts. A third
// server takes payments (UC-72): the app is built a second time for its own loopback origin, and the journeys pay
// and manage billing through the fake Moneta at its address (MOSAIC_E2E_MONETA_URL).
import type { Server } from 'node:http';
import { join } from 'node:path';

import { build } from 'vite';

import { startServerEnvironment, stopServerEnvironment } from './support/environment';
import { DROPBOX_ORIGIN, E2E_DROPBOX_APP_KEY } from './support/fake-dropbox';
import { startFakeDropboxServer } from './support/fake-dropbox-server';
import { E2E_GOOGLE_CLIENT_ID } from './support/fake-google';
import { mosaicApiImage, mosaicApiSource } from './support/mosaic-api-image';
import { PAID_ORIGIN, PAID_PORT, SECOND_ORIGIN, SECOND_PORT, WEB_ORIGIN, WEB_PORT } from './support/web-origin';
import { startWebServer } from './support/web-server';

const APP_ROOT = join(import.meta.dirname, '..');
const BUILD = join(import.meta.dirname, '.build', 'dist');
/** The app built for the paid server's origin (UC-72): the server address is compiled into the bundle. */
const PAID_BUILD = join(import.meta.dirname, '.build', 'dist-paid');

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
    server.closeAllConnections();
  });
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const environment = await startServerEnvironment(await mosaicApiImage(mosaicApiSource(process.env)));
  try {
    // The app's build reads its server address and Google client from the environment, as the web image's build
    // does. The Google client is the suite's own: the journeys fake Google's page (support/fake-google.ts).
    process.env.VITE_MOSAIC_API_URL = WEB_ORIGIN;
    process.env.VITE_GOOGLE_CLIENT_ID = E2E_GOOGLE_CLIENT_ID;
    // Dropbox is the suite's fake on this computer: a test build's address, which only a loopback one can be (UC-57).
    process.env.VITE_DROPBOX_APP_KEY = E2E_DROPBOX_APP_KEY;
    process.env.VITE_DROPBOX_TEST_API_URL = DROPBOX_ORIGIN;
    await build({
      root: APP_ROOT,
      configFile: join(APP_ROOT, 'vite.config.ts'),
      logLevel: 'warn',
      build: { outDir: BUILD, emptyOutDir: true },
    });
    process.env.VITE_MOSAIC_API_URL = PAID_ORIGIN;
    await build({
      root: APP_ROOT,
      configFile: join(APP_ROOT, 'vite.config.ts'),
      logLevel: 'warn',
      build: { outDir: PAID_BUILD, emptyOutDir: true },
    });
    process.env.VITE_MOSAIC_API_URL = WEB_ORIGIN;
    const server = await startWebServer({
      root: BUILD,
      port: WEB_PORT,
      api: { host: environment.api.getHost(), port: environment.api.getMappedPort(8080) },
    });
    // The second server (UC-55): its paths on a loopback origin of its own.
    const second = await startWebServer({
      root: BUILD,
      port: SECOND_PORT,
      api: { host: environment.secondApi.getHost(), port: environment.secondApi.getMappedPort(8080) },
    });
    // The paid server (UC-72), with the app built for it and the pages Moneta sends the buyer back to.
    const paid = await startWebServer({
      root: PAID_BUILD,
      port: PAID_PORT,
      api: { host: environment.paidApi.getHost(), port: environment.paidApi.getMappedPort(8080) },
    });
    const dropbox = await startFakeDropboxServer();
    process.env.MOSAIC_E2E_SECOND_SERVER_URL = SECOND_ORIGIN;
    process.env.MOSAIC_E2E_API_CONTAINER = environment.api.getId();
    process.env.MOSAIC_E2E_HEIMDALL_URL = `http://${environment.heimdall.getHost()}:${environment.heimdall.getMappedPort(8080)}`;
    process.env.MOSAIC_E2E_CALENDAR_URL = `http://${environment.calendar.getHost()}:${environment.calendar.getMappedPort(8080)}`;
    process.env.MOSAIC_E2E_MONETA_URL = `http://${environment.moneta.getHost()}:${environment.moneta.getMappedPort(8080)}`;
    return async () => {
      await close(server);
      await close(second);
      await close(paid);
      await close(dropbox);
      await stopServerEnvironment(environment);
    };
  } catch (error) {
    await stopServerEnvironment(environment);
    throw error;
  }
}
