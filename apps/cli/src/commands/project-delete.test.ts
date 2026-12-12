import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessionStore,
  HISTORY_ENTRY_KIND,
  InboxNotDeletableError,
  loadOrCreateDeviceKeys,
  RemoteUnavailableError,
  SessionEndedError,
  VaultKeyStore,
  type AccountDevice,
  type Project,
  type ProjectDeletion,
} from '@mosaic/core';
import {
  createMemoryRecordStore,
  MemorySecureStorage,
  MemoryVaultStore,
  PROJECT_A_KEY_ID,
  unlockedVault,
  type UnlockedVault,
} from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor, UsageError } from '../output';
import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import {
  createProject,
  deleteProject,
  deletionChoice,
  formatProjectDeleted,
  listProjects,
  makeInbox,
  renameProject,
  type ProjectDeletedReport,
} from './project';
import {
  deleteFromTrash,
  formatTrash,
  formatTrashDeleted,
  formatTrashRestored,
  listTrash,
  restoreFromTrash,
  type TrashRestoredReport,
} from './trash';
import { openSync } from './sync';

// UC-31 in the CLI (FR-CL-02): `mosaic project delete <key>` puts a project in the Trash with its board, asking at a
// terminal, or taking --yes, and where its tasks (--tasks inbox|trash) or its issues and milestones (--issues
// <key>|trash) go when it holds some; the Inbox is never deleted (AF-01) and an agent device cannot delete (AF-05).
// `mosaic trash list|restore|delete` show and handle the project's entry, restored under a numbered name or key when
// they were taken since.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

function listed(id: string, signingPublicKey: Uint8Array, agent: boolean): AccountDevice {
  return {
    id,
    name: id,
    platform: 'Linux',
    client: 'Cli',
    kind: agent ? 'Agent' : 'Full',
    projects: agent ? [PROJECT_A_KEY_ID] : null,
    signedInAt: new Date('2026-12-07T10:00:00Z'),
    lastActiveAt: new Date('2026-12-07T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

/** A device of `vault`: a session, the vault's keys (or an agent's), its records, vault folder and Trash area. */
async function deviceOf(vault: UnlockedVault, { agent = false } = {}) {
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
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, new Uint8Array(32)]]) });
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
  return { storage, services };
}

function collect() {
  const warnings: { code: string; message: string }[] = [];
  return { warnings, warn: (code: string, message: string) => warnings.push({ code, message }) };
}

const quiet = () => undefined;

/** A terminal where a person answers each of `answers` in turn. */
function terminalAnswering(...answers: string[]) {
  const ask = vi.fn<Terminal['ask']>(() => Promise.resolve(answers.shift() ?? ''));
  const terminal: Terminal = { interactive: true, ask, readStdin: () => Promise.resolve('') };
  return { terminal, ask };
}

