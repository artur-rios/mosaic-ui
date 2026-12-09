import { afterEach, describe, expect, it } from 'vitest';

import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import {
  checklistLineAt,
  checklistLines,
  linkChecklistLineInNote,
  taskOfChecklistLine,
  type ChecklistLine,
} from '../notes/checklist-lines';
import { Notes } from '../notes/notes';
import { SyncEngine, type RemoteChange } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { VaultTrash } from '../trash/vault-trash';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import { WORK_ITEM_KIND } from './project-records';
import { Projects } from './projects';
import { WorkItems } from './work-items';

// UC-37, turning a checklist line of a note into a task (FR-TK-17), over real notes, records, keys and sync: the task
// made from the line and linking back to its note, the line rewritten as a link to it, found again when the note changed
// meanwhile or left as it is when it is gone; checklist lines never showing in a project's views (FR-TK-18, AF-02); and
// where a task a link names is (the link opening it).

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Device {
  name: string;
  folder: MemoryVaultStore;
  inbox: VaultInbox;
  projects: Projects;
  workItems: WorkItems;
  notes: Notes;
  trash: VaultTrash;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  heard: RemoteChange[];
}

async function device(
  vault: UnlockedVault,
  clock: FakeClock,
  { name = 'Device', agentKeys }: { name?: string; agentKeys?: Map<string, Uint8Array> } = {},
): Promise<Device> {
  const storage = new MemorySecureStorage();
  if (agentKeys === undefined) {
    await new VaultKeyStore(storage).save(vault.keys);
  } else {
    await new AgentKeyStore(storage).save({ contentKeys: agentKeys });
  }
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const id = crypto.randomUUID();
  vault.remote.addDevice({
    id,
    name,
    platform: 'Linux',
    client: 'App',
    kind: agentKeys === undefined ? 'Full' : 'Agent',
    projects: agentKeys === undefined ? null : [...agentKeys.keys()],
    signedInAt: clock.now(),
    lastActiveAt: clock.now(),
    current: false,
    encryptionPublicKey: deviceKeys.encryptionPublicKey,
    signingPublicKey: deviceKeys.signingPublicKey,
  });
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const folder = new MemoryVaultStore(clock);
  const items = new RecordStoreSyncItems(store, { vault: folder, trash: new MemoryVaultStore(clock), clock });
  const keys = new ProjectContentKeys({
    storage: () => Promise.resolve(storage),
    uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(store)),
    now: () => clock.now().getTime(),
  });
  const engine = new SyncEngine({
    remote: () => vault.remote,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys: keys,
    device: () => Promise.resolve({ id, signingPrivateKey: deviceKeys.signingPrivateKey }),
    clock,
    retryMs: 60_000,
    pushDelayMs: 60_000,
  });
  closers.push(() => {
    void engine.stop();
  });
  const heard: RemoteChange[] = [];
  engine.onRemoteChange((change) => heard.push(change));
  const workItems: WorkItems = new WorkItems({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    vault: () => Promise.resolve(folder),
    clock,
  });
  const projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    clock,
    workItems: workItems.board,
    projectWorkItems: workItems.project,
  });
  const notes = new Notes({
    vault: () => Promise.resolve(folder),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
  });
  return {
    name,
    folder,
    inbox: new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }),
    projects,
    workItems,
    notes,
    trash: new VaultTrash({ notes, projects, workItems }),
    engine,
    items,
    heard,
  };
}

async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-08T10:00:00.000Z'));
  const laptop = await device(vault, clock, { name: 'Laptop' });
  await laptop.inbox.ensure();
  const home = await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
  const phone = await device(vault, clock, { name: 'Phone' });
  await syncAll(laptop, phone);
  return { vault, clock, laptop, phone, home };
}

/** Syncs the devices in turn, the first twice, so each holds what the others sent. */
async function syncAll(...devices: Device[]): Promise<void> {
  for (const each of [...devices, ...devices]) {
    await each.engine.sync();
  }
}

/** Writes `text` as the note at `path` on `on`, creating it first when it is not there. */
async function write(on: Device, path: string, text: string): Promise<void> {
  if ((await on.folder.stat(path)) === null) {
    const at = path.lastIndexOf('/');
    await on.notes.create({ name: path.slice(at + 1, -'.md'.length), folder: at === -1 ? '' : path.slice(0, at) });
  }
  const opened = await on.notes.open(path);
  await on.notes.save({ path, base: opened.document, next: opened.document.withText(text), itemId: opened.itemId });
}

