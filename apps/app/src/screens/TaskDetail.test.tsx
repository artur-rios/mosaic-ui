import { changeRecord, firstOccurrence, localDate } from '@mosaic/core';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoardStore } from '../stores/board-store';
import { createCommentsStore } from '../stores/comments-store';
import { createTaskEditStore } from '../stores/task-edit-store';
import { createTaskStore } from '../stores/task-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import { BoardScreen } from './BoardScreen';

// UC-33 on screen: a task's card opens its detail (step 1), where its fields are changed and saved, each refusal said
// under its field (AF-01), its project picked to move it to that board's first column (step 3), its subtasks ticked,
// added, renamed, moved and removed, its linked notes opened, added (a missing one offered for creation) and removed, and
// the task deleted to the Trash. What another device changed shows once a sync brought it (AF-02).

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice();
  await device.makeInbox();
  await device.projects.create({ kind: 'Normal', name: 'Home' });
  await device.projects.create({ kind: 'Normal', name: 'Garden' });
});

afterEach(() => {
  device.close();
});

/** A board with its tasks, the task form and the task detail, as the app shows them. */
function showBoard(projectKey: string, sync: FakeProjectsSync | null = null) {
  const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });
  const tasks = createTaskStore({ workItems: () => device.workItems, notes: () => device.notes });
  const editing = createTaskEditStore({
    workItems: () => device.workItems,
    notes: () => device.notes,
    projects: () => device.projects,
    sync,
    onChanged: () => void store.getState().refresh(),
    onDeleted: () => void store.getState().refresh(),
  });
  const comments = createCommentsStore({ comments: () => device.comments, sync });
  const onOpenNote = vi.fn<(path: string) => void>();
  render(
    <BoardScreen
      store={store}
      taskStore={tasks}
      taskEditStore={editing}
      commentsStore={comments}
      projectKey={projectKey}
      onOpenNote={onOpenNote}
    />,
  );
  return { store, editing, onOpenNote };
}

async function paint() {
  return device.workItems.createTask({
    project: 'home',
    title: 'Paint the hall',
    dueDate: '2026-12-12',
    dueTime: '18:30',
    tags: ['paint'],
    subtasks: ['Buy paint', 'Tape the edges'],
  });
}

/** Opens the task `title` from its card: its detail dialog. */
async function openTask(title: string) {
  const card = await screen.findByRole('article', { name: title });
  await userEvent.click(within(card).getByRole('button', { name: title }));
  return screen.findByRole('dialog', { name: `Task ${title}` });
}

function cardsIn(columnName: string): string[] {
  const column = screen.getByRole('listitem', { name: columnName });
  const cards = within(column).queryByRole('list', { name: `Tasks in ${columnName}` });
  return cards === null
    ? []
    : within(cards)
        .getAllByRole('article')
        .map((card) => card.getAttribute('aria-label') ?? '');
}

function subtasksOf(dialog: HTMLElement): [string, boolean][] {
  const list = within(dialog).getByRole('list', { name: 'Subtasks' });
  return within(list)
    .getAllByRole('checkbox')
    .map((box) => [box.getAttribute('aria-label') ?? '', (box as HTMLInputElement).checked]);
}

