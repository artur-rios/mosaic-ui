import { expect, test, type Page } from '@playwright/test';

import { anyHolds, oneDevice, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-31, deleting a project, through the web app: on one device, Delete in a project's board, confirmed, puts the
// project in the Trash with its board and opens the Inbox's board; the other device lists it no more and finds it in its
// Trash, with its deletion date and the days left, and restores it there; deleted again, it is deleted permanently from
// the other device's Trash, and gone from both. The server holds only ciphertext: the project's name is in none of what
// the device uploads. The Inbox offers no Delete (AF-01), and Cancel changes nothing (AF-03).

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

/** Goes to the projects from the header, as the User does. */
async function openProjects(page: Page) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}

function projectsList(page: Page) {
  return page.getByRole('list', { name: 'Projects', exact: true });
}

/** Opens the board of the project `name` from the projects, once it is listed. */
async function openBoard(page: Page, name: string) {
  await openProjects(page);
  await projectsList(page).getByRole('link', { name, exact: true }).click(LIVE);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

/** Creates a normal project with the key suggested from its name, from the projects, and opens its board. */
async function createProject(page: Page, name: string, key: string) {
  await openProjects(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.getByRole('form', { name: 'New project' });
  await form.getByLabel('Name', { exact: true }).fill(name);
  await expect(form.getByLabel('Key', { exact: true })).toHaveValue(key);
  await form.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${key}$`, 'u'));
}

/** Asks to delete the open board's project, answering the question with `answer`. */
async function deleteProject(page: Page, name: string, answer: 'Delete' | 'Cancel') {
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: `Delete the project “${name}”?`, exact: true });
  await expect(dialog).toContainText('It goes to the Trash with its board for 30 days');
  await dialog.getByRole('button', { name: answer, exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

/** Goes to the Trash from the header, as the User does. */
async function openTrash(page: Page) {
  await page.getByRole('link', { name: 'Trash', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Trash', level: 1 })).toBeVisible();
}

function trashEntry(page: Page, path: string) {
  return page.getByRole('list', { name: 'Trash', exact: true }).getByRole('listitem', { name: path, exact: true });
}

test('given two devices, when one deletes a project, then the other finds it in its Trash, restores it, and deletes it permanently once deleted again (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createProject(a, 'Home renovation', 'home-renovation');
  await openProjects(b);
  await expect(projectsList(b).getByRole('link', { name: 'Home renovation', exact: true })).toBeVisible(LIVE);

  // Act: deleted on one device, confirmed.
  await openBoard(a, 'Home renovation');
  await deleteProject(a, 'Home renovation', 'Delete');

  // Assert: the Inbox's board opens, and the other device lists the project no more, and has it in its Trash.
  await expect(a).toHaveURL(/\/projects\/inbox$/u);
  await expect(a.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  await expect(projectsList(b).getByRole('link', { name: 'Home renovation', exact: true })).toHaveCount(0, LIVE);
  await openTrash(b);
  const entry = trashEntry(b, 'Home renovation');
  await expect(entry).toContainText('Project home-renovation, with its board', LIVE);
  await expect(entry).toContainText('30 days left');

  // Act: restored on the other device.
  await entry.getByRole('button', { name: 'Restore Home renovation', exact: true }).click();

  // Assert: it is back on both devices, with its board.
  await expect(
    b.getByRole('status').filter({ hasText: 'Restored the project “Home renovation” with its board.' }),
  ).toBeVisible();
  await openBoard(a, 'Home renovation');
  await expect(a.getByRole('list', { name: 'Board', exact: true }).getByRole('listitem')).toHaveCount(3);

  // Act: deleted again, then deleted permanently from the other device's Trash.
  await deleteProject(a, 'Home renovation', 'Delete');
  await expect(trashEntry(b, 'Home renovation')).toBeVisible(LIVE);
  await trashEntry(b, 'Home renovation')
    .getByRole('button', { name: 'Delete Home renovation permanently', exact: true })
    .click();
  const question = b.getByRole('alertdialog', {
    name: 'Delete the project “Home renovation” permanently?',
    exact: true,
  });
  await expect(question).toContainText('Its board goes with it.');
  await question.getByRole('button', { name: 'Delete permanently', exact: true }).click();

  // Assert: gone from the Trash of both, and the project's name never left the device in the clear.
  await expect(
    b.getByRole('status').filter({ hasText: 'Deleted the project “Home renovation” permanently.' }),
  ).toBeVisible();
  for (const device of [a, b]) {
    await openTrash(device);
    await expect(device.getByText('The Trash is empty.', { exact: true })).toBeVisible(LIVE);
  }
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  expect(anyHolds(uploads, 'Home renovation', 'home-renovation')).toBe(false);
  await bContext.close();
});

test('given the Inbox and a project, when the Inbox is shown and the project deletion is cancelled, then the Inbox offers no Delete and the project stays (AF-01, AF-03)', async ({
  page,
}) => {
  // Arrange
  await oneDevice(page);
  await createProject(page, 'Home', 'home');

  // Act: the deletion asked, then cancelled (AF-03).
  await deleteProject(page, 'Home', 'Cancel');

  // Assert
  await expect(page).toHaveURL(/\/projects\/home$/u);
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  await openBoard(page, 'Inbox');
  await expect(page.getByRole('button', { name: 'Rename', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  await openProjects(page);
  await expect(projectsList(page).getByRole('link', { name: 'Home', exact: true })).toBeVisible();
  await openTrash(page);
  await expect(page.getByText('The Trash is empty.', { exact: true })).toBeVisible(LIVE);
});
