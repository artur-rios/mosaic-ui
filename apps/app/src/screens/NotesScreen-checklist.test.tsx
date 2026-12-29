import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNotesStore } from '../stores/notes-store';
import { createTaskStore } from '../stores/task-store';
import { projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import { NotesScreen } from './NotesScreen';

// UC-37 in the notes: Make a task beside an unticked checklist line, in live preview or in read mode, opens the task form
// with the line's text as its title, the note linked and the Inbox picked; the task made, the line links to it and says
// where it went; and the link opens the task.

const encoder = new TextEncoder();
const ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice();
  await device.makeInbox();
});

afterEach(() => {
  device.close();
});

async function note(path: string, text: string) {
  await device.engine.save({ kind: 'note', name: path, body: encoder.encode(text) });
}

async function shown(open: string, { tasks = true } = {}) {
  await device.notes.setWritingSettings({ mode: 'live-preview', toolbar: false });
  const notesStore = createNotesStore({ notes: () => device.notes, sync: null, saveDelayMs: 0 });
  const taskStore = createTaskStore({
    workItems: () => device.workItems,
    notes: () => device.notes,
    projects: () => device.projects,
  });
  const onOpenTask = vi.fn<(id: string) => void>();
  render(<NotesScreen store={notesStore} {...(tasks ? { tasks: taskStore, onOpenTask } : {})} />);
  const user = userEvent.setup();
  await user.click(
    await within(screen.getByRole('navigation', { name: 'Files' })).findByRole('button', { name: open }),
  );
  return { user, notesStore, onOpenTask };
}

async function inboxTasks() {
  const inbox = (await device.projects.list()).find((project) => project.inbox);
  const board = await device.workItems.taskBoard(inbox?.id ?? '');
  return (board?.columns ?? []).flatMap((column) =>
    column.tasks.map((task) => ({ title: task.title, description: task.description, links: task.links })),
  );
}

describe('NotesScreen making a task of a checklist line (UC-37)', () => {
  it('given a checklist line in live preview, when Make a task is pressed and the task created, then it is in the Inbox and the line links to it', async () => {
    // Arrange
    await note('Plans.md', '# Plans\n- [ ] Buy paint\n');
    const { user, notesStore } = await shown('Plans');

    // Act
    await user.click(await screen.findByRole('button', { name: 'Make a task of “Buy paint”' }));
    const form = screen.getByRole('form', { name: 'New task' });
    const prefilled = [
      within(form).getByLabelText<HTMLInputElement>('Title').value,
      within(form).getByLabelText<HTMLTextAreaElement>('Linked notes').value,
    ];
    const primary = [...document.querySelectorAll('.button-primary')];
    await user.click(within(form).getByRole('button', { name: 'Create task' }));

    // Assert
    expect(prefilled).toEqual(['Buy paint', 'Plans']);
    expect(primary).toEqual([]);
    expect(await screen.findByText('The task is in Inbox, and its line now links to it.')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull();
    const [task] = await inboxTasks();
    expect(task).toMatchObject({ title: 'Buy paint', links: [expect.objectContaining({ path: 'Plans.md' })] });
    await vi.waitFor(() => {
      expect(notesStore.getState().open?.saving).toBe('saved');
    });
    expect(notesStore.getState().open?.text).toMatch(/^# Plans\n- \[Buy paint\]\(mosaic:\/\/task\/[0-9a-f-]{36}\)\n$/u);
  });

  it('given a line longer than a title holds, when Make a task is pressed, then the rest is in the description and that is said (AF-01)', async () => {
    // Arrange
    const long = `${'a'.repeat(200)} and the rest`;
    await note('Plans.md', `- [ ] ${long}\n`);
    const { user } = await shown('Plans');

    // Act
    await user.click(await screen.findByRole('button', { name: `Make a task of “${long}”` }));

    // Assert
    const form = screen.getByRole('form', { name: 'New task' });
    expect([
      within(form).getByLabelText<HTMLInputElement>('Title').value,
      within(form).getByLabelText<HTMLTextAreaElement>('Description').value,
    ]).toEqual(['a'.repeat(200), 'and the rest']);
    expect(
      within(form).getByText(
        'The line is longer than a title holds: its first 200 characters are the title, and the rest the description.',
      ),
    ).toBeTruthy();
  });

  it('given the form open, when cancelled, then nothing is made and the line is as it was', async () => {
    // Arrange
    await note('Plans.md', '- [ ] Buy paint\n');
    const { user, notesStore } = await shown('Plans');
    await user.click(await screen.findByRole('button', { name: 'Make a task of “Buy paint”' }));

    // Act
    await user.click(within(screen.getByRole('form', { name: 'New task' })).getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull();
    expect(await inboxTasks()).toEqual([]);
    expect(notesStore.getState().open?.text).toBe('- [ ] Buy paint\n');
  });

  it('given read mode, when Make a task is pressed on a line, then the form opens for it, and a link to a task opens the task', async () => {
    // Arrange
    await note('Plans.md', `- [ ] Buy paint\n- [Sand](mosaic://task/${ID})\n`);
    const { user, notesStore, onOpenTask } = await shown('Plans');
    act(() => {
      notesStore.getState().toggleReading();
    });

    // Act
    await user.click(await screen.findByRole('button', { name: 'Make a task of “Buy paint”' }));
    const title = within(screen.getByRole('form', { name: 'New task' })).getByLabelText<HTMLInputElement>(
      'Title',
    ).value;
    await user.click(screen.getByRole('link', { name: 'Sand' }));

    // Assert
    expect(title).toBe('Buy paint');
    expect(onOpenTask).toHaveBeenCalledWith(ID);
  });

  it('given no tasks here, when a note with checklist lines shows, then no line offers a task', async () => {
    // Arrange
    await note('Plans.md', '- [ ] Buy paint\n');

    // Act
    await shown('Plans', { tasks: false });

    // Assert
    await screen.findByRole('textbox', { name: 'Text of Plans' });
    expect(screen.queryByRole('button', { name: /Make a task/u })).toBeNull();
  });
});
