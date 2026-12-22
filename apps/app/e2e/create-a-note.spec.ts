import { expect, test } from '@playwright/test';

import {
  anyHolds,
  editorOf,
  expectNoteText,
  fileTree,
  newNoteForm,
  openNote,
  submitNewNote,
  twoDevices,
  uploadsOf,
  write,
} from './support/notes';

// UC-18, creating a note, through the web app's notes area: the User creates notes from the file tree, at the vault's
// top and in a folder, is told why a name cannot be used and asked again (AF-01), chooses a templates folder when none
// is set and creates a note from a template (AF-02). Every note is a file of the device's vault folder (the browser's
// private storage) and reaches the account's other device, a second browser context, the server holding only
// ciphertext: neither the note's name nor its folder is in what the device uploads.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 150_000 });

const LIVE = { timeout: 10_000 };

test('given the file tree, when notes are created at the top and in a folder, with names refused first, then they open for writing and reach the other device (main flow, AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await expect(fileTree(a)).toContainText('The vault holds no notes yet.');
  await fileTree(a).getByRole('button', { name: 'New note', exact: true }).click();
  await submitNewNote(a, 'Roadmap', 'Projects');
  await write(a, 'Roadmap', 'ship it\n');

  // Act: a note in the folder, from the folder's own action, after three names it cannot have.
  await fileTree(a).getByRole('button', { name: 'New note in Projects', exact: true }).click();
  await expect(newNoteForm(a).getByLabel('Folder', { exact: true })).toHaveValue('Projects');
  for (const [name, reason] of [
    ['', 'Enter a name.'],
    ['roadmap', 'That name is already used in this folder.'],
    ['Plan?', 'A name cannot contain'],
  ] as const) {
    await submitNewNote(a, name);
    await expect(newNoteForm(a).getByRole('alert')).toContainText(reason);
  }
  await submitNewNote(a, 'Idea');

  // Assert
  await expect(editorOf(a, 'Idea')).toBeFocused();
  await expect(newNoteForm(a)).toHaveCount(0);
  await write(a, 'Idea', 'a thought\n');
  await openNote(b, 'Idea', LIVE.timeout);
  await expectNoteText(b, 'Idea', 'a thought\n', LIVE.timeout);
  await expect(b.getByText('Projects/Idea.md', { exact: true })).toBeVisible();
  await openNote(b, 'Roadmap');
  await expectNoteText(b, 'Roadmap', 'ship it\n');
  expect(anyHolds(uploads, 'Projects', 'Idea', 'Roadmap', 'thought')).toBe(false);
  await bContext.close();
});

test('given no templates folder, when the User chooses one and creates a note from its template, then the note holds a copy and reaches the other device (AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await fileTree(a).getByRole('button', { name: 'New note', exact: true }).click();
  await submitNewNote(a, 'Meeting', 'Templates');
  await write(a, 'Meeting', '# Meeting\n\n## Attendees\n');

  // Act
  await fileTree(a).getByRole('button', { name: 'New note', exact: true }).click();
  const form = newNoteForm(a);
  await expect(form).toContainText('No templates folder is set');
  await form.getByLabel('Templates folder', { exact: true }).fill('Templates');
  await form.getByRole('button', { name: 'Use as the templates folder' }).click();
  await form.getByLabel('Template', { exact: true }).selectOption('Meeting');
  await submitNewNote(a, 'Standup');

  // Assert
  await expectNoteText(a, 'Standup', '# Meeting\n\n## Attendees\n');
  await openNote(b, 'Standup', LIVE.timeout);
  await expectNoteText(b, 'Standup', '# Meeting\n\n## Attendees\n', LIVE.timeout);
  await openNote(a, 'Meeting');
  await expectNoteText(a, 'Meeting', '# Meeting\n\n## Attendees\n');
  await bContext.close();
});
