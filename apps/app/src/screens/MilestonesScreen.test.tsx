import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoardStore } from '../stores/board-store';
import { createMilestonesStore } from '../stores/milestones-store';
import { createTaskEditStore } from '../stores/task-edit-store';
import { createTaskStore } from '../stores/task-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import { BoardScreen } from './BoardScreen';
import { MilestonesScreen } from './MilestonesScreen';

// UC-65 on screen: an issue project's board leads to its milestones, a list each with its state, due date and progress,
// "No issues" without any (step 1, AF-04); a milestone created and edited, a refusal said under its field (step 2,
// AF-01); closed and reopened whatever its issues (step 3); deleted to the Trash once confirmed (AF-02). The issue form
// and an issue's detail pick its milestone among its project's open ones, a closed one it has staying; its card shows it
// (FR-IS-08). What another device changed shows once a sync brought it.

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice();
  await device.makeInbox();
  await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
  await device.projects.create({ kind: 'Issue', name: 'Mosaic web', key: 'web' });
});

afterEach(() => {
  device.close();
});

function showMilestones(sync: FakeProjectsSync | null = null) {
  const store = createMilestonesStore({
    milestones: () => device.milestones,
    projects: () => device.projects,
    sync,
  });
  const onOpenBoard = vi.fn();
  render(<MilestonesScreen store={store} projectKey="app" onOpenBoard={onOpenBoard} />);
  return { store, onOpenBoard };
}

function showBoard(projectKey: string) {
  const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync: null });
  const tasks = createTaskStore({
    workItems: () => device.workItems,
    notes: () => device.notes,
    projects: () => device.projects,
    milestones: () => device.milestones,
    onCreated: () => void store.getState().refresh(),
  });
  const editing = createTaskEditStore({
    workItems: () => device.workItems,
    notes: () => device.notes,
    projects: () => device.projects,
    milestones: () => device.milestones,
    sync: null,
    onChanged: () => void store.getState().refresh(),
  });
  const onOpenMilestones = vi.fn();
  render(
    <BoardScreen
      store={store}
      taskStore={tasks}
      taskEditStore={editing}
      projectKey={projectKey}
      onOpenMilestones={onOpenMilestones}
    />,
  );
  return { onOpenMilestones };
}

function itemOf(title: string) {
  return within(screen.getByRole('list', { name: 'Milestones' })).getByRole('listitem', { name: title });
}

