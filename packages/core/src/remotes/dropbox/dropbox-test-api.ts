import type { FetchLike } from '../server/server-client';

// The address a test build gives Dropbox's API (VITE_DROPBOX_TEST_API_URL): the end-to-end suite builds the app and the
// CLI with the address of its local fake of Dropbox (Testing Specification §8.2), so that no journey reaches the internet.
// A build without it, as every release build is, talks to Dropbox itself. It is honoured only when it is a plain http
// address on this computer (127.0.0.1 or localhost): any other value is ignored, so a build given a wrong one never sends
// Dropbox tokens anywhere but Dropbox.

const HOSTS: Record<string, string> = {
  'https://api.dropboxapi.com': 'api',
  'https://content.dropboxapi.com': 'content',
  'https://notify.dropboxapi.com': 'notify',
};

/** The test build's fake Dropbox address, as `http://<loopback>:<port>` without a trailing slash; null otherwise. */
export function dropboxTestApi(raw: string | null | undefined): string | null {
  const text = raw?.trim() ?? '';
  if (text === '') {
    return null;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  const bare =
    url.pathname === '/' && url.search === '' && url.hash === '' && url.username === '' && url.password === '';
  return url.protocol === 'http:' && loopback && bare ? url.origin : null;
}

/**
 * The fetch Dropbox's SDK uses: `fetch` itself, or, in a test build, one that sends what goes to Dropbox's API hosts to
 * the fake at `testApi` instead, under `/api`, `/content` and `/notify`.
 */
export function dropboxFetch(fetch: FetchLike, testApi: string | null): FetchLike {
  if (testApi === null) {
    return fetch;
  }
  return (url, init) => {
    const parsed = new URL(url);
    const prefix = HOSTS[parsed.origin];
    return fetch(prefix === undefined ? url : `${testApi}/${prefix}${parsed.pathname}${parsed.search}`, init);
  };
}
