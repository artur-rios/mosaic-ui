import { NoteWriteFailedError, Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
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

/** The editor of the open note named `name`. */
async function editorOf(name: string): Promise<EditorView> {
  const view = EditorView.findFromDOM(await screen.findByRole('textbox', { name: `Text of ${name}` }));
  if (view === null) {
    throw new Error('no editor');
  }
  return view;
}

/** Types `typed` at the end of the open note `name`, as the keyboard does. */
async function typeIn(name: string, typed: string): Promise<EditorView> {
  const view = await editorOf(name);
  act(() => {
    view.dispatch({ changes: { from: view.state.doc.length, insert: typed }, userEvent: 'input.type' });
  });
  return view;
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
    expect([...(await screen.findByText('The vault holds no notes yet.')).classList]).toContain('state-note');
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
    expect((await editorOf('Standup')).state.doc.toString()).toBe('# Meeting\n');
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
    await typeIn('Idea', 'milk');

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
    const view = await typeIn('Idea', 'x');

    // Assert
    expect(
      await screen.findByText('Not saved: the disk is full. Your text stays here, and is saved at your next change.'),
    ).toBeTruthy();
    expect(view.state.doc.toString()).toBe('x');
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

  it('given an open note, when Read is pressed, then the note shows rendered, and pressing it again goes back to writing (FR-NO-05)', async () => {
    // Arrange
    await file('Idea.md', '# Idea\n\nSome **bold** text <script>window.hacked = 1</script>\n');
    const { user } = show();
    await user.click(await within(tree()).findByRole('button', { name: 'Idea' }));
    await editorOf('Idea');

    // Act
    await user.click(screen.getByRole('button', { name: 'Read' }));
    const read = screen.getByRole('article', { name: 'Idea' });
    const pressed = screen.getByRole('button', { name: 'Read' }).getAttribute('aria-pressed');
    await user.click(screen.getByRole('button', { name: 'Read' }));

    // Assert
    expect(pressed).toBe('true');
    expect(read.querySelector('h1')?.textContent).toBe('Idea');
    expect(read.querySelector('strong')?.textContent).toBe('bold');
    expect(read.querySelector('script')).toBeNull();
    expect(screen.queryByRole('article', { name: 'Idea' })).toBeNull();
    expect((await editorOf('Idea')).state.doc.toString()).toContain('**bold**');
  });

  it('given read mode, when Ctrl+E is pressed, then the note is back in the editor (FR-NO-05)', async () => {
    // Arrange
    await file('Idea.md', 'text');
    const { user } = show();
    await user.click(await within(tree()).findByRole('button', { name: 'Idea' }));
    await user.click(await screen.findByRole('button', { name: 'Read' }));

    // Act
    fireEvent.keyDown(screen.getByRole('article', { name: 'Idea' }), { key: 'e', ctrlKey: true });

    // Assert
    expect(await editorOf('Idea')).toBeTruthy();
  });

  it('given edit mode and no toolbar on this device, when a note opens, then it shows the Markdown as typed and no toolbar (FR-NO-07)', async () => {
    // Arrange
    await file('Idea.md', 'Some **bold** text');
    await notes.setWritingSettings({ mode: 'edit', toolbar: false });
    const { user } = show();
    await user.click(await within(tree()).findByRole('button', { name: 'Idea' }));

    // Act
    const view = await editorOf('Idea');

    // Assert
    expect(view.contentDOM.textContent).toBe('Some **bold** text');
    expect(screen.queryByRole('toolbar', { name: 'Formatting' })).toBeNull();
  });

  it('given live preview with the toolbar, when a note opens, then the formatting shows and the toolbar formats the selection (FR-NO-04, FR-NO-06)', async () => {
    // Arrange
    await file('Idea.md', 'Some **bold** text\nplain words');
    const { user } = show();
    await user.click(await within(tree()).findByRole('button', { name: 'Idea' }));
    const view = await editorOf('Idea');
    act(() => {
      view.dispatch({ selection: EditorSelection.range(25, 30) });
    });

    // Act
    await user.click(
      within(screen.getByRole('toolbar', { name: 'Formatting' })).getByRole('button', { name: 'Italic' }),
    );

    // Assert
    expect(view.contentDOM.querySelector('.cm-line')?.textContent).toBe('Some bold text');
    await expect.poll(() => text('Idea.md')).toBe('Some **bold** text\nplain *words*');
  });

  it('given typing, when the notes screen closes, then the text is saved at once', async () => {
    // Arrange
    await file('Idea.md', '');
    const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 60_000 });
    const { unmount } = render(<NotesScreen store={notesStore} />);
    await userEvent.setup().click(await within(tree()).findByRole('button', { name: 'Idea' }));
    await typeIn('Idea', 'kept');

    // Act
    unmount();

    // Assert
    await expect.poll(() => text('Idea.md')).toBe('kept');
  });

  it('given typing, when the page is hidden, then the text is saved at once', async () => {
    // Arrange
    await file('Idea.md', '');
    const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 60_000 });
    render(<NotesScreen store={notesStore} />);
    await userEvent.setup().click(await within(tree()).findByRole('button', { name: 'Idea' }));
    await typeIn('Idea', 'kept');

    // Act
    window.dispatchEvent(new Event('pagehide'));

    // Assert
    await expect.poll(() => text('Idea.md')).toBe('kept');
  });

  it.each([
    [{ kind: 'updated', by: 'Phone' } as const, 'Updated with a change from Phone.'],
    [
      { kind: 'conflict-copy', by: 'Phone', copy: 'Notes/Idea (conflict copy from Phone, 2026-12-05).md' } as const,
      'Phone changed the same lines: its version is saved beside this note as “Idea (conflict copy from Phone, 2026-12-05)”.',
    ],
  ])(
    'given a change from elsewhere, when the note shows it, then says what happened (AF-01)',
    async (notice, message) => {
      // Arrange
      await file('Idea.md', 'text');
      const { notesStore, user } = show();
      await user.click(await within(tree()).findByRole('button', { name: 'Idea' }));
      await editorOf('Idea');

      // Act
      act(() => {
        const open = notesStore.getState().open;
        if (open !== null) {
          notesStore.setState({ open: { ...open, notice } });
        }
      });

      // Assert
      expect(screen.getByText(message)).toBeTruthy();
    },
  );
});

