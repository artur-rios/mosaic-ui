import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import { createProjectsStore, type ProjectsState } from '../stores/projects-store';
import { projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import { ProjectsScreen } from './ProjectsScreen';

// UC-28 on screen: the projects list with each project's kind, key and open work items (step 1, FR-PJ-09), the New
// project form with the kind, the name and the key suggested from it (step 2), its refusals saying why (AF-01 to AF-03),
// and the new project's board opened (step 4). UC-31: a project deleted here that another device changed meanwhile came
// back, which the list says, naming that device (FR-SY-27).

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice();
});

afterEach(() => {
  device.close();
});

function show() {
  const store = createProjectsStore({ projects: () => device.projects, sync: null });
  const onOpen = vi.fn<(key: string) => void>();
  render(<ProjectsScreen store={store} onOpen={onOpen} />);
  return { store, onOpen };
}

/** What a field's refusal says: the first text it is described by. */
function said(field: HTMLElement): string | null | undefined {
  const [first] = (field.getAttribute('aria-describedby') ?? '').split(' ');
  return document.getElementById(first ?? '')?.textContent;
}

async function openForm() {
  await userEvent.click(await screen.findByRole('button', { name: 'New project' }));
  return screen.getByRole('form', { name: 'New project' });
}

describe('ProjectsScreen', () => {
  it('given projects, when shown, then each is listed with its kind, key and open work items', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });

    // Act
    show();

    // Assert
    const list = await screen.findByRole('list', { name: 'Projects' });
    const app = within(list).getByRole('listitem', { name: 'Mosaic app' });
    expect(app.textContent).toContain('Issue project');
    expect(app.textContent).toContain('app');
    expect(app.textContent).toContain('0 open work items');
    expect(within(list).getByRole('listitem', { name: 'Home' }).textContent).toContain('Normal project');
  });

  it('given no project, when shown, then it says so and offers to create one', async () => {
    // Act
    show();

    // Assert
    expect(await screen.findByText('No projects yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New project' })).toBeTruthy();
  });

  it('given a name typed, when the key is untouched, then the key suggested from the name fills it', async () => {
    // Arrange
    show();
    const form = await openForm();

    // Act
    await userEvent.type(within(form).getByLabelText('Name'), 'Mosaic App');

    // Assert
    await expect.poll(() => within(form).getByLabelText<HTMLInputElement>('Key').value).toBe('mosaic-app');
  });

  it('given a key the User typed, when the name changes, then the key is kept', async () => {
    // Arrange
    show();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('Key'), 'app');

    // Act
    await userEvent.type(within(form).getByLabelText('Name'), 'Mosaic');

    // Assert
    expect(within(form).getByLabelText<HTMLInputElement>('Key').value).toBe('app');
  });

  it('given an issue project filled in, when created, then its board opens and it is listed as an issue project', async () => {
    // Arrange
    const { onOpen } = show();
    const form = await openForm();
    await userEvent.click(within(form).getByRole('radio', { name: 'Issue project' }));
    await userEvent.type(within(form).getByLabelText('Name'), 'Mosaic app');
    await userEvent.clear(within(form).getByLabelText('Key'));
    await userEvent.type(within(form).getByLabelText('Key'), 'app');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Create project' }));

    // Assert
    await expect.poll(() => onOpen.mock.calls).toEqual([['app']]);
    expect((await device.projects.list()).map(({ kind, key }) => `${kind}/${key}`)).toEqual(['Issue/app']);
  });

  it('given no name, when created, then the name field says one is needed (AF-01)', async () => {
    // Arrange
    const { onOpen } = show();
    const form = await openForm();

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Create project' }));

    // Assert
    const name = within(form).getByLabelText('Name');
    await expect.poll(() => name.getAttribute('aria-invalid')).toBe('true');
    expect(said(name)).toBe('A project needs a name.');
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('given a name another project has in other letters case, when created, then the name field says it is taken (AF-02)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    show();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'HOME');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Create project' }));

    // Assert
    await expect.poll(() => within(form).getByLabelText('Name').getAttribute('aria-invalid')).toBe('true');
    expect(said(within(form).getByLabelText('Name'))).toBe(
      'Another project already has this name (names are compared ignoring case).',
    );
  });

  it.each([
    ['My App', 'A project key has only lowercase letters'],
    ['home', 'Another project already has this key.'],
    ['a-very-long-project-key', 'A project key has at most 20 characters.'],
  ])('given the key %j, when created, then the key field says why it is refused (AF-03)', async (key, message) => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    show();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Office');
    await userEvent.clear(within(form).getByLabelText('Key'));
    await userEvent.type(within(form).getByLabelText('Key'), key);

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Create project' }));

    // Assert
    const field = within(form).getByLabelText('Key');
    await expect.poll(() => field.getAttribute('aria-invalid')).toBe('true');
    expect(said(field)).toContain(message);
  });

  it('given a refusal of the device, when shown, then it is said as an alert', () => {
    // Arrange
    const store = createStore<ProjectsState>()(() => ({
      available: true,
      projects: [],
      loadProblem: null,
      creating: false,
      createProblem: { field: null, message: 'An agent device cannot create projects. Use a full device.' },
      load: () => Promise.resolve(),
      suggestKey: () => Promise.resolve(''),
      create: () => Promise.resolve(null),
      cameBack: [],
      clearCameBack: () => undefined,
      forget: () => undefined,
    }));

    // Act
    render(<ProjectsScreen store={store} onOpen={() => undefined} />);

    // Assert
    expect(screen.getByRole('alert').textContent).toContain(
      'An agent device cannot create projects. Use a full device.',
    );
  });

  it('given no vault, when shown, then it says projects need one', () => {
    // Act
    render(<ProjectsScreen store={createProjectsStore({ projects: null, sync: null })} onOpen={() => undefined} />);

    // Assert
    expect(screen.getByText('Projects need a vault: sign in to a server and create or unlock it.')).toBeTruthy();
  });
});