function lineOf(text: string, index: number): ChecklistLine {
  const line = checklistLineAt(text, index);
  if (line === null) {
    throw new Error(`no checklist line at ${String(index)}`);
  }
  return line;
}

/** Makes the task the line `index` of the note at `path` proposes, in `project` or the Inbox, linking to the note. */
async function taskOfLine(on: Device, path: string, index: number, project?: string) {
  const line = lineOf(await on.notes.read(path), index);
  const proposed = taskOfChecklistLine(line.text);
  const task = await on.workItems.createTask({
    title: proposed.title,
    description: proposed.description,
    ...(project === undefined ? {} : { project }),
    links: [path],
  });
  return { line, task };
}

const NOTE = '# Plans\n- [ ] Buy paint\n- [x] Sand the walls\n';

describe('turning a checklist line into a task (UC-37 main flow)', () => {
  it('given a note with a checklist line, when it becomes a task in the Inbox, then the task links back and the line links to it', async () => {
    // Arrange
    const { laptop, phone } = await setUp();
    await write(laptop, 'House/Plans.md', NOTE);
    const note = await laptop.notes.open('House/Plans.md');

    // Act
    const { line, task } = await taskOfLine(laptop, 'House/Plans.md', 1);
    const rewritten = await linkChecklistLineInNote(laptop.notes, 'House/Plans.md', line, task.id);
    await syncAll(laptop, phone);

    // Assert
    const inbox = (await phone.projects.list()).find((project) => project.inbox);
    const board = await phone.workItems.taskBoard(inbox?.key ?? '');
    expect(rewritten).toBe(true);
    expect(board?.columns[0]?.tasks.map((each) => [each.title, each.description, each.links])).toEqual([
      ['Buy paint', null, [{ noteId: note.itemId, path: 'House/Plans.md' }]],
    ]);
    expect(await phone.notes.read('House/Plans.md')).toBe(
      `# Plans\n- [Buy paint](mosaic://task/${task.id})\n- [x] Sand the walls\n`,
    );
    expect(checklistLines(await phone.notes.read('House/Plans.md'))).toEqual([]);
  });

  it('given a project picked, when the line becomes a task, then the task is at the end of that board’s first column', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ project: 'home', title: 'Already there' });
    await write(laptop, 'Plans.md', NOTE);

    // Act
    const { task } = await taskOfLine(laptop, 'Plans.md', 1, 'home');

    // Assert
    const board = await laptop.workItems.taskBoard('home');
    expect([task.projectId, board?.columns[0]?.tasks.map((each) => each.title)]).toEqual([
      board?.project.id,
      ['Already there', 'Buy paint'],
    ]);
  });

  it('given a line longer than 200 characters, when it becomes a task, then the title is its first 200 and the description the rest (AF-01)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const long = `${'Paint '.repeat(40)}the hall`;
    await write(laptop, 'Plans.md', `- [ ] ${long}\n`);

    // Act
    const { line, task } = await taskOfLine(laptop, 'Plans.md', 0);
    await linkChecklistLineInNote(laptop.notes, 'Plans.md', line, task.id);

    // Assert
    expect([task.title, task.description]).toEqual([long.slice(0, 200).trimEnd(), long.slice(200).trim()]);
    expect(await laptop.notes.read('Plans.md')).toBe(`- [${long}](mosaic://task/${task.id})\n`);
  });
});

