import { expect, test, type Page } from '@playwright/test';

import { anyHolds, createNote, editorOf, fileTree, openNote, PASSPHRASE, twoDevices, uploadsOf } from './support/notes';
import { syncingDevice } from './support/sync-device';

// UC-24, pinning a note, through the web app's notes area: the User pins a note from the file tree and another from
// the open note, and both show in the Pinned section above the tree, on this device and, through sync, on the account's
// other device, a second browser context. The other device unpins one with the same action (AF-01) and opens the
// other from its Pinned section. When a third device of the account deletes the pinned note (to the Trash, as UC-50
// will), it leaves the Pinned section of both (AF-02). The server holds only ciphertext: no note's name or path is in
// what the devices upload. The Today dashboard, which will list the pinned notes, comes with UC-38.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

const LIVE = { timeout: 15_000 };

function pinned(page: Page) {
  return page.getByRole('region', { name: 'Pinned', exact: true });
}

/** The open note's own Pin or Unpin action, beside Read. */
function noteAction(page: Page, name: 'Pin' | 'Unpin') {
  return page.locator('.note-header').getByRole('button', { name, exact: true });
}

test('given two devices, when notes are pinned from the tree and the open note, unpinned and one deleted elsewhere, then the Pinned section follows on both (main flow, AF-01, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext, email } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createNote(a, 'Plan', 'the plan\n', 'Work');
  await createNote(a, 'Idea', 'an idea\n');

  // Act: pinned from the file tree.
  await fileTree(a).getByRole('button', { name: 'Pin Work/Plan.md', exact: true }).click();

  // Assert
  await expect(fileTree(a).getByRole('status')).toHaveText('Pinned “Plan”.');
  await expect(pinned(a).getByRole('button')).toHaveText(['Plan']);
  await expect(pinned(a).getByText('Work/Plan.md', { exact: true })).toBeVisible();
  await expect(fileTree(a).getByRole('button', { name: 'Unpin Work/Plan.md', exact: true })).toBeVisible();
  await expect(pinned(b).getByRole('button')).toHaveText(['Plan'], LIVE);

  // Act: pinned from the open note.
  await openNote(a, 'Idea');
  await noteAction(a, 'Pin').click();

  // Assert
  await expect(noteAction(a, 'Unpin')).toBeVisible();
  await expect(pinned(a).getByRole('button')).toHaveText(['Idea', 'Plan']);
  await expect(pinned(b).getByRole('button')).toHaveText(['Idea', 'Plan'], LIVE);

  // Act: the other device unpins one with the same action (AF-01), and opens the other from the Pinned section.
  await fileTree(b).getByRole('button', { name: 'Unpin Idea.md', exact: true }).click();
  await pinned(b).getByRole('button', { name: 'Plan', exact: true }).click();

  // Assert
  await expect(pinned(b).getByRole('button')).toHaveText(['Plan']);
  await expect(editorOf(b, 'Plan')).toBeVisible();
  await expect(noteAction(b, 'Unpin')).toBeVisible();
  await expect(pinned(a).getByRole('button')).toHaveText(['Plan'], LIVE);
  await expect(noteAction(a, 'Pin')).toBeVisible(LIVE);

  // Act: a third device of the account puts the pinned note in the Trash (AF-02).
  const third = await syncingDevice(email, PASSPHRASE, 'unlock');
  await third.sync();
  const plan = (await third.items()).find((item) => item.kind === 'note' && item.name === 'Work/Plan.md');
  expect(plan).toBeDefined();
  await third.save({
    itemId: plan?.itemId ?? '',
    kind: 'note',
    name: 'Work/Plan.md',
    body: plan?.body ?? new Uint8Array(),
    trashedAt: new Date(),
  });
  const deleted = await third.sync();

  // Assert
  expect(deleted.state.status).toBe('synced');
  await expect(fileTree(a).getByRole('button', { name: 'Plan', exact: true })).toHaveCount(0, LIVE);
  await expect(pinned(a)).toHaveCount(0, LIVE);
  await expect(pinned(b)).toHaveCount(0, LIVE);
  await expect(fileTree(b).getByRole('button', { name: 'Pin Idea.md', exact: true })).toBeVisible();
  expect(anyHolds(uploads, 'Plan', 'Idea', 'Work/')).toBe(false);
  await bContext.close();
});
