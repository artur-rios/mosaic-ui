import { RemoteTimeoutError, RemoteUnavailableError } from '../remotes/errors';
import { InvalidServerAddressError, ServerClient, type FetchLike } from '../remotes/server/server-client';

/** How long the check waits for the server: it is asked while the User waits to go on. */
export const SERVER_CHECK_TIMEOUT_MS = 8_000;

/** A release number, as a Mosaic server's `/api/about` gives its version (`1.4.0`, `2.0.0-rc.1`). */
const RELEASE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

/**
 * What the address answered (UC-54 step 4, AF-03): a Mosaic server and its version; something that is not a Mosaic
 * server; nothing (no connection, no answer in time, a server error); or an address that is not one the app connects
 * to (an https:// URL, or http:// to this computer).
 */
export type ServerCheck =
  | { outcome: 'mosaic'; url: string; version: string }
  | { outcome: 'not-mosaic'; url: string }
  | { outcome: 'no-answer'; url: string }
  | { outcome: 'invalid-address'; url: string };

class NotMosaic extends Error {}

function versionOf(json: unknown): string {
  const version = (json as { version?: unknown } | null)?.version;
  if (typeof version !== 'string' || !RELEASE.test(version)) {
    throw new NotMosaic();
  }
  return version;
}

/**
 * Whether `address` answers as a Mosaic server (UC-54 step 4, AF-03): `GET /api/about`, which every Mosaic server
 * answers anonymously with its release number (IR-08), answered 2xx with JSON holding one. Any other answer is not a
 * Mosaic server's; no answer, or a server error, is none. The address is answered as the server's client names it.
 */
export async function checkMosaicServer(
  address: string,
  { fetch, timeoutMs = SERVER_CHECK_TIMEOUT_MS }: { fetch?: FetchLike; timeoutMs?: number } = {},
): Promise<ServerCheck> {
  const typed = address.trim();
  let client: ServerClient;
  try {
    client = new ServerClient({ baseUrl: typed, fetch, timeoutMs });
  } catch (error) {
    if (error instanceof InvalidServerAddressError) {
      return { outcome: 'invalid-address', url: typed };
    }
    throw error;
  }
  const url = client.baseUrl;
  try {
    const version = await client.request('GET', 'api/about', { authenticated: false, parse: versionOf });
    return { outcome: 'mosaic', url, version };
  } catch (error) {
    if (error instanceof RemoteUnavailableError || error instanceof RemoteTimeoutError) {
      return { outcome: 'no-answer', url };
    }
    return { outcome: 'not-mosaic', url };
  }
}