describe('NotesScreen organizing the vault (UC-20)', () => {
  function organizeForm(name: string) {
    return screen.getByRole('form', { name });
  }

  /** A drag of one tree entry onto another, as a pointer does it. */
  function dragOnto(source: HTMLElement, target: HTMLElement) {
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
      get types() {
        return [...data.keys()];
      },
      effectAllowed: 'all',
      dropEffect: 'none',
    };
    fireEvent.dragStart(source, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
  }

  it('given the New folder action, when a folder is created, then the tree shows it while empty (step 1)', async () => {
    // Arrange
    await file('Inbox.md', '');
    const { user } = show();
    await user.click(await within(tree()).findByRole('button', { name: 'New folder' }));

    // Act
    expect(valueOf(within(organizeForm('New folder')).getByLabelText('In the folder'))).toBe('');
    await user.type(within(organizeForm('New folder')).getByLabelText('Name'), 'Projects');
    await user.click(within(organizeForm('New folder')).getByRole('button', { name: 'Create the folder' }));

    // Assert
    expect(await within(tree()).findByText('Projects')).toBeTruthy();
    expect(within(tree()).getByRole('status').textContent).toBe('Folder “Projects” created.');
    expect(screen.queryByRole('form', { name: 'New folder' })).toBeNull();
  });

  it('given a folder in the tree, when a folder is created in it with a name taken, then says why (AF-01)', async () => {
    // Arrange
    await file('Projects/Later/x.md', '');
    const { user } = show();
    await user.click(await within(tree()).findByRole('button', { name: 'New folder in Projects' }));

    // Act
    expect(valueOf(within(organizeForm('New folder')).getByLabelText('In the folder'))).toBe('Projects');
    await user.type(within(organizeForm('New folder')).getByLabelText('Name'), 'later');
    await user.click(within(organizeForm('New folder')).getByRole('button', { name: 'Create the folder' }));

    // Assert
    expect((await within(organizeForm('New folder')).findByRole('alert')).textContent).toBe(
      'That name is already used in this folder.',
    );
  });

  it('given the open note, when renamed from the tree, then it stays open under its new name and links follow', async () => {
    // Arrange
    await file('Idea.md', 'text');
    await file('Index.md', 'See [[Idea]]');
    const { user } = show();
    await user.click(await within(tree()).findByRole('button', { name: 'Idea' }));
    await editorOf('Idea');
    await user.click(within(tree()).getByRole('button', { name: 'Rename Idea.md' }));

    // Act
    const name = within(organizeForm('Rename')).getByLabelText('Name');
    expect(valueOf(name)).toBe('Idea');
    await user.clear(name);
    await user.type(name, 'Plan');
    await user.click(within(organizeForm('Rename')).getByRole('button', { name: 'Rename' }));

    // Assert
    expect(await screen.findByRole('heading', { name: 'Plan' })).toBeTruthy();
    expect(await text('Plan.md')).toBe('text');
    expect(await text('Index.md')).toBe('See [[Plan]]');
    expect(within(tree()).getByRole('status').textContent).toBe(
      'Renamed “Idea.md” to “Plan.md”. 1 link updated in 1 note.',
    );
  });

  it('given a note, when moved with the folder picker, then it is in the folder and the picker leaves out its own folder', async () => {
    // Arrange
    await file('Inbox/Idea.md', '');
    await file('Archive/Old.md', '');
    await file('Index.md', '[i](Inbox/Idea.md)');
    const { user } = show();
    await user.click(await within(tree()).findByRole('button', { name: 'Move Inbox/Idea.md' }));

    // Act
    const picker = within(organizeForm('Move')).getByLabelText('Move to');
    expect(
      within(picker)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['The top of the vault', 'Archive']);
    await user.selectOptions(picker, 'Archive');
    await user.click(within(organizeForm('Move')).getByRole('button', { name: 'Move' }));

    // Assert
    await expect.poll(() => text('Index.md')).toBe('[i](Archive/Idea.md)');
    expect((await vault.list()).map((entry) => entry.path).sort()).toEqual([
      'Archive/Idea.md',
      'Archive/Old.md',
      'Index.md',
    ]);
    // The folder the move emptied stays, as in Obsidian.
    expect(await within(tree()).findByText('Inbox')).toBeTruthy();
  });

  it('given a folder, when moved, then the picker leaves out its own folder, itself and those inside it (AF-02)', async () => {
    // Arrange
    await file('Work/Projects/Sub/x.md', '');
    await file('Other/y.md', '');
    const { user } = show();
    await user.click(await within(tree()).findByRole('button', { name: 'Move Work/Projects' }));

    // Act
    const picker = within(organizeForm('Move')).getByLabelText('Move to');

    // Assert
    expect(
      within(picker)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['The top of the vault', 'Other']);
  });

  it('given a folder dragged onto a folder inside it, when dropped, then says why and nothing moves (AF-02)', async () => {
    // Arrange
    await file('Projects/Sub/x.md', '');
    show();
    const projects = await within(tree()).findByText('Projects');

    // Act
    dragOnto(projects, within(tree()).getByText('Sub'));

    // Assert
    expect((await within(tree()).findByRole('alert')).textContent).toBe(
      'A folder cannot be moved into itself or into a folder inside it.',
    );
    expect((await vault.list()).map((entry) => entry.path)).toEqual(['Projects/Sub/x.md']);
  });

  it('given a note dragged onto a folder, when dropped, then it moves there, and back to the top when dropped on the tree', async () => {
    // Arrange
    await file('Idea.md', '');
    await file('Projects/x.md', '');
    show();

    // Act
    dragOnto(await within(tree()).findByRole('button', { name: 'Idea' }), within(tree()).getByText('Projects'));
    await expect
      .poll(async () => (await vault.list()).map((entry) => entry.path).sort())
      .toEqual(['Projects/Idea.md', 'Projects/x.md']);
    dragOnto(await within(tree()).findByRole('button', { name: 'Idea' }), tree());

    // Assert
    await expect
      .poll(async () => (await vault.list()).map((entry) => entry.path).sort())
      .toEqual(['Idea.md', 'Projects/x.md']);
  });

  it('given the rename form, when cancelled, then it closes and nothing changes', async () => {
    // Arrange
    await file('Idea.md', '');
    const { user } = show();
    await user.click(await within(tree()).findByRole('button', { name: 'Rename Idea.md' }));

    // Act
    await user.click(within(organizeForm('Rename')).getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.queryByRole('form', { name: 'Rename' })).toBeNull();
    expect((await vault.list()).map((entry) => entry.path)).toEqual(['Idea.md']);
  });
});

