import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { ItemHistory } from '../history/item-history';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PROJECT_A_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import { Milestones } from './milestones';
import { joinProjectWorkItems } from './project-deletion';
import { ProjectNotFoundError } from './project-names';
import {
  BOARD_COLUMN_KIND,
  changeRecord,
  PROJECT_KIND,
  readViewRecord,
  VIEW_KIND,
  writeBoardColumnRecord,
  writeProjectRecord,
  writeViewRecord,
} from './project-records';
import {
  ProjectViews,
  readRoadmapPlace,
  recordStoreLastViews,
  recordStoreRoadmapPlaces,
  type LastViews,
  type ProjectView,
} from './project-views';
import { Projects } from './projects';
import {
  MAX_VIEWS,
  ViewAmbiguousError,
  ViewLimitReachedError,
  ViewMinimumReachedError,
  ViewNameRequiredError,
  ViewNameTakenError,
  ViewNameTooLongError,
  ViewNotFoundError,
  ViewSettingInvalidError,
} from './views';
import { WorkItems } from './work-items';

// UC-66, managing a project's views (FR-VW-01 to FR-VW-05, FR-VW-08, FR-VW-09, FR-TK-09, FR-HI-01), over real records,
// keys and sync: a project opens on the view last used on the device, or its first (step 1); views added with a name and a
// type (step 2), their filters, sorting and grouping set and shown over the same work items (step 3), renamed, given
// another type keeping their settings, and deleted (step 4), each change in the view's history; adding refused at 20
// (AF-01), deleting at 1 (AF-02), names refused saying why (AF-03); an agent device adding and changing views in its
// projects but refused deleting one, and its deletion made around the CLI rejected elsewhere (AF-04); and views merged
// from several devices, settled by a full device.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Device {
  projects: Projects;
  workItems: WorkItems;
  views: ProjectViews;
  history: ItemHistory;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  lastViews: LastViews;
  inbox: VaultInbox;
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
    client: agentKeys === undefined ? 'App' : 'Cli',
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
  const signing = { id, signingPrivateKey: deviceKeys.signingPrivateKey };
  const engine = new SyncEngine({
    remote: () => vault.remote,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys: keys,
    device: () => Promise.resolve(signing),
    clock,
    retryMs: 60_000,
    pushDelayMs: 60_000,
  });
  closers.push(() => {
    void engine.stop();
  });
  const history = new ItemHistory({
    items: () => Promise.resolve(items),
    sync: engine,
    device: () => Promise.resolve(signing),
    clock,
  });
  const milestones: Milestones = new Milestones({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    workItems: () => workItems,
    history,
    clock,
  });
  const workItems: WorkItems = new WorkItems({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    vault: () => Promise.resolve(folder),
    clock,
    history,
    milestones: () => milestones,
  });
  const lastViews = recordStoreLastViews(() => Promise.resolve(store));
  const views: ProjectViews = new ProjectViews({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    workItems: () => workItems,
    lastViews,
    roadmapPlaces: recordStoreRoadmapPlaces(() => Promise.resolve(store)),
    history,
    clock,
  });
  const projects: Projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    clock,
    workItems: workItems.board,
    projectWorkItems: joinProjectWorkItems(workItems.project, milestones.project),
    views,
    history,
  });
  return {
    projects,
    workItems,
    views,
    history,
    engine,
    items,
    lastViews,
    inbox: new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }),
  };
}

/**
 * The normal project `name` (`key`) under the content key `keyId`, with its columns To do, Doing and Done and its Board
 * view, as Projects.create makes them, saved on `on`.
 */
