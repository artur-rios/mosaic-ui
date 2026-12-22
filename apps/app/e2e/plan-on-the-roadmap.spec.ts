import { expect, test, type Locator, type Page } from '@playwright/test';

import { anyHolds, oneDevice, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-68, planning on the roadmap, through the web app. A roadmap view of Home draws Paint, with a start and a due date,
// as a bar, Shop, due only, as a point, and lists Call, undated, beside the timeline (step 1). With the pointer, in
// weeks: Paint's bar is moved three days on, then its due end dragged far before its start, where it stops, a one-day
// bar (AF-01); Shop's start handle dragged back gives it a start, a bar; Call dragged from the list onto Paint's day
// gets a week from it (steps 2 and 3), each change said and saved as the work item's own edit, which the other device
// shows after its sync. Zoomed out by button and by Ctrl and the wheel, then reloaded, the roadmap opens in that zoom
// (AF-02). Then, in an issue project and by keyboard alone: the milestone's marker and an issue moved by the arrow
// keys, the issue given a start with Alt, its due end stopped at its start (AF-01), and an undated issue placed from
// today with Enter; + and - zoom. Nothing depends on the day or the hour: the work items have fixed days in 2030, found
// on the timeline by scrolling to them, never compared with today; the issue placed from today reads today from the
// device's clock, set to the morning so the day cannot turn meanwhile. The server holds only ciphertext.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

/** How wide a day is on the timeline in weeks, in pixels (roadmap/timeline.ts). */
const WEEK_DAY = 24;

async function openProjects(page: Page) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}

