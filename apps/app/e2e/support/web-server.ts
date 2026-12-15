import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, request as forward, type IncomingMessage, type Server } from 'node:http';
import { extname, join, normalize } from 'node:path';
import type { Duplex } from 'node:stream';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

/** How long an idle connection stays open: a minute, longer than any test holds its process. */
const KEEP_ALIVE_MS = 60_000;

/** The server's paths: what the proxy forwards to mosaic-api. */
const API_PATHS = /^\/(api\/|hubs\/|healthcheck$)/u;

/** The checkout page's address, which the web image's nginx answers with `checkout.html` (UC-72). */
const CHECKOUT_PAGE = /^\/checkout\/?$/u;

/** The public pages' addresses, which the web image's nginx answers with `pages/<page>.html` (UC-71, IR-14). */
const PUBLIC_PAGES = /^\/(features|prices|terms|refund-policy|privacy)\/?$/u;

export interface WebServerOptions {
  /** The built web app (vite build's output). */
  root: string;
  port: number;
  /** Where mosaic-api answers, as seen from this machine. */
  api: { host: string; port: number };
}

/**
 * The web app as the suite's browser reaches it: the built files, with the public pages and the checkout page at their
 * addresses and the app's routes falling back to index.html as the web image does, and the server's paths forwarded
 * to the mosaic-api container. One loopback origin for both, so the app's server address is an http loopback one (the
 * only plain-http address the app accepts) and the browser needs no cross-origin permission. While mosaic-api is
 * stopped, its paths answer 502, as a proxy in front of a stopped server does. A WebSocket upgrade to the hub is
 * forwarded too, so the app's live connection (UC-14's sign-out of a removed device) uses WebSockets, as it does
 * against the server itself.
 */
export function startWebServer({ root, port, api }: WebServerOptions): Promise<Server> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (API_PATHS.test(url.pathname)) {
      const upstream = forward(
        { host: api.host, port: api.port, method: request.method, path: request.url, headers: request.headers },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      upstream.on('error', () => {
        response.writeHead(502).end();
      });
      request.pipe(upstream);
      return;
    }
    const page = PUBLIC_PAGES.exec(url.pathname)?.[1];
    const path = CHECKOUT_PAGE.test(url.pathname)
      ? 'checkout.html'
      : page === undefined
        ? decodeURIComponent(url.pathname)
        : `pages/${page}.html`;
    const file = normalize(join(root, path));
    void stat(file)
      .then((info) => (info.isFile() && file.startsWith(root) ? file : join(root, 'index.html')))
      .catch(() => join(root, 'index.html'))
      .then((served) => {
        response.writeHead(200, { 'content-type': TYPES[extname(served)] ?? 'application/octet-stream' });
        createReadStream(served).pipe(response);
      });
  });
  // Idle connections stay open a minute, as a reverse proxy in front of mosaic-api keeps them, not Node's 5 seconds:
  // a test's passphrase derivation holds its process for seconds under CI's load, and the request it makes next would
  // reuse a connection this server closed meanwhile, failing with "other side closed".
  server.keepAliveTimeout = KEEP_ALIVE_MS;
  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (!API_PATHS.test(url.pathname)) {
      socket.destroy();
      return;
    }
    const upstream = forward({
      host: api.host,
      port: api.port,
      method: request.method,
      path: request.url,
      headers: request.headers,
    });
    upstream.on('upgrade', (answer, upstreamSocket, upstreamHead) => {
      const lines = [`HTTP/1.1 ${String(answer.statusCode ?? 101)} ${answer.statusMessage ?? 'Switching Protocols'}`];
      for (let index = 0; index < answer.rawHeaders.length; index += 2) {
        lines.push(`${answer.rawHeaders[index] ?? ''}: ${answer.rawHeaders[index + 1] ?? ''}`);
      }
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (upstreamHead.length > 0) {
        socket.write(upstreamHead);
      }
      if (head.length > 0) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(socket).pipe(upstreamSocket);
      upstreamSocket.on('error', () => socket.destroy());
      socket.on('error', () => upstreamSocket.destroy());
      upstreamSocket.on('close', () => socket.destroy());
      socket.on('close', () => upstreamSocket.destroy());
    });
    upstream.on('response', (answer) => {
      // Refused (401 without a valid token, say): the browser sees the server's status, and the socket closes.
      socket.end(
        `HTTP/1.1 ${String(answer.statusCode ?? 502)} ${answer.statusMessage ?? ''}\r\nConnection: close\r\n\r\n`,
      );
      answer.resume();
    });
    upstream.on('error', () => {
      socket.destroy();
    });
    upstream.end();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve(server);
    });
  });
}
