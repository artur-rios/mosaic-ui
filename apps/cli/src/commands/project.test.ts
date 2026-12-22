import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  ProjectNameTakenError,
  ProjectNotFoundError,
  RemoteUnavailableError,
  SessionEndedError,
  VaultKeyStore,
  VaultLockedError,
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
import {
  createProject,
  formatProjectCreated,
  formatProjectRenamed,
  formatProjects,
  listProjects,
  renameProject,
  type ProjectCreatedReport,
  type ProjectRenamedReport,
  type ProjectsReport,
} from './project';

// UC-28 in the CLI (FR-CL-02): `mosaic project create` creates a normal or an issue project with its key, content key,
// columns, Board view and issue counter, then syncs once; `mosaic project list` lists the projects after one sync. An
// agent device cannot create a project (AF-04). UC-29: `mosaic project rename <key> [--name] [--key]` renames a project
// or gives it another key, then syncs once; an agent device cannot.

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

describe('mosaic project create (UC-28)', () => {
  it('given a name, when a normal project is created, then it has the suggested key and its board, and is uploaded', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    const { warn, warnings } = collect();

    // Act
    const report = await createProject(cli.services, warn, { kind: 'normal', name: 'Home renovation' });

    // Assert
    expect(report).toEqual({
      project: expect.objectContaining({
        kind: 'normal',
        name: 'Home renovation',
        key: 'home-renovation',
        openWorkItems: 0,
      }) as unknown,
      board: { view: 'Board', columns: ['To do', 'Doing', 'Done'] },
      synced: true,
    });
    expect(warnings).toEqual([]);
    const keyId = (await new VaultKeyStore(cli.storage).load())?.projectKeys.get(report.project.id);
    expect((await vault.remote.listContentKeys()).map((key) => key.keyId)).toContain(keyId);
    // The project, its view, its three columns, and the history entries of the project's and the view's creation.
    expect((await vault.remote.listChanges(null)).changes).toHaveLength(7);
  });

  it('given an issue project with its key, when created, then its columns end with Closed and it has an issue counter', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);

    // Act
    const report = await createProject(cli.services, () => undefined, {
      kind: 'issue',
      name: 'Mosaic app',
      key: 'app',
    });

    // Assert
    expect(report.project).toMatchObject({ kind: 'issue', key: 'app' });
    expect(report.board.columns).toEqual(['To do', 'Doing', 'Closed']);
    // With its counter, and the history entries of the project's and the view's creation.
    expect((await vault.remote.listChanges(null)).changes).toHaveLength(8);
  });

  it.each([
    ['an empty name', { name: '  ' }, 'project-name-required'],
    ['a key with capitals', { name: 'Office', key: 'Office' }, 'project-key-invalid'],
    ['a key too long', { name: 'Office', key: 'o'.repeat(21) }, 'project-key-too-long'],
    ['a taken name', { name: 'HOME', key: 'other' }, 'project-name-taken'],
    ['a taken key', { name: 'Office', key: 'home' }, 'project-key-taken'],
  ])(
    'given %s, when created, then it fails saying why, as a usage error (AF-01 to AF-03)',
    async (_case, input, code) => {
      // Arrange
      const vault = await unlockedVault();
      const cli = await deviceOf(vault);
      await createProject(cli.services, () => undefined, { kind: 'normal', name: 'Home' });

      // Act
      const act = createProject(cli.services, () => undefined, { kind: 'normal', ...input });

      // Assert
      await expect(act).rejects.toMatchObject({ code });
      expect(exitCodeFor(code)).toBe(2);
    },
  );

  it('given an agent device, when it creates a project, then it is refused, naming the rule (AF-04)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const act = createProject(agent.services, () => undefined, { kind: 'normal', name: 'Home' });

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow('An agent device cannot create projects. Use a full device.');
    expect((await vault.remote.listChanges(null)).changes).toEqual([]);
  });

  it('given a locked vault, when a project is created, then it asks to unlock first', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await new VaultKeyStore(cli.storage).clear();

    // Act
    const act = createProject(cli.services, () => undefined, { kind: 'normal', name: 'Home' });

    // Assert
    await expect(act).rejects.toThrow(VaultLockedError);
  });

  it('given the server unreachable, when a project is created, then it is created here and waits, a warning saying so (NFR-14)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    const { warn, warnings } = collect();
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putContentKey', new RemoteUnavailableError());

    // Act
    const report = await createProject(cli.services, warn, { kind: 'normal', name: 'Home' });

    // Assert
    expect(report.synced).toBe(false);
    expect(warnings.map((warning) => warning.code)).toEqual(['projects-out-of-date', 'sync-pending']);
    expect(warnings.map((warning) => warning.message).join(' ')).not.toContain('Home');
    const later = await listProjects(cli.services, () => undefined);
    expect(later.projects.map((project) => project.key)).toEqual(['home']);
    expect((await vault.remote.listChanges(null)).changes).toHaveLength(7);
  });
});

