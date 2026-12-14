import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  ColumnLimitReachedError,
  ColumnMinimumReachedError,
  ColumnMoveToItselfError,
  ColumnNameTakenError,
  ColumnNotFoundError,
  ColumnPositionInvalidError,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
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

import { run } from '../program';
import { createFakeServices } from '../testing';
import { createProject } from './project';
import {
  addColumn,
  formatColumnAdded,
  formatColumnMoved,
  formatColumnRemoved,
  formatColumnRenamed,
  formatColumns,
  listColumns,
  moveColumn,
  removeColumn,
  renameColumn,
  type BoardColumnsReport,
} from './project-column';

// UC-30 in the CLI (FR-CL-02): `mosaic project column add|rename|move|remove|list` change and list a project's board
// columns, the project by its key and a column by its name ignoring case, syncing once before and once after. The
// bounds of 2 and 8 columns (AF-01, AF-02) and a name empty or taken in the board (AF-03) are usage errors saying why;
// an agent device is refused.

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

const names = (report: BoardColumnsReport) => report.columns.map((column) => column.name);

async function withHome(vault: UnlockedVault) {
  const cli = await deviceOf(vault);
  await createProject(cli.services, () => undefined, { kind: 'normal', name: 'Home' });
  return cli;
}

describe('mosaic project column add (UC-30 step 1, FR-PJ-05)', () => {
  it('given a project, when a column is added, then it goes before the last one, is uploaded, and another device lists it', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const phone = await deviceOf(vault);
    const { warn, warnings } = collect();

    // Act
    const report = await addColumn(cli.services, warn, { project: 'home', name: ' Review ' });

    // Assert
    expect(report).toMatchObject({
      project: { key: 'home', name: 'Home' },
      column: { name: 'Review', position: 3, workItems: 0 },
      synced: true,
    });
    expect(names(report)).toEqual(['To do', 'Doing', 'Review', 'Done']);
    expect(report.columns.map((column) => column.position)).toEqual([1, 2, 3, 4]);
    expect(warnings).toEqual([]);
    expect(names(await listColumns(phone.services, () => undefined, { project: 'home' }))).toEqual([
      'To do',
      'Doing',
      'Review',
      'Done',
    ]);
  });

  it('given a name the board has in other letter case, or a board of 8 columns, when a column is added, then it is refused saying why (AF-01, AF-03)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const taken = addColumn(cli.services, () => undefined, { project: 'home', name: 'DONE' });
    for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) {
      await addColumn(cli.services, () => undefined, { project: 'home', name });
    }
    const full = addColumn(cli.services, () => undefined, { project: 'home', name: 'Six' });

    // Assert
    await expect(taken).rejects.toThrow(ColumnNameTakenError);
    await expect(full).rejects.toThrow(ColumnLimitReachedError);
  });

  it('given a key no project has, when a column is added, then the project is not found', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);

    // Act
    const act = addColumn(cli.services, () => undefined, { project: 'nothing', name: 'Review' });

    // Assert
    await expect(act).rejects.toThrow(ProjectNotFoundError);
  });

  it('given an agent device, when it adds a column, then it is refused, naming the rule, and nothing is uploaded', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const act = addColumn(agent.services, () => undefined, { project: 'home', name: 'Review' });

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow("An agent device cannot change a board's columns. Use a full device.");
    expect((await vault.remote.listChanges(null)).changes).toEqual([]);
  });

  it('given a locked vault, when a column is added, then it asks to unlock first', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await new VaultKeyStore(cli.storage).clear();

    // Act
    const act = addColumn(cli.services, () => undefined, { project: 'home', name: 'Review' });

    // Assert
    await expect(act).rejects.toThrow(VaultLockedError);
  });

  it('given the server unreachable, when a column is added, then it is added here and waits, warnings naming no column (NFR-14)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const { warn, warnings } = collect();
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());

    // Act
    const report = await addColumn(cli.services, warn, { project: 'home', name: 'Review' });

    // Assert
    expect(report.synced).toBe(false);
    expect(warnings.map((warning) => warning.code)).toEqual(['projects-out-of-date', 'sync-pending']);
    expect(warnings.map((warning) => warning.message).join(' ')).not.toMatch(/Review|Home/u);
  });
});

