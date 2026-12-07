import type { TrashEntry } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { TrashState } from '../stores/trash-store';
import { TrashScreen } from './TrashScreen';

// UC-51 on screen: the Trash, each entry with its deletion date and days left (FR-TR-02), restoring one (FR-TR-03), and
// what came back, a name taken since numbered (AF-01).

const DELETED = new Date('2027-01-14T09:00:00.000Z');
const DAY = 86_400_000;

function entry(id: string, path: string, change: Partial<TrashEntry> = {}): TrashEntry {
  return {
    id,
    kind: 'note',
    path,
    trashedAt: DELETED,
    files: [path],
    folders: [],
    items: [{ itemId: id, kind: 'note', path }],
    ...change,
  };
}

/** The screen over a store fixed at `state`, its actions recorded, `daysLater` days after the deletion. */
function show(state: Partial<TrashState> = {}, daysLater = 0) {
  const actions = {
    load: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    restore: vi.fn<(id: string) => Promise<boolean>>(() => Promise.resolve(true)),
    forget: vi.fn<() => void>(),
  };
  const store = createStore<TrashState>()(() => ({
    available: true,
    entries: [],
    loadProblem: null,
    restoring: null,
    restored: null,
    restoreProblem: null,
    ...actions,
    ...state,
  }));
  render(<TrashScreen store={store} now={() => new Date(DELETED.getTime() + daysLater * DAY)} timeZone="UTC" />);
  return actions;
}

function rowOf(name: string) {
  return within(screen.getByRole('list', { name: 'Trash' })).getByRole('listitem', { name });
}