async function normalProject(on: Device, key: string, name: string, keyId: string) {
  const project = await on.engine.save({
    kind: PROJECT_KIND,
    name: PROJECT_KIND,
    contentKeyId: keyId,
    body: writeProjectRecord({ kind: 'Normal', name, key, contentKeyId: keyId, inbox: false, createdAt: 1 }, 1),
  });
  for (const [position, column] of ['To do', 'Doing', 'Done'].entries()) {
    await on.engine.save({
      kind: BOARD_COLUMN_KIND,
      name: BOARD_COLUMN_KIND,
      contentKeyId: keyId,
      body: writeBoardColumnRecord({ project: project.itemId, name: column, position }, 1),
    });
  }
  await on.engine.save({
    kind: VIEW_KIND,
    name: VIEW_KIND,
    contentKeyId: keyId,
    body: writeViewRecord(
      {
        project: project.itemId,
        name: 'Board',
        type: 'Board',
        position: 0,
        filters: null,
        sorting: null,
        grouping: null,
        columns: null,
      },
      1,
    ),
  });
  return { id: project.itemId, contentKeyId: keyId };
}

/**
 * A laptop holding the normal project Home (`home`, under PROJECT_A_KEY_ID, with its Board view) with the tasks Paint
 * (tagged home, due 2026-12-20) and Shop (due 2026-12-15) in To do and Call (tagged Home) in Doing, synced; and a phone,
 * a full device, holding what the laptop synced. No date is compared with the clock.
 */
async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
  const laptop = await device(vault, clock, { name: 'Laptop' });
  await laptop.inbox.ensure();
  const home = await normalProject(laptop, 'home', 'Home', PROJECT_A_KEY_ID);
  clock.advance(1_000);
  await laptop.workItems.createTask({ project: 'home', title: 'Paint', tags: ['home'], dueDate: '2026-12-20' });
  clock.advance(1_000);
  await laptop.workItems.createTask({ project: 'home', title: 'Shop', dueDate: '2026-12-15' });
  clock.advance(1_000);
  const call = await laptop.workItems.createTask({ project: 'home', title: 'Call', tags: ['Home'] });
  const board = await laptop.projects.board('home');
  await laptop.workItems.moveTask(call.id, { column: board?.columns[1]?.id ?? '' });
  await laptop.engine.sync();
  const phone = await device(vault, clock, { name: 'Phone' });
  await phone.engine.sync();
  clock.advance(1_000);
  return { vault, clock, laptop, phone, home };
}

async function syncAll(...devices: Device[]): Promise<void> {
  for (const each of [...devices, ...devices]) {
    await each.engine.sync();
  }
}

const named = (views: readonly ProjectView[]) => views.map((view) => `${view.name} (${view.type})`);

/** The history entries of the item `id`, each change's fields as `field: old → new`. */
async function changesOf(on: Device, id: string): Promise<string[][]> {
  return (await on.history.entriesOf(id)).map((entry) =>
    Object.entries(entry.changes).map(
      ([field, change]) => `${field}: ${JSON.stringify(change.old)} → ${JSON.stringify(change.new)}`,
    ),
  );
}