describe('the milestones view (UC-65)', () => {
  it('given milestones and issues, when shown, then each is listed with its state, due date and progress, open first (step 1, AF-04)', async () => {
    // Arrange
    await device.milestones.create('app', { title: 'Later' });
    const beta = await device.milestones.create('app', {
      title: 'Beta',
      dueDate: '2027-01-15',
      description: '**Cut**',
    });
    const done = await device.milestones.create('app', { title: 'Alpha', dueDate: '2026-11-01' });
    await device.milestones.close(done.id);
    const login = await device.workItems.createIssue({ project: 'app', title: 'Fix the login', milestone: beta.id });
    await device.workItems.createIssue({ project: 'app', title: 'Dark mode', milestone: beta.id });
    await device.workItems.closeIssue(login.id, 'Completed');

    // Act
    showMilestones();

    // Assert
    expect(await screen.findByRole('heading', { level: 1, name: 'Milestones of Mosaic app' })).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Milestones' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) =>
          item.getAttribute('aria-labelledby') === null ? '' : within(item).getByRole('heading').textContent,
        ),
    ).toEqual(['Beta', 'Later', 'Alpha']);
    expect(within(itemOf('Beta')).getByText('Due 2027-01-15')).toBeTruthy();
    expect(within(itemOf('Beta')).getByText('1 of 2 issues closed')).toBeTruthy();
    expect(within(itemOf('Beta')).getByRole('progressbar', { name: 'Beta: 1 of 2 issues closed' })).toBeTruthy();
    expect(within(itemOf('Beta')).getByText('Cut').tagName).toBe('STRONG');
    expect(within(itemOf('Later')).getByText('No issues')).toBeTruthy();
    expect(within(itemOf('Later')).getByText('No due date')).toBeTruthy();
    expect(within(itemOf('Later')).queryByRole('progressbar')).toBeNull();
    expect(within(itemOf('Alpha')).getByText('Closed')).toBeTruthy();
  });

  it('given the view, when a milestone is created by keyboard, then it shows in the list (step 2)', async () => {
    // Arrange
    showMilestones();
    await screen.findByText('No milestones yet.');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'New milestone' }));
    const form = screen.getByRole('form', { name: 'New milestone' });
    await userEvent.type(within(form).getByLabelText('Title'), 'Beta');
    await userEvent.type(within(form).getByLabelText('Description'), 'The first cut');
    await userEvent.type(within(form).getByLabelText('Due date'), '2027-01-15');
    await userEvent.keyboard('{Enter}');

    // Assert
    expect(await within(await screen.findByRole('list', { name: 'Milestones' })).findByText('Beta')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'New milestone' })).toBeNull();
    expect((await device.milestones.list('app')).map((each) => [each.title, each.description, each.dueDate])).toEqual([
      ['Beta', 'The first cut', '2027-01-15'],
    ]);
  });

  it('given a title another milestone has, ignoring case, when created, then it is refused under the title (AF-01)', async () => {
    // Arrange
    await device.milestones.create('app', { title: 'Beta' });
    showMilestones();
    await screen.findByRole('list', { name: 'Milestones' });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'New milestone' }));
    const form = screen.getByRole('form', { name: 'New milestone' });
    await userEvent.type(within(form).getByLabelText('Title'), 'BETA');
    await userEvent.click(within(form).getByRole('button', { name: 'Create milestone' }));

    // Assert
    const title = within(form).getByLabelText('Title');
    expect(await within(form).findByText(/Another milestone of this project already has this title/u)).toBeTruthy();
    expect(title.getAttribute('aria-invalid')).toBe('true');
    expect(await device.milestones.list('app')).toHaveLength(1);
  });

  it('given a milestone with an open issue, when closed, reopened and edited, then the list shows each, its issue unchanged (steps 2 and 3)', async () => {
    // Arrange
    const beta = await device.milestones.create('app', { title: 'Beta' });
    const login = await device.workItems.createIssue({ project: 'app', title: 'Fix the login', milestone: beta.id });
    showMilestones();
    await screen.findByRole('list', { name: 'Milestones' });

    // Act
    await userEvent.click(within(itemOf('Beta')).getByRole('button', { name: 'Close Beta' }));
    const closed = await within(itemOf('Beta')).findByText('Closed');
    await userEvent.click(within(itemOf('Beta')).getByRole('button', { name: 'Reopen Beta' }));
    await within(itemOf('Beta')).findByText('Open');
    await userEvent.click(within(itemOf('Beta')).getByRole('button', { name: 'Edit Beta' }));
    const form = screen.getByRole('form', { name: 'Edit milestone Beta' });
    await userEvent.clear(within(form).getByLabelText('Title'));
    await userEvent.type(within(form).getByLabelText('Title'), 'Beta 1');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    expect(closed).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Beta 1' })).toBeTruthy();
    expect(await device.workItems.task(login.id)).toMatchObject({ done: false, milestone: { title: 'Beta 1' } });
  });

  it('given a milestone on an issue, when Delete is confirmed, then it leaves the list and the issue; Cancel keeps it (AF-02)', async () => {
    // Arrange
    const beta = await device.milestones.create('app', { title: 'Beta' });
    const login = await device.workItems.createIssue({ project: 'app', title: 'Fix the login', milestone: beta.id });
    showMilestones();
    await screen.findByRole('list', { name: 'Milestones' });

    // Act
    await userEvent.click(within(itemOf('Beta')).getByRole('button', { name: 'Delete Beta' }));
    const asked = screen.getByRole('alertdialog', { name: 'Delete the milestone Beta?' });
    const cancel = within(asked).getByRole('button', { name: 'Cancel' });
    const focused = document.activeElement === cancel;
    await userEvent.keyboard('{Escape}');
    const kept = screen.queryByRole('list', { name: 'Milestones' }) !== null;
    await userEvent.click(within(itemOf('Beta')).getByRole('button', { name: 'Delete Beta' }));
    await userEvent.click(
      within(screen.getByRole('alertdialog', { name: 'Delete the milestone Beta?' })).getByRole('button', {
        name: 'Delete the milestone',
      }),
    );

    // Assert
    expect(focused).toBe(true);
    expect(kept).toBe(true);
    expect(asked.textContent).toContain('Restored, it goes back on none of them.');
    expect((await screen.findByRole('status')).textContent).toBe(
      'The milestone Beta is in the Trash, and no longer on its 1 issue.',
    );
    expect(screen.getByText('No milestones yet.')).toBeTruthy();
    expect((await device.workItems.task(login.id))?.milestone).toBeNull();
  });

  it('given the view open, when another device closes the milestone’s issue and a sync finishes, then its progress follows', async () => {
    // Arrange
    const beta = await device.milestones.create('app', { title: 'Beta' });
    const login = await device.workItems.createIssue({ project: 'app', title: 'Fix the login', milestone: beta.id });
    const sync = new FakeProjectsSync();
    showMilestones(sync);
    await within(await screen.findByRole('list', { name: 'Milestones' })).findByText('0 of 1 issue closed');

    // Act
    await device.workItems.closeIssue(login.id, 'Completed');
    sync.synced(new Date());

    // Assert
    expect(await within(itemOf('Beta')).findByText('1 of 1 issue closed')).toBeTruthy();
  });

  it('given a normal project, when its milestones are asked for, then it says milestones belong to issue projects, with the way back', async () => {
    // Arrange
    const store = createMilestonesStore({
      milestones: () => device.milestones,
      projects: () => device.projects,
      sync: null,
    });
    const onOpenBoard = vi.fn();
    render(<MilestonesScreen store={store} projectKey="inbox" onOpenBoard={onOpenBoard} />);

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Back to the board' }));

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(
      'This project holds tasks: milestones belong to issue projects.',
    );
    expect(onOpenBoard).toHaveBeenCalledOnce();
  });
});

