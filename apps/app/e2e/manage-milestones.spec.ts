import { expect, test, type Locator, type Page } from '@playwright/test';

import { anyHolds, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-65, managing milestones, through the web app. On one device an issue project's board leads to its milestones,
// where one is created with a description and a due date, "No issues" its progress (steps 1 and 2, AF-04), and another
// with its title in other case is refused under the title (AF-01). The issue's detail gives the issue that milestone,
// which its card then shows (FR-IS-08). The other device lists it with its progress, which follows the issue's closing
// on the first at once (UC-63 AF-03), closes the milestone with its issue left as it is, and reopens it (step 3). Deleted
// on the first once confirmed, it leaves the list and the issue on both (AF-02); restored from the Trash, it is back in
// the list, on no issue. Nothing depends on the day or the hour: due dates are fixed days, never compared with today.
// The server holds only ciphertext.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };
const TITLE = 'Fix the login';

/** Goes to the projects from the header, as the User does. */
async function openProjects(page: Page) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}

/** Opens the board of the project `name` from the projects, once it is listed. */
async function openBoard(page: Page, name: string) {
  await openProjects(page);
  await page.getByRole('list', { name: 'Projects', exact: true }).getByRole('link', { name, exact: true }).click(LIVE);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

/** Creates the issue project Mosaic app with the key `app` and its issue TITLE, numbered #1 by its first sync. */
async function createIssue(page: Page) {
  await openProjects(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.getByRole('form', { name: 'New project' });
  await form.getByRole('radio', { name: 'Issue project', exact: true }).check();
  await form.getByLabel('Name', { exact: true }).fill('Mosaic app');
  // The key suggested from the name comes a moment later: typed before it lands, it would be written over.
  const field = form.getByLabel('Key', { exact: true });
  await expect(field).toHaveValue('mosaic-app');
  await field.fill('app');
  await form.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/app$/u);
  await page.getByRole('button', { name: 'New issue', exact: true }).click();
  const issue = page.getByRole('form', { name: 'New issue' });
  await issue.getByLabel('Title', { exact: true }).fill(TITLE);
  await issue.getByRole('button', { name: 'Create issue', exact: true }).click();
  await expect(issue).toHaveCount(0);
  await expect(card(page)).toContainText('#1', LIVE);
}

function card(page: Page): Locator {
  return page.getByRole('article', { name: TITLE, exact: true });
}

/** Goes from the open board to its milestones, as the User does, and waits for them to be read. */
async function openMilestones(page: Page) {
  await page.getByRole('button', { name: 'Milestones', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Milestones of Mosaic app', level: 1 })).toBeVisible(LIVE);
  await expect(page.getByRole('button', { name: 'New milestone', exact: true })).toBeVisible();
}

/** The milestone `title` of the list. */
function milestone(page: Page, title: string): Locator {
  return page
    .getByRole('list', { name: 'Milestones', exact: true })
    .getByRole('listitem', { name: title, exact: true });
}

/** Fills the new milestone form with `title`, and `description` and `dueDate` when given, and submits it. */
async function submitMilestone(page: Page, title: string, more: { description?: string; dueDate?: string } = {}) {
  await page.getByRole('button', { name: 'New milestone', exact: true }).click();
  const form = page.getByRole('form', { name: 'New milestone', exact: true });
  await form.getByLabel('Title', { exact: true }).fill(title);
  if (more.description !== undefined) {
    await form.getByLabel('Description', { exact: true }).fill(more.description);
  }
  if (more.dueDate !== undefined) {
    await form.getByLabel('Due date', { exact: true }).fill(more.dueDate);
  }
  await form.getByRole('button', { name: 'Create milestone', exact: true }).click();
  return form;
}

test('given two devices, when one creates a milestone and gives an issue it, and the other follows its progress, closes, reopens and the first deletes and restores it, then both show each change (steps 1 to 3, AF-01, AF-02, AF-04)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createIssue(a);
  await openMilestones(a);
  await expect(a.getByText('No milestones yet.', { exact: true })).toBeVisible();

  // Act: a milestone (steps 1 and 2).
  const created = await submitMilestone(a, 'Beta', { description: 'The **first** cut', dueDate: '2027-01-15' });

  // Assert: listed, open, with no issues (AF-04).
  await expect(created).toHaveCount(0);
  await expect(milestone(a, 'Beta')).toContainText('Open · Due 2027-01-15 · No issues');
  await expect(milestone(a, 'Beta').locator('strong')).toHaveText('first');

  // Act: its title again, in other case (AF-01).
  const refused = await submitMilestone(a, 'beta');

  // Assert: refused under the title, nothing created.
  await expect(refused).toContainText('Another milestone of this project already has this title');
  await expect(refused.getByLabel('Title', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await refused.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(a.getByRole('list', { name: 'Milestones', exact: true }).getByRole('listitem')).toHaveCount(1);

  // Act: the issue's detail gives it the milestone (FR-IS-08).
  await a.getByRole('button', { name: 'Back to the board', exact: true }).click();
  await expect(a.getByRole('heading', { name: 'Mosaic app', level: 1 })).toBeVisible();
  await card(a).getByRole('button', { name: TITLE, exact: true }).click(LIVE);
  const detail = a.getByRole('dialog', { name: `Task ${TITLE}`, exact: true });
  await expect(detail.getByLabel('Title', { exact: true })).toHaveValue(TITLE);
  await detail.getByLabel('Milestone', { exact: true }).selectOption({ label: 'Beta' });
  await detail.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(detail.getByRole('status')).toHaveText('Saved.');
  await detail.getByRole('button', { name: 'Close', exact: true }).click();

  // Assert: its card shows it.
  await expect(card(a)).toContainText('Milestone Beta');

  // Act: the other device's milestones.
  await openBoard(b, 'Mosaic app');
  await expect(card(b)).toContainText('Milestone Beta', LIVE);
  await openMilestones(b);
  await expect(milestone(b, 'Beta')).toContainText('0 of 1 issue closed', LIVE);

  // Act: the first closes the issue from its card.
  await card(a)
    .getByRole('button', { name: `Close “${TITLE}” as completed`, exact: true })
    .click();
  await expect(card(a)).toContainText('Closed — completed');

  // Assert: the progress follows on the other (UC-63 AF-03).
  await expect(milestone(b, 'Beta')).toContainText('1 of 1 issue closed', LIVE);
  await expect(milestone(b, 'Beta').getByRole('progressbar')).toHaveAttribute('value', '1');

  // Act: the other closes the milestone, then reopens it (step 3).
  await milestone(b, 'Beta').getByRole('button', { name: 'Close Beta', exact: true }).click();
  await expect(milestone(b, 'Beta')).toContainText('Closed · Due 2027-01-15');
  await openMilestones(a);
  await expect(milestone(a, 'Beta')).toContainText('Closed', LIVE);
  await milestone(b, 'Beta').getByRole('button', { name: 'Reopen Beta', exact: true }).click();

  // Assert: open on both, its issue as it was.
  await expect(milestone(b, 'Beta')).toContainText('Open · Due 2027-01-15 · 1 of 1 issue closed');
  await expect(milestone(a, 'Beta')).toContainText('Open', LIVE);

  // Act: the first deletes it, once confirmed (AF-02).
  await milestone(a, 'Beta').getByRole('button', { name: 'Delete Beta', exact: true }).click();
  const question = a.getByRole('alertdialog', { name: 'Delete the milestone Beta?', exact: true });
  await expect(question).toContainText('Restored, it goes back on none of them.');
  await question.getByRole('button', { name: 'Delete the milestone', exact: true }).click();

  // Assert: gone from the list and the issue on both.
  await expect(
    a.getByText('The milestone Beta is in the Trash, and no longer on its 1 issue.', { exact: true }),
  ).toBeVisible();
  await expect(a.getByText('No milestones yet.', { exact: true })).toBeVisible();
  await expect(b.getByText('No milestones yet.', { exact: true })).toBeVisible(LIVE);
  await b.getByRole('button', { name: 'Back to the board', exact: true }).click();
  await expect(card(b)).toContainText('Closed — completed');
  await expect(card(b)).not.toContainText('Milestone', LIVE);

  // Act: restored from the Trash, on the first.
  await a.getByRole('link', { name: 'Trash', exact: true }).click();
  const entry = a
    .getByRole('list', { name: 'Trash', exact: true })
    .getByRole('listitem', { name: 'Beta', exact: true });
  await expect(entry).toContainText('Milestone of Mosaic app (app)', LIVE);
  await entry.getByRole('button', { name: 'Restore Beta', exact: true }).click();

  // Assert: back in the list on both, on no issue.
  await expect(
    a.getByText(/^Restored the milestone “Beta” to Mosaic app\. It is on none of the issues/u),
  ).toBeVisible();
  await openBoard(a, 'Mosaic app');
  await expect(card(a)).not.toContainText('Milestone');
  await openMilestones(a);
  await expect(milestone(a, 'Beta')).toContainText('Open · Due 2027-01-15 · No issues');
  await openMilestones(b);
  await expect(milestone(b, 'Beta')).toContainText('No issues', LIVE);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  expect(anyHolds(uploads, 'The **first** cut', 'Fix the login')).toBe(false);
  await bContext.close();
});