describe('ProjectsScreen and projects that came back (UC-31, FR-SY-27)', () => {
  it.each([
    [
      [{ name: 'Home', by: 'Phone' }],
      '“Home” came back from the Trash: Phone changed it before the deletion reached it.',
    ],
    [
      [
        { name: 'Home', by: 'Phone' },
        { name: 'Work', by: 'Laptop' },
      ],
      '2 projects came back from the Trash: another device changed them before the deletion reached it.',
    ],
  ])('given %j came back, when shown, then it says so; dismissed, it is gone', async (cameBack, text) => {
    // Arrange
    const clearCameBack = vi.fn();
    const store = createStore<ProjectsState>()(() => ({
      available: true,
      projects: [],
      loadProblem: null,
      creating: false,
      createProblem: null,
      load: () => Promise.resolve(),
      suggestKey: () => Promise.resolve(''),
      create: () => Promise.resolve(null),
      cameBack,
      clearCameBack,
      forget: () => undefined,
    }));
    render(<ProjectsScreen store={store} onOpen={() => undefined} />);

    // Act
    const notice = screen.getByRole('status', { name: 'Came back' });
    await userEvent.click(within(notice).getByRole('button', { name: 'Dismiss' }));

    // Assert
    expect(notice.textContent).toContain(text);
    expect(clearCameBack).toHaveBeenCalledOnce();
  });
});

describe('ProjectsScreen counting tasks (UC-32)', () => {
  it('given open tasks in a project, when shown, then it says how many, in the singular for one', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.projects.create({ kind: 'Normal', name: 'Work' });
    await device.workItems.createTask({ project: 'home', title: 'Paint' });
    await device.workItems.createTask({ project: 'work', title: 'Plan' });
    await device.workItems.createTask({ project: 'work', title: 'Review' });

    // Act
    show();

    // Assert
    const list = await screen.findByRole('list', { name: 'Projects' });
    expect(within(list).getByRole('listitem', { name: 'Home' }).textContent).toContain('1 open work item');
    expect(within(list).getByRole('listitem', { name: 'Work' }).textContent).toContain('2 open work items');
  });
});

describe('the look of the projects', () => {
  it('given projects, when shown, then New project is the one main action; its form open, the form is a card with one to submit', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    show();
    const before = [...(await screen.findByRole('button', { name: 'New project' })).classList];

    // Act
    const form = await openForm();

    // Assert
    expect(before).toEqual(['button-primary']);
    expect([...form.classList]).toEqual(['project-form', 'card']);
    expect(document.querySelectorAll('.button-primary')).toHaveLength(0);
  });

  it('given no project, or none read yet, when it says so, then it is a state line', async () => {
    // Act
    show();

    // Assert
    expect([...screen.getByText('Reading the projects…').classList]).toEqual(['state-note']);
    expect([...(await screen.findByText('No projects yet.')).classList]).toEqual(['state-note']);
  });
});
