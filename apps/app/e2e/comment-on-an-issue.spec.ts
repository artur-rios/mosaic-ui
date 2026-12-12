import { expect, test, type Locator, type Page } from '@playwright/test';

import { anyHolds, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-64, commenting on an issue, through the web app. On one device an issue's detail refuses an empty comment, saying
// why under the box (AF-01), then writes one in Markdown, shown rendered and as this device's; the other device shows it
// in the issue's thread, adds its own after it, which the first shows (steps 1 to 3). The first edits its comment, shown
// edited on both; the other deletes it, once confirmed, and it leaves the thread on both (step 4). One device deletes a
// comment offline while the other edits it; back online, the deletion wins on both. Nothing depends on the day or the
// hour: times are not compared. The server holds only ciphertext.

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

/** Opens the issue from its card: its detail, the screen's one dialog, and answers its thread once it is read. */
async function openThread(page: Page): Promise<Locator> {
  await card(page).getByRole('button', { name: TITLE, exact: true }).click(LIVE);
  const detail = page.getByRole('dialog', { name: `Task ${TITLE}`, exact: true });
  await expect(detail.getByLabel('Title', { exact: true })).toHaveValue(TITLE);
  const thread = detail.getByRole('region', { name: 'Comments', exact: true });
  await expect(thread.getByRole('textbox', { name: 'New comment', exact: true })).toBeVisible();
  return thread;
}

/** The comments of `thread`, first to last. */
function commentsIn(thread: Locator): Locator {
  return thread.getByRole('list', { name: 'Thread', exact: true }).getByRole('listitem');
}

/** The comment of `thread` holding `text`. */
function commentWith(thread: Locator, text: string): Locator {
  return commentsIn(thread).filter({ hasText: text });
}

/** Writes `body` in `thread`'s box and comments, waiting until the box is emptied: the comment is saved. */
async function comment(thread: Locator, body: string) {
  const box = thread.getByRole('textbox', { name: 'New comment', exact: true });
  await box.fill(body);
  await expect(box).toHaveValue(body);
  await thread.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(box).toHaveValue('');
}

/** Gives the comment holding `text` in `thread` the text `body`, from its Edit: its text gives way to the edit form. */
async function editComment(thread: Locator, text: string, body: string) {
  await commentWith(thread, text).getByRole('button', { name: 'Edit', exact: true }).click();
  const form = thread.getByRole('form', { name: 'Edit the comment', exact: true });
  const box = form.getByRole('textbox', { name: 'Comment', exact: true });
  // Its text is put in the box as it opens: filled before, it would be written over.
  await expect(box).not.toHaveValue('');
  await box.fill(body);
  await expect(box).toHaveValue(body);
  await form.getByRole('button', { name: 'Save the comment', exact: true }).click();
  await expect(form).toHaveCount(0);
}

/** Deletes the comment holding `text` in `thread`, answering the question its Delete asks. */
async function deleteComment(page: Page, thread: Locator, text: string) {
  await commentWith(thread, text).getByRole('button', { name: 'Delete', exact: true }).click();
  const question = page.getByRole('alertdialog', { name: 'Delete this comment?', exact: true });
  await expect(question).toContainText('cannot be restored');
  await question.getByRole('button', { name: 'Delete the comment', exact: true }).click();
  await expect(question).toHaveCount(0);
}

test('given two devices, when each comments on an issue, one edits its comment and the other deletes it, then both threads show each change (steps 1 to 4, AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createIssue(a);
  const mine = await openThread(a);
  await expect(mine).toContainText('No comments yet.');

  // Act: an empty comment (AF-01).
  await mine.getByRole('textbox', { name: 'New comment', exact: true }).fill('   ');
  await mine.getByRole('button', { name: 'Comment', exact: true }).click();

  // Assert: refused under the box, nothing written.
  await expect(mine).toContainText('A comment needs some text.');
  await expect(mine.getByRole('textbox', { name: 'New comment', exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expect(mine).toContainText('No comments yet.');

  // Act: a comment in Markdown (steps 2 and 3).
  await comment(mine, 'I can take **this** one.');

  // Assert: rendered, as this device's.
  const written = commentWith(mine, 'I can take this one.');
  await expect(written).toHaveAccessibleName(/\(this device\)$/u);
  await expect(written.locator('strong')).toHaveText('this');

  // Act: the other device opens the issue's thread and answers.
  await openBoard(b, 'Mosaic app');
  const theirs = await openThread(b);
  await expect(commentWith(theirs, 'I can take this one.')).toHaveCount(1, LIVE);
  await expect(commentWith(theirs, 'I can take this one.')).not.toHaveAccessibleName(/\(this device\)$/u);
  await comment(theirs, 'Thanks, *go ahead*.');

  // Assert: in order on both (step 1).
  await expect(commentsIn(mine)).toHaveCount(2, LIVE);
  await expect(commentsIn(mine).nth(0)).toContainText('I can take this one.');
  await expect(commentsIn(mine).nth(1)).toContainText('Thanks, go ahead.');
  await expect(commentsIn(mine).nth(1).locator('em')).toHaveText('go ahead');

  // Act: the first edits its comment (step 4).
  await editComment(mine, 'I can take this one.', 'I can take it **today**.');

  // Assert: edited, on both.
  await expect(commentWith(mine, 'I can take it today.')).toContainText('edited');
  await expect(commentWith(theirs, 'I can take it today.')).toContainText('edited', LIVE);
  await expect(commentsIn(theirs).nth(0)).toContainText('I can take it today.');

  // Act: the other deletes it, once confirmed (step 4).
  await deleteComment(b, theirs, 'I can take it today.');

  // Assert: gone from both threads at once; the other comment stays.
  await expect(commentsIn(theirs)).toHaveCount(1);
  await expect(commentsIn(mine)).toHaveCount(1, LIVE);
  await expect(commentsIn(mine).nth(0)).toContainText('Thanks, go ahead.');
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  expect(anyHolds(uploads, 'I can take', 'go ahead')).toBe(false);
  await bContext.close();
});

test('given one device offline, when it deletes a comment while the other edits it, then back online it is deleted on both', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createIssue(a);
  const mine = await openThread(a);
  await comment(mine, 'Seen on the phone.');
  await comment(mine, 'Not on the laptop.');
  await openBoard(b, 'Mosaic app');
  const theirs = await openThread(b);
  await expect(commentsIn(theirs)).toHaveCount(2, LIVE);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await page.context().setOffline(true);

  // Act: deleted offline.
  await deleteComment(a, mine, 'Seen on the phone.');
  await expect(commentsIn(mine)).toHaveCount(1);
  await expect(syncStatus(a)).toContainText('Offline', LIVE);

  // Act: meanwhile, the other device edits it.
  await editComment(theirs, 'Seen on the phone.', 'Seen on the phone and the tablet.');
  await expect(commentWith(theirs, 'Seen on the phone and the tablet.')).toContainText('edited');
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);

  // Act: back online.
  await page.context().setOffline(false);

  // Assert: the deletion wins on both; the other comment stays.
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  for (const thread of [mine, theirs]) {
    await expect(commentsIn(thread)).toHaveCount(1, LIVE);
    await expect(commentsIn(thread).nth(0)).toContainText('Not on the laptop.');
  }
  await bContext.close();
});
