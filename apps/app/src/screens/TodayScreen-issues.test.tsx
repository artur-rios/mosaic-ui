import type { Task, TodayView } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { HomeState } from '../stores/home-store';
import { createTaskStore } from '../stores/task-store';
import { projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import type { TodayState } from '../stores/today-store';
import { VAULT_HOME_PATH } from './paths';
import { TodayScreen } from './TodayScreen';

// UC-61 on the Today dashboard: New task opens the task form for no project, the Inbox's, which becomes the issue form
// when an issue project is picked and creates an issue there, saying where it went (step 1); the issues listed show
// their reference across projects, app#12, or that they are drafts with no number yet (step 4, FR-IS-03).

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice();
  await device.makeInbox();
});

afterEach(() => {
  device.close();
});

const APP = {
  id: 'p3',
  kind: 'Issue' as const,
  name: 'Mosaic app',
  key: 'app',
  contentKeyId: 'k3',
  inbox: false,
  createdAt: 0,
  openWorkItems: 2,
};

function issue(id: string, title: string, number: number | null): Task {
  return { id, title, kind: 'Issue', number, dueDate: '2026-12-12', dueTime: null } as Task;
}

const VIEW: TodayView = {
  date: '2026-12-12',
  due: [
    { task: issue('i1', 'Fix the login', 12), project: APP, overdue: false },
    { task: issue('i2', 'Add dark mode', null), project: APP, overdue: false },
  ],
  planned: [],
  suggestions: [],
  recentNotes: [],
  pinnedNotes: [],
  milestones: [],
};

function show(view: TodayView = VIEW) {
  const load = vi.fn(() => Promise.resolve());
  const store = createStore<TodayState>()(() => ({
    available: true,
    view,
    loadProblem: null,
    load,
    checkDay: vi.fn(),
    watchDay: vi.fn(() => vi.fn()),
    refresh: vi.fn(() => Promise.resolve()),
    planning: null,
    planProblem: null,
    setPlanned: vi.fn(() => Promise.resolve(true)),
    forget: vi.fn(),
  }));
  const home = createStore<HomeState>()(() => ({
    server: { state: 'reachable', url: 'https://api.example.com', version: '1.0.0' },
    localData: { state: 'ready', schemaVersion: 11 },
    checkServer: vi.fn(() => Promise.resolve()),
    openLocalData: () => Promise.resolve(),
  }));
  const tasks = createTaskStore({
    workItems: () => device.workItems,
    notes: () => device.notes,
    projects: () => device.projects,
  });
  const onOpenProject = vi.fn<(key: string) => void>();
  const router = createMemoryRouter(
    [
      {
        path: VAULT_HOME_PATH,
        element: (
          <TodayScreen
            store={store}
            home={home}
            version="0.1.0"
            onOpenNote={vi.fn()}
            onNewNote={vi.fn()}
            tasks={tasks}
            onOpenProject={onOpenProject}
          />
        ),
      },
    ],
    { initialEntries: [VAULT_HOME_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { onOpenProject };
}

describe('TodayScreen creating a work item (UC-32, UC-61 step 1)', () => {
  it('given New task, when the form opens, then it is for the Inbox, a task', async () => {
    // Arrange
    show();

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'New task' }));

    // Assert
    const form = screen.getByRole('form', { name: 'New task' });
    await expect
      .poll(() => within(form).getByLabelText<HTMLSelectElement>('Project').selectedOptions[0]?.textContent)
      .toBe('Inbox (inbox)');
  });

  it('given an issue project picked, when the form is filled in and created, then an issue is created there, said where it went', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const { onOpenProject } = show();
    await userEvent.click(await screen.findByRole('button', { name: 'New task' }));
    const form = screen.getByRole('form', { name: 'New task' });
    await expect.poll(() => within(form).getAllByRole('option').length).toBe(2);

    // Act
    await userEvent.selectOptions(within(form).getByLabelText('Project'), 'Mosaic app (app)');
    const issueForm = screen.getByRole('form', { name: 'New issue' });
    await userEvent.type(within(issueForm).getByLabelText('Title'), 'Fix the login');
    await userEvent.type(within(issueForm).getByLabelText('Labels'), 'bug');
    await userEvent.click(within(issueForm).getByRole('button', { name: 'Create issue' }));

    // Assert
    const status = await screen.findByText(/The issue is in Mosaic app, column To do\./u);
    expect(screen.queryByRole('form', { name: 'New issue' })).toBeNull();
    expect((await device.workItems.tasks('app')).map((made) => [made.kind, made.title, made.tags])).toEqual([
      ['Issue', 'Fix the login', ['bug']],
    ]);
    await userEvent.click(within(status).getByRole('button', { name: 'Open Mosaic app' }));
    expect(onOpenProject).toHaveBeenCalledWith('app');
  });

  it('given the form open, when cancelled, then nothing is created', async () => {
    // Arrange
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'New task' }));

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull();
    expect(screen.getByRole('button', { name: 'New task' })).toBeTruthy();
    expect(await device.workItems.tasks()).toEqual([]);
  });
});

describe('TodayScreen listing issues (UC-61 step 4, FR-IS-03)', () => {
  it('given issues due today, when listed, then each shows its reference across projects, or that it is a draft', async () => {
    // Act
    show();

    // Assert
    const due = await screen.findByRole('region', { name: 'Due today and overdue' });
    const links = within(due).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('aria-label'))).toEqual([
      'Fix the login, Mosaic app, app#12, due 2026-12-12',
      'Add dark mode, Mosaic app, Draft — no number yet, due 2026-12-12',
    ]);
    expect(within(due).getByText('Mosaic app · app#12 · due 2026-12-12')).toBeTruthy();
  });
});

describe('the look of New task', () => {
  it('given the dashboard, when shown, then New task is its one primary button, and its form’s own submit after it', async () => {
    // Arrange
    show();
    const button = await screen.findByRole('button', { name: 'New task' });
    const before = [...document.querySelectorAll('.button-primary, button[type="submit"]')];

    // Act
    await userEvent.click(button);

    // Assert
    expect(before).toEqual([button]);
    expect(document.querySelectorAll('.button-primary')).toHaveLength(0);
    expect(screen.getByRole('form', { name: 'New task' }).querySelectorAll('button[type="submit"]')).toHaveLength(1);
  });
});
