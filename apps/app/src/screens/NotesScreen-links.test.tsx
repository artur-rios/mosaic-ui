import {
  NoteIndex,
  Notes,
  RecordStoreSyncItems,
  SyncEngine,
  watchedVault,
  type RecordStore,
  type VaultStore,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { EditorView } from '@codemirror/view';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNotesStore } from '../stores/notes-store';
import { NotesScreen } from './NotesScreen';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();

let store: RecordStore;
let close: () => void;
let vault: VaultStore;
let engine: SyncEngine;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  const raw = new MemoryVaultStore();
  const links = new NoteIndex({
    vault: raw,
    store,
    schedule: (run) => {
      setTimeout(run, 0);
    },
  });
  vault = watchedVault(raw, (paths) => {
    links.changed(paths);
  });
  const items = new RecordStoreSyncItems(store, { vault });
  engine = new SyncEngine({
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
    index: () => Promise.resolve(links),
  });
  await notes.setWritingSettings({ mode: 'edit', toolbar: false });
});

afterEach(() => {
  close();
});

async function note(path: string, text: string) {
  await engine.save({ kind: 'note', name: path, body: encoder.encode(text) });
}

async function shown(open: string) {
  const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 0 });
  render(<NotesScreen store={notesStore} />);
  const user = userEvent.setup();
  await user.click(
    await within(screen.getByRole('navigation', { name: 'Files' })).findByRole('button', { name: open }),
  );
  return { user, notesStore };
}

async function editorOf(name: string): Promise<EditorView> {
  const view = EditorView.findFromDOM(await screen.findByRole('textbox', { name: `Text of ${name}` }));
  if (view === null) {
    throw new Error('no editor');
  }
  return view;
}

function backlinks() {
  return screen.getByRole('region', { name: 'Backlinks' });
}

function pressAltEnter(view: EditorView) {
  act(() => {
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true }));
  });
}

describe('NotesScreen links (UC-21)', () => {
  it('given a link to a heading, when followed from the editor, then its note opens at the heading and lists the backlink with its context (main flow)', async () => {
    // Arrange
    await note('Idea.md', '# Idea\n\nIntro.\n\n## Plan\n');
    await note('Index.md', 'See [[Idea#Plan|the plan]].\n');
    await shown('Index');
    const view = await editorOf('Index');
    act(() => {
      view.dispatch({ selection: { anchor: 8 } });
    });

    // Act
    pressAltEnter(view);

    // Assert
    const idea = await editorOf('Idea');
    expect(idea.state.doc.lineAt(idea.state.selection.main.head).number).toBe(5);
    const region = backlinks();
    expect(await within(region).findByRole('button', { name: 'Index' })).toBeTruthy();
    const context = within(region).getByRole('button', { name: 'See [[Idea#Plan|the plan]].' });
    expect(context.querySelector('mark')?.textContent).toBe('[[Idea#Plan|the plan]]');
  });

  it('given a backlink, when its context is pressed, then the linking note opens at that line', async () => {
    // Arrange
    await note('Idea.md', '');
    await note('Index.md', 'one\ntwo [[Idea]]\n');
    const { user } = await shown('Idea');

    // Act
    await user.click(await within(backlinks()).findByRole('button', { name: 'two [[Idea]]' }));

    // Assert
    const index = await editorOf('Index');
    expect(index.state.doc.lineAt(index.state.selection.main.head).number).toBe(2);
  });

  it('given no note links to the open one, when shown, then the backlinks say so', async () => {
    // Arrange
    await note('Idea.md', '');

    // Act
    await shown('Idea');

    // Assert
    expect([...(await within(backlinks()).findByText('No notes link here yet.')).classList]).toContain('state-note');
  });

  it.each([
    [null, 'Reading the notes that link here…'],
    ['unavailable' as const, 'The notes that link here cannot be read right now.'],
  ])('given the backlinks not read (%s), when shown, then a state line says so', async (read, line) => {
    // Arrange
    await note('Idea.md', '');
    const { notesStore } = await shown('Idea');
    await within(backlinks()).findByText('No notes link here yet.');

    // Act
    act(() => {
      notesStore.setState({ backlinks: read });
    });

    // Assert
    expect([...within(backlinks()).getByText(line).classList]).toContain('state-note');
  });

  it('given a link to a note that does not exist, when followed, then the new-note form offers it and creating it opens it (AF-01)', async () => {
    // Arrange
    await note('Projects/Index.md', '[[Work/Later]]\n');
    const { user } = await shown('Index');
    const view = await editorOf('Index');
    act(() => {
      view.dispatch({ selection: { anchor: 3 } });
    });

    // Act
    pressAltEnter(view);
    const form = await screen.findByRole('form', { name: 'New note' });
    const name = within(form).getByLabelText('Name', { exact: true });
    const folder = within(form).getByLabelText('Folder', { exact: true });
    expect((name as HTMLInputElement).value).toBe('Later');
    expect((folder as HTMLInputElement).value).toBe('Work');
    await user.click(within(form).getByRole('button', { name: 'Create the note' }));

    // Assert
    expect(await editorOf('Later')).toBeTruthy();
    expect(screen.getByText('Work/Later.md')).toBeTruthy();
  });

  it('given a heading that is gone, when followed, then the note opens at its start and says so (AF-02)', async () => {
    // Arrange
    await note('Idea.md', '# Idea\n\ntext\n');
    await note('Index.md', '[[Idea#Gone]]\n');
    await shown('Index');
    const view = await editorOf('Index');
    act(() => {
      view.dispatch({ selection: { anchor: 3 } });
    });

    // Act
    pressAltEnter(view);

    // Assert
    const idea = await editorOf('Idea');
    expect(idea.state.selection.main.head).toBe(0);
    expect(await screen.findByText('“Idea” has no heading “Gone”: it opens at its start.')).toBeTruthy();
  });

  it('given read mode, when a link is clicked or entered from the keyboard, then it is followed, and a missing one says it is missing', async () => {
    // Arrange
    await note('Idea.md', '# Idea\n');
    await note('Index.md', '[[Idea]] and [[Later]] and ![[gone.png]]\n');
    const { user } = await shown('Index');
    await user.click(screen.getByRole('button', { name: 'Read' }));
    const article = screen.getByRole('article', { name: 'Index' });

    // Assert: a missing one is labelled as such.
    expect(within(article).getByRole('link', { name: 'Later (no note yet: follow it to create it)' })).toBeTruthy();

    // Act: a file that is not in the vault.
    within(article).getByRole('link', { name: 'gone.png (not in the vault)' }).focus();
    await user.keyboard('{Enter}');

    // Assert
    expect(await screen.findByText('“gone.png” is not in the vault.')).toBeTruthy();

    // Act
    await user.click(within(article).getByRole('link', { name: 'Idea' }));

    // Assert
    expect(await screen.findByRole('article', { name: 'Idea' })).toBeTruthy();
  });

  it('given read mode and a link to a heading, when followed, then the heading is scrolled to', async () => {
    // Arrange
    await note('Idea.md', '# Idea\n\n## Plan\n');
    await note('Index.md', '[[Idea#Plan]]\n');
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const { user } = await shown('Index');
    await user.click(screen.getByRole('button', { name: 'Read' }));

    // Act
    await user.click(within(screen.getByRole('article', { name: 'Index' })).getByRole('link', { name: 'Idea > Plan' }));

    // Assert
    await vi.waitFor(() => {
      expect(scrolled).toHaveBeenCalled();
    });
    expect(scrolled.mock.contexts.at(-1)).toHaveProperty('textContent', 'Plan');
  });
});