describe("a project's views, opened and added (UC-66 steps 1 and 2, FR-VW-01, FR-VW-02, FR-VW-08)", () => {
  it('given a new project, when its views are listed, then it has its Board view, which it opens on (FR-VW-02)', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Garden', key: 'garden' });

    // Act
    const views = await laptop.views.list('garden');
    const opening = await laptop.views.opening('garden');

    // Assert
    expect(named(views)).toEqual(['Board (Board)']);
    expect(opening?.id).toBe(views[0]?.id);
  });

  it('given a view of each type added, when listed on another device, then they come in the order they were added, a table with its default fields, each change in its history', async () => {
    // Arrange
    const { laptop, phone } = await setUp();

    // Act
    const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });
    await laptop.views.add('home', { name: ' Sheet ', type: 'Table' });
    await laptop.views.add('home', { name: 'Plan', type: 'Roadmap' });
    await laptop.views.add('home', { name: 'Kanban', type: 'Board' });
    await syncAll(laptop, phone);

    // Assert
    const views = await phone.views.list('home');
    expect(named(views)).toEqual([
      'Board (Board)',
      'Due soon (List)',
      'Sheet (Table)',
      'Plan (Roadmap)',
      'Kanban (Board)',
    ]);
    expect(views[2]?.columns).toEqual(['title', 'state', 'column', 'start', 'due', 'tags']);
    expect(views[1]).toMatchObject({ filters: {}, sorting: null, grouping: null, columns: null });
    expect(await changesOf(phone, list.id)).toEqual([
      [
        'name: null → "Due soon"',
        'position: null → 1',
        `project: null → "${views[0]?.projectId ?? ''}"`,
        'type: null → "List"',
      ],
    ]);
  });

  it('given a view used on one device, when the project opens, then that device opens on it and another on its own, never synced (FR-VW-08)', async () => {
    // Arrange
    const { laptop, phone } = await setUp();
    const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });
    await syncAll(laptop, phone);

    // Act
    await laptop.views.use(list.id);
    await syncAll(laptop, phone);

    // Assert
    expect((await laptop.views.opening('home'))?.name).toBe('Due soon');
    expect((await phone.views.opening('home'))?.name).toBe('Board');
  });

  it('given the view last used deleted, when the project opens, then it opens on its first view (step 1)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });
    await laptop.views.use(list.id);

    // Act
    await laptop.views.delete(list.id);

    // Assert
    expect((await laptop.views.opening('home'))?.name).toBe('Board');
  });

  it('given a project there is not, when its views are listed, opened or added to, then it is not found', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act, Assert
    await expect(laptop.views.list('nope')).rejects.toBeInstanceOf(ProjectNotFoundError);
    await expect(laptop.views.opening('nope')).rejects.toBeInstanceOf(ProjectNotFoundError);
    await expect(laptop.views.add('nope', { name: 'List', type: 'List' })).rejects.toBeInstanceOf(ProjectNotFoundError);
    await expect(laptop.views.use('no-such-view')).rejects.toBeInstanceOf(ViewNotFoundError);
  });
});

describe("a view's name and the project's count (UC-66 AF-01, AF-02, AF-03, FR-VW-03)", () => {
  it.each([
    ['empty', '  ', ViewNameRequiredError],
    ['longer than 50 characters', 'x'.repeat(51), ViewNameTooLongError],
    ['another view’s, in other case', 'BOARD', ViewNameTakenError],
  ])(
    'given a name %s, when a view is added or renamed to it, then it is refused saying why',
    async (_case, name, error) => {
      // Arrange
      const { laptop } = await setUp();
      const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });

      // Act, Assert
      await expect(laptop.views.add('home', { name, type: 'List' })).rejects.toBeInstanceOf(error);
      await expect(laptop.views.rename(list.id, name)).rejects.toBeInstanceOf(error);
      expect(named(await laptop.views.list('home'))).toEqual(['Board (Board)', 'Due soon (List)']);
    },
  );

  it('given a view renamed to its own name in other case, when saved, then it takes it', async () => {
    // Arrange
    const { laptop } = await setUp();
    const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });

    // Act
    const renamed = await laptop.views.rename(list.id, 'DUE SOON');

    // Assert
    expect(renamed.name).toBe('DUE SOON');
  });

  it('given a project with 20 views, when another is added, then it is refused, and deleting one makes room (AF-01)', async () => {
    // Arrange
    const { laptop } = await setUp();
    for (let n = 2; n <= MAX_VIEWS; n++) {
      await laptop.views.add('home', { name: `View ${String(n)}`, type: 'List' });
    }
    const views = await laptop.views.list('home');

    // Act
    const refused = laptop.views.add('home', { name: 'One more', type: 'List' });

    // Assert
    expect(views).toHaveLength(MAX_VIEWS);
    await expect(refused).rejects.toBeInstanceOf(ViewLimitReachedError);
    await expect(refused).rejects.toThrow('A project has at most 20 views: delete one before adding another.');
    await laptop.views.delete(views[1]?.id ?? '');
    expect((await laptop.views.add('home', { name: 'One more', type: 'List' })).name).toBe('One more');
  });

  it('given a project with 1 view, when it is deleted, then it is refused (AF-02)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const [board] = await laptop.views.list('home');

    // Act
    const refused = laptop.views.delete(board?.id ?? '');

    // Assert
    await expect(refused).rejects.toBeInstanceOf(ViewMinimumReachedError);
    await expect(refused).rejects.toThrow('A project keeps at least 1 view: add another before deleting this one.');
    expect(named(await laptop.views.list('home'))).toEqual(['Board (Board)']);
  });
});