describe('the task detail (UC-33)', () => {
  it('given a task, when opened from its card, then it shows its fields, where it is, its subtasks and links', async () => {
    // Arrange
    await paint();
    showBoard('home');

    // Act
    const dialog = await openTask('Paint the hall');

    // Assert
    expect(within(dialog).getByText('In Home, column To do.')).toBeTruthy();
    expect(within(dialog).getByLabelText<HTMLInputElement>('Title').value).toBe('Paint the hall');
    expect(within(dialog).getByLabelText<HTMLInputElement>('Due date').value).toBe('2026-12-12');
    expect(within(dialog).getByLabelText<HTMLInputElement>('Due time').value).toBe('18:30');
    expect(within(dialog).getByLabelText<HTMLInputElement>('Tags').value).toBe('paint');
    expect(within(dialog).getByLabelText<HTMLSelectElement>('Project').selectedOptions[0]?.textContent).toBe(
      'Home (home)',
    );
    expect(subtasksOf(dialog)).toEqual([
      ['Buy paint', false],
      ['Tape the edges', false],
    ]);
  });

  it('given changed fields, when saved, then the card shows them, and a field untouched is not written', async () => {
    // Arrange
    const task = await paint();
    showBoard('home');
    const dialog = await openTask('Paint the hall');
    // Another device's title, merged after the dialog opened: the dialog's Save must not write the title back.
    await device.workItems.editTask(task.id, { description: 'From the phone' });

    // Act
    await userEvent.clear(within(dialog).getByLabelText('Title'));
    await userEvent.type(within(dialog).getByLabelText('Title'), 'Paint the hall twice');
    await userEvent.clear(within(dialog).getByLabelText('Tags'));
    await userEvent.type(within(dialog).getByLabelText('Tags'), 'diy, paint');
    await userEvent.type(within(dialog).getByLabelText('Estimate'), '2');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    // Assert
    await expect.poll(() => cardsIn('To do')).toEqual(['Paint the hall twice']);
    const card = screen.getByRole('article', { name: 'Paint the hall twice' });
    expect(within(card).getByText('diy')).toBeTruthy();
    expect(within(card).getByText('2 sessions')).toBeTruthy();
    expect(within(dialog).getByRole('status').textContent).toBe('Saved.');
    expect((await device.workItems.task(task.id))?.description).toBe('From the phone');
  });

  it.each([
    ['an empty title', 'Title', '', 'A task needs a title.'],
    ['an estimate of 0', 'Estimate', '0', 'The estimate is a whole number of Pomodoro sessions, at least 1.'],
  ])(
    'given %s, when saved, then it says why under the field, and nothing changes (AF-01)',
    async (_case, field, value, message) => {
      // Arrange
      await paint();
      showBoard('home');
      const dialog = await openTask('Paint the hall');

      // Act
      await userEvent.clear(within(dialog).getByLabelText(field));
      if (value !== '') {
        await userEvent.type(within(dialog).getByLabelText(field), value);
      }
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

      // Assert
      const input = within(dialog).getByLabelText(field);
      await expect.poll(() => input.getAttribute('aria-invalid')).toBe('true');
      expect(within(dialog).getByText(message)).toBeTruthy();
      expect(cardsIn('To do')).toEqual(['Paint the hall']);
    },
  );

  it('given the due date cleared under its time, when saved, then it says why under the due date (AF-01)', async () => {
    // Arrange
    await paint();
    showBoard('home');
    const dialog = await openTask('Paint the hall');

    // Act
    fireEvent.change(within(dialog).getByLabelText('Due date'), { target: { value: '' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    // Assert
    expect(await within(dialog).findByText('A due time needs a due date: set the date it is due.')).toBeTruthy();
  });

  it('given another project picked, when saved, then the card leaves this board, and the detail says where it is (step 3)', async () => {
    // Arrange
    await paint();
    showBoard('home');
    const dialog = await openTask('Paint the hall');
    const garden = (await device.projects.list()).find((project) => project.key === 'garden');

    // Act
    await userEvent.selectOptions(within(dialog).getByLabelText('Project'), garden?.id ?? '');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    // Assert
    expect(await within(dialog).findByText('In Garden, column To do.')).toBeTruthy();
    await expect.poll(() => cardsIn('To do')).toEqual([]);
  });

  it('given its subtasks, when ticked, added, renamed, moved and removed, then the checklist and the card show it', async () => {
    // Arrange
    await paint();
    showBoard('home');
    const dialog = await openTask('Paint the hall');

    // Act
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Buy paint' }));
    await userEvent.type(within(dialog).getByLabelText('New subtask'), 'Sand');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add subtask' }));
    await within(dialog).findByRole('checkbox', { name: 'Sand' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rename Tape the edges' }));
    const renaming = within(dialog).getByLabelText('Subtask Tape the edges');
    await userEvent.clear(renaming);
    await userEvent.type(renaming, 'Tape{Enter}');
    await within(dialog).findByRole('checkbox', { name: 'Tape' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move Tape up' }));
    await expect.poll(() => subtasksOf(dialog)[0]?.[0]).toBe('Tape');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove Sand' }));

    // Assert
    await expect
      .poll(() => subtasksOf(dialog))
      .toEqual([
        ['Tape', false],
        ['Buy paint', true],
      ]);
    const card = screen.getByRole('article', { name: 'Paint the hall' });
    await expect.poll(() => within(card).queryByText('1/2 subtasks')).not.toBeNull();
  });

  it('given an empty subtask, when added, then it says why under the subtasks', async () => {
    // Arrange
    await paint();
    showBoard('home');
    const dialog = await openTask('Paint the hall');

    // Act
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add subtask' }));

    // Assert
    expect(await within(dialog).findByText(/subtask needs/u)).toBeTruthy();
  });

  it('given a note to link, when it is missing, then it is offered and created; linked, it opens; removed, it is gone', async () => {
    // Arrange
    await paint();
    const { onOpenNote } = showBoard('home');
    const dialog = await openTask('Paint the hall');

    // Act
    await userEvent.type(within(dialog).getByLabelText('Link a note'), 'House/Plumbers');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Create the note House/Plumbers' }));
    const links = await within(dialog).findByRole('list', { name: 'Linked notes' });
    await userEvent.click(within(links).getByRole('button', { name: 'House/Plumbers' }));
    await userEvent.click(within(links).getByRole('button', { name: 'Remove the link to House/Plumbers' }));

    // Assert
    expect(onOpenNote).toHaveBeenCalledExactlyOnceWith('House/Plumbers.md');
    await expect.poll(() => within(dialog).queryByRole('list', { name: 'Linked notes' })).toBeNull();
    expect(typeof (await device.notes.read('House/Plumbers.md'))).toBe('string');
  });

  it('given the task, when deleted, then the dialog closes, its card is gone, and the board says it is in the Trash', async () => {
    // Arrange
    await paint();
    showBoard('home');
    const dialog = await openTask('Paint the hall');

    // Act
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    // Assert
    await expect.poll(() => screen.queryByRole('dialog')).toBeNull();
    await expect.poll(() => cardsIn('To do')).toEqual([]);
    expect(screen.getByText('Deleted “Paint the hall”: it is in the Trash for 30 days.')).toBeTruthy();
  });

  it('given the task open, when another device changed it and a sync finished, then the detail shows the change (AF-02)', async () => {
    // Arrange
    const task = await paint();
    const sync = new FakeProjectsSync();
    showBoard('home', sync);
    const dialog = await openTask('Paint the hall');

    // Act
    await device.workItems.editTask(task.id, { title: 'Paint it', dueDate: '2026-12-13' });
    sync.synced(new Date('2026-12-08T10:00:00Z'));

    // Assert
    await expect.poll(() => within(dialog).getByLabelText<HTMLInputElement>('Title').value).toBe('Paint it');
    expect(within(dialog).getByLabelText<HTMLInputElement>('Due date').value).toBe('2026-12-13');
  });

  it('given the task open, when another device deleted it and a sync finished, then it says the task is gone', async () => {
    // Arrange
    const task = await paint();
    const sync = new FakeProjectsSync();
    showBoard('home', sync);
    const dialog = await openTask('Paint the hall');

    // Act
    await device.workItems.deleteTask(task.id);
    sync.synced(new Date('2026-12-08T10:00:00Z'));

    // Assert
    expect(await within(dialog).findByText(/no longer there/u)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('given a task that came back on its own, when the sync finished, then the board says so, and it can be dismissed', async () => {
    // Arrange
    const task = await paint();
    const sync = new FakeProjectsSync();
    showBoard('home', sync);
    await screen.findByRole('article', { name: 'Paint the hall' });

    // Act
    sync.heard({
      itemId: task.id,
      kind: 'work-item',
      name: 'work-item',
      by: 'Phone',
      trashed: false,
      cameBack: true,
      withProject: false,
    });
    sync.synced(new Date('2026-12-08T10:00:00Z'));

    // Assert
    const notice = await screen.findByText(
      '“Paint the hall” in Home came back: Phone changed it after it was deleted here.',
    );
    await userEvent.click(within(notice.parentElement ?? document.body).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/came back/u)).toBeNull();
  });
});

// UC-35 on screen: the task's Repeat setting (step 1), a schedule or a number of days after completion picked (step 2),
// saved with its first due date when the task had none (step 3); a rule refused under the setting (AF-01); stopped
// (AF-02). The card shows a repeating task with a small sign whose name says the rule.

/** The Repeat setting of the dialog. */
function repeatOf(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole('region', { name: 'Repeat' });
}

/** The sign on the card of the task `title` that it repeats: its accessible name; null without one. */
function repeatSignOf(title: string): string | null {
  const card = screen.getByRole('article', { name: title });
  return within(card).queryByRole('img')?.getAttribute('aria-label') ?? null;
}

describe('the task detail: a task made to repeat (UC-35)', () => {
  it('given a task without a due date, when it repeats every week on Monday and Wednesday, then it is due the first of them and its card says the rule', async () => {
    // Arrange
    await device.workItems.createTask({ project: 'home', title: 'Water the plants' });
    showBoard('home');
    const dialog = await openTask('Water the plants');
    const repeat = repeatOf(dialog);
    const due = firstOccurrence({ kind: 'Schedule', weekdays: ['mon', 'wed'] }, localDate(new Date()));

    // Act
    await userEvent.click(within(repeat).getByRole('radio', { name: 'On a schedule' }));
    await userEvent.click(within(repeat).getByRole('checkbox', { name: 'Monday' }));
    await userEvent.click(within(repeat).getByRole('checkbox', { name: 'Wednesday' }));
    await userEvent.click(within(repeat).getByRole('button', { name: 'Save repeat' }));

    // Assert
    expect(await within(repeat).findByText('Repeats every week on Monday and Wednesday.')).toBeTruthy();
    await expect.poll(() => repeatSignOf('Water the plants')).toBe('Repeats every week on Monday and Wednesday');
    await expect.poll(() => within(dialog).getByLabelText<HTMLInputElement>('Due date').value).toBe(due);
  });

  it.each<[string, (repeat: HTMLElement) => Promise<void>, string]>([
    [
      'a day of the month',
      async (repeat) => {
        await userEvent.click(within(repeat).getByRole('radio', { name: 'On a schedule' }));
        await userEvent.selectOptions(within(repeat).getByLabelText('Schedule'), 'On a day of the month');
        await userEvent.type(within(repeat).getByLabelText('Day of the month'), '31');
      },
      'Repeats monthly on day 31 (last day in shorter months)',
    ],
    [
      'every 2 weeks',
      async (repeat) => {
        await userEvent.click(within(repeat).getByRole('radio', { name: 'On a schedule' }));
        await userEvent.selectOptions(within(repeat).getByLabelText('Schedule'), 'Every few days, weeks or months');
        await userEvent.clear(within(repeat).getByLabelText('Every'));
        await userEvent.type(within(repeat).getByLabelText('Every'), '2');
        await userEvent.selectOptions(within(repeat).getByLabelText('Unit'), 'weeks');
      },
      'Repeats every 2 weeks',
    ],
    [
      '3 days after completion',
      async (repeat) => {
        await userEvent.click(within(repeat).getByRole('radio', { name: 'After completion' }));
        await userEvent.clear(within(repeat).getByLabelText('Days after completion'));
        await userEvent.type(within(repeat).getByLabelText('Days after completion'), '3');
      },
      'Repeats 3 days after completion',
    ],
  ])('given %s, when saved, then the card says the rule and the task keeps its due date', async (_case, pick, said) => {
    // Arrange
    await paint();
    showBoard('home');
    const dialog = await openTask('Paint the hall');
    const repeat = repeatOf(dialog);

    // Act
    await pick(repeat);
    await userEvent.click(within(repeat).getByRole('button', { name: 'Save repeat' }));

    // Assert
    await expect.poll(() => repeatSignOf('Paint the hall')).toBe(said);
    expect(within(repeat).getByText(`${said}.`)).toBeTruthy();
    expect(within(dialog).getByLabelText<HTMLInputElement>('Due date').value).toBe('2026-12-12');
  });

  it.each<[string, (repeat: HTMLElement) => Promise<void>, string, string]>([
    [
      'no day of the week',
      async (repeat) => {
        await userEvent.click(within(repeat).getByRole('radio', { name: 'On a schedule' }));
      },
      'Monday',
      'Pick at least one day of the week for the task to repeat on.',
    ],
    [
      'an interval of 0',
      async (repeat) => {
        await userEvent.click(within(repeat).getByRole('radio', { name: 'On a schedule' }));
        await userEvent.selectOptions(within(repeat).getByLabelText('Schedule'), 'Every few days, weeks or months');
        await userEvent.clear(within(repeat).getByLabelText('Every'));
        await userEvent.type(within(repeat).getByLabelText('Every'), '0');
      },
      'Every',
      'The interval is a whole number of days, weeks or months, from 1 to 999.',
    ],
    [
      'no days after completion',
      async (repeat) => {
        await userEvent.click(within(repeat).getByRole('radio', { name: 'After completion' }));
        await userEvent.clear(within(repeat).getByLabelText('Days after completion'));
      },
      'Days after completion',
      'The days after completion are a whole number from 1 to 999.',
    ],
  ])(
    'given %s, when saved, then it says why under the setting, and the task does not repeat (AF-01)',
    async (_case, pick, field, message) => {
      // Arrange
      const task = await paint();
      showBoard('home');
      const dialog = await openTask('Paint the hall');
      const repeat = repeatOf(dialog);

      // Act
      await pick(repeat);
      await userEvent.click(within(repeat).getByRole('button', { name: 'Save repeat' }));

      // Assert
      expect(await within(repeat).findByText(message)).toBeTruthy();
      expect(within(repeat).getByLabelText(field).getAttribute('aria-invalid')).toBe('true');
      expect(repeatSignOf('Paint the hall')).toBeNull();
      expect((await device.workItems.task(task.id))?.recurrence).toBeNull();
    },
  );

  it('given a repeating task, when opened, then the setting shows its rule; stopped, the task stays, not repeating (AF-02)', async () => {
    // Arrange
    const task = await paint();
    await device.workItems.setRecurrence(task.id, { kind: 'Schedule', weekdays: ['fri'] });
    showBoard('home');
    const dialog = await openTask('Paint the hall');
    const repeat = repeatOf(dialog);
    const shown = {
      schedule: within(repeat).getByRole<HTMLInputElement>('radio', { name: 'On a schedule' }).checked,
      friday: within(repeat).getByRole<HTMLInputElement>('checkbox', { name: 'Friday' }).checked,
      sign: repeatSignOf('Paint the hall'),
    };

    // Act
    await userEvent.click(within(repeat).getByRole('button', { name: 'Stop repeating' }));

    // Assert
    expect(shown).toEqual({ schedule: true, friday: true, sign: 'Repeats every week on Friday' });
    expect(await within(repeat).findByText('Does not repeat.')).toBeTruthy();
    await expect.poll(() => repeatSignOf('Paint the hall')).toBeNull();
    expect(within(repeat).queryByRole('button', { name: 'Stop repeating' })).toBeNull();
    expect(within(repeat).getByRole<HTMLInputElement>('radio', { name: 'Never' }).checked).toBe(true);
    expect(within(dialog).getByLabelText<HTMLInputElement>('Due date').value).toBe('2026-12-12');
  });

  it('given a repeating task, when Never is picked and saved, then it stops repeating', async () => {
    // Arrange
    const task = await paint();
    await device.workItems.setRecurrence(task.id, { kind: 'AfterCompletion', daysAfterCompletion: 2 });
    showBoard('home');
    const dialog = await openTask('Paint the hall');
    const repeat = repeatOf(dialog);

    // Act
    await userEvent.click(within(repeat).getByRole('radio', { name: 'Never' }));
    await userEvent.click(within(repeat).getByRole('button', { name: 'Save repeat' }));

    // Assert
    expect(await within(repeat).findByText('Does not repeat.')).toBeTruthy();
    expect((await device.workItems.task(task.id))?.recurrence).toBeNull();
  });
});

describe('the task detail: today (UC-39)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('given an open task, when added to today from its detail, then it says it is planned and its card too; removed, it offers to add again', async () => {
    // Arrange
    await device.workItems.createTask({ project: 'home', title: 'Sort the post' });
    showBoard('home');
    const dialog = await openTask('Sort the post');
    const today = within(dialog).getByRole('region', { name: 'Today' });

    // Act
    await userEvent.click(within(today).getByRole('button', { name: 'Add to today' }));

    // Assert
    await within(today).findByText('Planned for today.');
    const card = screen.getByRole('article', { name: 'Sort the post' });
    await within(card).findByRole('button', { name: 'Remove from today: Sort the post' });
    await userEvent.click(within(today).getByRole('button', { name: 'Remove from today' }));
    await within(today).findByRole('button', { name: 'Add to today' });
    expect(today.textContent).not.toContain('Planned');
  });

  it('given a task due today, when opened, then it says it is on today already and offers no action (AF-01)', async () => {
    // Arrange
    await device.workItems.createTask({ project: 'home', title: 'Pay rent', dueDate: localDate(new Date()) });
    showBoard('home');

    // Act
    const dialog = await openTask('Pay rent');

    // Assert
    const today = within(dialog).getByRole('region', { name: 'Today' });
    expect(today.textContent).toContain('Due today or overdue: it is on today already.');
    expect(within(today).queryByRole('button')).toBeNull();
  });

  it('given a done task, when opened, then its detail offers no today action (AF-02)', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Done already' });
    await device.workItems.completeTask(task.id);
    showBoard('home');

    // Act
    const dialog = await openTask('Done already');

    // Assert
    expect(within(dialog).queryByRole('region', { name: 'Today' })).toBeNull();
  });

  it('given a task planned on an earlier day, when opened, then it says the day and offers to remove it', async () => {
    // Arrange
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T12:00:00'));
    const task = await device.workItems.createTask({ project: 'home', title: 'Sort the post' });
    await device.workItems.planForToday(task.id);
    vi.setSystemTime(new Date('2026-12-09T12:00:00'));
    showBoard('home');

    // Act
    const dialog = await openTask('Sort the post');

    // Assert
    const today = within(dialog).getByRole('region', { name: 'Today' });
    expect(today.textContent).toContain('Planned Dec 7.');
    expect(within(today).getByRole('button', { name: 'Remove from today' })).toBeTruthy();
  });
});

describe('the task detail: an issue (UC-61, UC-62)', () => {
  /** The issue projects Mosaic app (`app`) and Mosaic web (`web`), and app#1, Fix the login, numbered as a sync would. */
  async function numberedIssue() {
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const web = await device.projects.create({ kind: 'Issue', name: 'Mosaic web', key: 'web' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login', tags: ['bug'] });
    const item = await device.engine.item(issue.id);
    if (item === null) {
      throw new Error('no issue');
    }
    await device.engine.save({ ...item, body: changeRecord(item.body, { number: 1 }, Date.now()) });
    return { issue, web };
  }

  it('given a draft issue, when it is opened, then it says it has no number yet, and offers its labels, a due time and the issue projects, but no repeat', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await device.projects.create({ kind: 'Issue', name: 'Mosaic web', key: 'web' });
    await device.workItems.createIssue({ project: 'app', title: 'Fix the login', tags: ['bug'] });
    showBoard('app');

    // Act
    const dialog = await openTask('Fix the login');

    // Assert
    expect(within(dialog).getByRole('heading', { name: 'Edit issue' })).toBeTruthy();
    expect(within(dialog).getByText('Draft — no number yet')).toBeTruthy();
    expect(within(dialog).getByLabelText('Due time')).toBeTruthy();
    expect(within(dialog).queryByRole('region', { name: 'Repeat' })).toBeNull();
    expect(within(dialog).getByLabelText<HTMLInputElement>('Labels').value).toBe('bug');
    // Only issue projects: an issue moves to another issue project (FR-IS-06), never to a normal one.
    const picker = within(dialog).getByLabelText<HTMLSelectElement>('Project');
    await expect
      .poll(() =>
        within(picker)
          .getAllByRole('option')
          .map((option) => option.textContent),
      )
      .toEqual(['Mosaic app (app)', 'Mosaic web (web)']);
    expect(picker.value).toBe((await device.projects.get('app'))?.id);
  });

  it('given an issue edited in its detail, when saved, then it keeps its kind and number, and holds every change', async () => {
    // Arrange
    const { issue } = await numberedIssue();
    showBoard('app');
    const dialog = await openTask('Fix the login');
    expect(within(dialog).getByText('#1')).toBeTruthy();

    // Act
    const title = within(dialog).getByLabelText('Title');
    await userEvent.clear(title);
    await userEvent.type(title, 'Fix the login page');
    fireEvent.change(within(dialog).getByLabelText('Due date'), { target: { value: '2026-12-20' } });
    fireEvent.change(within(dialog).getByLabelText('Due time'), { target: { value: '18:00' } });
    const labels = within(dialog).getByLabelText('Labels');
    await userEvent.clear(labels);
    await userEvent.type(labels, 'BUG, ui');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    // Assert
    await expect.poll(() => within(dialog).queryByText('Saved.')).not.toBeNull();
    expect(await device.workItems.task(issue.id)).toMatchObject({
      kind: 'Issue',
      number: 1,
      title: 'Fix the login page',
      dueDate: '2026-12-20',
      dueTime: '18:00',
      tags: ['bug', 'ui'],
    });
  });

  it('given an issue moved in its detail to another issue project, when saved, then it leaves the board, and the detail says where it is, a draft there until a sync numbers it', async () => {
    // Arrange
    const { issue, web } = await numberedIssue();
    showBoard('app');
    const dialog = await openTask('Fix the login');
    const picker = within(dialog).getByLabelText('Project');
    await expect.poll(() => within(picker).getAllByRole('option').length).toBe(2);

    // Act
    await userEvent.selectOptions(picker, 'Mosaic web (web)');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    // Assert
    await expect.poll(() => within(dialog).queryByText('In Mosaic web, column To do.')).not.toBeNull();
    expect(within(dialog).getByText('Draft — no number yet')).toBeTruthy();
    await expect.poll(() => cardsIn('To do')).toEqual([]);
    expect(await device.workItems.task(issue.id)).toMatchObject({ projectId: web.id, number: null });
  });

  it('given an issue, when it is given a due time without a due date, then the detail says why under the field, and it is unchanged', async () => {
    // Arrange
    const { issue } = await numberedIssue();
    showBoard('app');
    const dialog = await openTask('Fix the login');

    // Act
    fireEvent.change(within(dialog).getByLabelText('Due time'), { target: { value: '18:00' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    // Assert
    await expect
      .poll(() => within(dialog).queryByText('A due time needs a due date: set the date it is due.'))
      .not.toBeNull();
    expect(await device.workItems.task(issue.id)).toMatchObject({ dueDate: null, dueTime: null });
  });
});

describe('the task detail: closing and reopening an issue (UC-63)', () => {
  /** The issue project Mosaic app (`app`) with app#1, Fix the login, numbered as a sync would, and its board shown. */
  async function issueShown() {
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const item = await device.engine.item(issue.id);
    if (item === null) {
      throw new Error('no issue');
    }
    await device.engine.save({ ...item, body: changeRecord(item.body, { number: 1 }, Date.now()) });
    showBoard('app');
    return issue;
  }

  function stateOf(dialog: HTMLElement): HTMLElement {
    return within(dialog).getByRole('region', { name: 'State' });
  }

  it('given an open issue, when it is closed as not planned, its reason changed and reopened from its detail, then each shows, the board follows, and its number stays', async () => {
    // Arrange
    const issue = await issueShown();
    const dialog = await openTask('Fix the login');
    expect(within(stateOf(dialog)).getByText('Open')).toBeTruthy();
    expect(within(stateOf(dialog)).queryByRole('button', { name: 'Reopen' })).toBeNull();

    // Act: closed as not planned (steps 1 and 2).
    await userEvent.click(within(stateOf(dialog)).getByRole('button', { name: 'Close as not planned' }));

    // Assert
    await expect.poll(() => within(stateOf(dialog)).queryByText('Closed — not planned')).not.toBeNull();
    expect(within(dialog).getByText('In Mosaic app, column Closed.')).toBeTruthy();
    await expect.poll(() => cardsIn('Closed')).toEqual(['Fix the login']);
    expect(await device.workItems.task(issue.id)).toMatchObject({ done: true, closeReason: 'NotPlanned', number: 1 });

    // Act: its reason changed, in its place (AF-01).
    await userEvent.click(within(stateOf(dialog)).getByRole('button', { name: 'Change the reason to completed' }));

    // Assert
    await expect.poll(() => within(stateOf(dialog)).queryByText('Closed — completed')).not.toBeNull();
    expect(within(dialog).getByText('In Mosaic app, column Closed.')).toBeTruthy();

    // Act: reopened (step 3).
    await userEvent.click(within(stateOf(dialog)).getByRole('button', { name: 'Reopen' }));

    // Assert
    await expect.poll(() => within(stateOf(dialog)).queryByText('Open')).not.toBeNull();
    expect(within(dialog).getByText('In Mosaic app, column To do.')).toBeTruthy();
    await expect.poll(() => cardsIn('To do')).toEqual(['Fix the login']);
    expect(await device.workItems.task(issue.id)).toMatchObject({ done: false, closeReason: null, number: 1 });
  });

  it('given an open issue, when it is closed as completed from its detail, then it is in the last column so, and the today part is gone', async () => {
    // Arrange
    await issueShown();
    const dialog = await openTask('Fix the login');
    expect(within(dialog).getByRole('region', { name: 'Today' })).toBeTruthy();

    // Act
    await userEvent.click(within(stateOf(dialog)).getByRole('button', { name: 'Close as completed' }));

    // Assert
    await expect.poll(() => within(stateOf(dialog)).queryByText('Closed — completed')).not.toBeNull();
    expect(within(stateOf(dialog)).getByRole('button', { name: 'Change the reason to not planned' })).toBeTruthy();
    expect(within(dialog).queryByRole('region', { name: 'Today' })).toBeNull();
  });

  it('given a task, when it is opened, then it has no state to close or reopen: its Done box is on its card', async () => {
    // Arrange
    await paint();
    showBoard('home');

    // Act
    const dialog = await openTask('Paint the hall');

    // Assert
    expect(within(dialog).queryByRole('region', { name: 'State' })).toBeNull();
  });
});

describe('the task detail: an issue’s comments (UC-64)', () => {
  async function issueShown() {
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    showBoard('app');
    return issue;
  }

  it('given an issue, when a comment is written in its detail, then it shows in its thread with this device, as Markdown', async () => {
    // Arrange
    const issue = await issueShown();
    const dialog = await openTask('Fix the login');
    const thread = await within(dialog).findByRole('region', { name: 'Comments' });
    expect(within(thread).getByText('No comments yet.')).toBeTruthy();

    // Act
    await userEvent.type(within(thread).getByRole('textbox', { name: 'New comment' }), 'I can take **this**.');
    await userEvent.click(within(thread).getByRole('button', { name: 'Comment' }));

    // Assert
    const item = await within(thread).findByRole('listitem', { name: 'Comment by This laptop (this device)' });
    expect(within(item).getByText('this').tagName).toBe('STRONG');
    expect((await device.comments.of(issue.id)).map((comment) => comment.body)).toEqual(['I can take **this**.']);
  });

  it('given a task, when it is opened, then it has no comments: only issues have them', async () => {
    // Arrange
    await paint();
    showBoard('home');

    // Act
    const dialog = await openTask('Paint the hall');

    // Assert
    expect(within(dialog).queryByRole('region', { name: 'Comments' })).toBeNull();
  });
});

describe('the look of the task detail', () => {
  it('given a task open, when shown, then its Delete is destructive, and what repeats on a subtask is quiet and small', async () => {
    // Arrange
    await paint();
    showBoard('home');

    // Act
    const dialog = await openTask('Paint the hall');

    // Assert
    expect([...dialog.querySelectorAll('.button-danger')].map(({ textContent }) => textContent)).toEqual(['Delete']);
    // Outlined there (base.css), as it asks nothing.
    expect(dialog.querySelector('.button-danger')?.matches('.task-detail > .shell-dialog-actions > *')).toBe(true);
    const line = within(within(dialog).getByRole('list', { name: 'Subtasks' }));
    const names = ['Rename Buy paint', 'Move Buy paint up', 'Move Buy paint down', 'Remove Buy paint'];
    for (const name of names) {
      expect([...line.getByRole('button', { name }).classList]).toEqual(['button-quiet', 'button-small']);
    }
  });
});
