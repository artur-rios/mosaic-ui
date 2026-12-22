import { expect, test, type Page } from '@playwright/test';

import { dragOnto } from './support/drag';
import { anyHolds, createNote, expectNoteText, fileTree, openNote, twoDevices, uploadsOf } from './support/notes';

// UC-20, organizing the vault, through the web app's notes area: the User makes a folder from the file tree, moves a
// note another note links to into it with the Move dialog's folder picker (the folder it leaves stays, as in Obsidian),
// and renames the folder. The linking note's links follow each time, and the note open while its folder is renamed
// stays open under its new path. A folder cannot be moved into itself (AF-02). The account's other device, a second
// browser context, gets the new structure, an empty folder included, and the rewritten links; the server holds only
// ciphertext: no folder's name is in what the device uploads. A note dragged onto a folder moves there too.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

const LIVE = { timeout: 15_000 };

function organizeForm(page: Page, name: string) {
  return page.getByRole('form', { name, exact: true });
}

async function newFolder(page: Page, name: string) {
  await fileTree(page).getByRole('button', { name: 'New folder', exact: true }).click();
  await organizeForm(page, 'New folder').getByLabel('Name', { exact: true }).fill(name);
  await organizeForm(page, 'New folder').getByRole('button', { name: 'Create the folder' }).click();
  await expect(fileTree(page).getByRole('status')).toHaveText(`Folder “${name}” created.`);
}

test('given a note linked from another, when it is moved into a new folder and the folder renamed, then the links follow and the other device has the new structure (main flow, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createNote(a, 'Idea', 'an idea\n', 'Inbox');
  await createNote(a, 'Index', 'See [[Idea|the idea]] and [it](Inbox/Idea.md)\n');

  // Act: a folder, and an empty one; the note moved into the first with the folder picker.
  await newFolder(a, 'Projects');
  await newFolder(a, 'Someday');
  await fileTree(a).getByRole('button', { name: 'Move Inbox/Idea.md', exact: true }).click();
  await organizeForm(a, 'Move').getByLabel('Move to', { exact: true }).selectOption({ label: 'Projects' });
  await organizeForm(a, 'Move').getByRole('button', { name: 'Move', exact: true }).click();

  // Assert
  await expect(fileTree(a).getByRole('status')).toHaveText(
    'Moved “Inbox/Idea.md” to “Projects/Idea.md”. 1 link updated in 1 note.',
  );
  // The name link still leads to the note, its name being the only one: it is left as it was, as in Obsidian.
  await expect(fileTree(a).getByText('Inbox', { exact: true })).toBeVisible();
  await openNote(a, 'Index');
  await expectNoteText(a, 'Index', 'See [[Idea|the idea]] and [it](Projects/Idea.md)\n');

  // Act: the folder renamed while its note is open.
  await openNote(a, 'Idea');
  await fileTree(a).getByRole('button', { name: 'Rename Projects', exact: true }).click();
  const name = organizeForm(a, 'Rename').getByLabel('Name', { exact: true });
  await expect(name).toHaveValue('Projects');
  await name.fill('Work');
  await organizeForm(a, 'Rename').getByRole('button', { name: 'Rename', exact: true }).click();

  // Assert
  await expect(a.getByText('Work/Idea.md', { exact: true })).toBeVisible();
  await expectNoteText(a, 'Idea', 'an idea\n');
  await openNote(a, 'Index');
  await expectNoteText(a, 'Index', 'See [[Idea|the idea]] and [it](Work/Idea.md)\n');

  // Act: the folder into itself (AF-02): the picker offers neither it nor the folder it is in.
  await fileTree(a).getByRole('button', { name: 'Move Work', exact: true }).click();
  const picker = organizeForm(a, 'Move').getByLabel('Move to', { exact: true });

  // Assert
  await expect(picker.getByRole('option')).toHaveText(['Inbox', 'Someday']);
  await organizeForm(a, 'Move').getByRole('button', { name: 'Cancel', exact: true }).click();

  // Assert: the other device.
  await expect(fileTree(b).getByText('Work', { exact: true })).toBeVisible(LIVE);
  await expect(fileTree(b).getByText('Someday', { exact: true })).toBeVisible(LIVE);
  await expect(fileTree(b).getByText('Inbox', { exact: true })).toBeVisible(LIVE);
  await expect(fileTree(b).getByText('Projects', { exact: true })).toHaveCount(0, LIVE);
  await openNote(b, 'Index', LIVE.timeout);
  await expectNoteText(b, 'Index', 'See [[Idea|the idea]] and [it](Work/Idea.md)\n', LIVE.timeout);
  await openNote(b, 'Idea');
  await expect(b.getByText('Work/Idea.md', { exact: true })).toBeVisible();
  expect(anyHolds(uploads, 'Projects', 'Someday', 'Inbox/', 'Work/', 'the idea')).toBe(false);

  // Act: the note dragged onto the empty folder.
  await dragOnto(
    fileTree(a).getByRole('button', { name: 'Idea', exact: true }),
    fileTree(a).getByText('Someday', { exact: true }),
  );

  // Assert
  await expect(fileTree(a).getByRole('status')).toHaveText(
    'Moved “Work/Idea.md” to “Someday/Idea.md”. 1 link updated in 1 note.',
  );
  await expect(b.getByText('Someday/Idea.md', { exact: true })).toBeVisible(LIVE);
  await openNote(b, 'Index');
  await expectNoteText(b, 'Index', 'See [[Idea|the idea]] and [it](Someday/Idea.md)\n', LIVE.timeout);
  await bContext.close();
});