describe("a view's settings and what it shows (UC-66 step 3, FR-VW-05, FR-TK-09)", () => {
  it('given filters, a sorting and a grouping set on one device, when another shows the view, then it shows the same work items under them', async () => {
    // Arrange
    const { laptop, phone } = await setUp();
    const list = await laptop.views.add('home', { name: 'Home jobs', type: 'List' });

    // Act
    await laptop.views.edit(list.id, {
      filters: { state: 'open', tags: ['HOME'] },
      sorting: { field: 'title', direction: 'desc' },
      grouping: { field: 'column' },
    });
    await syncAll(laptop, phone);
    const shown = await phone.views.show('home', 'home jobs');
    const board = await phone.views.show('home', 'Board');

    // Assert
    expect(shown.view).toMatchObject({
      name: 'Home jobs',
      filters: { state: 'open', tags: ['HOME'] },
      sorting: { field: 'title', direction: 'desc' },
      grouping: { field: 'column' },
    });
    expect(shown.arranged.groups.map((group) => [group.name, group.tasks.map((task) => task.title)])).toEqual([
      ['To do', ['Paint']],
      ['Doing', ['Call']],
    ]);
    expect(board.arranged.groups.map((group) => [group.name, group.tasks.map((task) => task.title)])).toEqual([
      ['To do', ['Paint', 'Shop']],
      ['Doing', ['Call']],
      ['Done', []],
    ]);
  });

  it('given a setting refused, when edited, then nothing changes', async () => {
    // Arrange
    const { laptop } = await setUp();
    const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });

    // Act
    const refused = laptop.views.edit(list.id, { filters: { due: { from: '2026-13-01', to: null } } });

    // Assert
    await expect(refused).rejects.toBeInstanceOf(ViewSettingInvalidError);
    expect((await laptop.views.get(list.id))?.filters).toEqual({});
  });

  it('given settings cleared, when edited, then the view shows everything in the board’s order again', async () => {
    // Arrange
    const { laptop } = await setUp();
    const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });
    await laptop.views.edit(list.id, { filters: { text: 'paint' }, sorting: { field: 'due', direction: 'asc' } });

    // Act
    await laptop.views.edit(list.id, { filters: {}, sorting: null, grouping: null });
    const shown = await laptop.views.show('home', list.id);

    // Assert
    expect(shown.arranged.groups[0]?.tasks.map((task) => task.title)).toEqual(['Paint', 'Shop', 'Call']);
  });

  it('given a view named by the start of its id, when found, then it is that view; one start of several ids is ambiguous', async () => {
    // Arrange
    const vault = await unlockedVault();
    const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
    let next = 0;
    const ids = ['aaaa1111-0001', 'aaaa1111-0002', 'bbbb3333-0003'];
    const laptop = await device(vault, clock);
    const projects = laptop.projects as unknown as { newId: () => string };
    projects.newId = () => `project-${String(next)}`;
    await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
    const views = laptop.views as unknown as { newId: () => string };
    views.newId = () => ids[next++] ?? 'cccc';
    await laptop.views.add('home', { name: 'One', type: 'List' });
    await laptop.views.add('home', { name: 'Two', type: 'List' });
    await laptop.views.add('home', { name: 'Three', type: 'List' });

    // Act, Assert
    expect((await laptop.views.find('home', 'BBBB3333')).name).toBe('Three');
    expect((await laptop.views.find('home', 'aaaa1111-0002')).name).toBe('Two');
    await expect(laptop.views.find('home', 'aaaa1111')).rejects.toBeInstanceOf(ViewAmbiguousError);
    await expect(laptop.views.find('home', 'aaaa1111')).rejects.toMatchObject({
      matches: [
        { id: 'aaaa1111-0001', kind: 'view', title: 'One' },
        { id: 'aaaa1111-0002', kind: 'view', title: 'Two' },
      ],
    });
    await expect(laptop.views.find('home', 'bbbb')).rejects.toMatchObject({ code: 'id-prefix-too-short' });
    await expect(laptop.views.find('home', 'zzz')).rejects.toBeInstanceOf(ViewNotFoundError);
  });
});

