import type { TrashEntry } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { TrashState } from '../stores/trash-store';
import { describeDeleted, describeRestored, TrashScreen } from './TrashScreen';

// UC-51 on screen: the Trash, each entry with its deletion date and days left (FR-TR-02), restoring one (FR-TR-03), and
// what came back, a name taken since numbered (AF-01). UC-31: a project deleted with its board is one entry, restored
// under a numbered name or key when they were taken, and deleted permanently whole.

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
    restore: vi.fn<(id: string, project?: string) => Promise<boolean>>(() => Promise.resolve(true)),
    cancelPicking: vi.fn<() => void>(),
    deletePermanently: vi.fn<(id: string) => Promise<boolean>>(() => Promise.resolve(true)),
    emptyTrash: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
    forget: vi.fn<() => void>(),
  };
  const store = createStore<TrashState>()(() => ({
    available: true,
    entries: [],
    loadProblem: null,
    restoring: null,
    restored: null,
    restoreProblem: null,
    picking: null,
    deleting: null,
    deleted: null,
    emptied: null,
    deleteProblem: null,
    restoredElsewhere: [],
    ...actions,
    ...state,
  }));
  render(<TrashScreen store={store} now={() => new Date(DELETED.getTime() + daysLater * DAY)} timeZone="UTC" />);
  return actions;
}

const TASK_FLAGS = { issue: false, withProject: false, needsProject: false };
const RESTORED_FLAGS = { issue: false, projectRestored: false, moved: false };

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
    [29.9, 'Last day'],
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

