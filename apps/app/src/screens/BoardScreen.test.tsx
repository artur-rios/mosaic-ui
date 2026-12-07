import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createBoardStore } from '../stores/board-store';
import { projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import { BoardScreen } from './BoardScreen';

// UC-28 step 4 on screen: the new project's board, its name, kind and key, and its columns first to last.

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
