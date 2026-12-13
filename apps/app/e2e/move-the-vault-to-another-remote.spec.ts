import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { assertBuilt, mosaic, temporaryFolders } from '../../cli/e2e/mosaic';
import { FIRST_OPEN_QUESTION, openApp } from './support/first-open';
import {
  createNote,
  expectNoteText,
  openNote,
  oneDevice,
  openNotes,
  PASSPHRASE,
  syncStatus,
  twoDevices,
} from './support/notes';
import { SECOND_ORIGIN, WEB_ORIGIN } from './support/web-origin';

// UC-55 through the web app: a vault kept in this browser moves to the server the web version is served with, a
// passphrase and a recovery key around the keys it has (step 2), every item sent with its progress announced as "n of
// m" (step 3), and the app opens again syncing through it (step 4), where another device unlocks it and finds its note.
// A vault on the server moves to one browser alone (AF-05): the other device says where it went and keeps a copy of its
// own, or removes it once asked. From the server, one browser moves it to a second server whose CORS allows the web
// version, after saying what a server that does not answer it must allow, and the other browser follows it there by
// signing in. Moved by the CLI to a server that does not answer the browser, the browser names the address, says what
// the server must allow, and offers to keep a copy or remove it. Each step waits for what it leads to.

test.use({ serviceWorkers: 'block' });

const PASSWORD = 'correct horse battery';
/** Argon2id derivations of 256 MiB each, in the browser. */
const KEYS_MADE = { timeout: 60_000 };

function whereKept(page: Page) {
  return page.getByRole('region', { name: 'Where the data is kept' });
}

async function openSettings(page: Page) {
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(whereKept(page)).toBeVisible();
}