describe('mosaic project delete (UC-31)', () => {
  it('given a project without work items, when deleted with --yes, then it is in the Trash with its board, listed no more, and uploaded (AF-02)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    const phone = await deviceOf(vault);
    await createProject(cli.services, quiet, { kind: 'issue', name: 'Mosaic app', key: 'app' });
    const { warn, warnings } = collect();

    // Act
    const report = await deleteProject(cli.services, warn, { project: 'app', yes: true, input: false });

    // Assert
    expect(report).toEqual({
      project: expect.objectContaining({ kind: 'issue', name: 'Mosaic app', key: 'app' }) as unknown,
      trashedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u) as unknown,
      held: { workItems: 0, milestones: 0 },
      movedTo: null,
      synced: true,
    });
    expect(warnings).toEqual([]);
    expect((await listProjects(phone.services, quiet)).projects).toEqual([]);
    const trash = await listTrash(phone.services, quiet);
    expect(trash.entries).toEqual([
      expect.objectContaining({
        id: report.project.id,
        kind: 'project',
        path: 'Mosaic app',
        daysLeft: 30,
        project: { kind: 'issue', key: 'app', workItems: 0 },
      }),
    ]);
  });

  it('given a person at a terminal, when they answer yes, then it asks naming the project and deletes it; no, and nothing is', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
    await createProject(cli.services, quiet, { kind: 'normal', name: 'Work' });
    const yes = terminalAnswering('y');
    const no = terminalAnswering('n');

    // Act
    const deleted = await deleteProject({ ...cli.services, terminal: yes.terminal }, quiet, {
      project: 'home',
      input: true,
    });
    const cancelled = deleteProject({ ...cli.services, terminal: no.terminal }, quiet, {
      project: 'work',
      input: true,
    });

    // Assert
    expect(deleted.project.key).toBe('home');
    expect(yes.ask).toHaveBeenCalledExactlyOnceWith(
      'Delete the project Home (key home)? It goes to the Trash with its board for 30 days. [y/N] ',
    );
    await expect(cancelled).rejects.toMatchObject({
      code: 'project-deletion-cancelled',
      message: 'Nothing was deleted.',
    });
    expect((await listProjects(cli.services, quiet)).projects.map((project) => project.key)).toEqual(['work']);
  });

  it.each([
    ['without a terminal', true],
    ['with --no-input', false],
  ])(
    'given no --yes %s, when deleting, then it is a usage error naming --yes, and nothing is deleted',
    async (_case, input) => {
      // Arrange
      const vault = await unlockedVault();
      const cli = await deviceOf(vault);
      await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
      const { terminal } = terminalAnswering('y');
      const services = input ? cli.services : { ...cli.services, terminal };

      // Act
      const act = deleteProject(services, quiet, { project: 'home', input });

      // Assert
      await expect(act).rejects.toBeInstanceOf(UsageError);
      await expect(act).rejects.toThrow(
        'Deleting a project asks you to confirm. Pass --yes to delete it without asking.',
      );
      expect((await listProjects(cli.services, quiet)).projects.map((project) => project.key)).toEqual(['home']);
    },
  );

  it('given the Inbox, when deleted, then it is refused and exits 2 (AF-01)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await makeInbox(cli.services, quiet);

    // Act
    const act = deleteProject(cli.services, quiet, { project: 'inbox', yes: true, input: false });

    // Assert
    await expect(act).rejects.toBeInstanceOf(InboxNotDeletableError);
    expect(exitCodeFor(new InboxNotDeletableError().code)).toBe(2);
  });

  it('given an agent device, when it deletes a project, then it is refused before anything is read, and exits 8 (AF-05)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const act = deleteProject(agent.services, quiet, { project: 'home', yes: true, input: false });

    // Assert
    await expect(act).rejects.toEqual(
      new AgentDeviceRefusedError('An agent device cannot delete projects. Use a full device.'),
    );
    expect(exitCodeFor(new AgentDeviceRefusedError('x').code)).toBe(8);
    expect((await vault.remote.listChanges(null)).changes).toEqual([]);
  });

  it.each([
    ['normal', { issues: 'trash' }, "--issues is for an issue project's issues and milestones: pass --tasks."],
    ['issue', { tasks: 'trash' as const }, "--tasks is for a normal project's tasks: pass --issues."],
  ] as const)(
    'given a %s project, when the option of the other kind is given, then it is a usage error and nothing is deleted',
    async (kind, given, message) => {
      // Arrange
      const vault = await unlockedVault();
      const cli = await deviceOf(vault);
      await createProject(cli.services, quiet, { kind, name: 'Home' });

      // Act
      const act = deleteProject(cli.services, quiet, { project: 'home', yes: true, input: false, ...given });

      // Assert
      await expect(act).rejects.toThrow(message);
      expect((await listProjects(cli.services, quiet)).projects.map((project) => project.key)).toContain('home');
    },
  );

  it('given the server unreachable, when a project is deleted, then it is deleted here and waits, warnings naming no project (NFR-14)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
    const { warn, warnings } = collect();
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());

    // Act
    const report = await deleteProject(cli.services, warn, { project: 'home', yes: true, input: false });

    // Assert
    expect(report.synced).toBe(false);
    expect(warnings.map((warning) => warning.code)).toEqual(['projects-out-of-date', 'sync-pending']);
    expect(warnings.map((warning) => warning.message).join(' ')).not.toMatch(/Home|home/u);
  });
});