describe('TrashScreen deleting permanently (UC-52)', () => {
  it('given an entry, when Delete permanently is chosen, then it asks first, and Cancel deletes nothing', async () => {
    // Arrange
    const actions = show({ entries: [entry('n1', 'Plan.md')] });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete Plan.md permanently' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete “Plan.md” permanently?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(dialog.textContent).toContain('It is deleted from every device, and cannot be restored.');
    expect(actions.deletePermanently).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('given an entry, when its deletion is confirmed, then it is deleted permanently (step 2)', async () => {
    // Arrange
    const actions = show({ entries: [entry('n1', 'Plan.md'), entry('n2', 'Idea.md')] });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete Plan.md permanently' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));

    // Assert
    expect(actions.deletePermanently).toHaveBeenCalledExactlyOnceWith('n1');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('given a folder entry, when Delete permanently is chosen, then the question says everything in it goes too', async () => {
    // Arrange
    show({
      entries: [entry('f1', 'Work', { kind: 'folder', files: ['Work/a.md', 'Work/b.md'], folders: ['Work'] })],
    });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete Work permanently' }));

    // Assert
    expect(screen.getByRole('alertdialog', { name: 'Delete the folder “Work” permanently?' }).textContent).toContain(
      'The 2 files in it go with it. It is deleted from every device, and cannot be restored.',
    );
  });

  it('given entries, when Empty the Trash is chosen and confirmed, then every entry is deleted permanently', async () => {
    // Arrange
    const actions = show({ entries: [entry('n1', 'Plan.md'), entry('n2', 'Idea.md')] });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Empty the Trash' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Empty the Trash?' });
    const text = dialog.textContent;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Empty the Trash' }));

    // Assert
    expect(text).toContain('The 2 items in it are deleted from every device, and cannot be restored.');
    expect(actions.emptyTrash).toHaveBeenCalledOnce();
  });

  it('given an empty Trash, when shown, then it cannot be emptied', () => {
    // Act
    show({ entries: [] });

    // Assert
    expect(screen.queryByRole('button', { name: 'Empty the Trash' })).toBeNull();
  });

  it('given a deletion running, when shown, then nothing else can be restored or deleted meanwhile', () => {
    // Act
    show({ entries: [entry('n1', 'Plan.md')], deleting: 'all' });

    // Assert
    expect(screen.getByRole('button', { name: 'Restore Plan.md' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Delete Plan.md permanently' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Empty the Trash' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('status').textContent).toContain('Deleting…');
  });

  it.each([
    [{ deleted: { kind: 'note', path: 'Plan.md', files: 1, folders: 0 } }, 'Deleted “Plan.md” permanently.'],
    [
      { deleted: { kind: 'folder', path: 'Work', files: 2, folders: 2 } },
      'Deleted the folder “Work” with 2 files and 1 folder in it permanently.',
    ],
    [{ emptied: { entries: 3 } }, 'Emptied the Trash: 3 items deleted permanently.'],
    [{ emptied: { entries: 1 } }, 'Emptied the Trash: 1 item deleted permanently.'],
    [{ restoredElsewhere: ['Plan.md'] }, '“Plan.md” was restored on another device before it was deleted: it is back.'],
    [
      { restoredElsewhere: ['Plan.md', 'Idea.md'] },
      '2 items were restored on another device before they were deleted: they are back.',
    ],
  ])('given %j, when shown, then says %j', (state, said) => {
    // Act
    show({ entries: [], ...state });

    // Assert
    expect(screen.getByRole('status').textContent).toContain(said);
  });

  it.each([
    [
      { kind: 'not-found' } as const,
      'That item is no longer in the Trash: it was restored or deleted for good meanwhile.',
    ],
    [{ kind: 'locked' } as const, "The vault's keys are not on this device: unlock the vault to delete."],
    [{ kind: 'unavailable' } as const, 'The Trash cannot be used right now.'],
  ])('given the deletion refused as %j, when shown, then says why', (problem, said) => {
    // Act
    show({ entries: [], deleteProblem: problem });

    // Assert
    expect(screen.getByRole('alert').textContent).toContain(said);
  });
});

describe('TrashScreen and projects (UC-31)', () => {
  const project = entry('p1', 'Mosaic app', {
    kind: 'project',
    files: [],
    project: { kind: 'Issue', key: 'app', workItems: 0 },
    items: [{ itemId: 'p1', kind: 'project', path: 'Mosaic app' }],
  });

  it('given a project in the Trash, when shown, then it says it is a project, with its key and what went with it', () => {
    // Act
    show({
      entries: [
        project,
        entry('p2', 'Home', {
          ...project,
          id: 'p2',
          path: 'Home',
          project: { kind: 'Normal', key: 'home', workItems: 3 },
        }),
      ],
    });

    // Assert
    expect(within(rowOf('Mosaic app')).getByText('Issue project app, with its board')).toBeTruthy();
    expect(within(rowOf('Mosaic app')).getByText('Deleted January 14, 2027 · 30 days left')).toBeTruthy();
    expect(within(rowOf('Home')).getByText('Project home, with its board and 3 work items')).toBeTruthy();
    expect(
      screen.getByText(
        /Deleted notes, drawings, files, folders, projects, tasks, events and milestones stay here for 30 days/u,
      ),
    ).toBeTruthy();
  });

  it('given a project, when Delete permanently is chosen, then the question says its board goes too', async () => {
    // Arrange
    const actions = show({ entries: [project] });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete Mosaic app permanently' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete the project “Mosaic app” permanently?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));

    // Assert
    expect(dialog.textContent).toContain(
      'Its board goes with it. It is deleted from every device, and cannot be restored.',
    );
    expect(actions.deletePermanently).toHaveBeenCalledWith('p1');
  });

  it('given a project restored, or deleted permanently, when shown, then it says so, and the numbered name and key it took', () => {
    // Arrange
    const restored = { kind: 'project', from: 'Work', path: 'Work', files: 0, folders: 0, renamed: [] };

    // Act
    const texts = [
      describeRestored({ ...restored, project: { kind: 'Normal', key: 'work', fromKey: 'work' } }),
      describeRestored({ ...restored, path: 'Work 2', project: { kind: 'Normal', key: 'work-2', fromKey: 'work' } }),
      describeDeleted({ kind: 'project', path: 'Work', files: 0, folders: 0 }),
    ];

    // Assert
    expect(texts).toEqual([
      'Restored the project “Work” with its board.',
      'Restored the project “Work” with its board as “Work 2” (key work-2): another project has its name or key now.',
      'Deleted the project “Work” permanently.',
    ]);
  });
});

describe('TrashScreen and tasks (UC-33)', () => {
  const task = entry('t1', 'Paint the hall', {
    kind: 'work-item',
    files: [],
    task: {
      project: { id: 'p1', key: 'home', name: 'Home' },
      inbox: false,
      issue: false,
      withProject: false,
      needsProject: false,
    },
    items: [{ itemId: 't1', kind: 'work-item', path: 'Paint the hall' }],
  });

  it('given tasks in the Trash, when shown, then each says it is a task, in which project, and where it goes back', () => {
    // Act
    show({
      entries: [
        task,
        {
          ...task,
          id: 't2',
          path: 'Call',
          task: { ...TASK_FLAGS, project: { id: 'p2', key: 'work', name: 'Work' }, inbox: true },
        },
        { ...task, id: 't3', path: 'Sand', task: { ...TASK_FLAGS, project: null, inbox: true } },
      ],
    });

    // Assert
    expect(within(rowOf('Paint the hall')).getByText('Task in Home (home)')).toBeTruthy();
    expect(within(rowOf('Call')).getByText('Task in Work (work), restored to the Inbox')).toBeTruthy();
    expect(within(rowOf('Sand')).getByText('Task, restored to the Inbox')).toBeTruthy();
    expect(
      screen.getByText(
        /Deleted notes, drawings, files, folders, projects, tasks, events and milestones stay here for 30 days/u,
      ),
    ).toBeTruthy();
  });

  it('given a task, when Delete permanently is chosen, then the question names it a task', async () => {
    // Arrange
    const actions = show({ entries: [task] });

    // Act
    await userEvent.click(
      within(rowOf('Paint the hall')).getByRole('button', { name: 'Delete Paint the hall permanently' }),
    );
    const dialog = screen.getByRole('alertdialog', { name: 'Delete the task “Paint the hall” permanently?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));

    // Assert
    expect(actions.deletePermanently).toHaveBeenCalledExactlyOnceWith('t1');
  });

  it('given a task restored, or deleted permanently, when shown, then it says where it went, or that it was a task', () => {
    // Arrange
    const restored = { kind: 'work-item', from: 'Paint', path: 'Paint', files: 0, folders: 0, renamed: [] };
    const home = { id: 'p1', key: 'home', name: 'Home' };

    // Act
    const said = [
      describeRestored({ ...restored, task: { ...RESTORED_FLAGS, project: home, column: 'Doing', inbox: false } }),
      describeRestored({
        ...restored,
        task: { ...RESTORED_FLAGS, project: { id: 'i', key: 'inbox', name: 'Inbox' }, column: 'To do', inbox: true },
      }),
      describeDeleted({ kind: 'work-item', path: 'Paint', files: 0, folders: 0 }),
    ];

    // Assert
    expect(said).toEqual([
      'Restored the task “Paint” to Home, column Doing.',
      'Restored the task “Paint” to the Inbox, column To do: its project is gone.',
      'Deleted the task “Paint” permanently.',
    ]);
  });
});

describe('TrashScreen and events (UC-41)', () => {
  const event = entry('e1', 'Standup', {
    kind: 'event',
    files: [],
    event: { date: '2030-01-07', time: '09:00', repeats: true },
    items: [{ itemId: 'e1', kind: 'event', path: 'Standup' }],
  });

  it('given events in the Trash, when shown, then each says it is an event, on which day and time, and whether it repeats', () => {
    // Act
    show({
      entries: [
        event,
        { ...event, id: 'e2', path: 'Holiday', event: { date: '2030-04-02', time: null, repeats: false } },
      ],
    });

    // Assert
    expect(within(rowOf('Standup')).getByText('Repeating event from 2030-01-07 at 09:00')).toBeTruthy();
    expect(within(rowOf('Holiday')).getByText('Event on 2030-04-02, all day')).toBeTruthy();
    expect(
      screen.getByText(
        /Deleted notes, drawings, files, folders, projects, tasks, events and milestones stay here for 30 days/u,
      ),
    ).toBeTruthy();
  });

  it('given an event, when Delete permanently is chosen, then the question names it an event', async () => {
    // Arrange
    const actions = show({ entries: [event] });

    // Act
    await userEvent.click(within(rowOf('Standup')).getByRole('button', { name: 'Delete Standup permanently' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete the event “Standup” permanently?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));

    // Assert
    expect(actions.deletePermanently).toHaveBeenCalledExactlyOnceWith('e1');
  });

  it('given an event restored, or deleted permanently, when shown, then it says it is back on the calendar, or that it was an event', () => {
    // Act
    const said = [
      describeRestored({
        kind: 'event',
        from: 'Standup',
        path: 'Standup',
        files: 0,
        folders: 0,
        renamed: [],
        event: { date: '2030-01-07', time: '09:00', repeats: true },
      }),
      describeDeleted({ kind: 'event', path: 'Standup', files: 0, folders: 0 }),
    ];

    // Assert
    expect(said).toEqual([
      'Restored the event “Standup”: it is back on the calendar, with its reminders.',
      'Deleted the event “Standup” permanently.',
    ]);
  });
});

describe('TrashScreen and issues (UC-62 with UC-51 AF-04, AF-05)', () => {
  const app = { id: 'p1', key: 'app', name: 'Mosaic app' };
  const flags = { project: app, inbox: false, issue: true, withProject: false, needsProject: false };
  const issue = entry('i1', 'Fix the login', {
    kind: 'work-item',
    files: [],
    task: flags,
    items: [{ itemId: 'i1', kind: 'work-item', path: 'Fix the login' }],
  });
  const withProject = { ...issue, id: 'i2', path: 'Add dark mode', task: { ...flags, withProject: true } };
  const needsProject = {
    ...issue,
    id: 'i3',
    path: 'Faster sync',
    task: { ...flags, project: null, needsProject: true },
  };

  it('given issues in the Trash, when shown, then each says it is an issue, and whether its project comes back with it or one is picked', () => {
    // Act
    show({ entries: [issue, withProject, needsProject] });

    // Assert
    expect(within(rowOf('Fix the login')).getByText('Issue in Mosaic app (app)')).toBeTruthy();
    expect(
      within(rowOf('Add dark mode')).getByText('Issue in Mosaic app (app), restored with its project'),
    ).toBeTruthy();
    expect(
      within(rowOf('Faster sync')).getByText('Issue, its issue project gone: restored into an issue project you pick'),
    ).toBeTruthy();
  });

  it('given an issue whose project is gone for good being picked for, when an issue project is chosen, then it is restored into it; Cancel restores nothing (AF-05)', async () => {
    // Arrange
    const picking = {
      id: 'i3',
      path: 'Faster sync',
      choices: [app, { id: 'p2', key: 'web', name: 'Mosaic web' }],
    };
    const actions = show({ entries: [needsProject], picking });

    // Act
    const dialog = screen.getByRole('dialog', { name: 'Restore “Faster sync” into an issue project' });
    const select = within(dialog).getByLabelText('Issue project');
    const options = within(select)
      .getAllByRole('option')
      .map((option) => option.textContent);
    await userEvent.selectOptions(select, 'web');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(options).toEqual(['Mosaic app (app)', 'Mosaic web (web)']);
    expect(dialog.textContent).toContain('Its issue project is gone for good');
    expect(actions.restore).toHaveBeenCalledExactlyOnceWith('i3', 'web');
    expect(actions.cancelPicking).toHaveBeenCalledOnce();
  });

  it('given an issue whose project is gone for good, when Restore is chosen, then the store is asked to restore it, which asks for a project', async () => {
    // Arrange
    const actions = show({ entries: [needsProject] });

    // Act
    await userEvent.click(within(rowOf('Faster sync')).getByRole('button', { name: 'Restore Faster sync' }));

    // Assert
    expect(actions.restore).toHaveBeenCalledExactlyOnceWith('i3');
  });

  it.each([
    [
      'no-issue-project',
      'Its issue project is gone for good, and there is no issue project to restore it into: create one first.',
    ],
    ['project-not-found', 'That issue project is no longer there: pick another.'],
  ] as const)('given the restoring refused as %s, when shown, then it says why', (kind, said) => {
    // Act
    show({ entries: [needsProject], restoreProblem: { kind } });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(said);
  });

  it('given issues restored, when shown, then it says where each went: with its project, or into the one picked, numbered at the next sync', () => {
    // Arrange
    const restored = { kind: 'work-item', from: 'Fix', path: 'Fix', files: 0, folders: 0, renamed: [] };
    const flags = { inbox: false, issue: true, projectRestored: false, moved: false };
    const web = { id: 'p2', key: 'web', name: 'Mosaic web' };

    // Act
    const said = [
      describeRestored({ ...restored, task: { ...flags, project: app, column: 'Doing' } }),
      describeRestored({ ...restored, task: { ...flags, project: app, column: 'To do', projectRestored: true } }),
      describeRestored({ ...restored, task: { ...flags, project: web, column: 'To do', moved: true } }),
    ];

    // Assert
    expect(said).toEqual([
      'Restored the issue “Fix” to Mosaic app, column Doing.',
      'Restored the issue “Fix” to Mosaic app, column To do, with its project from the Trash.',
      'Restored the issue “Fix” to Mosaic web, column To do: its issue project is gone, so it is a draft there until the next sync numbers it.',
    ]);
  });
});

describe('TrashScreen and milestones (UC-65 AF-02, with UC-51 AF-04, AF-05, UC-52)', () => {
  const app = { id: 'p1', key: 'app', name: 'Mosaic app' };
  const flags = { project: app, withProject: false, needsProject: false };
  const beta = entry('m1', 'Beta', {
    kind: 'milestone',
    files: [],
    milestone: flags,
    items: [{ itemId: 'm1', kind: 'milestone', path: 'Beta' }],
  });
  const withProject = { ...beta, id: 'm2', path: 'Launch', milestone: { ...flags, withProject: true } };
  const needsProject = {
    ...beta,
    id: 'm3',
    path: 'Later',
    milestone: { ...flags, project: null, needsProject: true },
  };

  it('given milestones in the Trash, when shown, then each says it is a milestone, and whether its project comes back with it or one is picked', () => {
    // Act
    show({ entries: [beta, withProject, needsProject] });

    // Assert
    expect(within(rowOf('Beta')).getByText('Milestone of Mosaic app (app)')).toBeTruthy();
    expect(within(rowOf('Launch')).getByText('Milestone of Mosaic app (app), restored with its project')).toBeTruthy();
    expect(
      within(rowOf('Later')).getByText('Milestone, its issue project gone: restored into an issue project you pick'),
    ).toBeTruthy();
  });

  it('given a milestone whose project is gone for good being picked for, when an issue project is chosen, then it is restored into it, among its milestones', async () => {
    // Arrange
    const picking = { id: 'm3', path: 'Later', choices: [app], milestone: true };
    const actions = show({ entries: [needsProject], picking });

    // Act
    const dialog = screen.getByRole('dialog', { name: 'Restore “Later” into an issue project' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));

    // Assert
    expect(dialog.textContent).toContain('among that project’s milestones');
    expect(dialog.textContent).not.toContain('numbered there');
    expect(actions.restore).toHaveBeenCalledExactlyOnceWith('m3', 'app');
  });

  it('given a milestone to delete permanently, when asked, then the question names it', async () => {
    // Arrange
    const actions = show({ entries: [beta] });

    // Act
    await userEvent.click(within(rowOf('Beta')).getByRole('button', { name: 'Delete Beta permanently' }));
    const question = screen.getByRole('alertdialog', { name: 'Delete the milestone “Beta” permanently?' });
    await userEvent.click(within(question).getByRole('button', { name: 'Delete permanently' }));

    // Assert
    expect(actions.deletePermanently).toHaveBeenCalledExactlyOnceWith('m1');
  });

  it('given milestones restored or deleted, when shown, then it says where each went, numbered when its title was taken, on none of its issues', () => {
    // Arrange
    const restored = { kind: 'milestone', from: 'Beta', path: 'Beta', files: 0, folders: 0, renamed: [] };
    const web = { id: 'p2', key: 'web', name: 'Mosaic web' };

    // Act
    const said = [
      describeRestored({ ...restored, milestone: { project: app, projectRestored: false, moved: false } }),
      describeRestored({
        ...restored,
        path: 'Beta 2',
        milestone: { project: app, projectRestored: true, moved: false },
      }),
      describeRestored({ ...restored, milestone: { project: web, projectRestored: false, moved: true } }),
      describeDeleted({ kind: 'milestone', path: 'Beta', files: 0, folders: 0 }),
    ];

    // Assert
    expect(said).toEqual([
      'Restored the milestone “Beta” to Mosaic app. It is on none of the issues it was cleared from.',
      'Restored the milestone “Beta” to Mosaic app as “Beta 2”, another milestone having its title now, with its project from the Trash. It is on none of the issues it was cleared from.',
      'Restored the milestone “Beta” to Mosaic web, as its issue project is gone. It is on none of the issues it was cleared from.',
      'Deleted the milestone “Beta” permanently.',
    ]);
  });
});

/** The classes of `element`. */
const classesOf = (element: Element) => [...element.classList];

describe('the look of the Trash', () => {
  it('given an entry, when shown, then its actions are quiet buttons, and nothing on the screen is destructive or primary', () => {
    // Act
    show({ entries: [entry('n1', 'Plan.md')] });

    // Assert
    expect(classesOf(screen.getByRole('button', { name: 'Restore Plan.md' }))).toEqual(['button-quiet']);
    expect(classesOf(screen.getByRole('button', { name: 'Delete Plan.md permanently' }))).toEqual(['button-quiet']);
    expect(classesOf(screen.getByRole('button', { name: 'Empty the Trash' }))).toEqual([]);
    expect(document.querySelectorAll('.button-danger, .button-primary')).toHaveLength(0);
  });

  it.each([
    ['Delete Plan.md permanently', 'Delete permanently'],
    ['Empty the Trash', 'Empty the Trash'],
  ])('given %s asked, when the question opens, then only what confirms it is destructive', async (asks, confirms) => {
    // Arrange
    show({ entries: [entry('n1', 'Plan.md')] });

    // Act
    await userEvent.click(screen.getByRole('button', { name: asks }));

    // Assert
    const question = within(screen.getByRole('alertdialog'));
    expect(classesOf(question.getByRole('button', { name: confirms }))).toEqual(['button-danger']);
    expect(document.querySelectorAll('.button-danger')).toHaveLength(1);
  });

  it.each([
    [{ entries: null }, 'Reading the Trash…'],
    [{ entries: [] }, 'The Trash is empty.'],
    [{ available: false }, 'The Trash needs a vault: sign in to a server and create or unlock it.'],
  ])('given %o, when shown, then the line that says so is a state line', (state, line) => {
    // Act
    show(state);

    // Assert
    expect(classesOf(screen.getByText(line))).toContain('state-note');
  });
});
