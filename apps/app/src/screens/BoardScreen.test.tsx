import { changeRecord } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import { createBoardStore, type BoardState } from '../stores/board-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import { BoardScreen } from './BoardScreen';

// UC-28 step 4 on screen: the new project's board, its name, kind and key, and its columns first to last. UC-29: Rename
// in the board's header opens a form with the project's name and key, each refusal said by its field (AF-01, AF-02);
// when the project's key changes, here or on another device, the board follows it to its new address.

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice();
});

afterEach(() => {
  device.close();
});

function show(projectKey: string) {
  render(
    <BoardScreen store={createBoardStore({ projects: () => device.projects, sync: null })} projectKey={projectKey} />,
  );
}

describe('BoardScreen', () => {
  it('given a normal project, when its board is shown, then its columns are To do, Doing and Done', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });

    // Act
    show('home');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Home', level: 1 })).toBeTruthy();
    const columns = screen.getByRole('list', { name: 'Board' });
    expect(
      within(columns)
        .getAllByRole('listitem')
        .map((column) => column.getAttribute('aria-label')),
    ).toEqual(['To do', 'Doing', 'Done']);
    expect(screen.getByText('Normal project · home')).toBeTruthy();
  });

  it('given an issue project, when its board is shown, then its columns are To do, Doing and Closed', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });

    // Act
    show('app');

    // Assert
    const columns = await screen.findByRole('list', { name: 'Board' });
    expect(
      within(columns)
        .getAllByRole('listitem')
        .map((column) => column.getAttribute('aria-label')),
    ).toEqual(['To do', 'Doing', 'Closed']);
    expect(screen.getByText('Issue project · app')).toBeTruthy();
  });

  it('given no project with the key, when shown, then it says there is none', async () => {
    // Act
    show('nothing');

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe('There is no project with the key “nothing”.');
  });
});

/** What a field's refusal says: the text it is described by. */
function said(field: HTMLElement): string | null | undefined {
  const [first] = (field.getAttribute('aria-describedby') ?? '').split(' ');
  return document.getElementById(first ?? '')?.textContent;
}

function showRenaming(projectKey: string, sync: FakeProjectsSync | null = null) {
  const store = createBoardStore({ projects: () => device.projects, sync });
  const onKeyChanged = vi.fn<(key: string) => void>();
  const view = render(<BoardScreen store={store} projectKey={projectKey} onKeyChanged={onKeyChanged} />);
  return { store, onKeyChanged, view };
}

async function openRename() {
  await userEvent.click(await screen.findByRole('button', { name: 'Rename' }));
  return screen.getByRole('form', { name: 'Rename project' });
}

