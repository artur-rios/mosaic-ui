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
import { createSearchStore } from '../stores/search-store';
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
  const index = new NoteIndex({
    vault: raw,
    store,
    schedule: (run) => {
      setTimeout(run, 0);
    },
  });
  vault = watchedVault(raw, (paths) => {
    index.changed(paths);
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
    index: () => Promise.resolve(index),
  });
  await notes.setWritingSettings({ mode: 'edit', toolbar: false });
});

afterEach(() => {
  close();
});

async function note(path: string, text: string) {
  await engine.save({ kind: 'note', name: path, body: encoder.encode(text) });
}

function shown(options: { web?: boolean } = {}) {
  const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 0 });
  const searchStore = createSearchStore({ notes: () => notes, web: options.web ?? false, delayMs: 0 });
  render(<NotesScreen store={notesStore} search={searchStore} />);
  return { user: userEvent.setup(), notesStore, searchStore };
}

function searchBox() {
  return screen.getByRole('searchbox', { name: 'Search notes' });
}

function results() {
  return screen.getByRole('list', { name: 'Search results' });
}

async function editorOf(name: string): Promise<EditorView> {
  const view = EditorView.findFromDOM(await screen.findByRole('textbox', { name: `Text of ${name}` }));
  if (view === null) {
    throw new Error('no editor');
  }
  return view;
}

describe('NotesScreen search (UC-22)', () => {
  it('given notes, when a word is typed and a result opened, then the matching notes show with their context marked and the note opens at the match (main flow)', async () => {
    // Arrange
    await note('Journal/Monday.md', 'Morning.\n\nWe set the launch date.\n');
    await note('Other.md', 'Nothing here.\n');
    const { user } = shown();

    // Act
    await user.type(searchBox(), 'launch');

    // Assert
    const result = await within(results()).findByRole('button', { name: /^Monday/u });
    expect(within(results()).getAllByRole('button')).toHaveLength(1);
    expect(result.textContent).toContain('Journal/Monday.md');
    expect([...result.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['launch']);
    expect(screen.getByText('1 note matches.')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Files' })).toBeNull();

    // Act
    await user.click(result);

    // Assert
    const view = await editorOf('Monday');
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(3);
  });

  it('given results, when moved through with the arrow keys and Enter, then each is reached and the chosen one opens', async () => {
    // Arrange
    await note('a.md', 'plan one\n');
    await note('b.md', 'plan two\n');
    const { user } = shown();
    await user.type(searchBox(), 'plan');
    const [first, second] = await within(results()).findAllByRole('button');

    // Act
    await user.keyboard('{ArrowDown}');
    const afterDown = document.activeElement;
    await user.keyboard('{ArrowDown}');
    const afterSecondDown = document.activeElement;
    await user.keyboard('{ArrowDown}{ArrowUp}{ArrowUp}');
    const backAtInput = document.activeElement;
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');

    // Assert
    expect(afterDown).toBe(first);
    expect(afterSecondDown).toBe(second);
    expect(backAtInput).toBe(searchBox());
    expect(await editorOf('b')).toBeTruthy();
  });

  it('given a search nothing matches, when typed, then it says no note matches (AF-01)', async () => {
    // Arrange
    await note('a.md', 'plan\n');
    const { user } = shown();

    // Act
    await user.type(searchBox(), 'zebra');

    // Assert
    expect(await screen.findByText('No notes match.')).toBeTruthy();
    expect(within(results()).queryAllByRole('button')).toEqual([]);
  });

  it('given a search under way, when nothing was found yet, then a state line says so', async () => {
    // Arrange
    const { searchStore } = shown();

    // Act
    await act(async () => {
      await Promise.resolve();
      searchStore.setState({ query: 'plan', searching: true, results: null, problem: null });
    });

    // Assert
    expect([...screen.getByText('Searching…').classList]).toContain('state-note');
    expect([...screen.getByRole('button', { name: 'Clear search' }).classList]).toContain('button-quiet');
  });

  it('given notes with tags, when a tag is picked, then the notes with it show with the tag marked (FR-NO-13)', async () => {
    // Arrange
    await note('a.md', 'Some #Work to do.\n');
    await note('b.md', 'Other.\n');
    const { user } = shown();
    const picker = screen.getByRole('combobox', { name: 'Tag' });
    await within(picker).findByRole('option', { name: '#work (1)' });

    // Act
    await user.selectOptions(picker, '#work (1)');

    // Assert
    const result = await within(results()).findByRole('button', { name: /^a/u });
    expect(within(results()).getAllByRole('button')).toHaveLength(1);
    expect(result.querySelector('mark')?.textContent).toBe('#Work');
    expect(screen.getByText('1 note matches.')).toBeTruthy();
  });

  it('given a search, when cleared with Escape, then the file tree shows again', async () => {
    // Arrange
    await note('a.md', 'plan\n');
    const { user } = shown();
    await user.type(searchBox(), 'plan');
    await within(results()).findByRole('button');

    // Act
    await user.keyboard('{Escape}');

    // Assert
    expect(searchBox()).toHaveProperty('value', '');
    expect(await screen.findByRole('navigation', { name: 'Files' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Search results' })).toBeNull();
  });

  it('given many matches, when searched, then it says how many match and how many show', async () => {
    // Arrange
    for (let n = 0; n < 52; n++) {
      await note(`n${String(n)}.md`, 'plan\n');
    }
    const { user } = shown();

    // Act
    await user.type(searchBox(), 'plan');

    // Assert
    expect(await screen.findByText('52 notes match: the first 50 show.')).toBeTruthy();
  });

  it('given the web version, when results show, then they say they cover only the notes this browser has downloaded (AF-02)', async () => {
    // Arrange
    await note('a.md', 'plan\n');
    const { user } = shown({ web: true });

    // Act
    await user.type(searchBox(), 'nothing');

    // Assert
    expect(
      await screen.findByText(
        'These results cover only the notes this browser has downloaded: notes changed on other devices since it last synced are not in them yet.',
      ),
    ).toBeTruthy();
  });

  it('given an installed app, when results show, then they carry no notice of downloaded notes', async () => {
    // Arrange
    await note('a.md', 'plan\n');
    const { user } = shown({ web: false });

    // Act
    await user.type(searchBox(), 'plan');

    // Assert
    await within(results()).findByRole('button');
    expect(screen.queryByText(/downloaded/u)).toBeNull();
  });

  it('given a note with a tag open in read mode, when its tag is pressed, then the notes with the tag are searched', async () => {
    // Arrange
    await note('a.md', 'Some #Work here.\n');
    await note('b.md', 'More #work/plan.\n');
    const { user } = shown();
    await user.click(
      await within(screen.getByRole('navigation', { name: 'Files' })).findByRole('button', { name: 'a' }),
    );
    await user.click(screen.getByRole('button', { name: 'Read' }));

    // Act
    await user.click(screen.getByRole('link', { name: '#Work' }));

    // Assert
    expect(screen.getByRole('combobox', { name: 'Tag' })).toHaveProperty('value', 'work');
    expect((await within(results()).findAllByRole('button')).map((button) => button.textContent.slice(0, 1))).toEqual([
      'a',
      'b',
    ]);
  });

  it('given the search unavailable, when searched, then it says so', async () => {
    // Arrange
    vi.spyOn(notes, 'search').mockRejectedValue(new Error('broken'));
    const { user } = shown();

    // Act
    await user.type(searchBox(), 'x');

    // Assert
    expect(await screen.findByText('The search cannot read the vault right now.')).toBeTruthy();
  });
});