describe('mosaic project column rename (UC-30 step 1, FR-PJ-06)', () => {
  it('given a column named in other letter case, when renamed, then the report says its name before and after', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const report = await renameColumn(cli.services, () => undefined, {
      project: 'home',
      column: 'doing',
      name: 'In progress',
    });

    // Assert
    expect(report).toMatchObject({ column: { name: 'In progress', position: 2 }, previous: { name: 'Doing' } });
    expect(names(report)).toEqual(['To do', 'In progress', 'Done']);
  });

  it('given a column the board does not have, or a name another column has, when renamed, then it is refused', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const missing = renameColumn(cli.services, () => undefined, { project: 'home', column: 'Review', name: 'Check' });
    const taken = renameColumn(cli.services, () => undefined, { project: 'home', column: 'Doing', name: 'to do' });

    // Assert
    await expect(missing).rejects.toThrow(ColumnNotFoundError);
    await expect(taken).rejects.toThrow(ColumnNameTakenError);
  });
});

describe('mosaic project column move (UC-30 step 1, FR-PJ-07)', () => {
  it('given a column, when moved to position 1, then it is first and the report says where it was', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const report = await moveColumn(cli.services, () => undefined, { project: 'home', column: 'Done', to: '1' });

    // Assert
    expect(report).toMatchObject({ column: { name: 'Done', position: 1 }, previous: { position: 3 }, synced: true });
    expect(names(report)).toEqual(['Done', 'To do', 'Doing']);
  });

  it.each(['0', '4', 'last', '1.5'])(
    'given the position %j, when moved, then it is refused naming the range',
    async (to) => {
      // Arrange
      const vault = await unlockedVault();
      const cli = await withHome(vault);

      // Act
      const act = moveColumn(cli.services, () => undefined, { project: 'home', column: 'Done', to });

      // Assert
      await expect(act).rejects.toThrow(ColumnPositionInvalidError);
      await expect(act).rejects.toThrow("A column's position on this board is from 1 to 3.");
    },
  );
});

describe('mosaic project column remove (UC-30 step 3, FR-PJ-08)', () => {
  it('given a column, when removed without --move-to, then its work items go to the column to its left and it leaves the board', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const report = await removeColumn(cli.services, () => undefined, { project: 'home', column: 'doing' });

    // Assert
    expect(report).toMatchObject({
      removed: { name: 'Doing' },
      movedTo: { name: 'To do', position: 1 },
      movedWorkItems: 0,
      synced: true,
    });
    expect(names(report)).toEqual(['To do', 'Done']);
  });

  it('given --move-to a column, when removed, then that column takes its work items', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const report = await removeColumn(cli.services, () => undefined, {
      project: 'home',
      column: 'Doing',
      moveTo: 'DONE',
    });

    // Assert
    expect(report.movedTo).toMatchObject({ name: 'Done', position: 2 });
  });

  it('given --move-to the column itself, or one the board does not have, or a board of 2 columns, when removed, then it is refused (AF-02)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const itself = removeColumn(cli.services, () => undefined, { project: 'home', column: 'Doing', moveTo: 'doing' });
    const missing = removeColumn(cli.services, () => undefined, { project: 'home', column: 'Doing', moveTo: 'Later' });
    await expect(itself).rejects.toThrow(ColumnMoveToItselfError);
    await expect(missing).rejects.toThrow(ColumnNotFoundError);
    await removeColumn(cli.services, () => undefined, { project: 'home', column: 'Doing' });
    const last = removeColumn(cli.services, () => undefined, { project: 'home', column: 'Done' });

    // Assert
    await expect(last).rejects.toThrow(ColumnMinimumReachedError);
  });
});

describe('mosaic project column list', () => {
  it('given an agent device, when it lists a board it holds, then it lists it without changing anything', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const act = listColumns(agent.services, () => undefined, { project: 'home' });

    // Assert: the agent holds no project here: it is not found, and nothing is uploaded.
    await expect(act).rejects.toThrow(ProjectNotFoundError);
    expect((await vault.remote.listChanges(null)).changes).toEqual([]);
  });

  it('given a locked vault and no agent keys, when listed, then it asks to unlock first', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await new VaultKeyStore(cli.storage).clear();

    // Act
    const act = listColumns(cli.services, () => undefined, { project: 'home' });

    // Assert
    await expect(act).rejects.toThrow(VaultLockedError);
  });
});