describe('rewriting the line once the task is made (UC-37 step 4)', () => {
  it('given lines another device added above it meanwhile, when the line is rewritten, then it is found by its text and both changes stay', async () => {
    // Arrange
    const { laptop, phone } = await setUp();
    await write(laptop, 'Plans.md', NOTE);
    await syncAll(laptop, phone);
    const { line, task } = await taskOfLine(laptop, 'Plans.md', 1);
    await write(phone, 'Plans.md', `From the phone\n\n${NOTE}`);
    await syncAll(phone, laptop);

    // Act
    const rewritten = await linkChecklistLineInNote(laptop.notes, 'Plans.md', line, task.id);
    await syncAll(laptop, phone);

    // Assert
    expect(rewritten).toBe(true);
    expect(await phone.notes.read('Plans.md')).toBe(
      `From the phone\n\n# Plans\n- [Buy paint](mosaic://task/${task.id})\n- [x] Sand the walls\n`,
    );
  });

  it('given the line removed on another device meanwhile, when the line is rewritten, then the note stays as it is and the task stays', async () => {
    // Arrange
    const { laptop, phone } = await setUp();
    await write(laptop, 'Plans.md', NOTE);
    await syncAll(laptop, phone);
    const { line, task } = await taskOfLine(laptop, 'Plans.md', 1);
    await write(phone, 'Plans.md', '# Plans\n- [x] Sand the walls\n');
    await syncAll(phone, laptop);

    // Act
    const rewritten = await linkChecklistLineInNote(laptop.notes, 'Plans.md', line, task.id);

    // Assert
    expect(rewritten).toBe(false);
    expect(await laptop.notes.read('Plans.md')).toBe('# Plans\n- [x] Sand the walls\n');
    expect((await laptop.workItems.task(task.id))?.title).toBe('Buy paint');
  });

  it('given the note deleted meanwhile, when the line is rewritten, then nothing is written and the task stays', async () => {
    // Arrange
    const { laptop } = await setUp();
    await write(laptop, 'Plans.md', NOTE);
    const { line, task } = await taskOfLine(laptop, 'Plans.md', 1);
    await laptop.notes.trash('Plans.md');

    // Act
    const rewritten = await linkChecklistLineInNote(laptop.notes, 'Plans.md', line, task.id);

    // Assert
    expect(rewritten).toBe(false);
    expect(await laptop.folder.stat('Plans.md')).toBeNull();
    expect((await laptop.workItems.task(task.id))?.title).toBe('Buy paint');
  });
});

describe('checklist lines live only in their notes (FR-TK-18, UC-37 AF-02)', () => {
  it('given a note with checklist lines, when one is ticked and the devices sync, then only the note changes and no project shows a line', async () => {
    // Arrange
    const { laptop, phone } = await setUp();
    await write(laptop, 'Plans.md', '- [ ] Buy paint\n- [ ] Call the plumber\n');
    await syncAll(laptop, phone);
    const before = (await phone.items.ofKind(WORK_ITEM_KIND)).length;

    // Act
    await write(phone, 'Plans.md', '- [x] Buy paint\n- [ ] Call the plumber\n');
    await syncAll(phone, laptop);

    // Assert
    expect(await laptop.notes.read('Plans.md')).toBe('- [x] Buy paint\n- [ ] Call the plumber\n');
    expect([before, (await laptop.items.ofKind(WORK_ITEM_KIND)).length]).toEqual([0, 0]);
    expect(await laptop.workItems.tasks()).toEqual([]);
    expect(await phone.workItems.tasks()).toEqual([]);
  });
});

describe('WorkItems.locateTask (UC-37: a link to a task opens it)', () => {
  it('given a task, when it is located, then it is open in its project', async () => {
    // Arrange
    const { laptop, home } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint the hall' });

    // Act
    const found = await laptop.workItems.locateTask(task.id.toUpperCase());

    // Assert
    expect(found.state === 'open' ? [found.task.id, found.project.key] : found).toEqual([task.id, home.key]);
  });

  it('given a task in the Trash, one deleted for good and an id never used, when located, then each says where it is', async () => {
    // Arrange
    const { laptop } = await setUp();
    const trashed = await laptop.workItems.createTask({ title: 'Trashed' });
    await laptop.workItems.deleteTask(trashed.id);
    const purged = await laptop.workItems.createTask({ title: 'Purged' });
    await laptop.workItems.deleteTask(purged.id);
    await laptop.trash.deletePermanently(purged.id);

    // Act
    const found = await Promise.all(
      [trashed.id, purged.id, '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'].map((id) => laptop.workItems.locateTask(id)),
    );

    // Assert
    expect(found).toEqual([{ state: 'trashed' }, { state: 'gone' }, { state: 'gone' }]);
  });

  it('given a project deleted with its tasks, when one of them is located, then it is in the Trash', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint the hall' });
    await laptop.projects.delete('home', { workItems: 'trash' });

    // Act
    const found = await laptop.workItems.locateTask(task.id);

    // Assert
    expect(found).toEqual({ state: 'trashed' });
  });
});
