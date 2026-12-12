import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  ChecklistLineNotFoundError,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  MosaicError,
  SessionEndedError,
  VaultKeyStore,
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
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor, UsageError } from '../output';
import { createFakeServices } from '../testing';
import { createNote, editNote, NoteNotFoundError } from './note';
import { createProject, makeInbox } from './project';
import { syncNow } from './sync';
import { formatTaskFromLine, listTasks, taskFromLine, type TaskFromLineReport } from './task';

// UC-37 in the CLI (FR-TK-17): `mosaic task from-line <note> <line>` turns an unticked checklist line of a note into a
// task, in the Inbox or the normal project --project names, titled with the line's text (its first 200 characters, the
// rest the description, AF-01), linking back to the note; then rewrites the line as a link to the task, found again when
// the note changed meanwhile, and syncs once. Any other line is refused (exit 2); an agent device keeps no notes (exit 8).

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const quiet = () => undefined;

function listed(id: string, signingPublicKey: Uint8Array, agent: boolean): AccountDevice {
  return {
    id,
    name: id,
    platform: 'Linux',
    client: 'Cli',
    kind: agent ? 'Agent' : 'Full',
    projects: agent ? [PROJECT_A_KEY_ID] : null,
    signedInAt: new Date('2026-12-08T10:00:00Z'),
    lastActiveAt: new Date('2026-12-08T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

/** A CLI device of `vault` with its session and keys (an agent's when `agent`); `texts` are what --from reads. */
async function deviceOf(vault: UnlockedVault, { agent = false }: { agent?: boolean } = {}) {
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
  const folder = new MemoryVaultStore();
  const texts = new Map<string, string>();
  const base = createFakeServices({
    sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
    vaultRemote: () => vault.remote,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store,
        vault: folder,
        trash: new MemoryVaultStore(),
        migration: { applied: 0, schemaVersion: 3 },
        close: () => undefined,
      }),
  });
  const readFile = vi.fn((path: string) => {
    const text = texts.get(path);
    return text === undefined ? Promise.reject(new Error('no such file')) : Promise.resolve(encoder.encode(text));
  });
  const services = { ...base, noteInput: { ...base.noteInput, readFile } };
  return { services, folder, texts };
}

type Cli = Awaited<ReturnType<typeof deviceOf>>;

/** Writes `text` as the note `name` at the vault's top through the CLI, creating it first when `create`. */
async function write(cli: Cli, name: string, text: string, create = false): Promise<void> {
  if (create) {
    await createNote(cli.services, quiet, { name });
  }
  cli.texts.set('text.md', text);
  await editNote(cli.services, quiet, { note: name, from: 'text.md', input: false });
}

async function read(cli: Cli, path: string): Promise<string> {
  return decoder.decode(await cli.folder.read(path));
}

const NOTE = '# Plans\n- [ ] Buy paint\n- [x] Sand the walls\n';

async function withNote(vault: UnlockedVault, text = NOTE): Promise<Cli> {
  const cli = await deviceOf(vault);
  await makeInbox(cli.services, quiet);
  await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
  await write(cli, 'Plans', text, true);
  return cli;
}

describe('mosaic task from-line (UC-37 main flow)', () => {
  it('given an unticked checklist line, when it becomes a task, then the task is in the Inbox linking to the note and the line links to it', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withNote(vault);
    const warnings: string[] = [];

    // Act
    const report = await taskFromLine(cli.services, (code) => warnings.push(code), { note: 'plans', line: '2' });

    // Assert
    expect(report).toMatchObject({
      task: {
        title: 'Buy paint',
        description: null,
        project: { key: 'inbox' },
        column: { name: 'To do' },
        links: [{ path: 'Plans.md' }],
      },
      note: { path: 'Plans.md', line: 2 },
      rewritten: true,
      split: false,
      synced: true,
    });
    expect(await read(cli, 'Plans.md')).toBe(
      `# Plans\n- [Buy paint](mosaic://task/${report.task.id})\n- [x] Sand the walls\n`,
    );
    expect(warnings).toEqual([]);
  });

  it('given --project, when the line becomes a task, then the task is at the end of that board’s first column', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withNote(vault);

    // Act
    const report = await taskFromLine(cli.services, quiet, { note: 'Plans.md', line: '2', project: 'home' });

    // Assert
    expect([report.task.project.key, report.task.column.name]).toEqual(['home', 'To do']);
  });

  it('given an issue project, when the line becomes a work item there, then it is an issue, numbered as it uploads (UC-61)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withNote(vault);
    await createProject(cli.services, quiet, { kind: 'issue', name: 'Mosaic app', key: 'app' });

    // Act
    const report = await taskFromLine(cli.services, quiet, { note: 'Plans.md', line: '2', project: 'app' });

    // Assert
    expect(report.task).toMatchObject({ kind: 'Issue', reference: 'app#1', title: 'Buy paint' });
    expect(report.rewritten).toBe(true);
    expect(formatTaskFromLine(report)).toMatch(
      /^Created issue app#1 in Mosaic app \(key app\), column To do, and uploaded it\./u,
    );
  });

  it('given a line longer than 200 characters, when it becomes a task, then the title is its first 200 and the rest the description (AF-01)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const long = `${'a'.repeat(200)} and the rest`;
    const cli = await withNote(vault, `- [ ] ${long}\n`);

    // Act
    const report = await taskFromLine(cli.services, quiet, { note: 'Plans', line: '1' });

    // Assert
    expect([report.task.title, report.task.description, report.split]).toEqual(['a'.repeat(200), 'and the rest', true]);
  });
});