describe("a roadmap's zoom and place, kept on the device (UC-68 AF-02)", () => {
  it('given a roadmap left in months on one device, when read there and on another, then the first has it and the other none, never synced', async () => {
    // Arrange
    const { laptop, phone } = await setUp();
    const plan = await laptop.views.add('home', { name: 'Plan', type: 'Roadmap' });
    await syncAll(laptop, phone);

    // Act
    await laptop.views.keepRoadmapPlace(plan.id, { zoom: 'months', from: '2030-03-01' });
    await syncAll(laptop, phone);

    // Assert
    expect(await laptop.views.roadmapPlace(plan.id)).toEqual({ zoom: 'months', from: '2030-03-01' });
    expect(await phone.views.roadmapPlace(plan.id)).toBeNull();
  });

  it('given two roadmaps, when each is left somewhere, then each keeps its own place, the last kept winning', async () => {
    // Arrange
    const { laptop } = await setUp();
    const plan = await laptop.views.add('home', { name: 'Plan', type: 'Roadmap' });
    const later = await laptop.views.add('home', { name: 'Later', type: 'Roadmap' });

    // Act
    await laptop.views.keepRoadmapPlace(plan.id, { zoom: 'weeks', from: '2030-03-04' });
    await laptop.views.keepRoadmapPlace(plan.id, { zoom: 'quarters', from: '2030-01-01' });
    await laptop.views.keepRoadmapPlace(later.id, { zoom: 'weeks', from: '2031-06-02' });

    // Assert
    expect(await laptop.views.roadmapPlace(plan.id)).toEqual({ zoom: 'quarters', from: '2030-01-01' });
    expect(await laptop.views.roadmapPlace(later.id)).toEqual({ zoom: 'weeks', from: '2031-06-02' });
  });

  it('given a view there is not or a place that is none, when kept, then it is refused, nothing kept', async () => {
    // Arrange
    const { laptop } = await setUp();
    const plan = await laptop.views.add('home', { name: 'Plan', type: 'Roadmap' });

    // Act, Assert
    await expect(
      laptop.views.keepRoadmapPlace('no-such-view', { zoom: 'weeks', from: '2030-03-04' }),
    ).rejects.toBeInstanceOf(ViewNotFoundError);
    await expect(
      laptop.views.keepRoadmapPlace(plan.id, { zoom: 'days' as 'weeks', from: '2030-03-04' }),
    ).rejects.toBeInstanceOf(ViewSettingInvalidError);
    await expect(laptop.views.keepRoadmapPlace(plan.id, { zoom: 'weeks', from: '2030-02-30' })).rejects.toBeInstanceOf(
      ViewSettingInvalidError,
    );
    expect(await laptop.views.roadmapPlace(plan.id)).toBeNull();
  });

  it('given views with no place kept on the device, when a place is read, then it is none', async () => {
    // Arrange
    const views = new ProjectViews({
      items: () => Promise.resolve({ ofKind: () => Promise.resolve([]) }),
      sync: { save: () => Promise.reject(new Error('Not saved.')) },
      keys: { requireFullDevice: () => Promise.resolve() },
      projects: () => ({ get: () => Promise.resolve(null) }),
    });

    // Act, Assert
    expect(await views.roadmapPlace('any')).toBeNull();
  });

  it.each([
    ['nothing', null],
    ['not JSON', 'months'],
    ['another zoom', '{"zoom":"days","from":"2030-03-01"}'],
    ['no day', '{"zoom":"weeks","from":"soon"}'],
    ['not an object', '[1]'],
  ])('given %s kept, when read, then it is no place', (_case, value) => {
    expect(readRoadmapPlace(value)).toBeNull();
  });
});

