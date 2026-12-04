import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, request as forward, type Server } from 'node:http';
import { extname, join, normalize } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
};

/** The server's paths: what the proxy forwards to mosaic-api. */
const API_PATHS = /^\/(api\/|hubs\/|healthcheck$)/u;

export interface WebServerOptions {
  /** The built web app (vite build's output). */
  root: string;
  port: number;
  /** Where mosaic-api answers, as seen from this machine. */
  api: { host: string; port: number };
}

/**
 * The web app as the suite's browser reaches it: the built files, with the app's routes falling back to
 * index.html as the web image does, and the server's paths forwarded to the mosaic-api container. One loopback
 * origin for both, so the app's server address is an http loopback one (the only plain-http address the app
 * accepts) and the browser needs no cross-origin permission. While mosaic-api is stopped, its paths answer 502,
 * as a proxy in front of a stopped server does.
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
    const file = normalize(join(root, decodeURIComponent(url.pathname)));
    void stat(file)
      .then((info) => (info.isFile() && file.startsWith(root) ? file : join(root, 'index.html')))
      .catch(() => join(root, 'index.html'))
      .then((served) => {
        response.writeHead(200, { 'content-type': TYPES[extname(served)] ?? 'application/octet-stream' });
        createReadStream(served).pipe(response);
      });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve(server);
    });
  });
}
