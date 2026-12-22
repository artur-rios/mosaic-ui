import { expect, test } from '@playwright/test';
import { getContainerRuntimeClient } from 'testcontainers';

import { DeviceSessionStore } from '../../../packages/core/src/accounts/device-session-store';
import { DeviceSessions } from '../../../packages/core/src/accounts/device-sessions';
import { MemorySecureStorage } from '../../../packages/core/src/testing/memory-secure-storage';
import { anonymousAccounts, signInDevice } from './support/device-session';
import { openApp } from './support/first-open';
import { serverStatus } from './support/server-status';
import { WEB_ORIGIN } from './support/web-origin';

// The foundation's second journey (Testing Specification, IR-15): the app says so when the server stops. It stops
// mosaic-api for the rest of the run, so playwright.config.ts runs it last, after every other journey. The journeys
// here run in order, the first stopping the server.

test.describe.configure({ mode: 'serial' });

let signedIn: Awaited<ReturnType<typeof signInDevice>>;

test.beforeAll(async () => {
  // A device session from before the server stopped, for UC-05's offline journey.
  signedIn = await signInDevice();
});

test('given the server stopped, when the app checks it again, then it says the server cannot be reached', async ({
  page,
}) => {
  // Arrange
  await openApp(page, '/');
  await expect(serverStatus(page)).toContainText('answers');
  const client = await getContainerRuntimeClient();
  await client.container.stop(client.container.getById(process.env.MOSAIC_E2E_API_CONTAINER ?? ''));

  // Act
  await page.getByRole('button', { name: 'Check again' }).click();

  // Assert
  await expect(serverStatus(page)).toHaveText(`The server at ${WEB_ORIGIN} cannot be reached.`);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Mosaic' })).toBeVisible();
  await expect(serverStatus(page)).toHaveText(`The server at ${WEB_ORIGIN} cannot be reached.`);
});

test('given the server stopped, when a request needs the expired access token renewed, then the session is kept and the stored token answered (UC-05 AF-03)', async () => {
  // Arrange
  const stored = { ...signedIn, accessTokenExpiresAt: new Date(0).toISOString() };
  const store = new DeviceSessionStore(new MemorySecureStorage());
  await store.save(stored);
  const ended: string[] = [];
  const accounts = anonymousAccounts();
  const sessions = new DeviceSessions({
    store,
    renew: (token) => accounts.renewSession(token),
    onEnded: () => ended.push('ended'),
  });

  // Act
  const token = await sessions.accessToken();

  // Assert
  // Compared, never printed: a failure message must not show a token.
  expect(token === signedIn.accessToken).toBe(true);
  expect(JSON.stringify(await store.load()) === JSON.stringify(stored)).toBe(true);
  expect(ended).toEqual([]);
});