describe('mosaic project list (UC-28 step 1, FR-PJ-09)', () => {
  it('given a project created on another device, when listed, then it is pulled first and listed with its kind, key and open work items', async () => {
    // Arrange
    const vault = await unlockedVault();
    const phone = await deviceOf(vault);
    const cli = await deviceOf(vault);
    await createProject(phone.services, () => undefined, { kind: 'issue', name: 'Mosaic app', key: 'app' });

    // Act
    const report = await listProjects(cli.services, () => undefined);

    // Assert
    expect(report.projects).toEqual([
      expect.objectContaining({ kind: 'issue', name: 'Mosaic app', key: 'app', inbox: false, openWorkItems: 0 }),
    ]);
  });

  it('given two devices each created Work offline, when listed, then the younger is numbered and the change uploaded', async () => {
    // Arrange
    const vault = await unlockedVault();
    const phone = await deviceOf(vault);
    const cli = await deviceOf(vault);
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putContentKey', new RemoteUnavailableError());
    await createProject(cli.services, () => undefined, { kind: 'normal', name: 'Work' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await createProject(phone.services, () => undefined, { kind: 'normal', name: 'work' });

    // Act
    const report = await listProjects(cli.services, () => undefined);
    const fromPhone = await listProjects(phone.services, () => undefined);

    // Assert
    expect(report.projects.map(({ name, key }) => `${name}/${key}`)).toEqual(['Work/work', 'work 2/work-2']);
    expect(fromPhone.projects.map(({ name, key }) => `${name}/${key}`)).toEqual(['Work/work', 'work 2/work-2']);
  });

  it('given an agent device, when it lists, then it lists its projects without changing any', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const report = await listProjects(agent.services, () => undefined);

    // Assert
    expect(report.projects).toEqual([]);
    expect((await vault.remote.listChanges(null)).changes).toEqual([]);
  });
});

describe('mosaic project rename (UC-29)', () => {
  it('given a project, when it is given a new name and key, then the report says both, before and after, and another device lists them', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    const phone = await deviceOf(vault);
    const created = await createProject(cli.services, () => undefined, { kind: 'normal', name: 'Home' });
    const { warn, warnings } = collect();

    // Act
    const report = await renameProject(cli.services, warn, { project: 'home', name: ' House ', key: 'house' });

    // Assert
    expect(report).toEqual({
      project: expect.objectContaining({
        id: created.project.id,
        name: 'House',
        key: 'house',
        kind: 'normal',
      }) as unknown,
      previous: { name: 'Home', key: 'home' },
      synced: true,
    });
    expect(warnings).toEqual([]);
    const listed = await listProjects(phone.services, () => undefined);
    expect(listed.projects.map(({ id, name, key }) => ({ id, name, key }))).toEqual([
      { id: created.project.id, name: 'House', key: 'house' },
    ]);
  });

  it('given a project given another key, when it is addressed by the old key, then it is not found: only the new key addresses it', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await createProject(cli.services, () => undefined, { kind: 'issue', name: 'Mosaic app', key: 'app' });
    await renameProject(cli.services, () => undefined, { project: 'app', key: 'mosaic' });

    // Act
    const byOldKey = renameProject(cli.services, () => undefined, { project: 'app', name: 'Mosaic' });
    const byNewKey = await renameProject(cli.services, () => undefined, { project: 'mosaic', name: 'Mosaic' });

    // Assert
    await expect(byOldKey).rejects.toThrow(ProjectNotFoundError);
    expect(byNewKey.project).toMatchObject({ name: 'Mosaic', key: 'mosaic' });
    expect(exitCodeFor('project-not-found')).toBe(2);
  });

  it('given neither a name nor a key, when renamed, then it is a usage error naming the options', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);

    // Act
    const act = renameProject(cli.services, () => undefined, { project: 'home' });

    // Assert
    await expect(act).rejects.toThrow(UsageError);
    await expect(act).rejects.toThrow('Pass --name, --key or both.');
  });

  it('given a name another project has, when renamed, then it is refused saying why and nothing is uploaded (AF-01)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await createProject(cli.services, () => undefined, { kind: 'normal', name: 'Home' });
    await createProject(cli.services, () => undefined, { kind: 'normal', name: 'Office' });
    const before = (await vault.remote.listChanges(null)).changes.length;

    // Act
    const act = renameProject(cli.services, () => undefined, { project: 'home', name: 'OFFICE' });

    // Assert
    await expect(act).rejects.toThrow(ProjectNameTakenError);
    expect((await vault.remote.listChanges(null)).changes).toHaveLength(before);
  });

  it('given an agent device, when it renames a project, then it is refused, naming the rule, and nothing is uploaded', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const act = renameProject(agent.services, () => undefined, { project: 'home', name: 'House' });

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow('An agent device cannot rename projects. Use a full device.');
    expect((await vault.remote.listChanges(null)).changes).toEqual([]);
  });

  it('given a locked vault, when a project is renamed, then it asks to unlock first', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await new VaultKeyStore(cli.storage).clear();

    // Act
    const act = renameProject(cli.services, () => undefined, { project: 'home', name: 'House' });

    // Assert
    await expect(act).rejects.toThrow(VaultLockedError);
  });

  it('given the server unreachable, when a project is renamed, then it is renamed here and waits, warnings naming no project (NFR-14)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await createProject(cli.services, () => undefined, { kind: 'normal', name: 'Home' });
    const { warn, warnings } = collect();
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());

    // Act
    const report = await renameProject(cli.services, warn, { project: 'home', name: 'House' });

    // Assert
    expect(report.synced).toBe(false);
    expect(report.project.name).toBe('House');
    expect(warnings.map((warning) => warning.code)).toEqual(['projects-out-of-date', 'sync-pending']);
    expect(warnings.map((warning) => warning.message).join(' ')).not.toMatch(/Home|House/u);
    const later = await listProjects(cli.services, () => undefined);
    expect(later.projects.map((project) => project.name)).toEqual(['House']);
  });
});