describe('mosaic task from-line refusals (UC-37)', () => {
  it.each([
    ['a heading', '1'],
    ['a ticked line', '3'],
    ['past the note', '9'],
  ])(
    'given %s, when it is to become a task, then it is refused as a usage error and nothing is made',
    async (_, line) => {
      // Arrange
      const vault = await unlockedVault();
      const cli = await withNote(vault);

      // Act
      const refused = await taskFromLine(cli.services, quiet, { note: 'Plans', line }).catch((error: unknown) => error);

      // Assert
      expect(refused).toBeInstanceOf(ChecklistLineNotFoundError);
      expect(exitCodeFor((refused as MosaicError).code)).toBe(2);
      expect((refused as Error).message).toBe(
        `Line ${line} of Plans.md is not an unticked checklist line with text, such as “- [ ] Buy paint”.`,
      );
      expect((await listTasks(cli.services, quiet, {})).tasks).toEqual([]);
      expect(await read(cli, 'Plans.md')).toBe(NOTE);
    },
  );

  it.each(['0', '-1', '2.5', 'two', ''])(
    'given the line %j, when it is to become a task, then it is a usage error',
    async (line) => {
      // Arrange
      const vault = await unlockedVault();
      const cli = await withNote(vault);

      // Act
      const refused = await taskFromLine(cli.services, quiet, { note: 'Plans', line }).catch((error: unknown) => error);

      // Assert
      expect(refused).toBeInstanceOf(UsageError);
      expect((refused as Error).message).toBe('<line> is the line’s number in the note: 1 for the first.');
    },
  );

  it('given a note that is not there, when a line of it is to become a task, then it is not found', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withNote(vault);

    // Act
    const refused = await taskFromLine(cli.services, quiet, { note: 'Elsewhere', line: '1' }).catch(
      (error: unknown) => error,
    );

    // Assert
    expect(refused).toBeInstanceOf(NoteNotFoundError);
    expect(exitCodeFor((refused as MosaicError).code)).toBe(2);
  });

  it('given an agent device, when a line is to become a task, then it is refused before anything is read (exit 8)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const refused = await taskFromLine(agent.services, quiet, { note: 'Plans', line: '2' }).catch(
      (error: unknown) => error,
    );

    // Assert
    expect(refused).toBeInstanceOf(AgentDeviceRefusedError);
    expect((refused as Error).message).toBe(
      'An agent device cannot turn checklist lines into tasks. Use a full device.',
    );
    expect(exitCodeFor((refused as MosaicError).code)).toBe(8);
  });
});

describe('mosaic task from-line when the note changed meanwhile (UC-37 step 4)', () => {
  it('given lines another device added above the line, when it becomes a task, then the line is found by its text and rewritten', async () => {
    // Arrange
    const vault = await unlockedVault();
    const laptop = await withNote(vault);
    const phone = await deviceOf(vault);
    await syncNow(phone.services, quiet);
    await write(laptop, 'Plans', `From the laptop\n\n${NOTE}`);

    // Act
    const report = await taskFromLine(phone.services, quiet, { note: 'Plans', line: '2' });

    // Assert
    expect(report.rewritten).toBe(true);
    expect(await read(phone, 'Plans.md')).toBe(
      `From the laptop\n\n# Plans\n- [Buy paint](mosaic://task/${report.task.id})\n- [x] Sand the walls\n`,
    );
  });

  it('given the line removed on another device, when it becomes a task, then the task is made and the note left as it is', async () => {
    // Arrange
    const vault = await unlockedVault();
    const laptop = await withNote(vault);
    const phone = await deviceOf(vault);
    await syncNow(phone.services, quiet);
    await write(laptop, 'Plans', '# Plans\n- [x] Sand the walls\n');

    // Act
    const report = await taskFromLine(phone.services, quiet, { note: 'Plans', line: '2' });

    // Assert
    expect([report.task.title, report.rewritten]).toEqual(['Buy paint', false]);
    expect(await read(phone, 'Plans.md')).toBe('# Plans\n- [x] Sand the walls\n');
  });
});

describe('formatTaskFromLine (UC-37)', () => {
  const report = (changes: Partial<TaskFromLineReport>): TaskFromLineReport => ({
    task: {
      id: 'b1',
      project: { id: 'p', key: 'inbox', name: 'Inbox' },
      column: { id: 'c', name: 'To do' },
      position: 0,
      title: 'Buy paint',
      description: null,
      startDate: null,
      dueDate: null,
      dueTime: null,
      tags: [],
      estimate: null,
      done: false,
      links: [],
      subtasks: [],
      recurrence: null,
      plannedFor: null,
      kind: 'Task',
      number: null,
      reference: null,
      closeReason: null,
      milestone: null,
    },
    note: { path: 'House/Plans.md', line: 2 },
    rewritten: true,
    split: false,
    synced: true,
    ...changes,
  });

  it('given each outcome, when it is said, then it says where the task went, the line, the split and the upload', () => {
    // Act
    const said = [
      formatTaskFromLine(report({})),
      formatTaskFromLine(report({ rewritten: false, split: true, synced: false })),
    ];

    // Assert
    expect(said).toEqual([
      [
        'Created the task in Inbox (key inbox), column To do, and uploaded it.',
        'Line 2 of House/Plans.md now links to it.',
      ].join('\n'),
      [
        'Created the task in Inbox (key inbox), column To do.',
        'The line is longer than 200 characters: its first 200 are the title, and the rest the description.',
        'Line 2 of House/Plans.md changed meanwhile, so it was not rewritten: the note is as it was.',
      ].join('\n'),
    ]);
  });
});