describe('the look of the notes', () => {
  it('given the tree, when shown, then what each row does is a small quiet button, its Delete too, and New note is the main action', async () => {
    // Arrange
    await file('Projects/Idea.md', '');

    // Act
    show();
    await within(tree()).findByRole('button', { name: 'Idea' });

    // Assert
    for (const name of ['New note in Projects', 'Rename Projects', 'Pin Projects/Idea.md', 'Delete Projects/Idea.md']) {
      const classes = [...within(tree()).getByRole('button', { name }).classList];
      expect(classes).toEqual(expect.arrayContaining(['button-quiet', 'button-small']));
      expect(classes).not.toContain('button-danger');
    }
    expect([...document.querySelectorAll('.button-primary')].map((button) => button.textContent)).toEqual(['New note']);
  });

  it.each([
    ['New note', 'New note'],
    ['New drawing', 'New drawing'],
    ['New folder', 'New folder'],
    ['Rename Idea.md', 'Rename'],
    ['Move Idea.md', 'Move'],
  ])('given the form %s opens, when shown, then its own button is the one main action', async (action, name) => {
    // Arrange
    await file('Idea.md', '');
    await file('Projects/Other.md', '');
    const { user } = show();

    // Act
    await user.click(await within(tree()).findByRole('button', { name: action }));

    // Assert
    expect(screen.getByRole('form', { name })).toBeTruthy();
    expect(document.querySelectorAll('.button-primary')).toHaveLength(0);
    expect(document.querySelectorAll("button[type='submit']")).toHaveLength(1);
  });

  it('given the open note, when shown, then its Delete, which asks nothing, is destructive, and the toolbar is of small quiet buttons', async () => {
    // Arrange
    await file('Idea.md', '');
    await notes.setWritingSettings({ mode: 'edit', toolbar: true });
    const { user } = show();

    // Act
    await user.click(await within(tree()).findByRole('button', { name: 'Idea' }));
    const bold = await screen.findByRole('button', { name: 'Bold' });

    // Assert
    expect([...screen.getByRole('button', { name: 'Delete' }).classList]).toContain('button-danger');
    // Outlined there (base.css), as it asks nothing.
    expect(screen.getByRole('button', { name: 'Delete' }).matches('.note-header > *')).toBe(true);
    expect([...screen.getByRole('button', { name: 'Read' }).classList]).toEqual([]);
    expect([...bold.classList]).toEqual(['button-quiet', 'button-small']);
  });
});
