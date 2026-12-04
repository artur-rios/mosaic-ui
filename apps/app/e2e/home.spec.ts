import { expect, test, type Page } from '@playwright/test';
import { getContainerRuntimeClient } from 'testcontainers';

import packageJson from '../package.json' with { type: 'json' };
import { WEB_ORIGIN } from './support/web-origin';

// The foundation's two journeys (Testing Specification, IR-15): the app opens and finds its server, and it says so
// when the server stops. In order: the second stops mosaic-api for the rest of the run.
test.describe.configure({ mode: 'serial' });

function serverStatus(page: Page) {
  return page.getByRole('status', { name: 'Server' });
}

test('given the server running, when the app opens, then it shows its version, the server answering and its data ready', async ({
  page,
  request,
}) => {
  // Arrange
  const about = (await (await request.get('/api/about')).json()) as { version: string };

  // Act
  await page.goto('/');

  // Assert
  await expect(page.getByText(`Version ${packageJson.version}`, { exact: true })).toBeVisible();
  await expect(serverStatus(page)).toHaveText(`The server at ${WEB_ORIGIN} answers (version ${about.version}).`);
  await expect(page.getByRole('status', { name: 'Data on this device' })).toHaveText(
    /^The data on this device is ready \(schema version \d+\)\.$/u,
  );
});

test('given the server stopped, when the app checks it again, then it says the server cannot be reached', async ({
  page,
}) => {
  // Arrange
  await page.goto('/');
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
