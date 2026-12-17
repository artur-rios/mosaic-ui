/**
 * Where the suite serves the web app (support/web-server.ts), and so the server address the app is built with: a
 * fixed loopback port, because the address is compiled into the bundle.
 */
export const WEB_PORT = 4180;
export const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;

/**
 * A second Mosaic server, for the journeys that move the vault from one server to another (UC-55): its own mosaic-api
 * and database, the same fake Heimdall, reached on a loopback origin of its own that forwards the server's paths.
 */
export const SECOND_PORT = 4181;
export const SECOND_ORIGIN = `http://127.0.0.1:${SECOND_PORT}`;

/**
 * A server that takes payments (UC-72): its own mosaic-api, with payments on and the suite's fake Moneta, and the web
 * app built for it, served on a loopback origin of its own. The journeys that subscribe use it.
 */
export const PAID_PORT = 4183;
export const PAID_ORIGIN = `http://127.0.0.1:${PAID_PORT}`;

/**
 * Moneta's public host, as the paid server is told it: the checkout and the customer area's addresses are on it, and
 * the journeys' browser reaches the fake Moneta there (support/paid-server.ts). The server's own calls go to the fake on
 * the network, through MOSAIC_MONETA_TEST_API_URL.
 */
export const MONETA_PUBLIC_URL = 'https://moneta.e2e.test';