function project(fields: Partial<Project>): Project {
  return {
    id: 'p1',
    kind: 'Normal',
    name: 'Home',
    key: 'home',
    inbox: false,
    contentKeyId: 'k1',
    createdAt: 0,
    openWorkItems: 0,
    ...fields,
  };
}

const INBOX = project({ id: 'p0', name: 'Inbox', key: 'inbox', inbox: true });
const API = project({ id: 'p2', kind: 'Issue', name: 'Mosaic api', key: 'api' });

function deletionOf(kind: 'Normal' | 'Issue', workItems: number, moveTargets: Project[]): ProjectDeletion {
  return {
    project: project({ kind, key: kind === 'Normal' ? 'home' : 'app' }),
    held: { workItems, milestones: kind === 'Issue' ? 1 : 0 },
    moveTargets,
  };
}

describe('deletionChoice (UC-31 step 2, AF-02, AF-04)', () => {
  const offline = { interactive: false, ask: () => Promise.reject(new Error('Not asked.')) } as unknown as Terminal;

  it.each([
    [{ tasks: 'inbox' as const }, { workItems: 'move' }],
    [{ tasks: 'trash' as const }, { workItems: 'trash' }],
  ])('given a normal project holding tasks and %j, when chosen, then they go as told', async (given, choice) => {
    expect(await deletionChoice(deletionOf('Normal', 2, [INBOX]), { ...given, input: false }, offline)).toEqual(choice);
  });

  it.each([
    [{ issues: 'api' }, { workItems: 'move', moveTo: 'api' }],
    [{ issues: 'trash' }, { workItems: 'trash' }],
  ])('given an issue project holding issues and %j, when chosen, then they go as told', async (given, choice) => {
    expect(await deletionChoice(deletionOf('Issue', 2, [API]), { ...given, input: false }, offline)).toEqual(choice);
  });

  it('given a project holding nothing, when chosen without an option, then nothing is asked (AF-02)', async () => {
    expect(await deletionChoice(deletionOf('Normal', 0, [INBOX]), { input: true }, offline)).toEqual({});
  });

  it.each([
    ['Normal', [INBOX], 'The project holds 2 tasks: pass --tasks inbox or --tasks trash.'],
    [
      'Issue',
      [API],
      'The project holds 2 issues and 1 milestone: pass --issues with the key of another issue project, or --issues trash.',
    ],
    [
      'Issue',
      [],
      'The project holds 2 issues and 1 milestone, and there is no other issue project to move them to: pass --issues trash.',
    ],
  ] as const)(
    'given a %s project holding work items and no option nor terminal, when chosen, then it is a usage error naming the option',
    async (kind, targets, message) => {
      const act = deletionChoice(deletionOf(kind, 2, [...targets]), { input: true }, offline);

      await expect(act).rejects.toBeInstanceOf(UsageError);
      await expect(act).rejects.toThrow(message);
    },
  );

  it.each([
    ['Normal', [INBOX], 'inbox', { workItems: 'move' }],
    ['Normal', [INBOX], 'TRASH', { workItems: 'trash' }],
    ['Issue', [API], 'api', { workItems: 'move', moveTo: 'api' }],
    ['Issue', [], 'trash', { workItems: 'trash' }],
  ] as const)(
    'given a %s project holding work items and a person at a terminal answering %s, when chosen, then they go as answered',
    async (kind, targets, answer, choice) => {
      const { terminal, ask } = terminalAnswering(answer);

      const chosen = await deletionChoice(deletionOf(kind, 2, [...targets]), { input: true }, terminal);

      expect(chosen).toEqual(choice);
      expect(ask).toHaveBeenCalledOnce();
    },
  );

  it('given a person at a terminal asked where the tasks go, when answering anything else, then nothing is deleted', async () => {
    const { terminal, ask } = terminalAnswering('maybe');

    const act = deletionChoice(deletionOf('Normal', 3, [INBOX]), { input: true }, terminal);

    await expect(act).rejects.toMatchObject({ code: 'project-deletion-cancelled' });
    expect(ask).toHaveBeenCalledExactlyOnceWith(
      'The project holds 3 tasks. Move them to the Inbox, or delete them with it? [inbox/trash] ',
    );
  });

  it('given an issue project at a terminal, when asked, then the question names the other issue projects', async () => {
    const { terminal, ask } = terminalAnswering('');

    await deletionChoice(deletionOf('Issue', 2, [API]), { input: true }, terminal).catch(() => undefined);
    await deletionChoice(deletionOf('Issue', 2, []), { input: true }, terminal).catch(() => undefined);

    expect(ask.mock.calls.map(([question]) => question)).toEqual([
      'The project holds 2 issues and 1 milestone. Move them to another issue project (api), or delete them with it? [<key>/trash] ',
      'The project holds 2 issues and 1 milestone, and there is no other issue project to move them to. Delete them with it? [trash] ',
    ]);
  });
});

