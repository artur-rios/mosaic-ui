import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskNotFoundError, type WorkItems } from '@mosaic/core';

import { DAY_WIDTH } from '../roadmap/timeline';
import { createBoardStore } from '../stores/board-store';
import { createTaskEditStore } from '../stores/task-edit-store';
import { projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import { BoardScreen } from './BoardScreen';

// UC-68 on the project's screen: a roadmap view drawn as a timeline (step 1, FR-VW-07), a work item with a start and a
// due date a bar, one with a due date only a point, one with a start only a point at its start, an issue project's
// milestones markers with their issues under them, those without one last, the undated listed beside; dragged with the
// pointer (step 2), a bar moved or one of its ends, a point moved or given a start, a marker moving its milestone's due
// date, each change saved as the work item's (or milestone's) own edit and said; an undated item dropped on a day, or
// placed from today with Enter (step 3); the start never after the due date (AF-01); zoomed in weeks, months and
// quarters by buttons, keys and Ctrl and the wheel, the zoom and where it was left kept on the device (AF-02); and every
// drag made by keyboard too, as a grid with one tab stop (NFR-16). The device's clock is fixed in March 2030 (or the
// days are fixed and never compared with it), so nothing depends on the day the tests run.

let device: ProjectsDevice;

// jsdom lays nothing out: scrolling an element into view and capturing a pointer are the browser's.
const scrolledIntoView = vi.fn();

beforeEach(async () => {
  device = await projectsDevice();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2030-03-06T12:00:00'));
  scrolledIntoView.mockClear();
  Element.prototype.scrollIntoView = scrolledIntoView;
  Element.prototype.setPointerCapture = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  device.close();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  Reflect.deleteProperty(Element.prototype, 'setPointerCapture');
});

/**
 * Home with Paint (2030-03-04 to 2030-03-15, due at 14:30), Shop (due 2030-03-13), Draft (from 2030-03-11, no due date)
 * and Call (no dates), shown as the roadmap Plan in weeks.
 */
async function home() {
  await device.projects.create({ kind: 'Normal', name: 'Home' });
  const paint = await device.workItems.createTask({
    project: 'home',
    title: 'Paint',
    tags: ['house'],
    startDate: '2030-03-04',
    dueDate: '2030-03-15',
    dueTime: '14:30',
  });
  const shop = await device.workItems.createTask({ project: 'home', title: 'Shop', dueDate: '2030-03-13' });
  const draft = await device.workItems.createTask({ project: 'home', title: 'Draft', startDate: '2030-03-11' });
  const call = await device.workItems.createTask({ project: 'home', title: 'Call' });
  const plan = await device.views.add('home', { name: 'Plan', type: 'roadmap' });
  await device.views.use(plan.id);
  await device.views.keepRoadmapPlace(plan.id, { zoom: 'weeks', from: '2030-02-25' });
  return { paint, shop, draft, call, plan };
}

/** Mosaic app, an issue project, with Login (Alpha, due 2030-03-20), Export (Beta, closed), Sync (no milestone). */
async function app() {
  await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
  const alpha = await device.milestones.create('app', { title: 'Alpha', dueDate: '2030-03-29' });
  const beta = await device.milestones.create('app', { title: 'Beta', dueDate: '2030-04-30' });
  await device.milestones.create('app', { title: 'Someday' });
  await device.workItems.createIssue({ project: 'app', title: 'Login', dueDate: '2030-03-20', milestone: alpha.id });
  await device.workItems.createIssue({
    project: 'app',
    title: 'Export',
    startDate: '2030-04-01',
    dueDate: '2030-04-10',
    milestone: beta.id,
  });
  await device.workItems.createIssue({ project: 'app', title: 'Sync', dueDate: '2030-03-12' });
  await device.milestones.close(beta.id);
  const plan = await device.views.add('app', { name: 'Plan', type: 'roadmap' });
  await device.views.use(plan.id);
  await device.views.keepRoadmapPlace(plan.id, { zoom: 'weeks', from: '2030-02-25' });
  return { alpha, beta, plan };
}

function show(key = 'home', more: { workItems?: () => WorkItems; detail?: boolean } = {}) {
  const store = createBoardStore({
    projects: () => device.projects,
    workItems: more.workItems ?? (() => device.workItems),
    views: () => device.views,
    milestones: () => device.milestones,
    sync: null,
  });
  const taskEditStore =
    more.detail === true
      ? createTaskEditStore({ workItems: () => device.workItems, notes: () => device.notes, sync: null })
      : undefined;
  const view = render(
    <BoardScreen store={store} projectKey={key} {...(taskEditStore === undefined ? {} : { taskEditStore })} />,
  );
  return { store, view };
}

const timeline = () => screen.findByRole('grid', { name: 'Timeline' });

/** The focusable cell of the work item or marker whose name starts with `start`. */
function cell(grid: HTMLElement, start: string): HTMLElement {
  const found = within(grid)
    .getAllByRole('gridcell')
    .find((each) => each.getAttribute('aria-label')?.startsWith(start) === true);
  if (found === undefined) {
    throw new Error(`No cell named ${start}`);
  }
  return found;
}

/** The names of the cells that take the focus, in order. */
function names(grid: HTMLElement): string[] {
  return within(grid)
    .getAllByRole('gridcell')
    .flatMap((each) => each.getAttribute('aria-label') ?? []);
}

/** The part `part` of the shape in `target`: the shape itself ('move'), or its start or due end. */
function part(target: HTMLElement, which: 'move' | 'start' | 'due'): HTMLElement {
  const found = target.querySelector<HTMLElement>(`[data-part="${which}"]`);
  if (found === null) {
    throw new Error(`No ${which} part`);
  }
  return found;
}

/** Drags `element` by `dx` pixels with the pointer, in two moves, and lets it go. */
function drag(element: HTMLElement, dx: number, { release = true }: { release?: boolean } = {}) {
  fireEvent.pointerDown(element, { pointerId: 1, button: 0, clientX: 300, clientY: 40 });
  fireEvent.pointerMove(element, { pointerId: 1, clientX: 300 + dx / 2, clientY: 40 });
  fireEvent.pointerMove(element, { pointerId: 1, clientX: 300 + dx, clientY: 40 });
  if (release) {
    fireEvent.pointerUp(element, { pointerId: 1, clientX: 300 + dx, clientY: 40 });
  }
}

const said = () => screen.getByRole('status', { name: 'Roadmap changes' });

const days = (count: number) => count * DAY_WIDTH.weeks;

describe('BoardScreen roadmap drawn (UC-68 step 1, FR-VW-07)', () => {
  it('given a roadmap, when shown, then a bar, a point and a point at its start are drawn with their dates, the undated beside, the timeline in weeks with today', async () => {
    // Arrange
    await home();

    // Act
    show();
    const grid = await timeline();

    // Assert
    expect(names(grid)).toEqual([
      'Paint: Mar 4, 2030 to Mar 15, 2030 at 14:30',
      'Draft: starts Mar 11, 2030, no due date',
      'Shop: due Mar 13, 2030',
    ]);
    expect(cell(grid, 'Paint').getAttribute('aria-roledescription')).toBe('bar');
    expect(cell(grid, 'Shop').getAttribute('aria-roledescription')).toBe('point');
    expect(cell(grid, 'Draft').getAttribute('aria-roledescription')).toBe('point');
    const bar = part(cell(grid, 'Paint'), 'move');
    expect(bar.style.width).toBe(`${String(days(12))}px`);
    expect(
      within(grid)
        .getAllByRole('rowheader')
        .map((header) => header.textContent),
    ).toEqual(['Paint', 'Draft', 'Shop']);
    const undated = screen.getByRole('list', { name: 'Work items with no dates' });
    expect(
      within(undated)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Call']);
    expect(screen.getByText('W10')).toBeTruthy();
    expect(document.querySelector('.roadmap-today')).not.toBeNull();
    expect(screen.queryByText(/The timeline comes later/u)).toBeNull();
  });

  it('given an issue project, when shown, then each milestone is a marker with its issues under it, closed and undated ones too, those without one last', async () => {
    // Arrange
    await app();

    // Act
    show('app');
    const grid = await timeline();

    // Assert
    expect(
      within(grid)
        .getAllByRole('rowheader')
        .map((header) => header.textContent),
    ).toEqual(['Alpha', 'Login', 'Beta', 'Export', 'Someday', 'No milestone', 'Sync']);
    expect(names(grid)).toEqual([
      'Milestone Alpha: due Mar 29, 2030',
      'Login: due Mar 20, 2030',
      'Milestone Beta: due Apr 30, 2030, closed',
      'Export: Apr 1, 2030 to Apr 10, 2030',
      'Sync: due Mar 12, 2030',
    ]);
    expect(cell(grid, 'Milestone Alpha').getAttribute('aria-roledescription')).toBe('milestone');
  });

  it('given a roadmap filtered and grouped, when shown, then the filters apply and the grouping does not, as Group by says', async () => {
    // Arrange
    const { plan } = await home();
    await device.views.edit(plan.id, { filters: { tags: ['house'] }, grouping: { field: 'column' } });

    // Act
    show();
    const grid = await timeline();
    await userEvent.click(screen.getByRole('button', { name: 'View settings' }));

    // Assert
    expect(names(grid)).toEqual(['Paint: Mar 4, 2030 to Mar 15, 2030 at 14:30']);
    expect(screen.queryByRole('list', { name: 'Work items with no dates' })).toBeNull();
    expect(
      screen.getByText(/A roadmap goes by its work items' dates, whatever the sorting and grouping/u),
    ).toBeTruthy();
    expect((await device.views.get(plan.id))?.grouping).toEqual({ field: 'column' });
  });

  it('given a milestone filter, when shown, then only its milestones are drawn', async () => {
    // Arrange
    const { alpha, plan } = await app();
    await device.views.edit(plan.id, { filters: { milestones: [alpha.id] } });

    // Act
    show('app');
    const grid = await timeline();

    // Assert
    expect(names(grid)).toEqual(['Milestone Alpha: due Mar 29, 2030', 'Login: due Mar 20, 2030']);
  });
});

describe('BoardScreen roadmap dragged (UC-68 step 2, AF-01)', () => {
  it('given a bar dragged three days on, when let go, then both dates move, its due time kept, said', async () => {
    // Arrange
    const { paint } = await home();
    show();
    const grid = await timeline();

    // Act
    drag(part(cell(grid, 'Paint'), 'move'), days(3));

    // Assert
    await waitFor(() => {
      expect(said().textContent).toBe('Paint: Mar 7, 2030 to Mar 18, 2030 at 14:30.');
    });
    expect(await device.workItems.task(paint.id)).toMatchObject({
      startDate: '2030-03-07',
      dueDate: '2030-03-18',
      dueTime: '14:30',
    });
  });

  it('given a bar’s start end dragged back and its due end on, when let go, then only that date changes each time', async () => {
    // Arrange
    const { paint } = await home();
    show();
    const grid = await timeline();

    // Act
    drag(part(cell(grid, 'Paint'), 'start'), -days(2));
    await waitFor(async () => {
      expect((await device.workItems.task(paint.id))?.startDate).toBe('2030-03-02');
    });
    drag(part(cell(grid, 'Paint'), 'due'), days(1));

    // Assert
    await waitFor(async () => {
      expect(await device.workItems.task(paint.id)).toMatchObject({ startDate: '2030-03-02', dueDate: '2030-03-16' });
    });
  });

  it('given a bar’s start end dragged past its due date, when let go, then it stops on it, a one-day bar (AF-01)', async () => {
    // Arrange
    const { paint } = await home();
    show();
    const grid = await timeline();

    // Act
    drag(part(cell(grid, 'Paint'), 'start'), days(30));

    // Assert
    await waitFor(async () => {
      expect(await device.workItems.task(paint.id)).toMatchObject({ startDate: '2030-03-15', dueDate: '2030-03-15' });
    });
    await waitFor(() => {
      expect(part(cell(grid, 'Paint'), 'move').style.width).toBe(`${String(days(1))}px`);
    });
  });

  it('given a bar’s due end dragged before its start, when let go, then it stops on it (AF-01)', async () => {
    // Arrange
    const { paint } = await home();
    show();
    const grid = await timeline();

    // Act
    drag(part(cell(grid, 'Paint'), 'due'), -days(30));

    // Assert
    await waitFor(async () => {
      expect(await device.workItems.task(paint.id)).toMatchObject({ startDate: '2030-03-04', dueDate: '2030-03-04' });
    });
  });

  it('given a point dragged, then its due date moves; its start handle dragged back, then it becomes a bar', async () => {
    // Arrange
    const { shop } = await home();
    show();
    const grid = await timeline();

    // Act
    drag(part(cell(grid, 'Shop'), 'move'), days(1));
    await waitFor(async () => {
      expect((await device.workItems.task(shop.id))?.dueDate).toBe('2030-03-14');
    });
    drag(part(cell(grid, 'Shop'), 'start'), -days(4));

    // Assert
    await waitFor(() => {
      expect(cell(grid, 'Shop').getAttribute('aria-roledescription')).toBe('bar');
    });
    await waitFor(() => {
      expect(said().textContent).toBe('Shop: Mar 10, 2030 to Mar 14, 2030.');
    });
    expect(await device.workItems.task(shop.id)).toMatchObject({ startDate: '2030-03-10', dueDate: '2030-03-14' });
  });

  it('given a point at its start dragged, then its start moves, still without a due date', async () => {
    // Arrange
    const { draft } = await home();
    show();
    const grid = await timeline();

    // Act
    drag(part(cell(grid, 'Draft'), 'move'), -days(1));

    // Assert
    await waitFor(async () => {
      expect(await device.workItems.task(draft.id)).toMatchObject({ startDate: '2030-03-10', dueDate: null });
    });
  });

  it('given a milestone’s marker dragged a week on, then the milestone is due a week later, said', async () => {
    // Arrange
    const { alpha } = await app();
    show('app');
    const grid = await timeline();

    // Act
    drag(part(cell(grid, 'Milestone Alpha'), 'move'), days(7));

    // Assert
    await waitFor(async () => {
      expect((await device.milestones.get(alpha.id))?.dueDate).toBe('2030-04-05');
    });
    await waitFor(() => {
      expect(said().textContent).toBe('Milestone Alpha: due Apr 5, 2030.');
    });
  });

  it('given a drag that moves less than the threshold, when let go, then it is a click: nothing changes, and the item has the focus', async () => {
    // Arrange
    const { paint } = await home();
    const { store } = show();
    const save = vi.spyOn(store.getState(), 'setItemDates');
    const grid = await timeline();

    // Act
    drag(part(cell(grid, 'Paint'), 'move'), 2);
    cell(grid, 'Paint').focus();

    // Assert
    expect(save).not.toHaveBeenCalled();
    expect((await device.workItems.task(paint.id))?.startDate).toBe('2030-03-04');
  });

  it('given a drag under way, when Escape is pressed or the pointer is cancelled, then the preview goes back and nothing is saved', async () => {
    // Arrange
    const { paint } = await home();
    show();
    const grid = await timeline();
    const bar = part(cell(grid, 'Paint'), 'move');

    // Act: Escape.
    drag(bar, days(3), { release: false });
    const moving = cell(grid, 'Paint').querySelector<HTMLElement>('.roadmap-preview');
    const movingLeft = moving?.style.left;
    const label = cell(grid, 'Paint').getAttribute('aria-label');
    fireEvent.keyDown(window, { key: 'Escape' });
    const afterEscape = cell(grid, 'Paint').querySelector('.roadmap-preview');
    fireEvent.pointerUp(bar, { pointerId: 1, clientX: 300 + days(3), clientY: 40 });

    // Act: a cancelled pointer.
    drag(bar, days(5), { release: false });
    const cancelling = cell(grid, 'Paint').querySelector('.roadmap-preview');
    fireEvent.pointerCancel(bar, { pointerId: 1 });

    // Assert: the preview showed where it would go, the bar staying where it is, and went.
    expect(movingLeft).toBe(`${String(Number.parseFloat(bar.style.left) + days(3))}px`);
    expect(label).toBe('Paint: Mar 4, 2030 to Mar 15, 2030 at 14:30');
    expect(afterEscape).toBeNull();
    expect(cancelling).not.toBeNull();
    expect(cell(grid, 'Paint').querySelector('.roadmap-preview')).toBeNull();
    expect((await device.workItems.task(paint.id))?.startDate).toBe('2030-03-04');
  });

  it('given a change refused, when let go, then the refusal is said and the bar goes back to its dates', async () => {
    // Arrange
    await home();
    const refusing = Object.create(device.workItems) as WorkItems;
    refusing.editTask = () => Promise.reject(new TaskNotFoundError());
    show('home', { workItems: () => refusing });
    const grid = await timeline();
    const before = part(cell(grid, 'Paint'), 'move').style.left;

    // Act
    drag(part(cell(grid, 'Paint'), 'move'), days(3));

    // Assert
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', new TaskNotFoundError().message);
    await waitFor(() => {
      expect(part(cell(grid, 'Paint'), 'move').style.left).toBe(before);
    });
    expect(cell(grid, 'Paint').getAttribute('aria-label')).toBe('Paint: Mar 4, 2030 to Mar 15, 2030 at 14:30');
  });
});

describe('BoardScreen roadmap undated placed (UC-68 step 3)', () => {
  /** Lays the timeline out as a browser would: its scroller 800 by 400 at the window's corner, its days from x 200. */
  function layOut() {
    const scroller = document.querySelector<HTMLElement>('.roadmap-scroller');
    const origin = document.querySelector<HTMLElement>('.roadmap-axis');
    const labels = document.querySelector<HTMLElement>('.roadmap-corner');
    if (scroller === null || origin === null || labels === null) {
      throw new Error('No timeline laid out');
    }
    const rect = (left: number, top: number, width: number, height: number) => () =>
      ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;
    scroller.getBoundingClientRect = rect(0, 0, 800, 400);
    origin.getBoundingClientRect = rect(200, 0, 5000, 30);
    labels.getBoundingClientRect = rect(0, 0, 200, 30);
  }

  it('given an undated item dropped on a day of the timeline, when let go, then it starts that day and is due a week later less a day', async () => {
    // Arrange
    const { call } = await home();
    show();
    await timeline();
    layOut();
    const item = within(screen.getByRole('list', { name: 'Work items with no dates' })).getByRole('button', {
      name: /^Call/u,
    });

    // Act: dropped on the 24th day of the timeline, which starts two weeks before the one it was left at, 2030-02-11.
    fireEvent.pointerDown(item, { pointerId: 2, button: 0, clientX: 700, clientY: 380 });
    fireEvent.pointerMove(item, { pointerId: 2, clientX: 600, clientY: 200 });
    fireEvent.pointerMove(item, { pointerId: 2, clientX: 200 + days(23) + 5, clientY: 100 });
    fireEvent.pointerUp(item, { pointerId: 2, clientX: 200 + days(23) + 5, clientY: 100 });
    fireEvent.click(item);

    // Assert
    await waitFor(async () => {
      expect(await device.workItems.task(call.id)).toMatchObject({ startDate: '2030-03-06', dueDate: '2030-03-12' });
    });
    expect(screen.queryByRole('list', { name: 'Work items with no dates' })).toBeNull();
    await waitFor(() => {
      expect(said().textContent).toBe('Call: Mar 6, 2030 to Mar 12, 2030.');
    });
  });

  it('given an undated item dropped outside the timeline, when let go, then nothing changes', async () => {
    // Arrange
    const { call } = await home();
    const { store } = show();
    await timeline();
    layOut();
    const save = vi.spyOn(store.getState(), 'setItemDates');
    const item = within(screen.getByRole('list', { name: 'Work items with no dates' })).getByRole('button', {
      name: /^Call/u,
    });

    // Act: over the titles, then below the timeline.
    fireEvent.pointerDown(item, { pointerId: 2, button: 0, clientX: 700, clientY: 380 });
    fireEvent.pointerMove(item, { pointerId: 2, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(item, { pointerId: 2, clientX: 100, clientY: 100 });
    fireEvent.click(item);
    fireEvent.pointerDown(item, { pointerId: 3, button: 0, clientX: 700, clientY: 380 });
    fireEvent.pointerMove(item, { pointerId: 3, clientX: 500, clientY: 600 });
    fireEvent.pointerUp(item, { pointerId: 3, clientX: 500, clientY: 600 });
    fireEvent.click(item);

    // Assert
    expect(save).not.toHaveBeenCalled();
    expect((await device.workItems.task(call.id))?.startDate).toBeNull();
  });

  it('given an undated item, when Enter is pressed on it in months, then it starts today and is due a month later less a day, the focus following it', async () => {
    // Arrange
    const { call, plan } = await home();
    await device.views.keepRoadmapPlace(plan.id, { zoom: 'months', from: '2030-02-01' });
    show();
    await timeline();
    const item = within(screen.getByRole('list', { name: 'Work items with no dates' })).getByRole('button', {
      name: /^Call/u,
    });

    // Act
    item.focus();
    await userEvent.keyboard('{Enter}');

    // Assert
    await waitFor(async () => {
      expect(await device.workItems.task(call.id)).toMatchObject({ startDate: '2030-03-06', dueDate: '2030-04-05' });
    });
    await waitFor(() => {
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Call: Mar 6, 2030 to Apr 5, 2030');
    });
  });

  it('given a time zone far from UTC, when an undated item is placed from today, then it is the device’s day, drawn on that day', async () => {
    // Arrange: 11:00 UTC is 01:00 the next day at UTC+14.
    const zone = process.env.TZ;
    process.env.TZ = 'Pacific/Kiritimati';
    try {
      vi.setSystemTime(new Date('2030-03-05T11:00:00.000Z'));
      const { call } = await home();
      show();
      await timeline();
      const item = within(screen.getByRole('list', { name: 'Work items with no dates' })).getByRole('button', {
        name: /^Call/u,
      });

      // Act
      item.focus();
      await userEvent.keyboard('{Enter}');

      // Assert
      await waitFor(async () => {
        expect(await device.workItems.task(call.id)).toMatchObject({ startDate: '2030-03-06', dueDate: '2030-03-12' });
      });
      const grid = await timeline();
      expect(names(grid)).toContain('Call: Mar 6, 2030 to Mar 12, 2030');
      expect(part(cell(grid, 'Call'), 'move').style.left).toBe(`${String(days(23))}px`);
    } finally {
      if (zone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = zone;
      }
    }
  });
});

describe('BoardScreen roadmap zoomed (UC-68 AF-02)', () => {
  it('given weeks, when zoomed out by button, key and wheel, then the header shows months then quarters, and back in', async () => {
    // Arrange
    await home();
    show();
    const grid = await timeline();
    const zoom = within(screen.getByRole('group', { name: 'Zoom' }));

    // Act, Assert: the buttons.
    await userEvent.click(zoom.getByRole('button', { name: 'Months' }));
    expect(zoom.getByRole('button', { name: 'Months' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByText('Mar').length).toBeGreaterThan(0);
    expect(part(cell(grid, 'Paint'), 'move').style.width).toBe(`${String(12 * DAY_WIDTH.months)}px`);
    await userEvent.click(zoom.getByRole('button', { name: 'Quarters' }));
    expect(screen.getAllByText('Q1').length).toBeGreaterThan(0);

    // Act, Assert: the keys, on the timeline.
    cell(grid, 'Paint').focus();
    await userEvent.keyboard('+');
    expect(zoom.getByRole('button', { name: 'Months' }).getAttribute('aria-pressed')).toBe('true');
    await userEvent.keyboard('+');
    expect(zoom.getByRole('button', { name: 'Weeks' }).getAttribute('aria-pressed')).toBe('true');
    await userEvent.keyboard('-');
    expect(zoom.getByRole('button', { name: 'Months' }).getAttribute('aria-pressed')).toBe('true');

    // Act, Assert: Ctrl and the wheel; the wheel alone scrolls.
    const scroller = document.querySelector<HTMLElement>('.roadmap-scroller');
    if (scroller === null) {
      throw new Error('No scroller');
    }
    fireEvent.wheel(scroller, { deltaY: 100, ctrlKey: true });
    expect(zoom.getByRole('button', { name: 'Quarters' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.wheel(scroller, { deltaY: -100, ctrlKey: true });
    expect(zoom.getByRole('button', { name: 'Months' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.wheel(scroller, { deltaY: -100 });
    expect(zoom.getByRole('button', { name: 'Months' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('given a roadmap zoomed and scrolled, when shown again, then it opens in that zoom where it was left, kept on the device', async () => {
    // Arrange
    const { plan } = await home();
    const first = show();
    await timeline();
    await userEvent.click(
      within(screen.getByRole('group', { name: 'Zoom' })).getByRole('button', { name: 'Quarters' }),
    );
    const scroller = document.querySelector<HTMLElement>('.roadmap-scroller');
    if (scroller === null) {
      throw new Error('No scroller');
    }

    // Act: scrolled to 2030-01-01, 184 days on from the timeline's first, 2029-07-01; then left.
    act(() => {
      scroller.scrollLeft = 184 * DAY_WIDTH.quarters;
      fireEvent.scroll(scroller);
    });
    await waitFor(async () => {
      expect(await device.views.roadmapPlace(plan.id)).toEqual({ zoom: 'quarters', from: '2030-01-01' });
    });
    first.view.unmount();
    show();
    await timeline();

    // Assert
    const zoom = within(screen.getByRole('group', { name: 'Zoom' }));
    expect(zoom.getByRole('button', { name: 'Quarters' }).getAttribute('aria-pressed')).toBe('true');
    const again = document.querySelector<HTMLElement>('.roadmap-scroller');
    expect(again?.scrollLeft).toBe(184 * DAY_WIDTH.quarters);
  });

  it('given a roadmap scrolled, when the screen goes before the scrolling is kept, then it is kept as it goes', async () => {
    // Arrange
    const { plan } = await home();
    const first = show();
    await timeline();
    const scroller = document.querySelector<HTMLElement>('.roadmap-scroller');
    if (scroller === null) {
      throw new Error('No scroller');
    }

    // Act: scrolled to 2030-03-04, 21 days on from 2030-02-11, and gone at once.
    act(() => {
      scroller.scrollLeft = days(21);
      fireEvent.scroll(scroller);
    });
    first.view.unmount();

    // Assert
    await waitFor(async () => {
      expect(await device.views.roadmapPlace(plan.id)).toEqual({ zoom: 'weeks', from: '2030-03-04' });
    });
  });

  it.each([
    ['its scrolling would have been kept', 'waits'],
    ['the screen goes', 'goes'],
  ])(
    'given a roadmap scrolled and zoomed before the scrolling is kept, when %s, then the zoom is kept, not the one scrolled in',
    async (_when, then) => {
      // Arrange
      const { plan } = await home();
      const first = show();
      await timeline();
      const scroller = document.querySelector<HTMLElement>('.roadmap-scroller');
      if (scroller === null) {
        throw new Error('No scroller');
      }

      // Act: scrolled to 2030-03-04 in weeks, then zoomed out to quarters at once.
      act(() => {
        scroller.scrollLeft = days(21);
        fireEvent.scroll(scroller);
      });
      await userEvent.click(
        within(screen.getByRole('group', { name: 'Zoom' })).getByRole('button', { name: 'Quarters' }),
      );
      if (then === 'goes') {
        first.view.unmount();
      } else {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      await new Promise((resolve) => setTimeout(resolve, 50));

      // Assert
      expect(await device.views.roadmapPlace(plan.id)).toEqual({ zoom: 'quarters', from: '2030-03-04' });
    },
  );

  it('given a roadmap never left anywhere, when shown, then it opens in months from the month before today; Today goes back there', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.workItems.createTask({
      project: 'home',
      title: 'Paint',
      startDate: '2029-06-01',
      dueDate: '2029-06-05',
    });
    const plan = await device.views.add('home', { name: 'Plan', type: 'roadmap' });
    await device.views.use(plan.id);

    // Act
    show();
    await timeline();
    const scroller = document.querySelector<HTMLElement>('.roadmap-scroller');
    const opened = scroller?.scrollLeft;
    act(() => {
      if (scroller !== null) {
        scroller.scrollLeft = 0;
      }
    });
    await userEvent.click(screen.getByRole('button', { name: 'Today' }));

    // Assert: the timeline runs from 2029-04-01, two months before Paint's; February 2030 is 306 days on.
    const zoom = within(screen.getByRole('group', { name: 'Zoom' }));
    expect(zoom.getByRole('button', { name: 'Months' }).getAttribute('aria-pressed')).toBe('true');
    expect(opened).toBe(306 * DAY_WIDTH.months);
    expect(scroller?.scrollLeft).toBe(306 * DAY_WIDTH.months);
  });
});

describe('BoardScreen roadmap by keyboard (UC-68, NFR-16)', () => {
  it('given the timeline, when tabbed into and arrowed through, then it is one tab stop and the arrows go from row to row', async () => {
    // Arrange
    await app();
    show('app');
    const grid = await timeline();

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Today' }));
    await userEvent.tab();
    const first = document.activeElement?.getAttribute('aria-label');
    await userEvent.keyboard('{ArrowDown}');
    const second = document.activeElement?.getAttribute('aria-label');
    await userEvent.keyboard('{End}');
    const last = document.activeElement?.getAttribute('aria-label');
    await userEvent.keyboard('{Home}{ArrowUp}');
    const top = document.activeElement?.getAttribute('aria-label');

    // Assert
    expect(first).toBe('Milestone Alpha: due Mar 29, 2030');
    expect(second).toBe('Login: due Mar 20, 2030');
    expect(last).toBe('Sync: due Mar 12, 2030');
    expect(top).toBe('Milestone Alpha: due Mar 29, 2030');
    expect(
      within(grid)
        .getAllByRole('gridcell')
        .filter((each) => each.tabIndex === 0),
    ).toHaveLength(1);
    expect(scrolledIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  it('given a bar focused, when moved by arrows, a week with Shift, its start with Alt and its due date with Alt and Shift, then each change is saved and said', async () => {
    // Arrange
    const { paint } = await home();
    show();
    const grid = await timeline();
    cell(grid, 'Paint').focus();

    // Act
    await userEvent.keyboard('{ArrowRight}');
    await userEvent.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    await userEvent.keyboard('{Alt>}{ArrowLeft}{/Alt}');
    await userEvent.keyboard('{Alt>}{Shift>}{ArrowRight}{/Shift}{/Alt}');

    // Assert
    await waitFor(async () => {
      expect(await device.workItems.task(paint.id)).toMatchObject({
        startDate: '2030-02-25',
        dueDate: '2030-03-10',
        dueTime: '14:30',
      });
    });
    await waitFor(() => {
      expect(said().textContent).toBe('Paint: Feb 25, 2030 to Mar 10, 2030 at 14:30.');
    });
    expect(document.activeElement).toBe(cell(grid, 'Paint'));
  });

  it('given a start moved by keyboard past the due date, then it stops on it (AF-01); a point given a start with Alt becomes a bar', async () => {
    // Arrange
    const { paint, shop } = await home();
    await device.workItems.editTask(paint.id, { startDate: '2030-03-14' });
    show();
    const grid = await timeline();

    // Act
    cell(grid, 'Paint').focus();
    await userEvent.keyboard('{Alt>}{ArrowRight}{ArrowRight}{ArrowRight}{/Alt}');
    cell(grid, 'Shop').focus();
    await userEvent.keyboard('{Alt>}{ArrowLeft}{/Alt}');

    // Assert
    await waitFor(async () => {
      expect(await device.workItems.task(paint.id)).toMatchObject({ startDate: '2030-03-15', dueDate: '2030-03-15' });
      expect(await device.workItems.task(shop.id)).toMatchObject({ startDate: '2030-03-12', dueDate: '2030-03-13' });
    });
  });

  it('given a marker focused, when moved by arrows, then its milestone’s due date moves', async () => {
    // Arrange
    const { alpha } = await app();
    show('app');
    const grid = await timeline();
    cell(grid, 'Milestone Alpha').focus();

    // Act
    await userEvent.keyboard('{ArrowLeft}{Shift>}{ArrowRight}{/Shift}');

    // Assert
    await waitFor(async () => {
      expect((await device.milestones.get(alpha.id))?.dueDate).toBe('2030-04-04');
    });
  });

  it('given a work item focused, when Enter is pressed, then its detail opens', async () => {
    // Arrange
    await home();
    show('home', { detail: true });
    const grid = await timeline();

    // Act
    cell(grid, 'Paint').focus();
    await userEvent.keyboard('{Enter}');

    // Assert
    expect(await screen.findByRole('dialog', { name: 'Task Paint' })).toBeTruthy();
  });
});
