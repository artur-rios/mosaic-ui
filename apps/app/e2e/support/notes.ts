import { randomUUID } from 'node:crypto';

import { expect, type Browser, type BrowserContext, type Page, type Request } from '@playwright/test';

import { openApp } from './first-open';

// Two devices of one account through the web app's screens, and the notes area they write in (UC-18), for the journeys
// that create notes and sync them (UC-15, UC-18): each browser context is a device with a vault folder of its own.

const PASSWORD = 'correct horse battery';
export const PASSPHRASE = 'a long and quiet river at night';
/** Argon2id derivations of 256 MiB each, in the browser. */
const KEYS_MADE = { timeout: 30_000 };

async function signIn(page: Page, email: string, landing: RegExp) {
  await openApp(page, '/sign-in');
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
  // Its first sync uploads the vault's Inbox (FR-PJ-03): a device unlocking the vault next finds it there.
  await expect(syncStatus(page)).toContainText('Synced.', KEYS_MADE);
}

export async function unlockVault(browser: Browser, email: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await signIn(page, email, /\/vault\/unlock$/u);
  await page.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page).toHaveURL(/\/$/u, KEYS_MADE);
  await expect(syncStatus(page)).toContainText('Synced.', KEYS_MADE);
  return { context, page };
}

/** Goes to the notes area from the header, as the User does. */
export async function openNotes(page: Page) {
  await page.getByRole('link', { name: 'Notes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Notes', level: 1 })).toBeVisible();
}

/** One device of a new account, holding the vault's keys, connected, and on the notes area. */
export async function oneDevice(page: Page) {
  const email = `known.${randomUUID()}@example.com`;
  await createVault(page, email);
  await openNotes(page);
  return { email };
}

/** Two devices of a new account, both holding the vault's keys, connected, and on the notes area. */
export async function twoDevices(page: Page, browser: Browser) {
  const email = `known.${randomUUID()}@example.com`;
  await createVault(page, email);
  const other = await unlockVault(browser, email);
  await openNotes(page);
  await openNotes(other.page);
  return { a: page, b: other.page, bContext: other.context, email };
}

export function fileTree(page: Page) {
  return page.getByRole('navigation', { name: 'Files' });
}

export function newNoteForm(page: Page) {
  return page.getByRole('form', { name: 'New note' });
}

export function editorOf(page: Page, name: string) {
  return page.getByRole('textbox', { name: `Text of ${name}`, exact: true });
}

export function syncStatus(page: Page) {
  return page.getByRole('region', { name: 'Sync' });
}

/** Fills the open new-note form with `name` and `folder` and submits it; the form may then say why not (AF-01). */
export async function submitNewNote(page: Page, name: string, folder?: string) {
  const form = newNoteForm(page);
  await form.getByLabel('Name', { exact: true }).fill(name);
  if (folder !== undefined) {
    await form.getByLabel('Folder', { exact: true }).fill(folder);
  }
  await form.getByRole('button', { name: 'Create the note' }).click();
}

/** Creates a note from the file tree's New note action and writes `text` in it, waiting until it is saved. */
export async function createNote(page: Page, name: string, text: string, folder?: string) {
  await fileTree(page).getByRole('button', { name: 'New note', exact: true }).click();
  await submitNewNote(page, name, folder);
  await write(page, name, text);
}

/** Types `text` where the cursor is, as the keyboard does: a line break is Enter. */
export async function typeText(page: Page, text: string) {
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    if (index > 0) {
      await page.keyboard.press('Enter');
    }
    if (line !== '') {
      await page.keyboard.insertText(line);
    }
  }
}

/** Replaces the open note's text with `text` from the keyboard, waiting until its file holds it. */
export async function write(page: Page, name: string, text: string) {
  const editor = editorOf(page, name);
  await expect(editor).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await typeText(page, text);
  await expect(page.getByRole('status').filter({ hasText: /^Saved\.$/u })).toBeVisible();
}

/**
 * The text of the open note's editor, its Markdown as the file holds it: live preview hides marks on screen, so it is
 * read from the editor's state. CodeMirror keeps no public way to it outside its bundle; its DOM holds its view
 * (`cmTile`, @codemirror/view 6.44), which this fails loudly without.
 */
export async function noteText(page: Page, name: string): Promise<string> {
  return editorOf(page, name).evaluate((content) => {
    const view = (content as { cmTile?: { root?: { view?: { state: { doc: { toString(): string } } } } } }).cmTile?.root
      ?.view;
    if (view === undefined) {
      throw new Error('The editor view is not where @codemirror/view kept it: update noteText.');
    }
    return view.state.doc.toString();
  });
}

/** Waits until the open note `name` holds `text`. */
export async function expectNoteText(page: Page, name: string, text: string, timeout = 5_000) {
  await expect.poll(() => noteText(page, name), { timeout }).toBe(text);
}

/** Opens the note at `name` in the file tree once it is there, and answers its editor. */
export async function openNote(page: Page, name: string, timeout = 10_000) {
  await fileTree(page).getByRole('button', { name, exact: true }).click({ timeout });
  const editor = editorOf(page, name);
  await expect(editor).toBeVisible();
  return editor;
}

/** The note uploads `page` makes from now on: their bodies, to check they hold nothing of the notes in the clear. */
export function uploadsOf(page: Page): Request[] {
  const uploads: Request[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname.startsWith('/api/items/')) {
      uploads.push(request);
    }
  });
  return uploads;
}

/** Whether any upload holds one of `plain`, compared by inclusion in its bytes read as Latin-1. */
export function anyHolds(uploads: Request[], ...plain: string[]): boolean {
  return uploads.some((upload) => {
    const body = upload.postDataBuffer()?.toString('latin1') ?? '';
    return plain.some((text) => body.includes(text));
  });
}

/** The line of the open note `name` its cursor is on, from 1, read from the editor's state as `noteText` reads it. */
export async function cursorLine(page: Page, name: string): Promise<number> {
  return editorOf(page, name).evaluate((content) => {
    const view = (
      content as {
        cmTile?: {
          root?: {
            view?: {
              state: { selection: { main: { head: number } }; doc: { lineAt(pos: number): { number: number } } };
            };
          };
        };
      }
    ).cmTile?.root?.view;
    if (view === undefined) {
      throw new Error('The editor view is not where @codemirror/view kept it: update cursorLine.');
    }
    return view.state.doc.lineAt(view.state.selection.main.head).number;
  });
}
