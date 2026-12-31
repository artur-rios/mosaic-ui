import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium, expect, test, type Browser, type Page } from '@playwright/test';

import { openApp } from './support/first-open';
import { syncStatus } from './support/notes';
import { WEB_ORIGIN } from './support/web-origin';

// UC-11, pairing a device, through the web app, mosaic-api and the fake Heimdall, in two browser contexts: the first
// signs in and creates the vault (UC-09), then adds a device and shows its code; the second, a new device that never
// signed in, types the code, waits while the first approves it by name and the same security code on both, then goes on to the vault's home signed in and
// holding the vault's keys (UC-10 step 6), without a password or the passphrase. A decline on the first device is said
// on the second (AF-03). The service worker is kept out, as in the other journeys.
//
// Scanning (step 3) has a journey too: the second device is a Chromium of its own whose camera plays a film of the QR
// code the first one shows (Chromium's fake camera, fed a file), so the app's own camera code and decoder read it; it
// asks with the pairing's identifier and secret, never the code, and goes on as the typed one does.

test.use({ serviceWorkers: 'block' });

const PASSWORD = 'correct horse battery';
const PASSPHRASE = 'a long and quiet river at night';
/** Argon2id derivations of 256 MiB each, in the browser. */
const KEYS_MADE = { timeout: 30_000 };
/** The new device claims every three seconds. */
const CLAIMED = { timeout: 20_000 };

/** UC-09 on the first device, then the screen that adds a device, showing a code for a full device. */
async function showCode(page: Page): Promise<string> {
  const email = `known.${randomUUID()}@example.com`;
  await openApp(page, '/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/vault\/new$/u);
  await page.getByLabel('Vault passphrase', { exact: true }).fill(PASSPHRASE);
  await page.getByLabel('Repeat the vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: "Create the vault's keys" }).click();
  await expect(page.getByLabel('Recovery key', { exact: true })).toBeVisible(KEYS_MADE);
  await page.getByRole('checkbox', { name: 'I saved the recovery key somewhere safe' }).check();
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is ready' })).toBeVisible();
  // Its first sync uploads the vault's Inbox (FR-PJ-03), which waits on the device until then.
  await expect(syncStatus(page)).toContainText('Synced.', KEYS_MADE);
  await openApp(page, '/account');
  await page.getByRole('link', { name: 'Add a device' }).click();
  await expect(page.getByRole('heading', { name: 'Add a device' })).toBeVisible();
  await page.getByRole('button', { name: 'Show the code' }).click();
  await expect(page.getByRole('img', { name: 'QR code to pair the new device' })).toBeVisible();
  return (await page.getByLabel('Code', { exact: true }).textContent()) ?? '';
}

/** A new device in a browser context of its own, never signed in, typing `code` from the sign-in screen's link. */
async function newDevice(browser: Browser, code: string) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await openApp(page, '/sign-in');
  await page.getByRole('link', { name: 'Pair with another device' }).click();
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
  await page.getByLabel('Pairing code').fill(code);
  await page.getByRole('button', { name: 'Pair' }).click();
  await expect(page.getByText('Approve this device on the other device.', { exact: false })).toBeVisible();
  return { context, page };
}

/** The film's picture: wide enough for the QR code at several pixels a module, as a webcam's would be. */
const FILM = { width: 640, height: 480, frames: 5 };

/**
 * A film of the QR code `page` shows, as Chromium's fake camera plays one: YUV4MPEG2, a few identical frames of the code
 * dark on light in the middle of the picture (the brightness plane, then two flat planes of no colour). Answers the
 * file, in a folder of its own.
 */
async function filmOfQrCode(page: Page): Promise<{ file: string; folder: string }> {
  const code = await page.getByRole('img', { name: 'QR code to pair the new device' }).evaluate((svg) => {
    // The drawing starts at minus its quiet zone, and is as wide as the code with a quiet zone on each side, in modules.
    const [start = 0, , side = 0] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number);
    const drawn = svg.querySelector('path')?.getAttribute('d') ?? '';
    return {
      side,
      quiet: -start,
      dark: [...drawn.matchAll(/M(\d+) (\d+)h1v1h-1z/gu)].map(([, column, row]) => [Number(column), Number(row)]),
    };
  });
  expect(code.dark.length).toBeGreaterThan(100);
  const scale = Math.floor(Math.min(FILM.width, FILM.height) / code.side);
  const left = Math.floor((FILM.width - code.side * scale) / 2);
  const top = Math.floor((FILM.height - code.side * scale) / 2);
  const brightness = Buffer.alloc(FILM.width * FILM.height, 235);
  for (const [column = 0, row = 0] of code.dark) {
    for (let y = 0; y < scale; y += 1) {
      const at = (top + (row + code.quiet) * scale + y) * FILM.width + left + (column + code.quiet) * scale;
      brightness.fill(16, at, at + scale);
    }
  }
  const frame = Buffer.concat([Buffer.from('FRAME\n'), brightness, Buffer.alloc((FILM.width * FILM.height) / 2, 128)]);
  const folder = await mkdtemp(join(tmpdir(), 'mosaic-qr-film-'));
  const file = join(folder, 'qr.y4m');
  await writeFile(
    file,
    Buffer.concat([
      Buffer.from(`YUV4MPEG2 W${String(FILM.width)} H${String(FILM.height)} F10:1 Ip A1:1 C420jpeg\n`),
      ...Array.from({ length: FILM.frames }, () => frame),
    ]),
  );
  return { file, folder };
}