describe('the project commands as text', () => {
  const project = {
    id: 'p1',
    kind: 'issue' as const,
    name: 'Mosaic app',
    key: 'app',
    inbox: false,
    openWorkItems: 0,
  };

  it('given a created project, when formatted, then it says its kind, key and columns', () => {
    const report: ProjectCreatedReport = {
      project,
      board: { view: 'Board', columns: ['To do', 'Doing', 'Closed'] },
      synced: true,
    };

    expect(formatProjectCreated(report)).toBe(
      'Created the issue project Mosaic app (key app), with the columns To do, Doing and Closed, and uploaded it.',
    );
    expect(formatProjectCreated({ ...report, synced: false })).toBe(
      'Created the issue project Mosaic app (key app), with the columns To do, Doing and Closed.',
    );
  });

  it('given a renamed project, when formatted, then it says its name and key before and after', () => {
    const report: ProjectRenamedReport = { project, previous: { name: 'App', key: 'mosaic-app' }, synced: true };

    expect(formatProjectRenamed(report)).toBe(
      'Renamed the project App (key mosaic-app) to Mosaic app (key app), and uploaded it.',
    );
    expect(formatProjectRenamed({ ...report, synced: false })).toBe(
      'Renamed the project App (key mosaic-app) to Mosaic app (key app).',
    );
  });

  it('given projects, when formatted, then each line says its key, kind, open work items and name', () => {
    const report: ProjectsReport = {
      projects: [project, { ...project, id: 'p2', kind: 'normal', name: 'Home', key: 'home', openWorkItems: 1 }],
    };

    expect(formatProjects(report)).toBe(
      ['app   issue   0 open work items  Mosaic app', 'home  normal  1 open work item   Home'].join('\n'),
    );
    expect(formatProjects({ projects: [] })).toBe(
      'The vault has no project: create one with `mosaic project create --kind normal <name>`.',
    );
  });
});
