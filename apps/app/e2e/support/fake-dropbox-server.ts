import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import {
  FAKE_DROPBOX_API,
  FAKE_DROPBOX_CONTENT,
  FAKE_DROPBOX_NOTIFY,
  FakeDropbox,
} from '../../../../packages/core/src/testing/fake-dropbox';
import { DROPBOX_PORT, E2E_DROPBOX_APP_KEY } from './fake-dropbox';

// The suite's Dropbox (UC-57): the core's fake of Dropbox's HTTP API served on a fixed loopback port, which the web app
// and the CLI's test bundle are built to reach (VITE_DROPBOX_TEST_API_URL), so no journey reaches the internet. Dropbox's
// three hosts are its paths /api, /content and /notify; /control lets a journey act as Dropbox's consent page and see an
// app folder. Cross-origin, as Dropbox's API is from the app's origin.

const HOSTS: Record<string, string> = {
  api: FAKE_DROPBOX_API,
  content: FAKE_DROPBOX_CONTENT,
  notify: FAKE_DROPBOX_NOTIFY,
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Expose-Headers': 'Dropbox-API-Result, Retry-After',
  'Access-Control-Max-Age': '600',
};

function body(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    request.on('error', reject);
  });
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { ...CORS, 'Content-Type': 'application/json' });
  response.end(JSON.stringify(value));
}

/** The journeys' side door: Dropbox's consent page, and what an account's app folder holds. */
async function control(dropbox: FakeDropbox, path: string, request: IncomingMessage, response: ServerResponse) {
  const input = JSON.parse((await body(request)).toString('utf8') || '{}') as { url?: string; accountId?: string };
  switch (path) {
    case 'account':
      sendJson(response, 200, { accountId: dropbox.createAccount() });
      return;
    case 'authorize':
      sendJson(response, 200, dropbox.authorizeUrl(input.url ?? '', input.accountId));
      return;
    case 'paths':
      sendJson(response, 200, { paths: dropbox.paths(input.accountId ?? '') });
      return;
    case 'tokens':
      sendJson(response, 200, { held: dropbox.hasTokens(input.accountId ?? '') });
      return;
    default:
      sendJson(response, 404, null);
  }
}

async function api(dropbox: FakeDropbox, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const [, prefix = '', ...rest] = url.pathname.split('/');
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      ...CORS,
      'Access-Control-Allow-Headers': request.headers['access-control-request-headers'] ?? '*',
    });
    response.end();
    return;
  }
  if (prefix === 'control') {
    await control(dropbox, rest.join('/'), request, response);
    return;
  }
  const host = HOSTS[prefix];
  if (host === undefined) {
    sendJson(response, 404, null);
    return;
  }
  const aborted = new AbortController();
  response.on('close', () => {
    if (!response.writableFinished) {
      aborted.abort();
    }
  });
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === 'string' && name !== 'host' && name !== 'connection') {
      headers.set(name, value);
    }
  }
  const sent = await body(request);
  const answer = await dropbox.handle(
    new Request(`${host}/${rest.join('/')}${url.search}`, {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : new Uint8Array(sent),
      signal: aborted.signal,
    }),
  );
  const out: Record<string, string> = { ...CORS };
  answer.headers.forEach((value, name) => {
    out[name] = value;
  });
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (!response.destroyed) {
    response.writeHead(answer.status, out);
    response.end(bytes);
  }
}

/** Starts the suite's Dropbox on DROPBOX_PORT: one fake for the whole run, an account per journey. */
export function startFakeDropboxServer(): Promise<Server> {
  const dropbox = new FakeDropbox({ appKey: E2E_DROPBOX_APP_KEY });
  const server = createServer((request, response) => {
    api(dropbox, request, response).catch((error: unknown) => {
      if (!response.headersSent) {
        sendJson(response, 500, { error_summary: String(error) });
      } else {
        response.destroy();
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(DROPBOX_PORT, '127.0.0.1', () => {
      resolve(server);
    });
  });
}