describe('renaming, changing the type of and deleting a view (UC-66 step 4, FR-VW-04, FR-HI-01)', () => {
  it('given a view with settings, when renamed and given another type, then it keeps them, each change in its history', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });
    clock.advance(1_000);
    await laptop.views.edit(list.id, { filters: { state: 'open' }, grouping: { field: 'state' } });
    clock.advance(1_000);

    // Act
    await laptop.views.rename(list.id, 'Open work');
    clock.advance(1_000);
    const table = await laptop.views.setType(list.id, 'Table');
    await syncAll(laptop, phone);

    // Assert
    expect(await phone.views.get(list.id)).toMatchObject({
      name: 'Open work',
      type: 'Table',
      filters: { state: 'open' },
      grouping: { field: 'state' },
      columns: ['title', 'state', 'column', 'start', 'due', 'tags'],
    });
    expect(table.type).toBe('Table');
    const changes = await changesOf(phone, list.id);
    expect(changes.slice(1)).toEqual([
      ['filters: null → {"state":"open"}', 'grouping: null → {"field":"state"}'],
      ['name: "Due soon" → "Open work"'],
      ['columns: null → ["title","state","column","start","due","tags"]', 'type: "List" → "Table"'],
    ]);
  });

  it('given a type set again, when saved, then nothing changes and no history is recorded', async () => {
    // Arrange
    const { laptop } = await setUp();
    const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });

    // Act
    await laptop.views.setType(list.id, 'List');
    await laptop.views.rename(list.id, 'Due soon');
    await laptop.views.edit(list.id, { filters: {} });

    // Assert
    expect(await changesOf(laptop, list.id)).toHaveLength(1);
  });

  it('given a view deleted, when the other device syncs, then it is gone there, its record kept saying when, its deletion in its history', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });
    clock.advance(1_000);

    // Act
    const deleted = await laptop.views.delete(list.id);
    await syncAll(laptop, phone);

    // Assert
    expect(deleted.view.name).toBe('Due soon');
    expect(named(await phone.views.list('home'))).toEqual(['Board (Board)']);
    expect(await phone.views.get(list.id)).toBeNull();
    const record = await phone.items.get(list.id);
    expect(record?.trashedAt).toBeNull();
    expect(readViewRecord(record?.body ?? new Uint8Array())?.removedAt).toBe(clock.now().getTime());
    expect((await changesOf(phone, list.id)).at(-1)).toEqual([`removedAt: null → ${String(clock.now().getTime())}`]);
    await expect(laptop.views.rename(list.id, 'Back')).rejects.toBeInstanceOf(ViewNotFoundError);
  });

  it('given a project’s board read, when its Board view was deleted, then the board names the Board view left', async () => {
    // Arrange
    const { laptop } = await setUp();
    const kanban = await laptop.views.add('home', { name: 'Kanban', type: 'Board' });
    const [board] = await laptop.views.list('home');

    // Act
    await laptop.views.delete(board?.id ?? '');

    // Assert
    expect((await laptop.projects.board('home'))?.view?.id).toBe(kanban.id);
  });
});

