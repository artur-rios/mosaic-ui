import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoardStore } from '../stores/board-store';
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
  const onOpenNote = vi.fn<(path: string) => void>();
  render(
    <BoardScreen
      store={store}
      taskStore={tasks}
      taskEditStore={editing}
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
