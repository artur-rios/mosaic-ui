import { checklistLineAt, Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createNotesStore } from './notes-store';

// UC-37 in the notes: Make a task on a checklist line opens the task form for it, titled with the line's text, a longer
// one split between the title and the description (AF-01); once the task is made, the line is rewritten as a link to it
// and the note saved (step 4): in the editor's text when the note is open, found again by its text when the User typed
// meanwhile, and left as it is when the line is gone, which is said; in the file when another note is open by then.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const NOTE = '# Plans\n- [ ] Buy paint\n- [x] Sand the walls\n';

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let notes: Notes;
let engine: SyncEngine;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
  const items = new RecordStoreSyncItems(store, { vault });
  engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve({ keys: new Map([[PERSONAL, new Uint8Array(32).fill(7)]]), personalKeyId: PERSONAL }),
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

async function note(path: string, text: string) {
  await engine.save({ kind: 'note', name: path, body: encoder.encode(text) });
}

async function opened(path = 'Plans.md') {
  const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 60_000 });
  await notesStore.getState().load();
  await notesStore.getState().openNote(path);
  return notesStore;
}

function lineOf(text: string, index: number) {
  const line = checklistLineAt(text, index);
  if (line === null) {
    throw new Error('no line');
  }
  return line;
}

const TASK = { id: ID, title: 'Buy paint' };

describe('createNotesStore making a task of a checklist line (UC-37)', () => {
  it('given a checklist line, when Make a task is chosen, then the form opens for it with its text as the title', async () => {
    // Arrange
    await note('Plans.md', NOTE);
    const notesStore = await opened();

    // Act
    notesStore.getState().startChecklistTask(lineOf(NOTE, 1));

    // Assert
    expect(notesStore.getState().checklistTask).toMatchObject({
      path: 'Plans.md',
      line: { line: 1, text: 'Buy paint' },
      title: 'Buy paint',
      description: null,
      split: false,
    });
  });

  it('given a line longer than 200 characters, when Make a task is chosen, then the rest is proposed as the description (AF-01)', async () => {
    // Arrange
    const long = `${'a'.repeat(200)} and the rest`;
    await note('Plans.md', `- [ ] ${long}\n`);
    const notesStore = await opened();

    // Act
    notesStore.getState().startChecklistTask(lineOf(`- [ ] ${long}\n`, 0));

    // Assert
    expect(notesStore.getState().checklistTask).toMatchObject({
      title: 'a'.repeat(200),
      description: 'and the rest',
      split: true,
    });
  });

  it('given the task made, when the note is open, then its line links to the task in the editor and in the file', async () => {
    // Arrange
    await note('Plans.md', NOTE);
    const notesStore = await opened();
    notesStore.getState().startChecklistTask(lineOf(NOTE, 1));

    // Act
    const rewritten = await notesStore.getState().checklistTaskMade(TASK, 'Inbox');

    // Assert
    const linked = `# Plans\n- [Buy paint](mosaic://task/${ID})\n- [x] Sand the walls\n`;
    expect(rewritten).toBe(true);
    expect(notesStore.getState().open).toMatchObject({ text: linked, external: 1, saving: 'saved' });
    expect(decoder.decode(await vault.read('Plans.md'))).toBe(linked);
    expect(notesStore.getState().checklistTask).toBeNull();
    expect(notesStore.getState().checklistNotice).toEqual({ title: 'Buy paint', project: 'Inbox', rewritten: true });
  });

  it('given lines typed above the line meanwhile, when the task is made, then the line is found by its text', async () => {
    // Arrange
    await note('Plans.md', NOTE);
    const notesStore = await opened();
    notesStore.getState().startChecklistTask(lineOf(NOTE, 1));
    notesStore.getState().edit(`Typed first\n${NOTE}`);

    // Act
    const rewritten = await notesStore.getState().checklistTaskMade(TASK, 'Inbox');

    // Assert
    const linked = `Typed first\n# Plans\n- [Buy paint](mosaic://task/${ID})\n- [x] Sand the walls\n`;
    expect(rewritten).toBe(true);
    expect(decoder.decode(await vault.read('Plans.md'))).toBe(linked);
  });

  it('given the line gone meanwhile, when the task is made, then the note stays as it is and that is said', async () => {
    // Arrange
    await note('Plans.md', NOTE);
    const notesStore = await opened();
    notesStore.getState().startChecklistTask(lineOf(NOTE, 1));
    notesStore.getState().edit('# Plans\n- [x] Sand the walls\n');

    // Act
    const rewritten = await notesStore.getState().checklistTaskMade(TASK, 'Home');

    // Assert
    expect(rewritten).toBe(false);
    expect(notesStore.getState().open?.text).toBe('# Plans\n- [x] Sand the walls\n');
    expect(notesStore.getState().checklistNotice).toEqual({ title: 'Buy paint', project: 'Home', rewritten: false });
  });

  it('given another note opened meanwhile, when the task is made, then the line is rewritten in its file', async () => {
    // Arrange
    await note('Plans.md', NOTE);
    await note('Other.md', 'Other\n');
    const notesStore = await opened();
    notesStore.getState().startChecklistTask(lineOf(NOTE, 1));
    const form = notesStore.getState().checklistTask;
    await notesStore.getState().openNote('Other.md');
    notesStore.setState({ checklistTask: form });

    // Act
    const rewritten = await notesStore.getState().checklistTaskMade(TASK, 'Inbox');

    // Assert
    expect(rewritten).toBe(true);
    expect(decoder.decode(await vault.read('Plans.md'))).toBe(
      `# Plans\n- [Buy paint](mosaic://task/${ID})\n- [x] Sand the walls\n`,
    );
    expect(notesStore.getState().open?.text).toBe('Other\n');
  });

  it('given the form open, when cancelled or another note is opened, then it closes and nothing is said', async () => {
    // Arrange
    await note('Plans.md', NOTE);
    await note('Other.md', 'Other\n');
    const notesStore = await opened();
    notesStore.getState().startChecklistTask(lineOf(NOTE, 1));

    // Act
    notesStore.getState().cancelChecklistTask();
    const cancelled = notesStore.getState().checklistTask;
    notesStore.getState().startChecklistTask(lineOf(NOTE, 1));
    await notesStore.getState().openNote('Other.md');

    // Assert
    expect([cancelled, notesStore.getState().checklistTask, notesStore.getState().checklistNotice]).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('given no form open, when a task is said made, then nothing is rewritten', async () => {
    // Arrange
    await note('Plans.md', NOTE);
    const notesStore = await opened();

    // Act
    const rewritten = await notesStore.getState().checklistTaskMade(TASK, 'Inbox');

    // Assert
    expect([rewritten, notesStore.getState().open?.text]).toEqual([false, NOTE]);
  });
});
