import { expect, test } from '@playwright/test';

import { DeviceSessionStore } from '../../../packages/core/src/accounts/device-session-store';
import { DeviceSessions } from '../../../packages/core/src/accounts/device-sessions';
import { SessionEndedError } from '../../../packages/core/src/accounts/errors';
import { ServerClient } from '../../../packages/core/src/remotes/server/server-client';
import { MemorySecureStorage } from '../../../packages/core/src/testing/memory-secure-storage';
import { anonymousAccounts, PROTECTED_PATH, protectedStatus, signInDevice } from './support/device-session';
import { WEB_ORIGIN } from './support/web-origin';

// UC-05, renewing a device session, through the core the app and the CLI share, against mosaic-api with the
// shortest access token it allows (support/environment.ts sets 60 seconds): a request made after the access token
// expired succeeds, the session renewed on the way; a used renewal token presented again ends the session.

function waitUntil(moment: string): Promise<void> {
  const delay = Date.parse(moment) - Date.now();
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, delay)));
}

test('given an access token that expired, when the device makes a request, then the session is renewed and the request succeeds', async () => {
  test.setTimeout(150_000);

  // Arrange
  const signedIn = await signInDevice();
  const store = new DeviceSessionStore(new MemorySecureStorage());
  await store.save(signedIn);
  const accounts = anonymousAccounts();
  const sessions = new DeviceSessions({ store, renew: (token) => accounts.renewSession(token) });
  // The token the device holds, sent as it is: the server refuses it, and the client renews and sends the request
  // again (UC-05 step 4).
  const client = new ServerClient({
    baseUrl: WEB_ORIGIN,
    accessToken: async () => (await store.load())?.accessToken ?? null,
    renewAccessToken: (refused) => sessions.refused(refused),
  });
  expect(await protectedStatus(signedIn.accessToken)).toBe(200);
  await waitUntil(signedIn.accessTokenExpiresAt);
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  expect(await protectedStatus(signedIn.accessToken)).toBe(401);

  // Act
  const answer = await client.request('POST', PROTECTED_PATH, { parse: (body) => body });

  // Assert
  expect(answer).toMatchObject({ negotiateVersion: 1 });
  const renewed = await store.load();
  expect(renewed?.deviceId).toBe(signedIn.deviceId);
  // Compared, never printed: a failure message must not show a token.
  expect(renewed?.accessToken === signedIn.accessToken).toBe(false);
  expect(renewed?.renewalToken === signedIn.renewalToken).toBe(false);
  expect(Date.parse(renewed?.accessTokenExpiresAt ?? '')).toBeGreaterThan(Date.parse(signedIn.accessTokenExpiresAt));
  expect(await protectedStatus(renewed?.accessToken ?? '')).toBe(200);
});

test('given a renewed session, when its used renewal token is presented again, then the session ends and its tokens stop working (AF-01, AF-04)', async () => {
  // Arrange
  const signedIn = await signInDevice();
  const accounts = anonymousAccounts();
  const renewed = await accounts.renewSession(signedIn.renewalToken);
  expect(await protectedStatus(renewed.accessToken)).toBe(200);

  // Act
  const reuse = accounts.renewSession(signedIn.renewalToken);

  // Assert
  await expect(reuse).rejects.toBeInstanceOf(SessionEndedError);
  expect(await protectedStatus(renewed.accessToken)).toBe(401);
  await expect(accounts.renewSession(renewed.renewalToken)).rejects.toBeInstanceOf(SessionEndedError);
});

test('given several requests needing a renewal at once, when they ask for the access token, then one renewal serves them and the session stays (concurrency)', async () => {
  // Arrange
  const signedIn = await signInDevice();
  const store = new DeviceSessionStore(new MemorySecureStorage());
  // The access token is taken as expired, so every request renews first.
  await store.save({ ...signedIn, accessTokenExpiresAt: new Date(0).toISOString() });
  const accounts = anonymousAccounts();
  let renewals = 0;
  const sessions = new DeviceSessions({
    store,
    renew: (token) => {
      renewals += 1;
      return accounts.renewSession(token);
    },
  });

  // Act
  const tokens = await Promise.all([sessions.accessToken(), sessions.accessToken(), sessions.accessToken()]);

  // Assert
  // Compared, never printed: a failure message must not show a token. (Within the second of the sign-in, the
  // renewed access token can equal the first one: same claims, same times.)
  expect(renewals).toBe(1);
  expect(new Set(tokens).size).toBe(1);
  expect((await store.load())?.renewalToken === signedIn.renewalToken).toBe(false);
  expect(await protectedStatus(tokens[0] ?? '')).toBe(200);
  // The used renewal token was spent once only: the session still renews with the new one.
  expect((await sessions.renew()).deviceId).toBe(signedIn.deviceId);
});