describe('an issue’s milestone on its board (UC-65, FR-IS-08)', () => {
  it('given an issue project’s board, when shown, then it leads to its milestones; a normal project’s does not', async () => {
    // Arrange
    const { onOpenMilestones } = showBoard('app');

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Milestones' }));

    // Assert
    expect(onOpenMilestones).toHaveBeenCalledOnce();
  });

  it('given a normal project’s board, when shown, then it offers no milestones', async () => {
    // Act
    showBoard('inbox');

    // Assert
    await screen.findByRole('heading', { level: 1, name: 'Inbox' });
    expect(screen.queryByRole('button', { name: 'Milestones' })).toBeNull();
  });

  it('given open and closed milestones, when an issue is created with one, then only the open are offered, and its card shows it', async () => {
    // Arrange
    await device.milestones.create('app', { title: 'Beta' });
    const old = await device.milestones.create('app', { title: 'Old' });
    await device.milestones.close(old.id);
    await device.milestones.create('web', { title: 'Launch' });
    showBoard('app');

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'New issue' }));
    const form = screen.getByRole('form', { name: 'New issue' });
    await userEvent.type(within(form).getByLabelText('Title'), 'Fix the login');
    const picker = within(form).getByLabelText<HTMLSelectElement>('Milestone');
    await vi.waitFor(() => {
      expect(picker.disabled).toBe(false);
    });
    const offered = within(picker)
      .getAllByRole('option')
      .map((option) => option.textContent);
    await userEvent.selectOptions(picker, 'Beta');
    await userEvent.click(within(form).getByRole('button', { name: 'Create issue' }));

    // Assert
    expect(offered).toEqual(['No milestone', 'Beta']);
    const card = await screen.findByRole('article', { name: 'Fix the login' });
    expect(within(card).getByText('Milestone Beta')).toBeTruthy();
  });

  it('given an issue with a milestone since closed, when its detail opens, then the closed one stays picked and others can be picked or none', async () => {
    // Arrange
    const beta = await device.milestones.create('app', { title: 'Beta' });
    await device.milestones.create('app', { title: 'Launch' });
    const login = await device.workItems.createIssue({ project: 'app', title: 'Fix the login', milestone: beta.id });
    await device.milestones.close(beta.id);
    showBoard('app');

    // Act
    const card = await screen.findByRole('article', { name: 'Fix the login' });
    await userEvent.click(within(card).getByRole('button', { name: 'Fix the login' }));
    const dialog = await screen.findByRole('dialog', { name: 'Task Fix the login' });
    const picker = within(dialog).getByLabelText<HTMLSelectElement>('Milestone');
    await vi.waitFor(() => {
      expect(picker.disabled).toBe(false);
    });
    const offered = within(picker)
      .getAllByRole('option')
      .map((option) => option.textContent);
    const picked = picker.selectedOptions[0]?.textContent;
    await userEvent.selectOptions(picker, 'Launch');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await within(dialog).findByText('Saved.');
    const launch = (await device.workItems.task(login.id))?.milestone?.title;
    await userEvent.selectOptions(within(dialog).getByLabelText('Milestone'), 'No milestone');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await vi.waitFor(async () => {
      expect((await device.workItems.task(login.id))?.milestone).toBeNull();
    });

    // Assert
    expect(picked).toBe('Beta (closed)');
    expect(offered).toEqual(['No milestone', 'Launch', 'Beta (closed)']);
    expect(launch).toBe('Launch');
    expect(within(card).queryByText(/^Milestone /u)).toBeNull();
  });

  it('given an issue with a milestone, when another project is picked in its detail, then the milestone picker says it is left behind', async () => {
    // Arrange
    const beta = await device.milestones.create('app', { title: 'Beta' });
    await device.workItems.createIssue({ project: 'app', title: 'Fix the login', milestone: beta.id });
    showBoard('app');
    const card = await screen.findByRole('article', { name: 'Fix the login' });
    await userEvent.click(within(card).getByRole('button', { name: 'Fix the login' }));
    const dialog = await screen.findByRole('dialog', { name: 'Task Fix the login' });
    const project = within(dialog).getByLabelText<HTMLSelectElement>('Project');
    await vi.waitFor(() => {
      expect(project.disabled).toBe(false);
    });

    // Act
    await userEvent.selectOptions(project, 'Mosaic web (web)');

    // Assert
    const picker = within(dialog).getByLabelText<HTMLSelectElement>('Milestone');
    expect(picker.disabled).toBe(true);
    expect(picker.value).toBe('');
    expect(picker.getAttribute('aria-describedby')).not.toBeNull();
    expect(within(dialog).getByText('Moved to another project, the issue leaves its milestone behind.')).toBeTruthy();
  });
});

