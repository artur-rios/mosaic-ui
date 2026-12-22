import { expect, test, type Page } from '@playwright/test';

import { anyHolds, oneDevice, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-28, creating a project, through the web app: from the header's Projects, one device creates a normal project, its
// key suggested from its name, and an issue project with a key of the User's, each opening its board with its three
// columns; both are listed with their kind and key, on this device and, through sync, on the other, which opens the
// issue project's board too. Every vault has its Inbox (FR-PJ-03), listed first on both devices from the start, whose
// name and key no project can take. The server holds only ciphertext: no project's name or column is in what the
// devices upload. A name that is empty or taken, and a key that is invalid, too long or taken, are refused saying why,
// by their field (AF-01 to AF-03).

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

const LIVE = { timeout: 15_000 };

/** Goes to the projects from the header, as the User does. */
async function openProjects(page: Page) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}

function projectForm(page: Page) {
  return page.getByRole('form', { name: 'New project' });
}

function listed(page: Page, name: string) {
  return page.getByRole('list', { name: 'Projects', exact: true }).getByRole('listitem', { name, exact: true });
}

function projectsListed(page: Page) {
  return page.getByRole('list', { name: 'Projects', exact: true }).getByRole('listitem');
}

function columnsOf(page: Page) {
  return page.getByRole('list', { name: 'Board', exact: true }).getByRole('listitem');
}

/** Opens the New project form and fills it in; the key only when given, else the one suggested stays. */
async function fillProject(page: Page, kind: 'Normal project' | 'Issue project', name: string, key?: string) {
  if ((await projectForm(page).count()) === 0) {
    await page.getByRole('button', { name: 'New project', exact: true }).click();
  }
  const form = projectForm(page);
  await form.getByRole('radio', { name: kind, exact: true }).check();
  await form.getByLabel('Name', { exact: true }).fill(name);
  if (key !== undefined) {
    // The key suggested from the name comes a moment later: typed before it lands, the User's key would be written
    // into it. Every name here has a letter, so a key is always suggested (or was typed in this form before).
    const field = form.getByLabel('Key', { exact: true });
    await expect(field).not.toHaveValue('');
    await field.fill(key);
  }
}

async function submitProject(page: Page) {
  await projectForm(page).getByRole('button', { name: 'Create project', exact: true }).click();
}

test('given two devices, when one creates a normal and an issue project, then each opens its board with its columns and both are listed with kind and key on both devices (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await openProjects(a);
  await openProjects(b);
  for (const device of [a, b]) {
    await expect(projectsListed(device)).toHaveCount(1, LIVE);
    await expect(listed(device, 'Inbox')).toContainText('Normal project');
    await expect(listed(device, 'Inbox')).toContainText('inbox');
    await expect(syncStatus(device)).toContainText('Synced.', LIVE);
  }
  // The Inbox's key went up with the vault: what follows stores the new projects' own.
  const keys: string[] = [];
  a.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname.startsWith('/api/keys/')) {
      keys.push(request.url());
    }
  });

  // Act: a normal project, its key suggested from its name.
  await fillProject(a, 'Normal project', 'Home renovation');
  await expect(projectForm(a).getByLabel('Key', { exact: true })).toHaveValue('home-renovation');
  await submitProject(a);

  // Assert
  await expect(a).toHaveURL(/\/projects\/home-renovation$/u);
  await expect(a.getByRole('heading', { name: 'Home renovation', level: 1 })).toBeVisible();
  await expect(a.getByText('Normal project · home-renovation', { exact: true })).toBeVisible();
  await expect(columnsOf(a)).toHaveText([/^To do/u, /^Doing/u, /^Done/u]);

  // Act: an issue project, with a key of the User's.
  await openProjects(a);
  await fillProject(a, 'Issue project', 'Mosaic app', 'app');
  await submitProject(a);

  // Assert
  await expect(a).toHaveURL(/\/projects\/app$/u);
  await expect(a.getByText('Issue project · app', { exact: true })).toBeVisible();
  await expect(columnsOf(a)).toHaveText([/^To do/u, /^Doing/u, /^Closed/u]);
  await openProjects(a);
  for (const device of [a, b]) {
    await expect(listed(device, 'Home renovation')).toContainText('Normal project', LIVE);
    await expect(listed(device, 'Home renovation')).toContainText('home-renovation');
    await expect(listed(device, 'Home renovation')).toContainText('0 open work items');
    await expect(listed(device, 'Mosaic app')).toContainText('Issue project', LIVE);
    await expect(listed(device, 'Mosaic app')).toContainText('app');
    await expect(projectsListed(device)).toHaveText([/^Inbox/u, /^Home renovation/u, /^Mosaic app/u]);
  }
  await listed(b, 'Mosaic app').getByRole('link', { name: 'Mosaic app', exact: true }).click();
  await expect(b).toHaveURL(/\/projects\/app$/u);
  await expect(columnsOf(b)).toHaveText([/^To do/u, /^Doing/u, /^Closed/u]);
  expect(keys).toHaveLength(2);
  expect(anyHolds(uploads, 'Home renovation', 'Mosaic app', 'home-renovation', 'To do', 'Closed')).toBe(false);
  await bContext.close();
});

test('given a project, when another is created with no name, a taken name, or a key that is invalid, too long or taken, then the form says why by its field and creates nothing (AF-01 to AF-03)', async ({
  page,
}) => {
  // Arrange
  await oneDevice(page);
  await openProjects(page);
  await fillProject(page, 'Normal project', 'Home');
  await submitProject(page);
  await expect(page).toHaveURL(/\/projects\/home$/u);
  await openProjects(page);
  const form = projectForm(page);
  const name = form.getByLabel('Name', { exact: true });
  const key = form.getByLabel('Key', { exact: true });

  // Act and assert: no name (AF-01).
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await submitProject(page);
  await expect(name).toHaveAccessibleDescription('A project needs a name.');

  // A name another project has, in other letters case (AF-02).
  await fillProject(page, 'Issue project', 'HOME', 'house');
  await submitProject(page);
  await expect(name).toHaveAccessibleDescription(
    'Another project already has this name (names are compared ignoring case).',
  );

  // The Inbox's name (AF-02).
  await fillProject(page, 'Normal project', 'inbox', 'mail');
  await submitProject(page);
  await expect(name).toHaveAccessibleDescription(
    'Another project already has this name (names are compared ignoring case).',
  );

  // A key with capitals and a space, one longer than 20 characters, one taken, and the Inbox's (AF-03).
  for (const [given, said] of [
    ['My Office', /only lowercase letters/u],
    ['an-office-key-too-long', /at most 20 characters/u],
    ['home', /Another project already has this key\./u],
    ['inbox', /Another project already has this key\./u],
  ] as const) {
    await fillProject(page, 'Normal project', 'Office', given);
    await submitProject(page);
    await expect(key).toHaveAccessibleDescription(said);
    await expect(name).not.toHaveAttribute('aria-invalid', 'true');
  }

  // Assert
  await expect(page).toHaveURL(/\/projects$/u);
  await expect(projectsListed(page)).toHaveText([/^Inbox/u, /^Home/u]);
});
