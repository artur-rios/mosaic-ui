import {
  BOARD_COLUMN_KIND,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  PROJECT_KIND,
  SessionEndedError,
  VaultKeyStore,
  AgentKeyStore,
  VIEW_KIND,
  writeBoardColumnRecord,
  writeProjectRecord,
  writeViewRecord,
  type AccountDevice,
} from '@mosaic/core';
import {
  createMemoryRecordStore,
  MemorySecureStorage,
  MemoryVaultStore,
  PROJECT_A_KEY_ID,
  unlockedVault,
  type UnlockedVault,
} from '@mosaic/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { exitCodeFor, UsageError } from '../output';
import { createFakeServices } from '../testing';
import { openSync } from './sync';
import { createTask, moveTask } from './task';
import {
  addView,
  deleteView,
  editView,
  formatViewChanged,
  formatViewDeleted,
  formatViews,
  formatViewShown,
  listViews,
  parseColumns,
  parseFilter,
  parseGroup,
  parseSort,
  renameView,
  retypeView,
  showView,
} from './view';

// UC-66 in the CLI (FR-VW-01 to FR-VW-05, FR-VW-08, FR-CL-02, FR-CL-03): `mosaic view list` lists a project's views and
// the one it opens on here; `add`, `rename`, `type`, `edit` and `delete` change them, a view given by its project key and
// its name, ignoring case, or its id; `show` prints a view's work items as a list, a board's columns, a table or a
// roadmap's dates, and as JSON (AF-05). Names and counts are refused saying why, exit 2 (AF-01 to AF-03); an agent device
// manages its projects' views but deletes none: refused naming the rule, exit 8 (AF-04). Dates are fixed days, never
// compared with a clock.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

