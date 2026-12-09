import { expect, test, type Page } from '@playwright/test';

import { anyHolds, oneDevice, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-29, renaming a project, through the web app: on one device, Rename in a project's board gives it a new name and a
// new key; the board moves to the new key's address and shows both, and so does the other device, whose board of the
// project was open, once the change syncs, and both list it under them (FR-PJ-11). The server holds only ciphertext:
// neither name is in what the device uploads. A name that is empty, taken or the Inbox's, and a key that is invalid, too
// long, taken or the Inbox's, are refused saying why, by their field (AF-01, AF-02).

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

/** Goes to the projects from the header, as the User does. */
async function openProjects(page: Page) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}

function listed(page: Page, name: string) {
  return page.getByRole('list', { name: 'Projects', exact: true }).getByRole('listitem', { name, exact: true });
}

function renameForm(page: Page) {
  return page.getByRole('form', { name: 'Rename project' });
}

/** Creates a normal project with the key suggested from its name, from the projects, as the User does. */
async function createProject(page: Page, name: string, key: string) {
  await openProjects(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.getByRole('form', { name: 'New project' });
  await form.getByLabel('Name', { exact: true }).fill(name);
  await expect(form.getByLabel('Key', { exact: true })).toHaveValue(key);
  await form.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${key}$`, 'u'));
}

/** Opens the board's Rename form, if it is not open, and fills in what is given. */
async function fillRename(page: Page, { name, key }: { name?: string; key?: string }) {
  if ((await renameForm(page).count()) === 0) {
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
  }
  const form = renameForm(page);
  if (name !== undefined) {
    await form.getByLabel('Name', { exact: true }).fill(name);
  }
  if (key !== undefined) {
    await form.getByLabel('Key', { exact: true }).fill(key);
  }
}

async function save(page: Page) {
  await renameForm(page).getByRole('button', { name: 'Save', exact: true }).click();
}

test('given two devices with a project’s board open, when one renames the project and gives it another key, then both boards move to the new key and show both, and both lists hold them (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createProject(a, 'Home renovation', 'home-renovation');
  await openProjects(b);
  await listed(b, 'Home renovation').getByRole('link', { name: 'Home renovation', exact: true }).click(LIVE);
  await expect(b.getByText('Normal project · home-renovation', { exact: true })).toBeVisible();
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  const uploads = uploadsOf(a);

  // Act
  await fillRename(a, { name: 'Kitchen', key: 'kitchen' });
  await expect(renameForm(a).getByLabel('Name', { exact: true })).toHaveValue('Kitchen');
  await save(a);

  // Assert
  for (const device of [a, b]) {
    await expect(device).toHaveURL(/\/projects\/kitchen$/u, LIVE);
    await expect(device.getByRole('heading', { name: 'Kitchen', level: 1 })).toBeVisible();
    await expect(device.getByText('Normal project · kitchen', { exact: true })).toBeVisible();
  }
  await expect(renameForm(a)).toHaveCount(0);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  for (const device of [a, b]) {
    await openProjects(device);
    await expect(listed(device, 'Kitchen')).toContainText('kitchen');
    await expect(listed(device, 'Home renovation')).toHaveCount(0);
  }
  expect(anyHolds(uploads, 'Kitchen', 'kitchen', 'Home renovation')).toBe(false);
  await bContext.close();
});

test('given two projects, when one is renamed with no name, a taken name or the Inbox’s, or a key that is invalid, too long, taken or the Inbox’s, then the form says why by its field and nothing changes (AF-01, AF-02)', async ({
  page,
}) => {
  // Arrange
  await oneDevice(page);
  await createProject(page, 'Office', 'office');
  await createProject(page, 'Home', 'home');
  const form = renameForm(page);
  const name = form.getByLabel('Name', { exact: true });
  const key = form.getByLabel('Key', { exact: true });

  // Act and assert: no name, another project's in other letter case, and the Inbox's (AF-01).
  for (const [given, said] of [
    ['  ', 'A project needs a name.'],
    ['OFFICE', 'Another project already has this name (names are compared ignoring case).'],
    ['inbox', 'Another project already has this name (names are compared ignoring case).'],
  ] as const) {
    await fillRename(page, { name: given, key: 'home' });
    await save(page);
    await expect(name).toHaveAccessibleDescription(said);
    await expect(key).not.toHaveAttribute('aria-invalid', 'true');
  }

  // A key with capitals and a space, one longer than 20 characters, one taken, and the Inbox's (AF-02).
  for (const [given, said] of [
    ['My Home', /only lowercase letters/u],
    ['a-home-key-far-too-long', /at most 20 characters/u],
    ['office', /Another project already has this key\./u],
    ['inbox', /Another project already has this key\./u],
  ] as const) {
    await fillRename(page, { name: 'Home', key: given });
    await save(page);
    await expect(key).toHaveAccessibleDescription(said);
    await expect(name).not.toHaveAttribute('aria-invalid', 'true');
  }
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();

  // Assert
  await expect(page).toHaveURL(/\/projects\/home$/u);
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  await expect(page.getByText('Normal project · home', { exact: true })).toBeVisible();
});
