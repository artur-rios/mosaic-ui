import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createBoardStore } from '../stores/board-store';
import { createCommentsStore } from '../stores/comments-store';
import { createHistoryStore } from '../stores/history-store';
import { createMilestonesStore } from '../stores/milestones-store';
import { createTaskEditStore } from '../stores/task-edit-store';
import { projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import { BoardScreen } from './BoardScreen';
import { HistoryPanel } from './HistoryPanel';
import { MilestonesScreen } from './MilestonesScreen';

// UC-69 on screen over real records: a task's History opens from its detail, an issue's lists its comments' changes,
// a project's from its board, a view's from its view bar and a milestone's from its list (step 1); Undo, a button named
// for its entry, reverses the change on the board (steps 2 and 3); a field changed since is asked about, Cancel keeping
// it and Restore anyway restoring it (AF-01); undoing a creation asks first.

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice({ history: true });
  await device.makeInbox();
  await device.projects.create({ kind: 'Normal', name: 'Home' });
});

afterEach(() => {
  device.close();
});

function review() {
  if (device.review === null) {
    throw new Error('no history');
  }
  return device.review;
}

/** The board of `projectKey` with its task detail, and the history panel the app shows over it. */
function showBoard(projectKey: string) {
  const store = createBoardStore({
    projects: () => device.projects,
    workItems: () => device.workItems,
    views: () => device.views,
    milestones: () => device.milestones,
    sync: null,
  });
  const editing = createTaskEditStore({
    workItems: () => device.workItems,
    notes: () => device.notes,
    projects: () => device.projects,
    sync: null,
    onChanged: () => void store.getState().refresh(),
    onDeleted: () => void store.getState().refresh(),
  });
  const comments = createCommentsStore({ comments: () => device.comments, sync: null });
  const history = createHistoryStore({
    history: review,
    projects: () => device.projects,
    sync: null,
    onChanged: () => {
      void store.getState().refresh();
      const open = editing.getState().task;
      if (open !== null) {
        void editing.getState().open(open.id);
      }
    },
  });
  const router = createMemoryRouter([
    {
      path: '*',
      element: (
        <>
          <BoardScreen
            store={store}
            taskEditStore={editing}
            commentsStore={comments}
            historyStore={history}
            projectKey={projectKey}
          />
          <HistoryPanel store={history} />
        </>
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  return { store, editing, history };
}

async function openTask(title: string) {
  const card = await screen.findByRole('article', { name: title });
  await userEvent.click(within(card).getByRole('button', { name: title }));
  return screen.findByRole('dialog', { name: `Task ${title}` });
}

async function panel(title: string) {
  return screen.findByRole('dialog', { name: `History of “${title}”` });
}

describe("an item's history on screen", () => {
  it('given a task renamed, when its History is opened from its detail and the rename undone, then its old title is back on the board', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint' });
    await device.workItems.editTask(task.id, { title: 'Paint the hall' });
    showBoard('home');
    const detail = await openTask('Paint the hall');

    // Act
    await userEvent.click(within(detail).getByRole('button', { name: 'History of Paint the hall' }));
    const history = await panel('Paint the hall');
    const entries = within(history).getByRole('list', { name: 'Changes, newest first' });
    const rename = (await review().itemHistory(task.id)).entries.find((entry) => entry.action === 'changed');
    await userEvent.click(
      within(entries).getByRole('button', {
        name: new RegExp(`^Undo Changed Title by This laptop .*\\(${rename?.id.slice(0, 8) ?? ''}\\)$`, 'u'),
      }),
    );

    // Assert
    expect((await within(history).findByRole('status')).textContent).toMatch(
      /^Undid “Changed Title by This laptop at /u,
    );
    expect(await screen.findByRole('article', { name: 'Paint' })).toBeDefined();
    const now = (await review().itemHistory(task.id)).entries[0];
    expect(now?.undoes).toBe(rename?.id);
    expect(await within(history).findByText(/^Undone by This laptop \(this device\)/u)).toBeDefined();
  });

  it('given a field changed since, when the earlier change is undone, then it is asked about, Cancel keeps it and Restore anyway restores it (AF-01)', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint' });
    await device.workItems.editTask(task.id, { title: 'Paint the hall' });
    await device.workItems.editTask(task.id, { title: 'Paint the whole hall' });
    const first = (await review().itemHistory(task.id)).entries.find(
      (entry) => entry.changes[0]?.new === 'Paint the hall',
    );
    const { history } = showBoard('home');
    await history.getState().open({ kind: 'item', id: task.id, title: 'Paint the whole hall' });
    const dialog = await panel('Paint the whole hall');
    const undo = () =>
      within(dialog).getByRole('button', { name: new RegExp(`\\(${first?.id.slice(0, 8) ?? ''}\\)$`, 'u') });

    // Act
    await userEvent.click(undo());
    const question = await screen.findByRole('alertdialog', { name: 'Changed since this change' });
    const row = within(question).getByRole('row', { name: 'Title Paint the whole hall Paint' });
    await userEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
    const kept = (await device.workItems.task(task.id))?.title;
    await userEvent.click(undo());
    await userEvent.click(
      within(await screen.findByRole('alertdialog', { name: 'Changed since this change' })).getByRole('button', {
        name: 'Restore anyway',
      }),
    );

    // Assert
    expect(first?.changes[0]?.new).toBe('Paint the hall');
    expect(row).toBeDefined();
    expect(kept).toBe('Paint the whole hall');
    expect(await screen.findByRole('article', { name: 'Paint' })).toBeDefined();
  });

  it("given a task's creation, when undone, then its deletion is confirmed first, and it goes to the Trash", async () => {
    // Arrange
    await device.workItems.createTask({ project: 'home', title: 'Paint' });
    showBoard('home');
    const detail = await openTask('Paint');
    await userEvent.click(within(detail).getByRole('button', { name: 'History of Paint' }));
    const history = await panel('Paint');

    // Act
    await userEvent.click(within(history).getByRole('button', { name: /^Undo Created by This laptop/u }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Undoing this change deletes the task “Paint”' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));

    // Assert
    expect((await within(history).findByRole('status')).textContent).toMatch(/^Undid “Created by This laptop/u);
    expect(screen.queryByRole('article', { name: 'Paint' })).toBeNull();
    expect((await device.workItems.tasks('home')).length).toBe(0);
  });

  it("given an issue with a comment, when its history is opened, then the comment's change is listed with its own, saying which comment", async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    await device.comments.add(issue.id, 'It fails on Safari.');
    showBoard('app');
    const detail = await openTask('Fix the login');

    // Act
    await userEvent.click(within(detail).getByRole('button', { name: 'History of Fix the login' }));
    const history = await panel('Fix the login');

    // Assert
    const entries = within(within(history).getByRole('list', { name: 'Changes, newest first' }))
      .getAllByRole('listitem')
      .filter((item) => item.classList.contains('history-entry'));
    expect(entries[0]?.textContent).toContain('Created the comment “It fails on Safari.”');
    expect(entries).toHaveLength(2);
  });

  it('given a project and its view, when their History is opened from the board, then each lists its own changes', async () => {
    // Arrange
    await device.projects.rename('home', { name: 'House' });
    showBoard('home');

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'History of the project House' }));
    const project = await panel('House');
    const projectText = project.textContent;
    await userEvent.click(within(project).getByRole('button', { name: 'Close' }));
    await userEvent.click(screen.getByRole('button', { name: 'View history, Board' }));
    const view = await panel('Board');

    // Assert
    expect(projectText).toContain('Name: Home → House');
    expect(view.textContent).toContain('Created by This laptop');
  });

  it('given a milestone, when its History is opened from the milestones, then it lists its creation', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await device.milestones.create('app', { title: 'Beta' });
    const store = createMilestonesStore({
      milestones: () => device.milestones,
      projects: () => device.projects,
      sync: null,
    });
    const history = createHistoryStore({ history: review, projects: () => device.projects, sync: null });
    const router = createMemoryRouter([
      {
        path: '*',
        element: (
          <>
            <MilestonesScreen store={store} projectKey="app" historyStore={history} />
            <HistoryPanel store={history} />
          </>
        ),
      },
    ]);
    render(<RouterProvider router={router} />);

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'History of Beta' }));
    const dialog = await panel('Beta');

    // Assert
    expect(await within(dialog).findByText('Title: none → Beta')).toBeDefined();
  });
});
