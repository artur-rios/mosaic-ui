import { randomUUID } from 'node:crypto';

import { expect, test, type Browser, type BrowserContext, type Page, type Request } from '@playwright/test';

import type { E2EHooks, E2ENote } from '../src/platform/e2e-hooks';

// UC-15, syncing changes, through the web app, mosaic-api and the fake Heimdall: two browser contexts are two devices
// of one account. A change saved on one reaches the other within seconds, announced live by the hub (FR-SY-10); a
// device that went offline queues its own change, shows it waiting, and catches up when the network returns (AF-02,
// AF-03); and a note both changed while one was offline merges three-way (AF-01). Until the app has screens that make
// items (UC-18 on), the journeys save and read notes through the build's end-to-end hooks (src/platform/e2e-hooks.ts).
// What a device uploads is read only to check it holds none of the note, compared by inclusion.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 150_000 });

const PASSWORD = 'correct horse battery';
const PASSPHRASE = 'a long and quiet river at night';
/** Argon2id derivations of 256 MiB each, in the browser. */
const KEYS_MADE = { timeout: 30_000 };
/** "Within seconds": the hub's announcement, not the periodic retry (30 s), brings the change. */
const LIVE = { timeout: 10_000 };

async function signIn(page: Page, email: string, landing: RegExp) {
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(landing);
}

async function createVault(page: Page, email: string) {
  await signIn(page, email, /\/vault\/new$/u);
  await page.getByLabel('Vault passphrase', { exact: true }).fill(PASSPHRASE);
  await page.getByLabel('Repeat the vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: "Create the vault's keys" }).click();
  await expect(page.getByLabel('Recovery key', { exact: true })).toBeVisible(KEYS_MADE);
  await page.getByRole('checkbox', { name: 'I saved the recovery key somewhere safe' }).check();
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is ready' })).toBeVisible();
}

async function unlockVault(browser: Browser, email: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await signIn(page, email, /\/vault\/unlock$/u);
  await page.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page).toHaveURL(/\/$/u, KEYS_MADE);
  return { context, page };
}

function hooksOf(page: Page): Promise<void> {
  return page
    .waitForFunction(() => (window as unknown as { __mosaicE2E?: E2EHooks }).__mosaicE2E !== undefined)
    .then(() => undefined);
}

function save(page: Page, name: string, text: string, itemId?: string): Promise<string> {
  return page.evaluate(
    ([n, t, i]) => (window as unknown as { __mosaicE2E: E2EHooks }).__mosaicE2E.save(n, t, i ?? undefined),
    [name, text, itemId ?? null] as const,
  );
}

function notes(page: Page): Promise<E2ENote[]> {
  return page.evaluate(() => (window as unknown as { __mosaicE2E: E2EHooks }).__mosaicE2E.notes());
}

async function textOf(page: Page, name: string): Promise<string | null> {
  return (await notes(page)).find((note) => note.name === name)?.text ?? null;
}

function syncStatus(page: Page) {
  return page.getByRole('region', { name: 'Sync' });
}

/** Two devices of a new account, both holding the vault's keys and connected. */
async function twoDevices(page: Page, browser: Browser) {
  const email = `known.${randomUUID()}@example.com`;
  await createVault(page, email);
  const other = await unlockVault(browser, email);
  await Promise.all([hooksOf(page), hooksOf(other.page)]);
  return { a: page, b: other.page, bContext: other.context };
}

test('given two devices of a vault, when one saves a note, then the other has it within seconds, and the server only ciphertext (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads: Request[] = [];
  a.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname.startsWith('/api/items/')) {
      uploads.push(request);
    }
  });

  // Act
  await save(a, 'Groceries', 'milk\nbread\n');

  // Assert
  await expect.poll(() => textOf(b, 'Groceries'), LIVE).toBe('milk\nbread\n');
  await expect(syncStatus(a)).toContainText('Synced.');
  expect(uploads).toHaveLength(1);
  const body = uploads[0]?.postDataBuffer()?.toString('latin1') ?? '';
  expect(body.length).toBeGreaterThan(0);
  expect(body.includes('milk') || body.includes('Groceries')).toBe(false);
  await bContext.close();
});

test('given a device offline, when both save notes, then it shows its change waiting and catches up once back online (AF-02, AF-03)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await bContext.setOffline(true);

  // Act
  await save(a, 'While away', 'typed on the laptop');
  await save(b, 'Offline', 'typed on the train');
  await expect(syncStatus(b)).toContainText('Offline: 1 change waits to upload.', LIVE);
  await bContext.setOffline(false);

  // Assert
  await expect.poll(() => textOf(b, 'While away'), LIVE).toBe('typed on the laptop');
  await expect.poll(() => textOf(a, 'Offline'), LIVE).toBe('typed on the train');
  await expect(syncStatus(b)).toContainText('Synced.');
  await bContext.close();
});

test('given a note both devices changed while one was offline, when it reconnects, then the changes merge on both (AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const itemId = await save(a, 'List', 'a\nb\nc\n');
  await expect.poll(() => textOf(b, 'List'), LIVE).toBe('a\nb\nc\n');
  await bContext.setOffline(true);
  await save(b, 'List', 'a\nb\nC\n', itemId);
  await save(a, 'List', 'A\nb\nc\n', itemId);
  await expect(syncStatus(a)).toContainText('Synced.');

  // Act
  await bContext.setOffline(false);

  // Assert
  await expect.poll(() => textOf(b, 'List'), LIVE).toBe('A\nb\nC\n');
  await expect.poll(() => textOf(a, 'List'), LIVE).toBe('A\nb\nC\n');
  expect((await notes(a)).filter((note) => note.name === 'List')).toHaveLength(1);
  await bContext.close();
});
