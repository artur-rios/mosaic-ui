import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { openApp } from './support/first-open';

// UC-71, reading the plans and policies. A visitor reads the public pages the web host serves, without JavaScript,
// following their links to one another (steps 1–2); the app links to them from the sign-in screen; and a signed-in User
// opens the plans of the suite's server, which runs without payments, so it shows no plans, only its limits (AF-01):
// 5 GB per account and 2 MB per item (support/environment.ts). Its offer cannot be read when its request fails (AF-02).
// The service worker is kept out, so the interception sees the app's own request.

test.use({ serviceWorkers: 'block' });

const PASSWORD = 'correct horse battery';

/** The value of the screen's detail named `term`. */
function detail(page: Page, term: string) {
  return page.locator('dt', { hasText: new RegExp(`^${term}$`, 'u') }).locator('xpath=following-sibling::dd[1]');
}

async function signIn(page: Page): Promise<void> {
  await openApp(page, '/sign-in');
  await page.getByLabel('Email').fill(`known.${randomUUID()}@example.com`);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/vault\/new$/u);
}

test.describe('a visitor without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('given the web host, when a visitor reads the public pages, then each is there, linked to the others, with the plans and policies (steps 1–2)', async ({
    page,
  }) => {
    // Arrange
    await page.goto('/features');
    await expect(page.getByRole('heading', { level: 1, name: 'Features' })).toBeVisible();
    await expect(page.getByText('Synced through a folder on your computer, or through Dropbox.')).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Public pages' });

    // Act
    await nav.getByRole('link', { name: 'Prices' }).click();

    // Assert
    await expect(page).toHaveURL(/\/prices$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Prices' })).toBeVisible();
    const rows = page.locator('tbody tr');
    await expect(rows).toHaveText([
      /^Sync\s*1 GB\s*50 MB\s*\$4 \/ R\$19,90\s*\$40 \/ R\$199,00$/u,
      /^Sync Plus\s*10 GB\s*200 MB\s*\$8 \/ R\$39,90\s*\$80 \/ R\$399,00$/u,
      /^Sync Pro\s*100 GB\s*200 MB\s*\$15 \/ R\$74,90\s*\$150 \/ R\$749,00$/u,
    ]);
    await expect(
      page.getByText(
        'You pay in Brazilian reais or US dollars: the checkout charges one of them, as your billing country decides.',
      ),
    ).toBeVisible();
    await expect(page.getByText('There is no free trial.')).toBeVisible();

    await nav.getByRole('link', { name: 'Refund policy' }).click();
    await expect(page).toHaveURL(/\/refund-policy$/u);
    await expect(
      page.getByText('Within 7 days of a payment, you can ask for its refund in the customer area.', { exact: false }),
    ).toBeVisible();
    await expect(page.getByText("After 7 days, a refund is at the discretion of Mosaic's owner.")).toBeVisible();
    await expect(page.getByRole('note')).toContainText("The owner's full text replaces it");

    await nav.getByRole('link', { name: 'Terms' }).click();
    await expect(page).toHaveURL(/\/terms$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Terms of service' })).toBeVisible();
    await expect(page.getByText('The hosted service has no availability target.')).toBeVisible();

    await nav.getByRole('link', { name: 'Privacy' }).click();
    await expect(page).toHaveURL(/\/privacy$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
    await expect(page.getByText(/never your contents/u)).toBeVisible();
    await expect(page.getByRole('note')).toContainText("The owner's full text replaces it");
  });
});

test('given the sign-in screen, when the User chooses the prices, then the app shows the public prices page (FR-BL-13)', async ({
  page,
}) => {
  // Arrange
  await openApp(page, '/sign-in');

  // Act
  await page.getByRole('navigation', { name: 'Public pages' }).getByRole('link', { name: 'Prices' }).click();

  // Assert
  await expect(page).toHaveURL(/\/prices$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Prices' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Sync Plus/u })).toContainText('$8 / R$39,90');
});

test('given a server without payments, when the User opens the plans from the account screen, then there are no plans, only its limits (AF-01)', async ({
  page,
}) => {
  // Arrange
  await signIn(page);
  await page.getByRole('link', { name: 'Account', exact: true }).click();

  // Act
  await page.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Plans' }).click();

  // Assert
  await expect(page).toHaveURL(/\/account\/plans$/u);
  await expect(page.getByRole('heading', { name: 'Plans' })).toBeVisible();
  await expect(page.getByText('This server takes no payments, so it has no plans.')).toBeVisible();
  await expect(detail(page, 'Storage per account')).toHaveText('5 GB');
  await expect(detail(page, 'Largest item')).toHaveText('2 MB');
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('given the server cannot be reached, when the User opens the plans, then the app says they cannot be shown now (AF-02)', async ({
  page,
}) => {
  // Arrange
  await signIn(page);
  await page.route('**/api/server', (route) => route.abort('internetdisconnected'));
  await page.getByRole('link', { name: 'Account', exact: true }).click();

  // Act
  await page.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Plans' }).click();

  // Assert
  await expect(page.getByText('The plans cannot be shown now: the server cannot be reached.')).toBeVisible();
  await page.unroute('**/api/server');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('This server takes no payments, so it has no plans.')).toBeVisible();
});
