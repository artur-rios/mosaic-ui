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
