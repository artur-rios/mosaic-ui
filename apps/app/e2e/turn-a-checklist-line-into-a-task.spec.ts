import { expect, test, type Page } from '@playwright/test';

import {
  anyHolds,
  createNote,
  editorOf,
  noteText,
  openNote,
  openNotes,
  syncStatus,
  twoDevices,
  uploadsOf,
} from './support/notes';

// UC-37, turning a checklist line into a work item, through the web app: on one device, Make a task beside an unticked
// checklist line of a note opens the task form with the line's text as its title, the note linked and the Inbox picked
// (steps 1 and 2); the task is created at the end of the Inbox's first column, and the line becomes a link to it, which
// is saved (steps 3 and 4). The other device shows the task in the Inbox and the line as a link, and following the link
// opens the board with the task. The server holds only ciphertext: the line's text is in none of what is uploaded.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

const TITLE = 'Buy paint';

/** The note's text once its line links to a task, the task's id matched. */
const LINKED = /^# Plans\n- \[Buy paint\]\(mosaic:\/\/task\/([0-9a-f-]{36})\)$/u;

/** Opens the board of the project `name` from the projects, once it is listed. */
async function openBoard(page: Page, name: string) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page.getByRole('list', { name: 'Projects', exact: true }).getByRole('link', { name, exact: true }).click(LIVE);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

test('given two devices, when a checklist line is made a task on one, then both show it in the Inbox and the line as a link that opens it (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = [uploadsOf(a), uploadsOf(b)];
  // The line last: Enter after a list item continues the list, as in Obsidian.
  await createNote(a, 'Plans', '# Plans\n- [ ] Buy paint');

  // Act: Make a task beside the line, the form filled in from it (steps 1 and 2).
  await editorOf(a, 'Plans')
    .getByRole('button', { name: `Make a task of “${TITLE}”`, exact: true })
    .click();
  const form = a.getByRole('form', { name: 'New task' });
  await expect(form.getByLabel('Title', { exact: true })).toHaveValue(TITLE);
  await expect(form.getByLabel('Project', { exact: true }).locator('option:checked')).toHaveText('Inbox (inbox)');
  await expect(form.getByLabel('Linked notes', { exact: true })).toHaveValue('Plans');
  await form.getByRole('button', { name: 'Create task', exact: true }).click();

  // Assert: the task made, the line now a link to it, saved (steps 3 and 4).
  await expect(
    a.getByRole('status').filter({ hasText: 'The task is in Inbox, and its line now links to it.' }),
  ).toBeVisible();
  await expect.poll(() => noteText(a, 'Plans')).toMatch(LINKED);
  const taskId = LINKED.exec(await noteText(a, 'Plans'))?.[1] ?? '';
  await expect(a.getByRole('status').filter({ hasText: /^Saved\.$/u })).toBeVisible();
  await expect(editorOf(a, 'Plans').getByRole('button', { name: /Make a task/u })).toHaveCount(0);

  // Assert: the other device shows the line as a link, and the task in the Inbox's first column.
  await openNote(b, 'Plans', LIVE.timeout);
  await expect.poll(() => noteText(b, 'Plans'), LIVE).toMatch(LINKED);
  await openBoard(b, 'Inbox');
  await expect(
    b.getByRole('listitem', { name: 'To do', exact: true }).getByRole('article', { name: TITLE, exact: true }),
  ).toBeVisible(LIVE);

  // Act: the link followed there.
  await openNotes(b);
  await openNote(b, 'Plans');
  await editorOf(b, 'Plans')
    .locator('.cm-task-link')
    .filter({ hasText: TITLE })
    .click({ modifiers: ['ControlOrMeta'] });

  // Assert: the Inbox's board, with the task open.
  await expect(b).toHaveURL(new RegExp(`/projects/inbox\\?task=${taskId}$`, 'u'));
  await expect(b.getByRole('dialog', { name: `Task ${TITLE}`, exact: true })).toBeVisible();
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);
  expect(uploads.some((sent) => anyHolds(sent, TITLE))).toBe(false);
  await bContext.close();
});