describe('TrashScreen (UC-51)', () => {
  it('given a note, a folder and a drawing in the Trash, when shown, then lists each with its deletion date, its days left and a way to restore it (step 1)', () => {
    // Arrange
    const actions = show({
      entries: [
        entry('f1', 'Work', {
          kind: 'folder',
          files: ['Work/a.md', 'Work/Sub/b.png'],
          folders: ['Work', 'Work/Sub'],
          trashedAt: new Date(DELETED.getTime() - DAY),
        }),
        entry('n1', 'Projects/Plan.md'),
        entry('d1', 'Sketch.excalidraw', { kind: 'drawing' }),
      ],
    });

    // Assert
    expect(actions.load).toHaveBeenCalledOnce();
    expect(screen.getByRole('heading', { name: 'Trash', level: 1 })).toBeTruthy();
    const rows = within(screen.getByRole('list', { name: 'Trash' })).getAllByRole('listitem');
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Work',
      'Projects/Plan.md',
      'Sketch.excalidraw',
    ]);
    expect(rowOf('Work').textContent).toContain('Folder with 2 files and 1 folder');
    expect(rowOf('Work').textContent).toContain('Deleted January 13, 2027');
    expect(rowOf('Work').textContent).toContain('29 days left');
    expect(rowOf('Projects/Plan.md').textContent).toContain('Note');
    expect(rowOf('Projects/Plan.md').textContent).toContain('Deleted January 14, 2027');
    expect(rowOf('Projects/Plan.md').textContent).toContain('30 days left');
    expect(rowOf('Sketch.excalidraw').textContent).toContain('Drawing');
    expect(within(rowOf('Work')).getByRole('button', { name: 'Restore Work' })).toHaveProperty('disabled', false);
  });

  it.each([
    [29, '1 day left'],
    [29.9, 'Purged today'],
    [30, 'Purged soon'],
    [45, 'Purged soon'],
  ])('given an entry %s days after its deletion, when shown, then says %s', (days, said) => {
    // Act
    show({ entries: [entry('n1', 'Plan.md')] }, days);

    // Assert
    expect(rowOf('Plan.md').textContent).toContain(said);
  });

  it('given an attachment and a folder with nothing else in it, when shown, then each says what it is', () => {
    // Act
    show({
      entries: [
        entry('a1', 'scan.png', { kind: 'attachment' }),
        entry('f1', 'Empty', { kind: 'folder', files: [], folders: ['Empty'] }),
      ],
    });

    // Assert
    expect(rowOf('scan.png').textContent).toContain('File');
    expect(rowOf('Empty').textContent).toContain('Empty folder');
  });

  it('given an empty Trash, when shown, then says so (step 1)', () => {
    // Act
    show({ entries: [] });

    // Assert
    expect(screen.getByText('The Trash is empty.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Trash' })).toBeNull();
  });

  it('given the Trash not read yet, when shown, then says it is reading it', () => {
    // Act
    show({ entries: null });

    // Assert
    expect(screen.getByRole('status').textContent).toContain('Reading the Trash…');
  });

  it('given an entry, when Restore is chosen, then it is restored, with no confirmation (step 2)', async () => {
    // Arrange
    const actions = show({ entries: [entry('n1', 'Plan.md'), entry('n2', 'Plan all.md')] });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Restore Plan.md' }));

    // Assert
    expect(actions.restore).toHaveBeenCalledExactlyOnceWith('n1');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('given an entry being restored, when shown, then no Restore can be chosen meanwhile', () => {
    // Act
    show({ entries: [entry('n1', 'Plan.md'), entry('n2', 'Idea.md')], restoring: 'n1' });

    // Assert
    expect(screen.getByRole('button', { name: 'Restore Plan.md' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Restore Idea.md' })).toHaveProperty('disabled', true);
  });

  it.each([
    [{ kind: 'note', from: 'Plan.md', path: 'Plan.md', files: 1, folders: 0, renamed: [] }, 'Restored “Plan.md”.'],
    [
      {
        kind: 'note',
        from: 'Plan.md',
        path: 'Plan 1.md',
        files: 1,
        folders: 0,
        renamed: [{ from: 'Plan.md', to: 'Plan 1.md' }],
      },
      'Restored “Plan.md” as “Plan 1.md”: a file named “Plan.md” is there now.',
    ],
    [
      { kind: 'folder', from: 'Work', path: 'Work', files: 2, folders: 2, renamed: [] },
      'Restored the folder “Work” with 2 files and 1 folder in it.',
    ],
    [
      {
        kind: 'folder',
        from: 'Work',
        path: 'Work',
        files: 1,
        folders: 1,
        renamed: [{ from: 'Work/Idea.md', to: 'Work/Idea 1.md' }],
      },
      'Restored the folder “Work” with 1 file in it. “Work/Idea.md” came back as “Work/Idea 1.md”: a file of that name is there now.',
    ],
    [
      { kind: 'folder', from: 'Empty', path: 'Empty', files: 0, folders: 1, renamed: [] },
      'Restored the folder “Empty”.',
    ],
  ])('given %j restored, when shown, then says %j (step 3, AF-01)', (restored, said) => {
    // Act
    show({ restored });

    // Assert
    expect(screen.getByRole('status').textContent).toContain(said);
  });

  it.each([
    [
      { kind: 'not-found' } as const,
      'That item is no longer in the Trash: it was restored or deleted for good meanwhile.',
    ],
    [{ kind: 'locked' } as const, "The vault's keys are not on this device: unlock the vault to restore."],
    [{ kind: 'unavailable' } as const, 'The Trash cannot be used right now.'],
  ])('given the restoring refused as %j, when shown, then says why', (problem, said) => {
    // Act
    show({ entries: [entry('n1', 'Plan.md')], restoreProblem: problem });

    // Assert
    expect(screen.getByRole('alert').textContent).toContain(said);
  });

  it('given the Trash could not be read, when shown, then says so and offers to try again', async () => {
    // Arrange
    const actions = show({ entries: null, loadProblem: { kind: 'unavailable' } });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    // Assert
    expect(screen.getByRole('alert').textContent).toContain('The Trash cannot be used right now.');
    expect(actions.load).toHaveBeenCalledTimes(2);
  });

  it('given no vault on this device, when shown, then says the Trash needs one', () => {
    // Act
    show({ available: false, entries: null });

    // Assert
    expect(screen.getByText('The Trash needs a vault: sign in to a server and create or unlock it.')).toBeTruthy();
  });
});