test("given a full device showing its QR code, when a new browser scans it with its camera and is approved, then it asked with the pairing's secret, not the code, and goes on to the vault's home (step 3)", async ({
  page,
}) => {
  // Arrange
  const code = await showCode(page);
  const film = await filmOfQrCode(page);
  // A browser of its own: the camera's film is chosen when Chromium starts. Its camera is the film, and it allows it.
  const scanner = await chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-video-capture=${film.file}`,
    ],
  });
  try {
    const context = await scanner.newContext({ baseURL: WEB_ORIGIN, serviceWorkers: 'block' });
    const second = await context.newPage();
    const asked: unknown[] = [];
    second.on('request', (request) => {
      if (request.method() === 'PUT' && new URL(request.url()).pathname.endsWith('/api/pairings/request')) {
        asked.push(request.postDataJSON());
      }
    });
    await openApp(second, '/sign-in');
    await second.getByRole('link', { name: 'Pair with another device' }).click();
    await expect(second.getByRole('heading', { name: 'Pair this device' })).toBeVisible();

    // Act
    await second.getByRole('button', { name: 'Scan the QR code' }).click();

    // Assert
    await expect(second.getByText('Approve this device on the other device.', { exact: false })).toBeVisible(CLAIMED);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      pairingId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      secret: expect.any(String),
    });
    expect(asked[0]).not.toHaveProperty('code');
    expect(JSON.stringify(asked[0])).not.toContain(code.replace('-', ''));
    // The camera is closed once the code is read: no picture is left on the screen.
    await expect(second.getByLabel('What the camera sees')).toHaveCount(0);
    // Everything after is as with a typed code: the same security code on both, then the vault's home.
    const approval = page.getByRole('region', { name: 'Approve the device' });
    await expect(approval).toContainText('asks to join your vault as a full device', CLAIMED);
    const shown = await second.getByLabel('Security code', { exact: true }).textContent();
    expect(shown).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}( [0-9A-HJKMNP-TV-Z]{4}){3}$/u);
    await expect(approval.getByLabel('Security code', { exact: true })).toHaveText(shown ?? '');
    await approval.getByRole('button', { name: 'Approve' }).click();
    await expect(second).toHaveURL(/\/$/u, CLAIMED);
    await expect(second.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  } finally {
    await scanner.close();
    await rm(film.folder, { recursive: true, force: true });
  }
});

test("given a full device showing a code, when a new browser types it and is approved, then it goes on to the vault's home signed in and holding the keys (main flow)", async ({
  page,
  browser,
}) => {
  // Arrange
  const code = await showCode(page);
  expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/u);
  const second = await newDevice(browser, code);
  const approval = page.getByRole('region', { name: 'Approve the device' });
  await expect(approval).toContainText('asks to join your vault as a full device', CLAIMED);
  // Both devices show the same security code: the keys the first received are the second's own.
  const shown = await second.page.getByLabel('Security code', { exact: true }).textContent();
  expect(shown).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}( [0-9A-HJKMNP-TV-Z]{4}){3}$/u);
  await expect(approval.getByLabel('Security code', { exact: true })).toHaveText(shown ?? '');
  await expect(approval).toContainText('Approve only if the new device shows the same code.');

  // Act
  await approval.getByRole('button', { name: 'Approve' }).click();

  // Assert
  await expect(page.getByText('is approved as a full device', { exact: false })).toBeVisible();
  await expect(second.page).toHaveURL(/\/$/u, CLAIMED);
  await expect(second.page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await expect(second.page.getByRole('link', { name: 'Account' })).toBeVisible();
  // It holds the vault's keys: the passphrase is not asked (FR-VK-08).
  await openApp(second.page, '/vault/unlock');
  await expect(second.page).toHaveURL(/\/$/u);
  await second.context.close();
});

test('given a new browser waiting, when the full device declines it, then the new device says so and stays signed out (AF-03)', async ({
  page,
  browser,
}) => {
  // Arrange
  const code = await showCode(page);
  const second = await newDevice(browser, code);
  const approval = page.getByRole('region', { name: 'Approve the device' });
  await expect(approval).toContainText('asks to join your vault', CLAIMED);

  // Act
  await approval.getByRole('button', { name: 'Decline' }).click();

  // Assert
  await expect(page.getByText('The pairing is closed', { exact: false })).toBeVisible();
  await expect(second.page.getByRole('alert')).toHaveText('The pairing was declined on the other device.', CLAIMED);
  await expect(second.page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await second.context.close();
});