describe('mosaic trash and a deleted project (UC-51, UC-52 for a project)', () => {
  it('given a project deleted whose name and key were taken since, when restored by its name, then it comes back numbered and uploaded', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    const phone = await deviceOf(vault);
    await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
    await deleteProject(cli.services, quiet, { project: 'home', yes: true, input: false });
    await createProject(cli.services, quiet, { kind: 'issue', name: 'Office' });
    await renameProject(cli.services, quiet, { project: 'office', name: 'HOME', key: 'home' });

    // Act
    const report = await restoreFromTrash(cli.services, quiet, { entry: 'home' });

    // Assert
    expect(report).toMatchObject({
      kind: 'project',
      from: 'Home',
      path: 'Home 2',
      project: { kind: 'normal', key: 'home-2', fromKey: 'home' },
      synced: true,
    });
    expect((await listProjects(phone.services, quiet)).projects.map((each) => `${each.name}/${each.key}`)).toEqual([
      'HOME/home',
      'Home 2/home-2',
    ]);
  });

  it('given a project deleted, when its entry is deleted permanently with --yes, then nothing of it is left on the server but its history', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    const created = await createProject(cli.services, quiet, { kind: 'issue', name: 'Mosaic app', key: 'app' });
    await deleteProject(cli.services, quiet, { project: 'app', yes: true, input: false });

    // Act
    const report = await deleteFromTrash(cli.services, quiet, { entry: created.project.id, yes: true, input: false });

    // Assert
    expect(report).toMatchObject({ kind: 'project', path: 'Mosaic app', files: [], folders: [], synced: true });
    const left = (await vault.remote.listChanges(null)).changes.filter((change) => change.deleted !== true);
    // The history entries of the project's and its view's creation (FR-HI-01) stay: removing an item's history when it
    // is deleted permanently comes with UC-69.
    const opened = await openSync(cli.services, quiet);
    const history = (await opened.items.ofKind(HISTORY_ENTRY_KIND)).map((item) => item.itemId);
    opened.close();
    expect(history).toHaveLength(2);
    expect(left.map((change) => change.itemId).sort()).toEqual([...history].sort());
    expect((await listTrash(cli.services, quiet)).entries).toEqual([]);
  });

  it('given a project deleted, when its entry is deleted at a terminal, then the question says its board goes with it', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
    await deleteProject(cli.services, quiet, { project: 'home', yes: true, input: false });
    const { terminal, ask } = terminalAnswering('y');

    // Act
    await deleteFromTrash({ ...cli.services, terminal }, quiet, { entry: 'Home', input: true });

    // Assert
    expect(ask).toHaveBeenCalledExactlyOnceWith(
      'Delete the project Home permanently? Its board goes with it. It is deleted from every device, and cannot be restored. [y/N] ',
    );
  });
});