describe('BoardScreen renaming its project (UC-29)', () => {
  it("given a board, when Rename is chosen, then a form holds the project's name and key", async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showRenaming('home');

    // Act
    const form = await openRename();

    // Assert
    expect(within(form).getByLabelText<HTMLInputElement>('Name').value).toBe('Home');
    expect(within(form).getByLabelText<HTMLInputElement>('Key').value).toBe('home');
  });

  it('given the form filled in with a new name and key, when saved, then the board shows both and follows the new key', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const { onKeyChanged } = showRenaming('home');
    const form = await openRename();
    await userEvent.clear(within(form).getByLabelText('Name'));
    await userEvent.type(within(form).getByLabelText('Name'), 'House');
    await userEvent.clear(within(form).getByLabelText('Key'));
    await userEvent.type(within(form).getByLabelText('Key'), 'house');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    expect(await screen.findByRole('heading', { name: 'House', level: 1 })).toBeTruthy();
    expect(screen.getByText('Normal project · house')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Rename project' })).toBeNull();
    await expect.poll(() => onKeyChanged.mock.calls).toEqual([['house']]);
  });

  it('given only the name changed, when saved, then the board stays at its key', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const { onKeyChanged } = showRenaming('home');
    const form = await openRename();
    await userEvent.type(within(form).getByLabelText('Name'), ' office');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    expect(await screen.findByRole('heading', { name: 'Home office', level: 1 })).toBeTruthy();
    expect(onKeyChanged).not.toHaveBeenCalled();
  });

  it('given no name, when saved, then the name field says one is needed and nothing changes (AF-01)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showRenaming('home');
    const form = await openRename();
    await userEvent.clear(within(form).getByLabelText('Name'));

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    const name = within(form).getByLabelText('Name');
    await expect.poll(() => name.getAttribute('aria-invalid')).toBe('true');
    expect(said(name)).toBe('A project needs a name.');
    expect(screen.getByRole('heading', { name: 'Home', level: 1 })).toBeTruthy();
  });

  it('given a key another project has, when saved, then the key field says it is taken (AF-02)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.projects.create({ kind: 'Normal', name: 'Office' });
    showRenaming('home');
    const form = await openRename();
    await userEvent.clear(within(form).getByLabelText('Key'));
    await userEvent.type(within(form).getByLabelText('Key'), 'office');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    const key = within(form).getByLabelText('Key');
    await expect.poll(() => key.getAttribute('aria-invalid')).toBe('true');
    expect(said(key)).toBe('Another project already has this key.');
    expect(within(form).getByLabelText('Name').getAttribute('aria-invalid')).toBeNull();
  });

  it('given a refusal said, when the form is cancelled and opened again, then it holds the project as it is, with no refusal', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showRenaming('home');
    let form = await openRename();
    await userEvent.clear(within(form).getByLabelText('Name'));
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await expect.poll(() => within(form).getByLabelText('Name').getAttribute('aria-invalid')).toBe('true');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    form = await openRename();

    // Assert
    expect(within(form).getByLabelText<HTMLInputElement>('Name').value).toBe('Home');
    expect(within(form).getByLabelText('Name').getAttribute('aria-invalid')).toBeNull();
  });

  it('given a board open, when another device gives its project another key and a sync finishes, then the board follows the new key', async () => {
    // Arrange
    const created = await device.projects.create({ kind: 'Normal', name: 'Home' });
    const sync = new FakeProjectsSync();
    const { onKeyChanged } = showRenaming('home', sync);
    await screen.findByRole('heading', { name: 'Home', level: 1 });
    const item = await device.engine.item(created.id);
    await device.engine.save({
      itemId: created.id,
      kind: 'project',
      name: 'project',
      contentKeyId: created.contentKeyId,
      body: changeRecord(item?.body ?? new Uint8Array(), { name: 'House', key: 'house' }, Date.now()),
    });

    // Act
    sync.synced(new Date('2026-12-07T10:00:00.000Z'));

    // Assert
    expect(await screen.findByRole('heading', { name: 'House', level: 1 })).toBeTruthy();
    await expect.poll(() => onKeyChanged.mock.calls).toEqual([['house']]);
  });

  it('given another board opened, when the address changes to it, then the board does not follow back to the one before', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.projects.create({ kind: 'Normal', name: 'Office' });
    const { store, onKeyChanged, view } = showRenaming('home');
    await screen.findByRole('heading', { name: 'Home', level: 1 });

    // Act
    view.rerender(<BoardScreen store={store} projectKey="office" onKeyChanged={onKeyChanged} />);

    // Assert
    expect(await screen.findByRole('heading', { name: 'Office', level: 1 })).toBeTruthy();
    expect(onKeyChanged).not.toHaveBeenCalled();
  });

  it('given a refusal of the device, when the form is open, then it says it as an alert', async () => {
    // Arrange
    const store = createStore<BoardState>()(() => ({
      available: true,
      opened: 'home',
      board: {
        project: {
          id: 'p',
          kind: 'Normal',
          name: 'Home',
          key: 'home',
          inbox: false,
          contentKeyId: 'k',
          createdAt: 1,
          openWorkItems: 0,
        },
        view: { id: 'v', name: 'Board', type: 'Board' },
        columns: [],
      },
      problem: null,
      renaming: false,
      renameProblem: { field: null, message: 'An agent device cannot rename projects. Use a full device.' },
      open: () => Promise.resolve(),
      rename: () => Promise.resolve(null),
      clearRenameProblem: () => undefined,
      forget: () => undefined,
    }));
    render(<BoardScreen store={store} projectKey="home" />);

    // Act
    const form = await openRename();

    // Assert
    expect(within(form).getByRole('alert').textContent).toBe(
      'An agent device cannot rename projects. Use a full device.',
    );
  });
});
