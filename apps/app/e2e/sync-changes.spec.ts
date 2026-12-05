import { expect, test } from '@playwright/test';

import {
  anyHolds,
  createNote,
  editorOf,
  fileTree,
  openNote,
  syncStatus,
  twoDevices,
  uploadsOf,
  write,
} from './support/notes';

// UC-15, syncing changes, through the web app, mosaic-api and the fake Heimdall: two browser contexts are two devices
// of one account, writing notes in the notes area (UC-18). A note written on one reaches the other within seconds,
// announced live by the hub (FR-SY-10); a device that went offline queues its own change, shows it waiting, and catches
// up when the network returns (AF-02, AF-03); and a note both changed while one was offline merges three-way (AF-01).
// What a device uploads is read only to check it holds none of the note, compared by inclusion.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 150_000 });

/** "Within seconds": the hub's announcement, not the periodic retry (30 s), brings the change. */
const LIVE = { timeout: 10_000 };

test('given two devices of a vault, when one writes a note, then the other has it within seconds, and the server only ciphertext (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);

  // Act
  await createNote(a, 'Groceries', 'milk\nbread\n');

  // Assert
  await expect(await openNote(b, 'Groceries', LIVE.timeout)).toHaveValue('milk\nbread\n', LIVE);
  await expect(syncStatus(a)).toContainText('Synced.');
  expect(uploads.length).toBeGreaterThan(0);
  expect(anyHolds(uploads, 'milk', 'Groceries')).toBe(false);
  await bContext.close();
});

test('given a device offline, when both write notes, then it shows its change waiting and catches up once back online (AF-02, AF-03)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await bContext.setOffline(true);

  // Act
  await createNote(a, 'While away', 'typed on the laptop');
  await createNote(b, 'Offline', 'typed on the train');
  await expect(syncStatus(b)).toContainText('Offline: 1 change waits to upload.', LIVE);
  await bContext.setOffline(false);

  // Assert
  await expect(await openNote(b, 'While away', LIVE.timeout)).toHaveValue('typed on the laptop', LIVE);
  await expect(await openNote(a, 'Offline', LIVE.timeout)).toHaveValue('typed on the train', LIVE);
  await expect(syncStatus(b)).toContainText('Synced.');
  await bContext.close();
});

test('given a note both devices changed while one was offline, when it reconnects, then the changes merge on both (AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createNote(a, 'List', 'a\nb\nc\n');
  await expect(await openNote(b, 'List', LIVE.timeout)).toHaveValue('a\nb\nc\n', LIVE);
  await bContext.setOffline(true);
  await write(b, 'List', 'a\nb\nC\n');
  await write(a, 'List', 'A\nb\nc\n');
  await expect(syncStatus(a)).toContainText('Synced.');

  // Act
  await bContext.setOffline(false);

  // Assert: each device's open note is read again once its sync brought the other's change.
  await expect(editorOf(b, 'List')).toHaveValue('A\nb\nC\n', LIVE);
  await expect(editorOf(a, 'List')).toHaveValue('A\nb\nC\n', LIVE);
  await expect(fileTree(a).getByRole('button', { name: /^List/u })).toHaveCount(1);
  await bContext.close();
});