describe('a deleted project as text', () => {
  const home = { id: 'p1', kind: 'normal' as const, name: 'Home', key: 'home', inbox: false, openWorkItems: 0 };
  const report: ProjectDeletedReport = {
    project: home,
    trashedAt: '2026-12-07T10:00:00.000Z',
    held: { workItems: 0, milestones: 0 },
    movedTo: null,
    synced: true,
  };

  it('given a project deleted, when formatted, then it says it went to the Trash, and where its work items went', () => {
    expect(formatProjectDeleted(report)).toBe(
      'Deleted the project Home (key home) to the Trash, and uploaded the change.',
    );
    expect(formatProjectDeleted({ ...report, synced: false })).toBe(
      'Deleted the project Home (key home) to the Trash.',
    );
    expect(
      formatProjectDeleted({
        ...report,
        held: { workItems: 3, milestones: 0 },
        movedTo: { ...home, id: 'p0', name: 'Inbox', key: 'inbox', inbox: true },
      }),
    ).toBe(
      'Deleted the project Home (key home) to the Trash, its 3 tasks moved to Inbox (key inbox), and uploaded the change.',
    );
    expect(
      formatProjectDeleted({
        ...report,
        project: { ...home, kind: 'issue', name: 'Mosaic app', key: 'app' },
        held: { workItems: 2, milestones: 1 },
        synced: false,
      }),
    ).toBe('Deleted the project Mosaic app (key app) to the Trash, its 2 issues and 1 milestone with it.');
  });

  it('given a project in the Trash, when listed, restored and deleted as text, then each says it is a project, with its key', () => {
    const entry = {
      id: 'p1',
      kind: 'project',
      path: 'Home',
      trashedAt: '2026-12-07T10:00:00.000Z',
      purgeAt: '2027-01-06T10:00:00.000Z',
      daysLeft: 30,
      expired: false,
      files: [],
      folders: [],
      project: { kind: 'normal' as const, key: 'home', workItems: 0 },
    };
    const restored: TrashRestoredReport = {
      id: 'p1',
      kind: 'project',
      from: 'Home',
      path: 'Home',
      files: [],
      folders: [],
      renamed: [],
      project: { kind: 'normal', key: 'home', fromKey: 'home' },
      synced: true,
    };

    expect(formatTrash({ entries: [entry] }, 'UTC')).toBe(
      [
        'Home (normal project home), deleted 2026-12-07, 30 days left. Id p1',
        '',
        'Restore one with `mosaic trash restore <path or id>`.',
      ].join('\n'),
    );
    expect(
      formatTrash({ entries: [{ ...entry, project: { ...entry.project, kind: 'issue', workItems: 2 } }] }, 'UTC'),
    ).toContain('Home (issue project home, with 2 work items), deleted');
    expect(formatTrashRestored(restored)).toBe('Restored the project Home (key home) and uploaded the change.');
    expect(
      formatTrashRestored({
        ...restored,
        path: 'Home 2',
        project: { kind: 'normal', key: 'home-2', fromKey: 'home' },
        synced: false,
      }),
    ).toBe('Restored the project Home (key home) as Home 2 (key home-2): another project has its name or key now.');
    expect(
      formatTrashDeleted({
        id: 'p1',
        kind: 'project',
        path: 'Home',
        files: [],
        folders: [],
        synced: true,
        restoredElsewhere: [],
      }),
    ).toBe('Deleted the project Home permanently, on every device.');
  });
});
