import { expect, test } from '@playwright/test';

import packageJson from '../package.json' with { type: 'json' };
import { openApp } from './support/first-open';
import { serverStatus } from './support/server-status';
import { WEB_ORIGIN } from './support/web-origin';

// The foundation's first journey (Testing Specification, IR-15): the app opens and finds its server. A device signed out
// sees it on the home screen; one with its vault unlocked, in the Today dashboard's section about this device (UC-38,
// checked in view-the-today-dashboard.spec.ts).

test('given the server running, when the app opens, then it shows its version, the server answering and its data ready', async ({
  page,
  request,
}) => {
  // Arrange
  const about = (await (await request.get('/api/about')).json()) as { version: string };

  // Act
  await openApp(page, '/');

  // Assert
  await expect(page.getByText(`Version ${packageJson.version}`, { exact: true })).toBeVisible();
  await expect(serverStatus(page)).toHaveText(`The server at ${WEB_ORIGIN} answers (version ${about.version}).`);
  await expect(page.getByRole('status', { name: 'Data on this device' })).toHaveText(
    /^The data on this device is ready \(schema version \d+\)\.$/u,
  );
});