test('given a vault kept in this browser, when it moves to the Mosaic server, then it syncs there and another device unlocks it with its note (main flow, step 2)', async ({
  page,
  browser,
}) => {
  // Arrange: a vault in this browser, with a note.
  const email = `known.${randomUUID()}@example.com`;
  await page.goto('/');
  await page.getByRole('radio', { name: 'On this device only' }).check();
  await page.getByRole('button', { name: 'Keep it in this browser', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await openNotes(page);
  await createNote(page, 'Plans', '# Plans');
  await openSettings(page);

  // Act: the server, signed in to (step 1), a passphrase and the recovery key (step 2).
  const section = whereKept(page);
  await section.getByRole('button', { name: 'Change where the data is kept' }).click();
  await section.getByRole('radio', { name: 'A Mosaic server' }).check();
  await section.getByRole('button', { name: 'Continue' }).click();
  await section.getByLabel('Server address').fill(WEB_ORIGIN);
  await section.getByRole('button', { name: 'Check the server' }).click();
  await section.getByLabel('Email').fill(email);
  await section.getByLabel('Password').fill(PASSWORD);
  await section.getByRole('button', { name: 'Sign in' }).click();
  await section.getByLabel('Vault passphrase', { exact: true }).fill(PASSPHRASE);
  await section.getByLabel('Repeat the vault passphrase').fill(PASSPHRASE);
  await section.getByRole('button', { name: 'Continue' }).click();
  await expect(section.getByText('Your recovery key, shown once. Write it down and keep it safe:')).toBeVisible(
    KEYS_MADE,
  );
  await section.getByRole('checkbox', { name: 'I have written down the recovery key' }).check();
  await section.getByRole('button', { name: 'Continue' }).click();
  await expect(section.getByText(new RegExp(`go to ${WEB_ORIGIN.replaceAll('.', '\\.')}`, 'u'))).toBeVisible();
  await section.getByRole('button', { name: 'Move the vault' }).click();

  // Assert: the app opens again syncing through the server (step 4).
  await expect(syncStatus(page)).toContainText('Synced.', KEYS_MADE);
  await openSettings(page);
  await expect(whereKept(page)).toContainText(`Through the Mosaic server at ${WEB_ORIGIN}`);

  // Act: another device of the account unlocks the vault there with the passphrase.
  const other = await browser.newContext({ serviceWorkers: 'block' });
  const phone = await other.newPage();
  await openApp(phone, '/sign-in');
  await phone.getByLabel('Email').fill(email);
  await phone.getByLabel('Password').fill(PASSWORD);
  await phone.getByRole('button', { name: 'Sign in' }).click();
  await expect(phone).toHaveURL(/\/vault\/unlock$/u);
  await phone.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await phone.getByRole('button', { name: 'Unlock' }).click();
  await expect(syncStatus(phone)).toContainText('Synced.', KEYS_MADE);
  await openNotes(phone);
  await openNote(phone, 'Plans');

  // Assert
  await expectNoteText(phone, 'Plans', '# Plans');
  await other.close();
});

test('given a vault on the server, when it moves to one browser, then the other device says where it went and keeps a copy of its own (AF-05)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createNote(a, 'Plans', '# Plans');
  await expect(syncStatus(a)).toContainText('Synced.');
  await openNote(b, 'Plans', 20_000);
  await openSettings(a);

  // Act: the vault stays in the first browser alone.
  const section = whereKept(a);
  await section.getByRole('button', { name: 'Change where the data is kept' }).click();
  await section.getByRole('radio', { name: 'This device only' }).check();
  await section.getByRole('button', { name: 'Continue' }).click();
  await expect(section.getByText(/The vault stays on this device only and no longer syncs\./u)).toBeVisible();
  await section.getByRole('button', { name: 'Move the vault' }).click();

  // Assert: it is kept there, and the other device stops at the move, its note still readable.
  await expect(syncStatus(a)).toHaveText(/Kept on this device: it does not sync\./u);
  const moved = b.getByRole('region', { name: 'The vault was moved' });
  await b.getByRole('region', { name: 'Sync' }).getByRole('button', { name: 'Sync now' }).click();
  await expect(moved).toContainText(/The vault was moved to .+ and no longer syncs\./u);
  await expectNoteText(b, 'Plans', '# Plans');

  // Act: the other device keeps a copy.
  await moved.getByRole('button', { name: 'Keep a copy on this device' }).click();

  // Assert
  await expect(syncStatus(b)).toHaveText(/Kept on this device: it does not sync\./u);
  await openNotes(b);
  await openNote(b, 'Plans');
  await expectNoteText(b, 'Plans', '# Plans');
  await bContext.close();
});

test('given a vault moved to one browser, when the other device removes it, then it asks first, and opens with no vault (AF-05)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await openSettings(a);
  const section = whereKept(a);
  await section.getByRole('button', { name: 'Change where the data is kept' }).click();
  await section.getByRole('radio', { name: 'This device only' }).check();
  await section.getByRole('button', { name: 'Continue' }).click();
  await section.getByRole('button', { name: 'Move the vault' }).click();
  await expect(syncStatus(a)).toHaveText(/Kept on this device: it does not sync\./u);
  const moved = b.getByRole('region', { name: 'The vault was moved' });
  await b.getByRole('region', { name: 'Sync' }).getByRole('button', { name: 'Sync now' }).click();
  await expect(moved).toContainText(/and no longer syncs\./u);

  // Act
  await moved.getByRole('button', { name: 'Remove it from this device' }).click();
  const confirm = b.getByRole('alertdialog', { name: 'Remove the vault from this device' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Remove it', exact: true }).click();

  // Assert: the app opens with no vault, asking where to keep the data (UC-54).
  await expect(b.getByRole('heading', { name: FIRST_OPEN_QUESTION, level: 1 })).toBeVisible();
  await bContext.close();
});

test('given a vault on the server, when one browser moves it to the second server, then it syncs there and the other browser follows it by signing in (main flow, step 5)', async ({
  page,
  browser,
}) => {
  // Arrange: two browsers of the account on the first server, with a note.
  const { a, b, bContext, email } = await twoDevices(page, browser);
  await createNote(a, 'Plans', '# Plans');
  await expect(syncStatus(a)).toContainText('Synced.');
  await openNote(b, 'Plans', 20_000);
  await openSettings(a);
  const section = whereKept(a);
  await section.getByRole('button', { name: 'Change where the data is kept' }).click();
  await section.getByRole('radio', { name: 'A Mosaic server' }).check();
  await section.getByRole('button', { name: 'Continue' }).click();
  await section.getByLabel('Server address').fill(SECOND_ORIGIN);

  // Act: a server that does not answer this web version, as one whose CORS does not allow it.
  await a.route(`${SECOND_ORIGIN}/api/about`, (route) => route.abort('failed'));
  await section.getByRole('button', { name: 'Check the server' }).click();

  // Assert: the address is marked, and says the server must allow this origin.
  await expect(section.getByLabel('Server address')).toHaveAttribute('aria-invalid', 'true');
  await expect(
    section.getByText(
      `${SECOND_ORIGIN} did not answer this web version. If it is a Mosaic server, it must allow ${WEB_ORIGIN} (MOSAIC_CORS_ORIGINS), or use the desktop app or the CLI.`,
      { exact: true },
    ),
  ).toBeVisible();

  // Act: the second server, which allows it, signed in to (step 1); its keys come along (step 2), then the items.
  await a.unroute(`${SECOND_ORIGIN}/api/about`);
  await section.getByRole('button', { name: 'Check the server' }).click();
  await section.getByLabel('Email').fill(email);
  await section.getByLabel('Password').fill(PASSWORD);
  await section.getByRole('button', { name: 'Sign in' }).click();
  await expect(section.getByText(new RegExp(`go to ${SECOND_ORIGIN.replaceAll('.', '\\.')}`, 'u'))).toBeVisible();
  await section.getByRole('button', { name: 'Move the vault' }).click();

  // Assert: the app opens again syncing through the second server (step 4).
  await expect(syncStatus(a)).toContainText('Synced.', KEYS_MADE);
  await openSettings(a);
  await expect(whereKept(a)).toContainText(`Through the Mosaic server at ${SECOND_ORIGIN}`);

  // Act: the other browser finds the move and signs in there (step 5).
  await b.getByRole('region', { name: 'Sync' }).getByRole('button', { name: 'Sync now' }).click();
  const moved = b.getByRole('region', { name: 'The vault was moved' });
  await expect(moved).toContainText(`The vault was moved to the Mosaic server at ${SECOND_ORIGIN}.`);
  await expectNoteText(b, 'Plans', '# Plans');
  await moved.getByLabel('Email').fill(email);
  await moved.getByLabel('Password').fill(PASSWORD);
  await moved.getByRole('button', { name: 'Sign in' }).click();

  // Assert: it joins with the keys it holds and syncs through the second server, its note there.
  await expect(syncStatus(b)).toContainText('Synced.', KEYS_MADE);
  await expect(b.getByRole('region', { name: 'The vault was moved' })).toHaveCount(0);
  await openSettings(b);
  await expect(whereKept(b)).toContainText(`Through the Mosaic server at ${SECOND_ORIGIN}`);
  await openNotes(b);
  await openNote(b, 'Plans');
  await expectNoteText(b, 'Plans', '# Plans');
  await bContext.close();
});

test.describe('moved by the CLI to a server that does not answer this web version', () => {
  const folders = temporaryFolders();
  test.beforeAll(assertBuilt);
  test.afterEach(folders.removeAll);

  test('given the CLI moves the vault to the second server, when the browser finds it does not answer, then it names the address, says what the server must allow, and offers keep or remove', async ({
    page,
  }) => {
    // Arrange: a browser device and a CLI of the account, both on the first server; the second server not answering
    // this browser, as one whose CORS does not allow it.
    const { email: account } = await oneDevice(page);
    const a = page;
    await a.route(`${SECOND_ORIGIN}/api/about`, (route) => route.abort('failed'));
    const home = await folders.make();
    const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1' };
    expect(
      (await mosaic(['init', '--keep', 'server', '--server', WEB_ORIGIN, '--no-input'], home, { env })).exitCode,
    ).toBe(0);
    expect(
      (await mosaic(['sign-in', '--no-input', '--email', account, '--password-stdin'], home, { env, input: PASSWORD }))
        .exitCode,
    ).toBe(0);
    expect(
      (
        await mosaic(['vault', 'unlock', '--no-input', '--passphrase-stdin'], home, {
          env,
          input: `${PASSPHRASE}\n`,
        })
      ).exitCode,
    ).toBe(0);

    // Act
    const move = await mosaic(
      [
        'move',
        '--keep',
        'server',
        '--server',
        SECOND_ORIGIN,
        '--email',
        account,
        '--password-stdin',
        '--yes',
        '--json',
        '--no-input',
      ],
      home,
      { env, input: `${PASSWORD}\n` },
    );
    await a.getByRole('region', { name: 'Sync' }).getByRole('button', { name: 'Sync now' }).click();

    // Assert
    expect(move.exitCode).toBe(0);
    const moved = a.getByRole('region', { name: 'The vault was moved' });
    await expect(moved).toContainText(`The vault was moved to the Mosaic server at ${SECOND_ORIGIN}.`);
    await expect(moved.getByRole('alert')).toHaveText(
      `${SECOND_ORIGIN} did not answer this web version. If it is a Mosaic server, it must allow ${WEB_ORIGIN} (MOSAIC_CORS_ORIGINS), or use the desktop app or the CLI.`,
    );
    await expect(moved.getByRole('button', { name: 'Keep a copy on this device' })).toBeVisible();
    await expect(moved.getByRole('button', { name: 'Remove it from this device' })).toBeVisible();
  });
});
