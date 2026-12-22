import { expect, test } from '@playwright/test';

import {
  createNote,
  editorOf,
  expectNoteText,
  openNote,
  openNotes,
  twoDevices,
  typeText,
  write,
} from './support/notes';

// UC-19, writing a note, through the web app's notes area. In live preview the Markdown marks show only on the line
// being written (FR-NO-04); the toolbar formats the selection (FR-NO-06); read mode shows the note rendered, loading
// nothing from elsewhere (FR-NO-05, NFR-19), and Ctrl+E goes back. Edit mode and the toolbar are this device's settings,
// not the other device's (FR-NO-07). With the note open on one device, a change written on the other is merged into it
// within seconds, the cursor staying where the User was writing (AF-01).

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 150_000 });

const LIVE = { timeout: 10_000 };

test('given a note in live preview, when written, formatted from the toolbar and read, then the marks show only where the cursor is and read mode loads nothing (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const remote: string[] = [];
  a.on('request', (request) => {
    if (new URL(request.url()).hostname === 'example.com') {
      remote.push(request.url());
    }
  });
  await createNote(a, 'Plan', '# Plan\nSome **bold** words\n![logo](https://example.com/logo.png)\nplain');
  const lines = editorOf(a, 'Plan').locator('.cm-line');

  // Act: live preview, then the toolbar's Bold on the last line, selected from the keyboard.
  await expect(lines.nth(0)).toHaveText('Plan');
  await expect(lines.nth(1)).toHaveText('Some bold words');
  await expect(lines.nth(3)).toHaveText('plain');
  await a.keyboard.press('Shift+Home');
  await a.getByRole('toolbar', { name: 'Formatting' }).getByRole('button', { name: 'Bold', exact: true }).click();

  // Assert
  await expectNoteText(a, 'Plan', '# Plan\nSome **bold** words\n![logo](https://example.com/logo.png)\n**plain**');
  await expect(a.getByRole('status').filter({ hasText: /^Saved\.$/u })).toBeVisible();
  await expect(lines.nth(3)).toHaveText('**plain**');

  // Act: read mode, and back with Ctrl+E.
  await a.getByRole('button', { name: 'Read', exact: true }).click();
  const read = a.getByRole('article', { name: 'Plan' });

  // Assert
  await expect(read.getByRole('heading', { name: 'Plan', level: 1 })).toBeVisible();
  await expect(read.locator('strong')).toHaveText(['bold', 'plain']);
  await expect(read.locator('img')).toHaveCount(0);
  await expect(read).toContainText('Image: logo');
  await read.press('ControlOrMeta+E');
  await expect(editorOf(a, 'Plan')).toBeVisible();
  expect(remote).toEqual([]);

  // Act: edit mode without the toolbar, on this device only.
  await a.getByRole('link', { name: 'Settings', exact: true }).click();
  await a.getByRole('radio', { name: 'Edit mode, with a switch to read mode' }).check();
  await a.getByRole('checkbox', { name: 'Show the formatting toolbar' }).uncheck();
  await openNotes(a);
  await openNote(a, 'Plan');

  // Assert
  await expect(lines.nth(0)).toHaveText('# Plan');
  await expect(lines.nth(1)).toHaveText('Some **bold** words');
  await expect(a.getByRole('toolbar', { name: 'Formatting' })).toHaveCount(0);
  await b.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(b.getByRole('radio', { name: 'Live preview' })).toBeChecked();
  await expect(b.getByRole('checkbox', { name: 'Show the formatting toolbar' })).toBeChecked();
  await bContext.close();
});

test('given a note open on one device, when the other changes it, then the change is merged in within seconds and the cursor stays where it was (AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createNote(a, 'List', 'one\ntwo\nthree\n');
  await openNote(b, 'List', LIVE.timeout);
  await expectNoteText(b, 'List', 'one\ntwo\nthree\n', LIVE.timeout);
  // A's cursor at the end of the first line.
  await editorOf(a, 'List').focus();
  await a.keyboard.press('ControlOrMeta+Home');
  await a.keyboard.press('End');

  // Act
  await write(b, 'List', 'one\ntwo\nTHREE\nfour\n');

  // Assert
  await expectNoteText(a, 'List', 'one\ntwo\nTHREE\nfour\n', LIVE.timeout);
  await expect(a.getByText(/^Updated with a change from .+\.$/u)).toBeVisible();
  await typeText(a, ' more');
  await expectNoteText(a, 'List', 'one more\ntwo\nTHREE\nfour\n');
  await expect(a.getByRole('status').filter({ hasText: /^Saved\.$/u })).toBeVisible();
  await expectNoteText(b, 'List', 'one more\ntwo\nTHREE\nfour\n', LIVE.timeout);
  await bContext.close();
});