function listed(id: string, signingPublicKey: Uint8Array, agent: boolean): AccountDevice {
  return {
    id,
    name: agent ? 'Agent' : 'Laptop',
    platform: 'Linux',
    client: 'Cli',
    kind: agent ? 'Agent' : 'Full',
    projects: agent ? [PROJECT_A_KEY_ID] : null,
    signedInAt: new Date('2026-12-12T10:00:00Z'),
    lastActiveAt: new Date('2026-12-12T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

/** A CLI of `vault`: a session, the vault's keys (or an agent's, of PROJECT_A_KEY_ID), its records. */
async function cliOf(vault: UnlockedVault, { agent = false }: { agent?: boolean } = {}) {
  const id = crypto.randomUUID();
  const storage = new MemorySecureStorage();
  const keys = await loadOrCreateDeviceKeys(storage);
  await new DeviceSessionStore(storage).save({
    accountId: 'account',
    deviceId: id,
    accessToken: 'access',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  });
  if (agent) {
    const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
    if (key === undefined) {
      throw new Error('no project key');
    }
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
  } else {
    await new VaultKeyStore(storage).save(vault.keys);
  }
  vault.remote.addDevice(listed(id, keys.signingPublicKey, agent));
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const services = createFakeServices({
    sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
    vaultRemote: () => vault.remote,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store,
        vault: new MemoryVaultStore(),
        trash: new MemoryVaultStore(),
        migration: { applied: 0, schemaVersion: 3 },
        close: () => undefined,
      }),
  });
  return { services };
}

const quiet = () => undefined;

/**
 * A laptop holding the normal project Home (`home`) under PROJECT_A_KEY_ID, its board To do, Doing and Done and its
 * Board view, with Paint (tagged home, from 2026-12-01, due 2026-12-20) and Shop (due 2026-12-15) in To do and Call the
 * plumber (tagged home) in Doing, uploaded.
 */
async function withHome() {
  const vault = await unlockedVault();
  const laptop = await cliOf(vault);
  const opened = await openSync(laptop.services, quiet);
  const project = await opened.engine.save({
    kind: PROJECT_KIND,
    name: PROJECT_KIND,
    contentKeyId: PROJECT_A_KEY_ID,
    body: writeProjectRecord(
      { kind: 'Normal', name: 'Home', key: 'home', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
      1,
    ),
  });
  for (const [position, name] of ['To do', 'Doing', 'Done'].entries()) {
    await opened.engine.save({
      kind: BOARD_COLUMN_KIND,
      name: BOARD_COLUMN_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeBoardColumnRecord({ project: project.itemId, name, position }, 1),
    });
  }
  await opened.engine.save({
    kind: VIEW_KIND,
    name: VIEW_KIND,
    contentKeyId: PROJECT_A_KEY_ID,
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
  await opened.engine.sync();
  opened.close();
  const task = (title: string, more: { tags?: string[]; start?: string; due?: string } = {}) =>
    createTask(laptop.services, quiet, { title, project: 'home', input: false, ...more });
  const paint = await task('Paint', { tags: ['home'], start: '2026-12-01', due: '2026-12-20' });
  const shop = await task('Shop', { due: '2026-12-15' });
  const call = await task('Call the plumber', { tags: ['home'] });
  await moveTask(laptop.services, quiet, { task: call.task.id, column: 'Doing' });
  return { vault, laptop, ids: { paint: paint.task.id, shop: shop.task.id, call: call.task.id } };
}

async function codeOf(promise: Promise<unknown>): Promise<{ code: unknown; message: unknown; exit: number }> {
  const error: unknown = await promise.catch((caught: unknown) => caught);
  const { code, message } = error as { code?: unknown; message?: unknown };
  return { code, message, exit: exitCodeFor(typeof code === 'string' ? code : '') };
}

describe('mosaic view list, add, rename and type (UC-66 steps 1, 2 and 4, FR-VW-03, FR-VW-04)', () => {
  it('given a project, when its views are listed, then it has its Board view, which it opens on here', async () => {
    // Arrange
    const { laptop } = await withHome();

    // Act
    const report = await listViews(laptop.services, quiet, { project: 'home' });

    // Assert
    expect(report).toMatchObject({
      project: { key: 'home', name: 'Home' },
      views: [{ name: 'Board', type: 'Board', position: 1, filter: '', filters: {}, sorting: null, grouping: null }],
    });
    expect(report.opening).toBe(report.views[0]?.id);
    expect(formatViews(report)).toBe(
      ['Views of Home (key home):', `  ${report.views[0]?.id.slice(0, 8) ?? ''}  board  Board  (opens here)`].join(
        '\n',
      ),
    );
  });

  it('given views added, when another CLI lists them, then they come in the order added, each uploaded', async () => {
    // Arrange
    const { vault, laptop } = await withHome();
    const phone = await cliOf(vault);

    // Act
    const added = await addView(laptop.services, quiet, { project: 'home', name: 'Due soon', type: 'list' });
    await addView(laptop.services, quiet, { project: 'home', name: 'Sheet', type: 'TABLE' });
    const report = await listViews(phone.services, quiet, { project: 'home' });

    // Assert
    expect(added).toMatchObject({
      action: 'added',
      changed: true,
      synced: true,
      view: { name: 'Due soon', position: 2 },
    });
    expect(formatViewChanged(added)).toBe('Added the list view Due soon to Home (key home), and uploaded it.');
    expect(report.views.map((view) => [view.name, view.type, view.columns])).toEqual([
      ['Board', 'Board', null],
      ['Due soon', 'List', null],
      ['Sheet', 'Table', ['title', 'state', 'column', 'start', 'due', 'tags']],
    ]);
  });

  it.each([
    ['taken in other case', 'board', 'view-name-taken'],
    ['empty', ' ', 'view-name-required'],
    ['over 50 characters', 'x'.repeat(51), 'view-name-too-long'],
  ])('given a name %s, when added, then it is a usage error saying why, exit 2 (AF-03)', async (_case, name, code) => {
    // Arrange
    const { laptop } = await withHome();

    // Act
    const refused = await codeOf(addView(laptop.services, quiet, { project: 'home', name, type: 'list' }));

    // Assert
    expect(refused).toMatchObject({ code, exit: 2 });
  });

  it('given a type there is not, when added, then it is a usage error naming the four', async () => {
    // Arrange
    const { laptop } = await withHome();

    // Act
    const refused = await codeOf(addView(laptop.services, quiet, { project: 'home', name: 'Kanban', type: 'kanban' }));

    // Assert
    expect(refused).toEqual({
      code: 'view-type-invalid',
      message: 'A view is a list, a table, a board or a roadmap.',
      exit: 2,
    });
  });

  it('given 20 views, when another is added, then it is refused saying why, exit 2 (AF-01)', async () => {
    // Arrange
    const { laptop } = await withHome();
    for (let n = 2; n <= 20; n++) {
      await addView(laptop.services, quiet, { project: 'home', name: `View ${String(n)}`, type: 'list' });
    }

    // Act
    const refused = await codeOf(addView(laptop.services, quiet, { project: 'home', name: 'One more', type: 'list' }));

    // Assert
    expect(refused).toEqual({
      code: 'view-limit-reached',
      message: 'A project has at most 20 views: delete one before adding another.',
      exit: 2,
    });
  });

  it('given a view with settings, when renamed and given another type, then it keeps them, each said', async () => {
    // Arrange
    const { laptop } = await withHome();
    await addView(laptop.services, quiet, { project: 'home', name: 'Due soon', type: 'list' });
    await editView(laptop.services, quiet, { project: 'home', view: 'due soon', filter: 'state:open', group: 'state' });

    // Act
    const renamed = await renameView(laptop.services, quiet, { project: 'home', view: 'DUE SOON', name: 'Open work' });
    const retyped = await retypeView(laptop.services, quiet, { project: 'home', view: 'open work', type: 'roadmap' });
    const again = await retypeView(laptop.services, quiet, { project: 'home', view: 'Open work', type: 'Roadmap' });

    // Assert
    expect(renamed).toMatchObject({ action: 'renamed', changed: true, previous: { name: 'Due soon', type: 'List' } });
    expect(formatViewChanged(renamed)).toBe(
      'Renamed the view Due soon of Home (key home) to Open work, and uploaded it.',
    );
    expect(retyped.view).toMatchObject({ type: 'Roadmap', filter: 'state:open', grouping: { field: 'state' } });
    expect(formatViewChanged(retyped)).toBe(
      'The view Open work of Home (key home) is a roadmap now, its filters, sorting and grouping kept, and uploaded it.',
    );
    expect(again.changed).toBe(false);
    expect(formatViewChanged(again)).toBe('The view Open work is a roadmap already.');
  });
});

describe('mosaic view edit (UC-66 step 3, FR-VW-05)', () => {
  it('given a filter with every key, a sorting, a grouping and table fields, when edited, then the view keeps them, columns by id', async () => {
    // Arrange
    const { laptop } = await withHome();
    await addView(laptop.services, quiet, { project: 'home', name: 'Sheet', type: 'table' });

    // Act
    const edited = await editView(laptop.services, quiet, {
      project: 'home',
      view: 'sheet',
      filter:
        'state:open column:"to do",Doing tag:home,errands milestone:none start:2026-12-01.. due:..2026-12-31 paint',
      sort: 'due:desc',
      group: 'column',
      columns: 'title,due,tags',
    });

    // Assert
    const board = await listViews(laptop.services, quiet, { project: 'home' });
    expect(edited.view.filters).toMatchObject({
      state: 'open',
      tags: ['home', 'errands'],
      milestones: ['none'],
      start: { from: '2026-12-01', to: null },
      due: { from: null, to: '2026-12-31' },
      text: 'paint',
    });
    expect(edited.view.filters.columns).toHaveLength(2);
    expect(edited.view.filter).toBe(
      'state:open column:"To do",Doing tag:home,errands milestone:none start:2026-12-01.. due:..2026-12-31 text:paint',
    );
    expect(edited.view).toMatchObject({
      sorting: { field: 'due', direction: 'desc' },
      grouping: { field: 'column' },
      columns: ['title', 'due', 'tags'],
    });
    expect(board.views[1]?.filter).toBe(edited.view.filter);
    expect(formatViewChanged(edited)).toContain('Changed the view Sheet of Home (key home) (filter state:open');
  });

  it('given --no-filter and none for the sorting and grouping, when edited, then they are cleared', async () => {
    // Arrange
    const { laptop } = await withHome();
    await addView(laptop.services, quiet, { project: 'home', name: 'Due soon', type: 'list' });
    await editView(laptop.services, quiet, { project: 'home', view: 'Due soon', filter: 'tag:home', sort: 'title' });

    // Act
    const cleared = await editView(laptop.services, quiet, {
      project: 'home',
      view: 'Due soon',
      filter: false,
      sort: 'none',
      group: 'none',
    });

    // Assert
    expect(cleared.view).toMatchObject({ filter: '', filters: {}, sorting: null, grouping: null });
  });

  it.each([
    ['a key there is not', { filter: 'colour:red' }, 'usage', '--filter takes the keys state, column, tag'],
    ['a column the board has not', { filter: 'column:Review' }, 'column-not-found', 'no column with this name'],
    ['a milestone of a normal project', { filter: 'milestone:Beta' }, 'milestone-project-not-issue', 'milestones'],
    ['a date that is no day', { filter: 'due:2026-02-30' }, 'view-setting-invalid', 'A date is a day'],
    ['a sorting there is not', { sort: 'colour' }, 'usage', '--sort takes title, start, due, created or none'],
    ['nothing to change', {}, 'usage', 'Nothing to change'],
  ])('given %s, when edited, then it is a usage error saying why, exit 2', async (_case, options, code, message) => {
    // Arrange
    const { laptop } = await withHome();

    // Act
    const refused = await codeOf(editView(laptop.services, quiet, { project: 'home', view: 'Board', ...options }));

    // Assert
    expect(refused).toMatchObject({ code, exit: 2 });
    expect(String(refused.message)).toContain(message);
  });
});

describe('mosaic view show (UC-66 step 3, AF-05, FR-TK-09, FR-VW-08)', () => {
  it('given a list filtered and sorted, when shown, then it prints its work items, and as JSON each as a task is', async () => {
    // Arrange
    const { laptop, ids } = await withHome();
    await addView(laptop.services, quiet, { project: 'home', name: 'Home jobs', type: 'list' });
    await editView(laptop.services, quiet, { project: 'home', view: 'Home jobs', filter: 'tag:HOME', sort: 'title' });

    // Act
    const report = await showView(laptop.services, quiet, { project: 'home', view: 'home jobs' });

    // Assert
    expect(report).toMatchObject({ view: { name: 'Home jobs', type: 'List' }, count: 2, undated: null, fields: null });
    expect(report.groups).toEqual([
      {
        name: null,
        workItems: [
          expect.objectContaining({ title: 'Call the plumber' }),
          expect.objectContaining({ title: 'Paint', column: { id: expect.any(String) as string, name: 'To do' } }),
        ],
      },
    ]);
    expect(formatViewShown(report)).toBe(
      [
        'Home jobs, a list of Home (key home): 2 work items (filter tag:HOME; sorted by title asc).',
        `  ${ids.call.slice(0, 8)}  Doing  -           Call the plumber`,
        `  ${ids.paint.slice(0, 8)}  To do  2026-12-20  Paint`,
      ].join('\n'),
    );
  });

  it('given a table grouped by column, when shown, then it prints a table of its fields under each column', async () => {
    // Arrange
    const { laptop } = await withHome();
    await addView(laptop.services, quiet, { project: 'home', name: 'Sheet', type: 'table' });
    await editView(laptop.services, quiet, {
      project: 'home',
      view: 'Sheet',
      group: 'column',
      columns: 'title,due,tags',
    });

    // Act
    const report = await showView(laptop.services, quiet, { project: 'home', view: 'Sheet' });

    // Assert
    expect(report.fields).toEqual(['title', 'due', 'tags']);
    expect(formatViewShown(report)).toBe(
      [
        'Sheet, a table of Home (key home): 3 work items (grouped by column).',
        '  Title             Due         Tags',
        'To do:',
        '  Paint             2026-12-20  home',
        '  Shop              2026-12-15  -',
        'Doing:',
        '  Call the plumber  -           home',
      ].join('\n'),
    );
  });

  it('given a roadmap, when shown, then the dated work items come by their dates, the others apart, the timeline left to the app, its grouping ignored (UC-68)', async () => {
    // Arrange
    const { laptop, ids } = await withHome();
    await addView(laptop.services, quiet, { project: 'home', name: 'Plan', type: 'roadmap' });
    await editView(laptop.services, quiet, { project: 'home', view: 'Plan', group: 'column' });

    // Act
    const report = await showView(laptop.services, quiet, { project: 'home', view: 'Plan' });

    // Assert
    expect(report.undated?.map((task) => task.title)).toEqual(['Call the plumber']);
    expect(formatViewShown(report)).toBe(
      [
        'Plan, a roadmap of Home (key home): 3 work items (grouped by column).',
        'The app draws this roadmap as a timeline: here, its work items are listed by their dates.',
        `  ${ids.paint.slice(0, 8)}  To do  2026-12-01 → 2026-12-20  Paint`,
        `  ${ids.shop.slice(0, 8)}  To do  2026-12-15               Shop`,
        'No dates:',
        `  ${ids.call.slice(0, 8)}  Doing  -  Call the plumber`,
      ].join('\n'),
    );
  });

  it('given a view shown, when the project is shown without one, then it shows that view, the one this CLI used last; the board otherwise', async () => {
    // Arrange
    const { vault, laptop } = await withHome();
    const phone = await cliOf(vault);
    await addView(laptop.services, quiet, { project: 'home', name: 'Plan', type: 'roadmap' });
    const board = await showView(laptop.services, quiet, { project: 'home' });

    // Act
    await showView(laptop.services, quiet, { project: 'home', view: 'Plan' });
    const again = await showView(laptop.services, quiet, { project: 'home' });
    const elsewhere = await showView(phone.services, quiet, { project: 'home' });
    const listed = await listViews(laptop.services, quiet, { project: 'home' });

    // Assert
    expect(board.view.name).toBe('Board');
    expect(board.groups.map((group) => [group.name, group.workItems.length])).toEqual([
      ['To do', 2],
      ['Doing', 1],
      ['Done', 0],
    ]);
    expect(formatViewShown(board)).toContain('Done:\n  No work items.');
    expect(again.view.name).toBe('Plan');
    expect(elsewhere.view.name).toBe('Board');
    expect(listed.opening).toBe(again.view.id);
  });

  it('given a view there is not, when shown, then it is a usage error, exit 2', async () => {
    // Arrange
    const { laptop } = await withHome();

    // Act
    const refused = await codeOf(showView(laptop.services, quiet, { project: 'home', view: 'Nope' }));

    // Assert
    expect(refused).toMatchObject({ code: 'view-not-found', exit: 2 });
  });
});

describe('mosaic view delete (UC-66 step 4, AF-02, AF-04)', () => {
  it('given two views, when one is deleted, then the other CLI lists the one left, and the last is refused, exit 2', async () => {
    // Arrange
    const { vault, laptop } = await withHome();
    const phone = await cliOf(vault);
    await addView(laptop.services, quiet, { project: 'home', name: 'Due soon', type: 'list' });

    // Act
    const deleted = await deleteView(laptop.services, quiet, { project: 'home', view: 'due soon' });
    const left = await listViews(phone.services, quiet, { project: 'home' });
    const refused = await codeOf(deleteView(phone.services, quiet, { project: 'home', view: 'Board' }));

    // Assert
    expect(deleted).toMatchObject({ view: { name: 'Due soon' }, synced: true });
    expect(formatViewDeleted(deleted)).toBe('Deleted the view Due soon of Home (key home), and uploaded it.');
    expect(left.views.map((view) => view.name)).toEqual(['Board']);
    expect(refused).toEqual({
      code: 'view-minimum-reached',
      message: 'A project keeps at least 1 view: add another before deleting this one.',
      exit: 2,
    });
  });

  it('given an agent device of the project, when it adds, renames, edits and deletes a view, then all is taken but the deletion, refused naming the rule, exit 8', async () => {
    // Arrange
    const { vault, laptop } = await withHome();
    const agent = await cliOf(vault, { agent: true });

    // Act
    const added = await addView(agent.services, quiet, { project: 'home', name: 'Agent work', type: 'list' });
    await renameView(agent.services, quiet, { project: 'home', view: 'Agent work', name: 'Agent jobs' });
    await editView(agent.services, quiet, { project: 'home', view: 'Agent jobs', filter: 'state:open' });
    const refused = await codeOf(deleteView(agent.services, quiet, { project: 'home', view: 'Agent jobs' }));
    const listed = await listViews(laptop.services, quiet, { project: 'home' });

    // Assert
    expect(added.synced).toBe(true);
    expect(refused).toEqual({
      code: 'agent-device-refused',
      message: 'An agent device cannot delete views. Use a full device.',
      exit: 8,
    });
    expect(listed.views.map((view) => [view.name, view.filter])).toEqual([
      ['Board', ''],
      ['Agent jobs', 'state:open'],
    ]);
  });
});

describe('the filter, sorting, grouping and fields as given', () => {
  const resolve = {
    column: (name: string) => `id-of-${name.toLowerCase()}`,
    milestone: (given: string) => Promise.resolve(`m-${given}`),
  };

  it('given quoted values, a label, one day, a closed state and words, when parsed, then each kind is kept', async () => {
    await expect(
      parseFilter(
        'label:"needs review",bug state:closed due:2026-12-24 milestone:Beta,NONE fix the "login page"',
        resolve,
      ),
    ).resolves.toEqual({
      tags: ['needs review', 'bug'],
      state: 'done',
      due: { from: '2026-12-24', to: '2026-12-24' },
      milestones: ['m-Beta', 'none'],
      text: 'fix the login page',
    });
  });

  it.each([
    ['a key twice', 'tag:a tag:b', '--filter takes tag: once'],
    ['a quote not closed', 'column:"To do', 'A quote of --filter is not closed'],
    ['a state there is not', 'state:later', 'state: is open, or done'],
    ['two ranges', 'due:a..b..c', 'due: takes one range'],
  ])('given %s, when parsed, then it is a usage error saying why', async (_case, expression, message) => {
    await expect(parseFilter(expression, resolve)).rejects.toBeInstanceOf(UsageError);
    await expect(parseFilter(expression, resolve)).rejects.toThrow(message);
  });

  it('given sortings, groupings and fields, when parsed, then they are kept, none clearing', () => {
    expect(parseSort('Due')).toEqual({ field: 'due', direction: 'asc' });
    expect(parseSort('created:desc')).toEqual({ field: 'created', direction: 'desc' });
    expect(parseSort('none')).toBeNull();
    expect(() => parseSort('due:up')).toThrow(UsageError);
    expect(parseGroup('Milestone')).toEqual({ field: 'milestone' });
    expect(parseGroup('none')).toBeNull();
    expect(() => parseGroup('tag')).toThrow('--group takes column, state, milestone or none.');
    expect(parseColumns(' title, Due ,tags')).toEqual(['title', 'due', 'tags']);
    expect(parseColumns('default')).toBeNull();
    expect(() => parseColumns('title,colour')).toThrow(UsageError);
  });
});
