import { expect, test, type Locator, type Page } from '@playwright/test';

import { anyHolds, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-67, working in a table, through the web app and by keyboard alone once the table is there (AF-03). On one device a
// table view of Home gets Estimate among its columns, moved left of Tags (step 1); its cells are reached with Tab and
// the arrow keys, and edited with Enter, saved with Enter or Tab: a title, an estimate first refused at 0, the cell
// keeping its old value and saying why (AF-01), then 3, and the tags (steps 2 and 3). The Due header sorts the view
// and the Tags header filters it (AF-02), and the column cell moves the task to Done, which completes it (UC-34); its
// Done box, unticked with Space, reopens it in the first column, and ticked again completes it (UC-34 AF-01, AF-02). The
// other device opens the table as the first left it, its columns, sorting and filter kept on the view. While it types
// a title there, the first changes the row's estimate: the second shows the new estimate and keeps what it typed, then
// saves it, which the first shows. Nothing depends on the day or the hour: dates are fixed days in 2030, never
// compared with today. The server holds only ciphertext.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

async function openProjects(page: Page) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}

async function openBoard(page: Page, name: string) {
  await openProjects(page);
  await page.getByRole('list', { name: 'Projects', exact: true }).getByRole('link', { name, exact: true }).click(LIVE);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

/** Creates the normal project Home, key `home`, and opens its board. */
async function createHome(page: Page) {
  await openProjects(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.getByRole('form', { name: 'New project' });
  await form.getByLabel('Name', { exact: true }).fill('Home');
  await expect(form.getByLabel('Key', { exact: true })).toHaveValue('home');
  await form.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/home$/u);
}

/** Creates a task on the board open with `title` and, when given, its tags, start and due dates. */
async function createTask(page: Page, title: string, more: { tags?: string; start?: string; due?: string } = {}) {
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  const form = page.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill(title);
  if (more.tags !== undefined) {
    await form.getByLabel('Tags', { exact: true }).fill(more.tags);
  }
  if (more.start !== undefined) {
    await form.getByLabel('Start date', { exact: true }).fill(more.start);
  }
  if (more.due !== undefined) {
    await form.getByLabel('Due date', { exact: true }).fill(more.due);
  }
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(form).toHaveCount(0);
}

function viewButton(page: Page, name: string): Locator {
  return page.getByRole('group', { name: 'Views', exact: true }).getByRole('button', { name, exact: true });
}

function sheet(page: Page): Locator {
  return page.getByRole('grid', { name: 'Sheet', exact: true });
}

/** Presses Tab until `target` has the focus, as the User tabs to it; fails when it never does. */
async function tabTo(page: Page, target: Locator) {
  for (let presses = 0; presses < 40; presses++) {
    if (await target.evaluate((element) => element.contains(document.activeElement))) {
      return;
    }
    await page.keyboard.press('Tab');
  }
  throw new Error('Tab never reached it.');
}

/** Presses `key` `times` times. */
async function press(page: Page, key: string, times = 1) {
  for (let n = 0; n < times; n++) {
    await page.keyboard.press(key);
  }
}

/** The row of the work item titled `title`, by its row header. */
function row(grid: Locator, title: string): Locator {
  return grid.getByRole('row').filter({ has: grid.page().getByRole('rowheader', { name: title, exact: true }) });
}

test('given a table view, when its columns are picked and its cells edited, sorted and filtered by keyboard alone, then the work items and the view hold the changes on both devices, and a sync meanwhile keeps what is typed (steps 1 to 3, AF-01 to AF-03)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createHome(a);
  await createTask(a, 'Paint', { tags: 'house', start: '2030-03-01', due: '2030-03-20' });
  await createTask(a, 'Shop', { due: '2030-03-15' });
  await a.getByRole('button', { name: 'New view', exact: true }).click();
  const form = a.getByRole('form', { name: 'New view', exact: true });
  await form.getByLabel('Name', { exact: true }).fill('Sheet');
  await form.getByLabel('Type', { exact: true }).selectOption({ label: 'Table' });
  await form.getByRole('button', { name: 'Add view', exact: true }).click();
  const grid = sheet(a);
  await expect(grid.getByRole('columnheader')).toHaveText([
    'Title',
    'State',
    'Column',
    'Start',
    'Due',
    'Tags',
    'Details',
  ]);
  await viewButton(a, 'Sheet').focus();

  // Act: Table columns, Estimate added, then moved left of Tags (step 1), by keyboard.
  await tabTo(a, a.getByRole('button', { name: 'Table columns', exact: true }));
  await a.keyboard.press('Enter');
  const picker = a.getByRole('region', { name: 'Table columns', exact: true });
  const adding = picker.getByLabel('Field to add', { exact: true });
  await tabTo(a, adding);
  await expect(adding.locator('option:checked')).toHaveText('Number');
  await press(a, 'ArrowDown', 2);
  await expect(adding.locator('option:checked')).toHaveText('Estimate');
  await a.keyboard.press('Tab');
  await a.keyboard.press('Enter');
  await expect(grid.getByRole('columnheader')).toHaveText([
    'Title',
    'State',
    'Column',
    'Start',
    'Due',
    'Tags',
    'Estimate',
    'Details',
  ]);
  await expect(picker.getByRole('button', { name: 'Remove Estimate', exact: true })).toBeFocused();
  await a.keyboard.press('Shift+Tab');
  await expect(picker.getByRole('button', { name: 'Move Estimate left', exact: true })).toBeFocused();
  await a.keyboard.press('Enter');

  // Assert: the table's columns in their new order.
  const order = ['Title', 'State', 'Column', 'Start', 'Due', 'Estimate', 'Tags', 'Details'];
  await expect(grid.getByRole('columnheader')).toHaveText(order);
  await expect(picker.getByRole('button', { name: 'Move Estimate left', exact: true })).toBeFocused();

  // Act: into the grid by Tab, down to Paint's title, edited and saved with Enter (steps 2 and 3).
  await tabTo(a, grid);
  await expect(grid.getByRole('button', { name: 'Title', exact: true })).toBeFocused();
  await a.keyboard.press('ArrowDown');
  await expect(row(grid, 'Paint').getByRole('rowheader')).toBeFocused();
  await a.keyboard.press('Enter');
  const title = grid.getByRole('textbox', { name: 'Title of “Paint”', exact: true });
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('Paint');
  await a.keyboard.type('Paint the hall');
  await a.keyboard.press('Enter');

  // Assert
  const paint = row(grid, 'Paint the hall');
  await expect(paint.getByRole('rowheader')).toBeFocused();

  // Act: its estimate, 0 refused, the old value kept (AF-01).
  await press(a, 'ArrowRight', 5);
  const estimateCell = paint.getByRole('gridcell').nth(4);
  await expect(estimateCell).toBeFocused();
  await a.keyboard.press('Enter');
  const estimate = grid.getByRole('textbox', { name: 'Estimate of “Paint the hall”', exact: true });
  await expect(estimate).toBeFocused();
  await expect(estimate).toHaveValue('');
  await a.keyboard.type('0');
  await a.keyboard.press('Enter');

  // Assert: said, linked to the cell, which keeps its value and the focus.
  await expect(a.getByRole('alert')).toHaveText('The estimate is a whole number of Pomodoro sessions, at least 1.');
  await expect(estimateCell).toHaveAttribute('aria-invalid', 'true');
  await expect(estimateCell).toHaveText('-');
  await expect(estimateCell).toBeFocused();

  // Act: 3, saved with Tab, the focus on to the tags, edited in turn.
  await a.keyboard.press('Enter');
  await expect(estimate).toBeFocused();
  await a.keyboard.type('3');
  await a.keyboard.press('Tab');
  const tagsCell = paint.getByRole('gridcell').nth(5);
  await expect(tagsCell).toBeFocused();
  await expect(estimateCell).toHaveText('3');
  await expect(a.getByRole('alert')).toHaveCount(0);
  await a.keyboard.press('Enter');
  const tags = grid.getByRole('textbox', { name: 'Tags of “Paint the hall”', exact: true });
  await expect(tags).toHaveValue('house');
  await a.keyboard.type('house, paint');
  await a.keyboard.press('Enter');
  await expect(tagsCell).toHaveText('house, paint');
  await expect(tagsCell).toBeFocused();

  // Act: the Due header sorts the view ascending (AF-02).
  await a.keyboard.press('Control+Home');
  await press(a, 'ArrowRight', 4);
  const due = grid.getByRole('button', { name: 'Due', exact: true });
  await expect(due).toBeFocused();
  await a.keyboard.press('Enter');
  const dueMenu = a.getByRole('dialog', { name: 'Due column', exact: true });
  await expect(dueMenu.getByRole('button', { name: 'Sort ascending', exact: true })).toBeFocused();
  await a.keyboard.press('Enter');

  // Assert: Shop, due first, first; the header says so, and has the focus back.
  await expect(grid.getByRole('rowheader')).toHaveText(['Shop', 'Paint the hall']);
  await expect(grid.getByRole('columnheader', { name: 'Due', exact: true })).toHaveAttribute('aria-sort', 'ascending');
  await expect(due).toBeFocused();

  // Act: the Tags header filters the view by paint.
  await press(a, 'ArrowRight', 2);
  const tagsHeader = grid.getByRole('button', { name: 'Tags', exact: true });
  await expect(tagsHeader).toBeFocused();
  await a.keyboard.press('Enter');
  const tagsFilter = a.getByRole('dialog', { name: 'Tags column', exact: true }).getByLabel('Tags', { exact: true });
  await expect(tagsFilter).toBeFocused();
  await a.keyboard.type('paint');
  await a.keyboard.press('Enter');

  // Assert
  await expect(grid.getByRole('rowheader')).toHaveText(['Paint the hall']);
  await expect(tagsHeader).toBeFocused();

  // Act: the column cell moves Paint the hall to Done (UC-34).
  await a.keyboard.press('ArrowDown');
  await a.keyboard.press('Home');
  await press(a, 'ArrowRight', 2);
  const columnCell = paint.getByRole('gridcell').nth(1);
  await expect(columnCell).toBeFocused();
  await a.keyboard.press('Enter');
  const column = grid.getByRole('combobox', { name: 'Column of “Paint the hall”', exact: true });
  await expect(column).toBeFocused();
  await expect(column.locator('option:checked')).toHaveText('To do');
  await press(a, 'ArrowDown', 2);
  await expect(column.locator('option:checked')).toHaveText('Done');
  await a.keyboard.press('Enter');

  // Assert: done, the move said.
  await expect(paint.getByRole('gridcell').nth(0)).toHaveText('Done');
  await expect(columnCell).toHaveText('Done');
  await expect(a.getByText('Moved “Paint the hall” to Done', { exact: false })).toBeVisible();
  await expect(columnCell).toBeFocused();

  // Act: its Done box, reached by keyboard, unticked with Space (UC-34 AF-02).
  await a.keyboard.press('ArrowLeft');
  const doneBox = paint.getByRole('checkbox', { name: 'Done: Paint the hall', exact: true });
  await expect(doneBox).toBeFocused();
  await expect(doneBox).toBeChecked();
  await a.keyboard.press('Space');

  // Assert: open again in the first column, said, the box keeping the focus.
  await expect(columnCell).toHaveText('To do');
  await expect(a.getByText(/^Moved “Paint the hall” to To do, \d of \d\. It is open again\.$/u)).toBeVisible();
  await expect(doneBox).not.toBeChecked();
  await expect(doneBox).toBeFocused();

  // Act: ticked again with Space (UC-34 AF-01).
  await a.keyboard.press('Space');

  // Assert: done in the last column again.
  await expect(columnCell).toHaveText('Done');
  await expect(a.getByText('Moved “Paint the hall” to Done, 1 of 1. It is done.', { exact: true })).toBeVisible();
  await expect(doneBox).toBeChecked();
  await expect(doneBox).toBeFocused();
  await a.keyboard.press('ArrowRight');
  await expect(columnCell).toBeFocused();

  // Act: the other device opens the table.
  await openBoard(b, 'Home');
  await viewButton(b, 'Sheet').click(LIVE);

  // Assert: as the first left it: its columns, filter and sorting, and the work item's values (FR-VW-05, FR-VW-09).
  const other = sheet(b);
  await expect(other.getByRole('columnheader')).toHaveText(order, LIVE);
  await expect(other.getByRole('row')).toHaveText(
    [order.join(''), 'Paint the hallDoneDone2030-03-012030-03-203house, paintOpen'],
    LIVE,
  );

  // Act: the other device types a title, by keyboard; meanwhile the first saves the row's estimate.
  await viewButton(b, 'Sheet').focus();
  await tabTo(b, other);
  await b.keyboard.press('ArrowDown');
  await expect(row(other, 'Paint the hall').getByRole('rowheader')).toBeFocused();
  await b.keyboard.press('Enter');
  const typing = other.getByRole('textbox', { name: 'Title of “Paint the hall”', exact: true });
  await expect(typing).toHaveValue('Paint the hall');
  await b.keyboard.type('Paint the hall and door');
  await press(a, 'ArrowRight', 3);
  await expect(estimateCell).toBeFocused();
  await a.keyboard.press('Enter');
  await expect(estimate).toHaveValue('3');
  await a.keyboard.type('5');
  await a.keyboard.press('Enter');
  await expect(estimateCell).toHaveText('5');

  // Assert: the other shows the new estimate, keeping what it typed.
  const editedRow = other
    .getByRole('row')
    .filter({ has: b.getByRole('textbox', { name: 'Title of “Paint the hall”', exact: true }) });
  await expect(editedRow.getByRole('gridcell').nth(4)).toHaveText('5', LIVE);
  await expect(typing).toHaveValue('Paint the hall and door');
  await expect(typing).toBeFocused();

  // Act: it saves.
  await b.keyboard.press('Enter');

  // Assert: both show the title and the estimate.
  await expect(row(other, 'Paint the hall and door').getByRole('gridcell').nth(4)).toHaveText('5');
  await expect(row(grid, 'Paint the hall and door').getByRole('gridcell').nth(4)).toHaveText('5', LIVE);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  expect(anyHolds(uploads, 'Paint the hall', 'Sheet')).toBe(false);
  await bContext.close();
});