describe("an agent device and a project's views (UC-66 AF-04, §7, FR-CL-12)", () => {
  async function withAgent() {
    const set = await setUp();
    // Home's content key, given to the agent device as an agent device is given its projects.
    const key = set.vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
    if (key === undefined) {
      throw new Error('no key');
    }
    const agent = await device(set.vault, set.clock, { name: 'Agent', agentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
    await agent.engine.sync();
    return { ...set, agent };
  }

  it('given an agent device of the project, when it adds, renames, changes and edits a view, then the full devices take it', async () => {
    // Arrange
    const { laptop, agent } = await withAgent();

    // Act
    const list = await agent.views.add('home', { name: 'Agent list', type: 'List' });
    await agent.views.rename(list.id, 'Agent work');
    await agent.views.setType(list.id, 'Roadmap');
    await agent.views.edit(list.id, { filters: { state: 'open' } });
    await syncAll(agent, laptop);

    // Assert
    expect(await laptop.views.get(list.id)).toMatchObject({
      name: 'Agent work',
      type: 'Roadmap',
      filters: { state: 'open' },
    });
    expect((await laptop.items.get(list.id))?.rejection ?? null).toBeNull();
  });

  it('given an agent device, when it deletes a view, then it is refused naming the rule, and the view stays', async () => {
    // Arrange
    const { laptop, agent } = await withAgent();
    const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });
    await syncAll(laptop, agent);

    // Act
    const refused = agent.views.delete(list.id);

    // Assert
    await expect(refused).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(refused).rejects.toThrow('An agent device cannot delete views. Use a full device.');
    expect(named(await agent.views.list('home'))).toEqual(['Board (Board)', 'Due soon (List)']);
  });

  it('given an agent device’s revision deleting a view, made around the CLI, when a full device syncs, then it is rejected and the view stays', async () => {
    // Arrange
    // A folder or drive remote has no server to refuse it, and the memory remote lets it through as one does.
    const { laptop, agent, clock } = await withAgent();
    const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });
    await syncAll(laptop, agent);
    const held = await agent.items.get(list.id);
    await agent.engine.save({
      itemId: list.id,
      kind: VIEW_KIND,
      name: VIEW_KIND,
      contentKeyId: held?.contentKeyId ?? '',
      body: changeRecord(held?.body ?? new Uint8Array(), { removedAt: clock.now().getTime() }, clock.now().getTime()),
      expectedBody: held?.body ?? new Uint8Array(),
    });
    await agent.engine.sync();

    // Act
    await laptop.engine.sync();

    // Assert
    expect((await laptop.items.get(list.id))?.rejection).toBe('agent-deletion');
    expect(named(await laptop.views.list('home'))).toEqual(['Board (Board)', 'Due soon (List)']);
  });

  it('given an agent device’s view naming a project it was not given, when a full device syncs, then it is rejected', async () => {
    // Arrange
    const { laptop, agent, home } = await withAgent();
    const inbox = (await laptop.projects.list()).find((project) => project.inbox);
    await agent.engine.save({
      kind: VIEW_KIND,
      name: VIEW_KIND,
      contentKeyId: home.contentKeyId,
      body: writeViewRecord(
        {
          project: inbox?.id ?? '',
          name: 'Smuggled',
          type: 'List',
          position: 9,
          filters: null,
          sorting: null,
          grouping: null,
          columns: null,
        },
        1,
      ),
    });
    await agent.engine.sync();

    // Act
    await laptop.engine.sync();

    // Assert
    expect(named(await laptop.views.list(inbox?.id ?? ''))).toEqual(['Board (Board)']);
  });
});

