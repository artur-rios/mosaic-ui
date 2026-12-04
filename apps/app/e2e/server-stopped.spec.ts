import { expect, test } from '@playwright/test';
import { getContainerRuntimeClient } from 'testcontainers';

import { serverStatus } from './support/server-status';
import { WEB_ORIGIN } from './support/web-origin';

// The foundation's second journey (Testing Specification, IR-15): the app says so when the server stops. It stops
// mosaic-api for the rest of the run, so playwright.config.ts runs it last, after every other journey.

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
