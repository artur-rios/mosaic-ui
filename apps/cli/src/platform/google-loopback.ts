import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  GOOGLE_AUTHORIZATION_ENDPOINT,
  GoogleSignInCancelledError,
  GoogleSignInFailedError,
  type LoopbackAuthorization,
} from '@mosaic/core';

/** How long the person has to sign in to Google in the browser. */
export const GOOGLE_SIGN_IN_TIMEOUT_MS = 5 * 60_000;

/** What the browser shows once Google redirects it back: the person goes on at the terminal. */
const DONE_PAGE =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Mosaic CLI</title></head>' +
  '<body><p>You can close this tab and go back to the terminal.</p></body></html>';

export interface LoopbackOptions {
  /** Shows the person the address to open: the CLI does not open a browser itself. */
  show: (url: string) => void;
  timeoutMs: number;
}

/**
 * The CLI's loopback redirect (RFC 8252 §7.3), as the desktop apps' (src-tauri/crates/mosaic-loopback): listens on a
 * port of 127.0.0.1 the system chooses, shows Google's page with that address as its redirect, and answers the
 * query of the one request Google redirects the browser to. Anything else is answered 404; the listener closes once
 * answered, or at the deadline, which reads as cancelled (UC-03 AF-03).
 */
export function authorizeThroughLoopback(
  authorizationUrl: string,
  { show, timeoutMs }: LoopbackOptions,
): Promise<LoopbackAuthorization> {
  if (!authorizationUrl.startsWith(`${GOOGLE_AUTHORIZATION_ENDPOINT}?`)) {
    return Promise.reject(new GoogleSignInFailedError());
  }
  return new Promise((resolve, reject) => {
    let redirectUri = '';
    const server = createServer((request, response) => {
      const target = request.url ?? '';
      const query = target.startsWith('/?') ? target.slice(2) : '';
      if (request.method !== 'GET' || query === '') {
        response.writeHead(404, { 'Content-Length': 0, Connection: 'close' }).end();
        return;
      }
      response
        .writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'close',
        })
        .end(DONE_PAGE);
      finish(() => {
        resolve({ redirectUri, query });
      });
    });
    const timer = setTimeout(() => {
      finish(() => {
        reject(new GoogleSignInCancelledError());
      }, true);
    }, timeoutMs);
    // The redirect's own connection closes once its page is sent; at the deadline every connection is cut.
    function finish(settle: () => void, cut = false) {
      clearTimeout(timer);
      server.close();
      if (cut) {
        server.closeAllConnections();
      }
      settle();
    }
    server.on('error', (error) => {
      finish(() => {
        reject(new GoogleSignInFailedError({ cause: error }));
      }, true);
    });
    server.listen(0, '127.0.0.1', () => {
      redirectUri = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
      show(`${authorizationUrl}&redirect_uri=${encodeURIComponent(redirectUri)}`);
    });
  });
}
