import { NoteWriteFailedError, Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createNotesStore } from '../stores/notes-store';
import { NotesScreen } from './NotesScreen';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
  const items = new RecordStoreSyncItems(store, { vault });
  const engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve({ keys: new Map([[PERSONAL, new Uint8Array(32)]]), personalKeyId: PERSONAL }),
    device: () => Promise.resolve(null),
  });
  notes = new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
  });
});

afterEach(() => {
  close();
});

async function file(path: string, text: string) {
  await vault.write(path, encoder.encode(text));
}

async function text(path: string) {
  return decoder.decode(await vault.read(path));
}

function show() {
  const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 0 });
  render(<NotesScreen store={notesStore} />);
  return { user: userEvent.setup(), notesStore };
}

function valueOf(element: HTMLElement): string {
  return (element as HTMLInputElement).value;
}

function tree() {
  return screen.getByRole('navigation', { name: 'Files' });
}

function form() {
  return screen.getByRole('form', { name: 'New note' });
}

describe('NotesScreen', () => {
  it('given notes in folders, when shown, then the file tree lists folders and notes, without .md', async () => {
    // Arrange
    await file('Projects/Idea.md', '');
    await file('Projects/logo.png', '');
    await file('Inbox.md', '');

    // Act
    show();

    // Assert
    const files = tree();
    expect(await within(files).findByText('Projects')).toBeTruthy();
    expect(within(files).getByRole('button', { name: 'Idea' })).toBeTruthy();
    expect(within(files).getByRole('button', { name: 'Inbox' })).toBeTruthy();
    expect(within(files).getByText('logo.png')).toBeTruthy();
  });

  it('given an empty vault, when shown, then says it holds no notes yet', async () => {
    // Act
    show();

    // Assert
    expect(await screen.findByText('The vault holds no notes yet.')).toBeTruthy();
  });

  it('given the file tree, when a note is created in a folder from it, then the note opens for writing and is in the folder (main flow)', async () => {
    // Arrange
    await file('Projects/Other.md', '');
    const { user } = show();
    await user.click(await within(tree()).findByRole('button', { name: 'New note in Projects' }));

    // Act
    expect(valueOf(within(form()).getByLabelText('Folder'))).toBe('Projects');
    await user.type(within(form()).getByLabelText('Name'), 'Idea');
    await user.click(within(form()).getByRole('button', { name: 'Create the note' }));

    // Assert
    const editor = await screen.findByRole('textbox', { name: 'Text of Idea' });
    expect(document.activeElement).toBe(editor);
    expect(await text('Projects/Idea.md')).toBe('');
    expect(within(tree()).getByRole('button', { name: 'Idea' })).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'New note' })).toBeNull();
  });

  it('given the New note action, when a note is created, then it goes to the top of the vault by default', async () => {
    // Arrange
    const { user } = show();
    await user.click(await screen.findByRole('button', { name: 'New note' }));

    // Act
    await user.type(within(form()).getByLabelText('Name'), 'Inbox');
    await user.click(within(form()).getByRole('button', { name: 'Create the note' }));

    // Assert
    await screen.findByRole('textbox', { name: 'Text of Inbox' });
    expect(await text('Inbox.md')).toBe('');
  });

  it.each([
    ['', 'Enter a name.'],
    ['Idea', 'That name is already used in this folder.'],
    ['Plan?', 'A name cannot contain \\ / : * ? " < > | or control characters.'],
    ['LPT1', 'Windows reserves this name for a device'],
    ['Draft.', 'A name cannot end with a space or a period.'],
  ])('given the name %j, when creating, then says why and asks again (AF-01)', async (name, message) => {
    // Arrange
    await file('Idea.md', '');
    const { user } = show();
    await user.click(await screen.findByRole('button', { name: 'New note' }));

    // Act
    if (name !== '') {
      await user.type(within(form()).getByLabelText('Name'), name);
    }
    await user.click(within(form()).getByRole('button', { name: 'Create the note' }));

    // Assert
    expect((await within(form()).findByRole('alert')).textContent).toContain(message);
    expect(valueOf(within(form()).getByLabelText('Name'))).toBe(name);
    expect(screen.queryByRole('textbox', { name: /^Text of/u })).toBeNull();
  });

  it('given a folder the vault cannot hold, when creating, then says the folder cannot be used', async () => {
    // Arrange
    const { user } = show();
    await user.click(await screen.findByRole('button', { name: 'New note' }));

    // Act
    await user.type(within(form()).getByLabelText('Name'), 'Idea');
    await user.type(within(form()).getByLabelText('Folder'), 'Pro*jects');
    await user.click(within(form()).getByRole('button', { name: 'Create the note' }));

    // Assert
    expect((await within(form()).findByRole('alert')).textContent).toContain('The folder cannot be used.');
  });

  it('given no templates folder, when creating, then offers to choose one or a blank note, and choosing one offers its templates (AF-02)', async () => {
    // Arrange
    await file('Templates/Meeting.md', '# Meeting\n');
    const { user } = show();
    await user.click(await screen.findByRole('button', { name: 'New note' }));
    expect(within(form()).getByText(/No templates folder is set/u)).toBeTruthy();
    expect(within(form()).queryByLabelText('Template')).toBeNull();

    // Act
    await user.type(within(form()).getByLabelText('Templates folder'), 'Templates');
    await user.click(within(form()).getByRole('button', { name: 'Use as the templates folder' }));
    await user.selectOptions(await within(form()).findByLabelText('Template'), 'Meeting');
    await user.type(within(form()).getByLabelText('Name'), 'Standup');
    await user.click(within(form()).getByRole('button', { name: 'Create the note' }));

    // Assert
    expect(valueOf(await screen.findByRole('textbox', { name: 'Text of Standup' }))).toBe('# Meeting\n');
    expect(await text('Standup.md')).toBe('# Meeting\n');
  });

  it('given a templates folder, when a blank note is chosen, then the note is empty', async () => {
    // Arrange
    await file('Templates/Meeting.md', '# Meeting\n');
    await notes.setTemplatesFolder('Templates');
    const { user } = show();
    await user.click(await screen.findByRole('button', { name: 'New note' }));

    // Act
    expect(valueOf(await within(form()).findByLabelText('Template'))).toBe('');
    await user.type(within(form()).getByLabelText('Name'), 'Blank');
    await user.click(within(form()).getByRole('button', { name: 'Create the note' }));

    // Assert
    await screen.findByRole('textbox', { name: 'Text of Blank' });
    expect(await text('Blank.md')).toBe('');
  });

  it('given a templates folder the vault cannot hold, when chosen, then says why', async () => {
    // Arrange
    const { user } = show();
    await user.click(await screen.findByRole('button', { name: 'New note' }));

    // Act
    await user.type(within(form()).getByLabelText('Templates folder'), 'a|b');
    await user.click(within(form()).getByRole('button', { name: 'Use as the templates folder' }));

    // Assert
    expect((await within(form()).findByRole('alert')).textContent).toContain('The folder cannot be used.');
  });

  it('given the new-note form, when cancelled, then it closes and nothing is created', async () => {
    // Arrange
    const { user } = show();
    await user.click(await screen.findByRole('button', { name: 'New note' }));

    // Act
    await user.click(within(form()).getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.queryByRole('form', { name: 'New note' })).toBeNull();
    expect(await vault.list()).toEqual([]);
  });

  it('given a note in the tree, when opened and typed in, then its file holds the text and it says saved', async () => {
    // Arrange
    await file('Idea.md', '');
    const { user } = show();
    await user.click(await within(tree()).findByRole('button', { name: 'Idea' }));

    // Act
    await user.type(await screen.findByRole('textbox', { name: 'Text of Idea' }), 'milk');

    // Assert
    await expect.poll(() => text('Idea.md')).toBe('milk');
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('given a save that fails, when typing, then says why the text is not saved and keeps it (UC-19 AF-02)', async () => {
    // Arrange
    await file('Idea.md', '');
    const failing = Object.assign(Object.create(notes) as Notes, {
      save: () => Promise.reject(new NoteWriteFailedError('disk-full')),
    });
    const notesStore = createNotesStore({ notes: () => failing, sync: null, saveDelayMs: 0 });
    render(<NotesScreen store={notesStore} />);
    const user = userEvent.setup();
    await user.click(await within(tree()).findByRole('button', { name: 'Idea' }));

    // Act
    await user.type(await screen.findByRole('textbox', { name: 'Text of Idea' }), 'x');

    // Assert
    expect(
      await screen.findByText('Not saved: the disk is full. Your text stays here, and is saved at your next change.'),
    ).toBeTruthy();
    expect(valueOf(screen.getByRole('textbox', { name: 'Text of Idea' }))).toBe('x');
  });

  it('given a vault folder that cannot be read, when shown, then says so', async () => {
    // Arrange
    const broken = Object.assign(Object.create(notes) as Notes, { tree: () => Promise.reject(new Error('disk')) });
    const notesStore = createNotesStore({ notes: () => broken, sync: null });

    // Act
    render(<NotesScreen store={notesStore} />);

    // Assert
    expect((await screen.findByRole('alert')).textContent).toContain('The vault folder cannot be used right now.');
  });

  it('given no vault to keep notes in, when shown, then says notes need one', () => {
    // Arrange
    const notesStore = createNotesStore({ notes: null, sync: null });

    // Act
    render(<NotesScreen store={notesStore} />);

    // Assert
    expect(screen.getByText('Notes need a vault: sign in to a server and create or unlock it.')).toBeTruthy();
  });
});
