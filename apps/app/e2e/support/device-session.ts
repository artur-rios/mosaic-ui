import { generateKeyPairSync, randomUUID } from 'node:crypto';

import { AccountsClient, type DeviceSession } from '../../../../packages/core/src/accounts/accounts-client';
import { ServerClient } from '../../../../packages/core/src/remotes/server/server-client';
import { WEB_ORIGIN } from './web-origin';

// A device session for the journeys that use one outside the app's screens (UC-05): signed in through the core's
// client, as the app and the CLI sign in, against the suite's server and fake Heimdall.

const PASSWORD = 'correct horse battery';

/** A protected path of the server: the sync hub's negotiation, which answers 401 without a valid access token. */
export const PROTECTED_PATH = 'hubs/sync/negotiate?negotiateVersion=1';

function publicKey(type: 'x25519' | 'ed25519'): Uint8Array {
  const { publicKey: key } = generateKeyPairSync(type as 'ed25519');
  return new Uint8Array(Buffer.from(key.export({ format: 'jwk' }).x ?? '', 'base64url'));
}

/** An anonymous client of the suite's server, through its loopback origin. */
export function anonymousAccounts(): AccountsClient {
  return new AccountsClient(new ServerClient({ baseUrl: WEB_ORIGIN }));
}

/** Signs a new device in with a password, of a new account or of `email`'s, and answers its session. */
export async function signInDevice(email = `known.${randomUUID()}@example.com`): Promise<DeviceSession> {
  const result = await anonymousAccounts().signIn({
    email,
    password: PASSWORD,
    device: {
      name: 'End-to-end',
      platform: 'Linux',
      client: 'Cli',
      encryptionPublicKey: publicKey('x25519'),
      signingPublicKey: publicKey('ed25519'),
    },
  });
  if (result.kind !== 'signed-in') {
    throw new Error(`The sign-in did not complete: ${result.kind}`);
  }
  return result.session;
}

/** The status the protected path answers `accessToken` with, sent as is. */
export async function protectedStatus(accessToken: string): Promise<number> {
  const response = await fetch(`${WEB_ORIGIN}/${PROTECTED_PATH}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  await response.body?.cancel();
  return response.status;
}