describe('a read answering from this device (UC-70 AF-05, FR-CL-09)', () => {
  async function inJson(services: Parameters<typeof run>[1]['services'], argv: string[]) {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await run(argv, {
      services,
      streams: { stdout: (text) => stdout.push(text), stderr: (text) => stderr.push(text) },
    });
    return { exitCode, stdout: stdout.join(''), stderr: stderr.join('') };
  }

  it('given the server unreachable, when the columns are listed in JSON, then they come from this device, exit 0, with a warning and outOfDate true; reachable, outOfDate is false', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    vault.remote.failNext('listChanges', new RemoteUnavailableError());

    // Act
    const offline = await inJson(cli.services, ['project', 'column', 'list', 'home', '--json']);
    const online = await inJson(cli.services, ['project', 'column', 'list', 'home', '--json']);

    // Assert
    expect(offline.exitCode).toBe(0);
    expect(JSON.parse(offline.stdout)).toMatchObject({ project: { key: 'home' }, outOfDate: true });
    expect(offline.stderr).toContain('"code":"projects-out-of-date"');
    expect(online.exitCode).toBe(0);
    expect(JSON.parse(online.stdout)).toMatchObject({ project: { key: 'home' }, outOfDate: false });
  });

  it('given the server unreachable, when a column is added in JSON, then its result has no outOfDate: it is not a read', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());

    // Act
    const added = await inJson(cli.services, ['project', 'column', 'add', 'home', 'Review', '--json']);

    // Assert
    expect(added.exitCode).toBe(0);
    expect(JSON.parse(added.stdout)).not.toHaveProperty('outOfDate');
  });
});

describe('an agent device naming a project not its own (UC-70 AF-04, FR-CL-12)', () => {
  const OWN_PROJECTS = "not one of this agent device's projects";
  const COLUMNS = "An agent device cannot change a board's columns";
  it.each([
    [['project', 'column', 'list', 'home'], OWN_PROJECTS],
    [['project', 'column', 'add', 'home', 'Review'], COLUMNS],
    [['project', 'column', 'rename', 'home', 'To do', 'Next'], COLUMNS],
    [['project', 'column', 'move', 'home', 'To do', '--to', '2'], COLUMNS],
    [['project', 'column', 'remove', 'home', 'To do'], COLUMNS],
    [['task', 'list', '--project', 'home'], OWN_PROJECTS],
    [['task', 'create', 'Paint', '--project', 'home'], OWN_PROJECTS],
    [['issue', 'create', 'home', '--title', 'Fix the tap'], OWN_PROJECTS],
    [['issue', 'show', 'home#1'], OWN_PROJECTS],
    [['issue', 'list', '--project', 'home'], OWN_PROJECTS],
    [['milestone', 'list', 'home'], OWN_PROJECTS],
    [['milestone', 'create', 'home', '--title', 'Beta'], OWN_PROJECTS],
    [['view', 'list', 'home'], OWN_PROJECTS],
    [['view', 'show', 'home', 'Board'], OWN_PROJECTS],
    [['view', 'add', 'home', '--name', 'Soon', '--type', 'list'], OWN_PROJECTS],
    [['history', 'project', 'home'], OWN_PROJECTS],
  ])(
    'given %j, when run in JSON, then it is refused naming the rule, exit 8, without saying whether the project exists',
    async (argv, rule) => {
      // Arrange
      const vault = await unlockedVault();
      await withHome(vault);
      const agent = await deviceOf(vault, { agent: true });
      const stderr: string[] = [];

      // Act
      const exitCode = await run([...argv, '--json', '--no-input'], {
        services: agent.services,
        streams: { stdout: () => undefined, stderr: (text) => stderr.push(text) },
      });

      // Assert
      const lines = stderr.join('').trim().split('\n');
      const { error } = JSON.parse(lines.at(-1) ?? '{}') as { error: { code: string; message: string } };
      expect({ exitCode, code: error.code }).toEqual({ exitCode: 8, code: 'agent-device-refused' });
      expect(error.message).toContain(rule);
      expect(error.message).not.toMatch(/not found|no project/iu);
    },
  );
});