async function openBoard(page: Page, name: string) {
  await openProjects(page);
  await page.getByRole('list', { name: 'Projects', exact: true }).getByRole('link', { name, exact: true }).click(LIVE);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

/** Creates the project `name`, normal or an issue project with the key `key`, and opens its board. */
async function createProject(page: Page, name: string, key: string, issues = false) {
  await openProjects(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.getByRole('form', { name: 'New project' });
  if (issues) {
    await form.getByRole('radio', { name: 'Issue project', exact: true }).check();
  }
  await form.getByLabel('Name', { exact: true }).fill(name);
  await form.getByLabel('Key', { exact: true }).fill(key);
  await form.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${key}$`, 'u'));
}

/** Creates a task or an issue on the board open with `title` and, when given, its start and due dates and milestone. */
async function createItem(
  page: Page,
  title: string,
  more: { start?: string; due?: string; milestone?: string; issue?: boolean } = {},
) {
  const kind = more.issue === true ? 'issue' : 'task';
  await page.getByRole('button', { name: `New ${kind}`, exact: true }).click();
  const form = page.getByRole('form', { name: `New ${kind}` });
  await form.getByLabel('Title', { exact: true }).fill(title);
  if (more.start !== undefined) {
    await form.getByLabel('Start date', { exact: true }).fill(more.start);
  }
  if (more.due !== undefined) {
    await form.getByLabel('Due date', { exact: true }).fill(more.due);
  }
  if (more.milestone !== undefined) {
    await form.getByLabel('Milestone', { exact: true }).selectOption({ label: more.milestone });
  }
  await form.getByRole('button', { name: `Create ${kind}`, exact: true }).click();
  await expect(form).toHaveCount(0);
}

/** Adds the roadmap view Plan to the board open, which shows it. */
async function addRoadmap(page: Page) {
  await page.getByRole('button', { name: 'New view', exact: true }).click();
  const form = page.getByRole('form', { name: 'New view', exact: true });
  await form.getByLabel('Name', { exact: true }).fill('Plan');
  await form.getByLabel('Type', { exact: true }).selectOption({ label: 'Roadmap' });
  await form.getByRole('button', { name: 'Add view', exact: true }).click();
  await expect(timeline(page)).toBeVisible();
}

function timeline(page: Page): Locator {
  return page.getByRole('grid', { name: 'Timeline', exact: true });
}

/** The cell of the work item or marker named `name` on the timeline. */
function item(page: Page, name: string): Locator {
  return timeline(page).getByRole('gridcell', { name, exact: true });
}

function zoomButton(page: Page, name: string): Locator {
  return page.getByRole('group', { name: 'Zoom', exact: true }).getByRole('button', { name, exact: true });
}

function said(page: Page): Locator {
  return page.getByRole('status', { name: 'Roadmap changes', exact: true });
}

function undated(page: Page): Locator {
  return page.getByRole('list', { name: 'Work items with no dates', exact: true });
}

/** The middle of `target`, brought into view on the timeline first. */
async function middleOf(target: Locator): Promise<{ x: number; y: number }> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (box === null) {
    throw new Error('Not shown.');
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** How many times a press that missed what it was meant for is made again before the journey fails. */
const ATTEMPTS = 5;

/**
 * Presses the mouse on the middle of `target`, and returns where. The page above the timeline moves while a sync runs
 * (its status grows a Sync now button once done), so the middle found may have moved by the time the button goes down:
 * a press the page did not receive on `target` is let go, which does nothing there, and made again where it is now.
 */
async function pressOn(page: Page, target: Locator): Promise<{ x: number; y: number }> {
  for (let attempt = 1; ; attempt += 1) {
    const at = await middleOf(target);
    await page.mouse.move(at.x, at.y);
    await target.evaluate((element) => {
      const pressed = window as unknown as { mosaicPressed?: boolean };
      pressed.mosaicPressed = false;
      document.addEventListener(
        'pointerdown',
        (event) => {
          pressed.mosaicPressed = event.target instanceof Node && element.contains(event.target);
        },
        { capture: true, once: true },
      );
    });
    await page.mouse.down();
    if (await page.evaluate(() => (window as unknown as { mosaicPressed?: boolean }).mosaicPressed === true)) {
      return at;
    }
    await page.mouse.up();
    if (attempt === ATTEMPTS) {
      throw new Error(`No press reached it in ${String(ATTEMPTS)} attempts.`);
    }
  }
}

/** Moves the mouse held down from `from` to `to`, in steps, as the User does, and lets it go there. */
async function moveAndRelease(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 });
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

/** Drags `part` of the shape in the cell `cell` by `days` days on the timeline in weeks. */
async function dragBy(page: Page, cell: Locator, part: 'move' | 'start' | 'due', days: number) {
  const from = await pressOn(page, cell.locator(`[data-part="${part}"]`).first());
  await moveAndRelease(page, from, { x: from.x + days * WEEK_DAY, y: from.y });
}

/** Drags `source` onto the middle of `target`, found once `source` is pressed. */
async function dropOn(page: Page, source: Locator, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const from = await pressOn(page, source);
  const box = await target.boundingBox();
  if (box === null) {
    throw new Error('Not shown.');
  }
  await moveAndRelease(page, from, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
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

test('given a roadmap, when its bar, a bar’s end, a point’s start handle and an undated item are dragged and it is zoomed, then the work items hold their new dates on both devices, the start never after the due date, and the zoom is kept (steps 1 to 3, AF-01, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createProject(a, 'Home', 'home');
  await createItem(a, 'Paint', { start: '2030-03-04', due: '2030-03-15' });
  await createItem(a, 'Shop', { due: '2030-03-13' });
  await createItem(a, 'Call');
  await addRoadmap(a);
  await zoomButton(a, 'Weeks').click();
  await expect(zoomButton(a, 'Weeks')).toHaveAttribute('aria-pressed', 'true');

  // Assert: a bar, a point, and the undated beside (step 1).
  await expect(item(a, 'Paint: Mar 4, 2030 to Mar 15, 2030')).toHaveAttribute('aria-roledescription', 'bar');
  await expect(item(a, 'Shop: due Mar 13, 2030')).toHaveAttribute('aria-roledescription', 'point');
  await expect(undated(a).getByRole('button')).toHaveText(['Call']);

  // Act: the bar moved three days on (step 2).
  await dragBy(a, item(a, 'Paint: Mar 4, 2030 to Mar 15, 2030'), 'move', 3);

  // Assert
  await expect(said(a)).toHaveText('Paint: Mar 7, 2030 to Mar 18, 2030.', LIVE);

  // Act: its due end dragged a month back, past its start (AF-01).
  await dragBy(a, item(a, 'Paint: Mar 7, 2030 to Mar 18, 2030'), 'due', -30);

  // Assert: it stops on its start, a one-day bar.
  await expect(said(a)).toHaveText('Paint: Mar 7, 2030 to Mar 7, 2030.', LIVE);

  // Act: the point's start handle dragged four days back.
  await dragBy(a, item(a, 'Shop: due Mar 13, 2030'), 'start', -4);

  // Assert: it is a bar.
  await expect(said(a)).toHaveText('Shop: Mar 9, 2030 to Mar 13, 2030.', LIVE);
  await expect(item(a, 'Shop: Mar 9, 2030 to Mar 13, 2030')).toHaveAttribute('aria-roledescription', 'bar');

  // Act: Call dragged from the list onto Paint's day, March 7 (step 3).
  await dropOn(
    a,
    undated(a).getByRole('button', { name: 'Call', exact: true }),
    item(a, 'Paint: Mar 7, 2030 to Mar 7, 2030').locator('[data-part="move"]'),
  );

  // Assert: a week from that day, the list empty, the rows in order of their dates.
  await expect(said(a)).toHaveText('Call: Mar 7, 2030 to Mar 13, 2030.', LIVE);
  await expect(undated(a)).toHaveCount(0);
  await expect(timeline(a).getByRole('rowheader')).toHaveText(['Paint', 'Call', 'Shop']);

  // Act: zoomed out to months by button, then to quarters by Ctrl and the wheel (AF-02).
  await zoomButton(a, 'Months').click();
  await expect(item(a, 'Paint: Mar 7, 2030 to Mar 7, 2030').locator('[data-part="move"]')).toHaveCSS('width', '8px');
  const over = await middleOf(item(a, 'Call: Mar 7, 2030 to Mar 13, 2030').locator('[data-part="move"]'));
  await a.mouse.move(over.x, over.y);
  await a.keyboard.down('Control');
  await a.mouse.wheel(0, 100);
  await a.keyboard.up('Control');

  // Assert
  await expect(zoomButton(a, 'Quarters')).toHaveAttribute('aria-pressed', 'true');
  await expect(a.locator('.roadmap-unit').filter({ hasText: /^Q1 2030$/u })).toHaveCount(1);

  // The zoom is kept without the page waiting for it: reopening the roadmap reads it back after it is stored, so the
  // reload below cannot come before it (it did once on a busy CI host).
  const aViews = a.getByRole('group', { name: 'Views', exact: true });
  await aViews.getByRole('button', { name: 'Board', exact: true }).click();
  await aViews.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(zoomButton(a, 'Quarters')).toHaveAttribute('aria-pressed', 'true', LIVE);

  // Act: both reload, the second showing the roadmap after its sync.
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await a.reload();
  await openBoard(b, 'Home');
  await b
    .getByRole('group', { name: 'Views', exact: true })
    .getByRole('button', { name: 'Plan', exact: true })
    .click(LIVE);

  // Assert: the first in quarters, where it was left; the second holds every change, in its own zoom.
  await expect(zoomButton(a, 'Quarters')).toHaveAttribute('aria-pressed', 'true', LIVE);
  await expect(zoomButton(b, 'Months')).toHaveAttribute('aria-pressed', 'true');
  await expect(item(b, 'Paint: Mar 7, 2030 to Mar 7, 2030')).toBeVisible(LIVE);
  await expect(item(b, 'Shop: Mar 9, 2030 to Mar 13, 2030')).toBeVisible(LIVE);
  await expect(item(b, 'Call: Mar 7, 2030 to Mar 13, 2030')).toBeVisible(LIVE);
  expect(anyHolds(uploads, 'Paint', 'Shop', 'Call', '2030-03-07')).toBe(false);
  await bContext.close();
});

/**
 * Installs the test's clock on the device before it signs in: at 09:00 of the real local day, or at the real time when
 * that is earlier, so the journey stays within one day whatever the hour it runs at, and the device's clock is never
 * ahead of the server's.
 */
async function installMorningClock(page: Page) {
  const time = await page.evaluate(() => {
    const now = new Date();
    const morning = new Date(now);
    morning.setHours(9, 0, 0, 0);
    return Math.min(now.getTime(), morning.getTime());
  });
  await page.clock.install({ time });
}

/** Today on the device's calendar, and six days later, as the roadmap writes them: "Mar 6, 2030". */
function weekFromToday(page: Page): Promise<{ from: string; to: string }> {
  return page.evaluate(() => {
    const now = new Date();
    const day = (offset: number) =>
      new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12)),
      );
    return { from: day(0), to: day(6) };
  });
}

test('given an issue project’s roadmap, when its marker and issues are moved and placed by keyboard alone, then the milestone and the issues hold their new dates, the start never after the due date (steps 1 to 3, AF-01, AF-02, NFR-16)', async ({
  page,
}) => {
  // Arrange
  await installMorningClock(page);
  await oneDevice(page);
  await createProject(page, 'Mosaic app', 'app', true);
  await page.getByRole('button', { name: 'Milestones', exact: true }).click();
  await page.getByRole('button', { name: 'New milestone', exact: true }).click();
  const milestone = page.getByRole('form', { name: 'New milestone', exact: true });
  await milestone.getByLabel('Title', { exact: true }).fill('Alpha');
  await milestone.getByLabel('Due date', { exact: true }).fill('2030-03-29');
  await milestone.getByRole('button', { name: 'Create milestone', exact: true }).click();
  await expect(milestone).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to the board', exact: true }).click();
  // Numbered by their sync, one after the other, the issues are named by their numbers from then on.
  await createItem(page, 'Login', { due: '2030-03-20', milestone: 'Alpha', issue: true });
  await expect(page.getByRole('article', { name: 'Login', exact: true })).toContainText('#1', LIVE);
  await createItem(page, 'Sync', { issue: true });
  await expect(page.getByRole('article', { name: 'Sync', exact: true })).toContainText('#2', LIVE);
  await addRoadmap(page);
  await zoomButton(page, 'Weeks').click();
  const today = await weekFromToday(page);

  // Assert: the milestone's marker, its issue under it (step 1).
  await expect(timeline(page).getByRole('rowheader')).toHaveText(['Alpha', '#1 Login']);
  await expect(item(page, 'Milestone Alpha: due Mar 29, 2030')).toHaveAttribute('aria-roledescription', 'milestone');

  // Act: into the timeline by Tab, the marker a day on.
  await tabTo(page, timeline(page));
  await expect(item(page, 'Milestone Alpha: due Mar 29, 2030')).toBeFocused();
  await page.keyboard.press('ArrowRight');

  // Assert
  await expect(said(page)).toHaveText('Milestone Alpha: due Mar 30, 2030.', LIVE);

  // Act: down to the issue, given a start with Alt, moved a week on with Shift.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(said(page)).toHaveText('#1 Login: Mar 19, 2030 to Mar 20, 2030.', LIVE);
  await page.keyboard.press('Shift+ArrowRight');

  // Assert
  await expect(said(page)).toHaveText('#1 Login: Mar 26, 2030 to Mar 27, 2030.', LIVE);
  await expect(item(page, '#1 Login: Mar 26, 2030 to Mar 27, 2030')).toBeFocused();

  // Act: its due end moved back with Alt and Shift, twice: the second would pass its start (AF-01).
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  await expect(said(page)).toHaveText('#1 Login: Mar 26, 2030 to Mar 26, 2030.', LIVE);
  await page.keyboard.press('Alt+Shift+ArrowLeft');

  // Assert: it stays a one-day bar.
  await expect(item(page, '#1 Login: Mar 26, 2030 to Mar 26, 2030')).toBeFocused();

  // Act: zoomed out and in with - and + (AF-02).
  await page.keyboard.press('-');
  await expect(zoomButton(page, 'Months')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('+');
  await expect(zoomButton(page, 'Weeks')).toHaveAttribute('aria-pressed', 'true');

  // Act: on to the undated issue by Tab, placed from today with Enter (step 3).
  await tabTo(page, undated(page).getByRole('button', { name: '#2 Sync', exact: true }));
  await page.keyboard.press('Enter');

  // Assert: a week from today, under no milestone, focused.
  const placed = `#2 Sync: ${today.from} to ${today.to}`;
  await expect(said(page)).toHaveText(`${placed}.`, LIVE);
  await expect(item(page, placed)).toBeFocused();
  await expect(timeline(page).getByRole('rowheader')).toHaveText(['Alpha', '#1 Login', 'No milestone', '#2 Sync']);

  // Assert: the milestone's own list holds its new due date.
  await page.getByRole('button', { name: 'Milestones', exact: true }).click();
  await expect(
    page.getByRole('list', { name: 'Milestones', exact: true }).getByRole('listitem', { name: 'Alpha', exact: true }),
  ).toContainText('Due 2030-03-30', LIVE);
});