describe('views merged from several devices (UC-66, as UC-30 merges columns)', () => {
  it('given the two views deleted on two devices offline, when they sync and a full device settles, then the view deleted last comes back on both', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const list = await laptop.views.add('home', { name: 'Due soon', type: 'List' });
    await syncAll(laptop, phone);
    const [board] = await laptop.views.list('home');
    await laptop.views.delete(list.id);
    clock.advance(1_000);
    await phone.views.delete(board?.id ?? '');

    // Act
    await syncAll(laptop, phone);
    const changed = await laptop.projects.settle();
    await syncAll(laptop, phone);

    // Assert
    expect(changed).toBe(1);
    expect(named(await laptop.views.list('home'))).toEqual(['Board (Board)']);
    expect(named(await phone.views.list('home'))).toEqual(['Board (Board)']);
    expect(readViewRecord((await phone.items.get(board?.id ?? ''))?.body ?? new Uint8Array())?.removedAt).toBeNull();
  });

  it('given two views given one name on two devices offline, when settled, then the newer is numbered on both', async () => {
    // Arrange
    const { laptop, phone, clock } = await setUp();
    const older = await laptop.views.add('home', { name: 'Due soon', type: 'List' });
    clock.advance(1_000);
    const newer = await phone.views.add('home', { name: 'due SOON', type: 'Table' });

    // Act
    await syncAll(laptop, phone);
    await phone.projects.settle();
    await syncAll(laptop, phone);

    // Assert
    expect((await laptop.views.get(older.id))?.name).toBe('Due soon');
    expect((await laptop.views.get(newer.id))?.name).toBe('due SOON 2');
    // Both took the place after Board: equal places go by id, which no device chose.
    expect(named(await phone.views.list('home')).sort()).toEqual([
      'Board (Board)',
      'Due soon (List)',
      'due SOON 2 (Table)',
    ]);
  });

  it('given views added on two devices offline past 20, when they sync, then all are kept and adding waits until fewer than 20', async () => {
    // Arrange
    const { laptop, phone } = await setUp();
    for (let n = 1; n <= 10; n++) {
      await laptop.views.add('home', { name: `Laptop ${String(n)}`, type: 'List' });
      await phone.views.add('home', { name: `Phone ${String(n)}`, type: 'List' });
    }

    // Act
    await syncAll(laptop, phone);
    const views = await laptop.views.list('home');
    const refused = laptop.views.add('home', { name: 'One more', type: 'List' });

    // Assert
    expect(views).toHaveLength(21);
    await expect(refused).rejects.toBeInstanceOf(ViewLimitReachedError);
    await laptop.views.delete(views[20]?.id ?? '');
    await expect(laptop.views.add('home', { name: 'One more', type: 'List' })).rejects.toBeInstanceOf(
      ViewLimitReachedError,
    );
    await laptop.views.delete(views[19]?.id ?? '');
    expect((await laptop.views.add('home', { name: 'One more', type: 'List' })).name).toBe('One more');
  });

  it('given views to settle, when an agent device settles, then it changes nothing, leaving them to a full device', async () => {
    // Arrange
    const vault = await unlockedVault();
    const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
    const laptop = await device(vault, clock);
    const project = await laptop.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        { kind: 'Normal', name: 'Ops', key: 'ops', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
        1,
      ),
    });
    for (const [position, column] of ['To do', 'Done'].entries()) {
      await laptop.engine.save({
        kind: BOARD_COLUMN_KIND,
        name: BOARD_COLUMN_KIND,
        contentKeyId: PROJECT_A_KEY_ID,
        body: writeBoardColumnRecord({ project: project.itemId, name: column, position }, 1),
      });
    }
    for (const at of [1, 2]) {
      await laptop.engine.save({
        kind: VIEW_KIND,
        name: VIEW_KIND,
        contentKeyId: PROJECT_A_KEY_ID,
        body: writeViewRecord(
          {
            project: project.itemId,
            name: 'Board',
            type: 'Board',
            position: at,
            filters: null,
            sorting: null,
            grouping: null,
            columns: null,
          },
          at,
        ),
      });
    }
    await laptop.engine.sync();
    const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID) ?? new Uint8Array();
    const agent = await device(vault, clock, { agentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
    await agent.engine.sync();

    // Act
    const changed = await agent.views.settle();

    // Assert
    expect(changed).toBe(0);
    expect(named(await agent.views.list('ops'))).toEqual(['Board (Board)', 'Board 2 (Board)']);
    expect(await laptop.views.settle()).toBe(1);
  });
});
