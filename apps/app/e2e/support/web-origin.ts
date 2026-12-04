/**
 * Where the suite serves the web app (support/web-server.ts), and so the server address the app is built with: a
 * fixed loopback port, because the address is compiled into the bundle.
 */
export const WEB_PORT = 4180;
export const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