/** The classes of `element`. */
const classesOf = (element: Element) => [...element.classList];

describe('the look of the milestones', () => {
  it('given a milestone, when shown, then New milestone is the one main action and its own are quiet; asked to delete it, only what confirms is destructive', async () => {
    // Arrange
    await device.milestones.create('app', { title: 'Beta' });
    showMilestones();
    await screen.findByRole('list', { name: 'Milestones' });
    const rows = ['Edit Beta', 'Close Beta', 'Delete Beta'].map((name) => screen.getByRole('button', { name }));

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete Beta' }));

    // Assert
    expect(rows.map(classesOf)).toEqual([['button-quiet'], ['button-quiet'], ['button-quiet']]);
    expect([...document.querySelectorAll('.button-primary')].map(({ textContent }) => textContent)).toEqual([
      'New milestone',
    ]);
    const question = within(screen.getByRole('alertdialog'));
    expect(classesOf(question.getByRole('button', { name: 'Delete the milestone' }))).toEqual(['button-danger']);
    expect(document.querySelectorAll('.button-danger')).toHaveLength(1);
  });

  it('given none, or none read yet, when it says so, then it is a state line', async () => {
    // Act
    showMilestones();

    // Assert
    expect(classesOf(screen.getByText('Reading the milestones…'))).toEqual(['state-note']);
    expect(classesOf(await screen.findByText('No milestones yet.'))).toEqual(['state-note']);
  });
});