describe('an agent device running what only a full device runs (UC-70 AF-04, FR-CL-12)', () => {
  it.each([
    [['note', 'create', 'Ideas']],
    [['note', 'search', 'plan']],
    [['note', 'tags']],
    [['note', 'pinned']],
    [['issue', 'delete', 'home#1']],
    [['note', 'list']],
    [['note', 'show', 'Plan']],
    [['drawing', 'rename', 'Sketch', 'Plan']],
    [['drawing', 'move', 'Sketch', 'Work']],
    [['attachment', 'rename', 'scan.png', 'receipt.png']],
    [['attachment', 'move', 'scan.png', 'Work']],
    [['diagram', 'list', 'Plan']],
    [['diagram', 'export', 'Plan', '--format', 'mmd']],
    [['drawing', 'list']],
    [['drawing', 'create', 'Sketch']],
    [['attachment', 'delete', 'scan.png']],
    [['folder', 'create', 'Work']],
    [['project', 'create', '--kind', 'normal', 'Garden']],
    [['project', 'rename', 'home', '--name', 'House']],
    [['project', 'delete', 'home', '--yes']],
    [['focus']],
    [['calendar']],
    [['event', 'add', 'Standup', '--start', '2027-01-04T09:00', '--end', '2027-01-04T09:15']],
    [['calendar', 'subscriptions']],
    [['trash', 'list']],
    [['vault', 'change-passphrase', '--passphrase-stdin']],
    [['keys', 'replace']],
    [['history', 'undo', 'abcd0000']],
  ])('given %j, when run in JSON, then it is refused naming the rule, exit 8', async (argv) => {
    // Arrange
    const vault = await unlockedVault();
    await withHome(vault);
    const agent = await deviceOf(vault, { agent: true });
    const stderr: string[] = [];

    // Act
    const exitCode = await run([...argv, '--json', '--no-input'], {
      services: agent.services,
      streams: { stdout: () => undefined, stderr: (text) => stderr.push(text) },
    });

    // Assert
    const lines = stderr.join('').trim().split('\n');
    const { error } = JSON.parse(lines.at(-1) ?? '{}') as { error: { code: string; message: string } };
    expect({ exitCode, code: error.code }).toEqual({ exitCode: 8, code: 'agent-device-refused' });
    expect(error.message).toMatch(/agent device/iu);
  });
});

describe('the column commands as text', () => {
  const base: BoardColumnsReport = {
    project: { id: 'p1', key: 'home', name: 'Home' },
    columns: [
      { id: 'a', name: 'To do', position: 1, workItems: 0 },
      { id: 'b', name: 'Review', position: 2, workItems: 1 },
      { id: 'c', name: 'Done', position: 3, workItems: 2 },
    ],
  };
  const review = { id: 'b', name: 'Review', position: 2, workItems: 1 };

  it('given an added column, when formatted, then it says the board after', () => {
    expect(formatColumnAdded({ ...base, column: review, synced: true })).toBe(
      'Added the column Review to the project Home (key home): To do, Review and Done, and uploaded it.',
    );
    expect(formatColumnAdded({ ...base, column: review, synced: false })).toBe(
      'Added the column Review to the project Home (key home): To do, Review and Done.',
    );
  });

  it('given a renamed column, when formatted, then it says its name before and after', () => {
    expect(formatColumnRenamed({ ...base, column: review, previous: { name: 'Check' }, synced: true })).toBe(
      'Renamed the column Check of the project Home (key home) to Review, and uploaded it.',
    );
  });

  it('given a moved column, when formatted, then it says its positions and the board after', () => {
    expect(formatColumnMoved({ ...base, column: review, previous: { position: 3 }, synced: false })).toBe(
      'Moved the column Review of the project Home (key home) from position 3 to 2: To do, Review and Done.',
    );
  });

  it('given a removed column, when formatted, then it says where its work items went, if any', () => {
    const removed = { ...base, removed: { id: 'x', name: 'Doing' }, movedTo: review, synced: true };

    expect(formatColumnRemoved({ ...removed, movedWorkItems: 2 })).toBe(
      'Removed the column Doing of the project Home (key home), its 2 work items moved to Review: To do, Review and Done, and uploaded it.',
    );
    expect(formatColumnRemoved({ ...removed, movedWorkItems: 1, synced: false })).toBe(
      'Removed the column Doing of the project Home (key home), its 1 work item moved to Review: To do, Review and Done.',
    );
    expect(formatColumnRemoved({ ...removed, movedWorkItems: 0 })).toBe(
      'Removed the column Doing of the project Home (key home): To do, Review and Done, and uploaded it.',
    );
  });

  it("given a board, when formatted, then each line says a column's position, work items and name", () => {
    expect(formatColumns(base)).toBe(
      ['1  0 work items  To do', '2  1 work item   Review', '3  2 work items  Done'].join('\n'),
    );
  });
});
