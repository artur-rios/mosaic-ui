import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { FoundTask, TaskLinkState } from '../stores/task-link-store';
import { TaskLinkScreen } from './TaskLinkScreen';

// UC-37 on screen: a link to a task opens it. While it is looked for, it says so; found, its board opens with it;
// in the Trash, gone, or not to be looked for here, it says which.

const ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

function show(found: FoundTask, available = true) {
  const find = vi.fn<(id: string) => Promise<void>>(() => Promise.resolve());
  const onFound = vi.fn<(projectKey: string, taskId: string) => void>();
  const store = createStore<TaskLinkState>()(() => ({ available, found, find }));
  render(<TaskLinkScreen store={store} taskId={ID} onFound={onFound} />);
  return { find, onFound };
}

describe('TaskLinkScreen (UC-37)', () => {
  it('given a link, when it opens, then the task is looked for and that is said', () => {
    // Act
    const { find, onFound } = show({ state: 'finding' });

    // Assert
    expect(find).toHaveBeenCalledWith(ID);
    expect(screen.getByRole('status').textContent).toBe('Looking for the task…');
    expect(onFound).not.toHaveBeenCalled();
  });

  it('given the task found, when shown, then its board opens with it', () => {
    // Act
    const { onFound } = show({ state: 'open', taskId: ID, projectKey: 'home' });

    // Assert
    expect(onFound).toHaveBeenCalledWith('home', ID);
  });

  it.each([
    [{ state: 'trashed' } as const, 'This task is in the Trash: restore it from there to open it.'],
    [
      { state: 'gone' } as const,
      'This task is not on this device: it was deleted for good, or it has not synced here yet.',
    ],
    [{ state: 'unavailable' } as const, 'The task cannot be looked for right now. Try again.'],
  ])('given %o, when shown, then it says where the task is', (found, said) => {
    // Act
    const { onFound } = show(found);

    // Assert
    expect(screen.getByRole('heading', { name: 'Task' }).textContent).toBe('Task');
    expect(screen.getByRole('alert').textContent).toBe(said);
    expect(onFound).not.toHaveBeenCalled();
  });

  it('given no vault here, when shown, then it says tasks need one', () => {
    // Act
    show({ state: 'unavailable' }, false);

    // Assert
    expect(screen.getByText('Tasks need a vault: sign in to a server and create or unlock it.').tagName).toBe('P');
  });

  it('given nothing to show yet, when it says "Looking for the task…", then it is a state line', () => {
    // Act
    show({ state: 'finding' });

    // Assert
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('Looking for the task…');
    expect([...line.classList]).toContain('state-note');
  });

  it('given the screen, when shown, then it is a card with its steps in one rhythm', () => {
    // Act
    show({ state: 'gone' });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toEqual(
      expect.arrayContaining(['screen-steps', 'screen-card']),
    );
  });
});
