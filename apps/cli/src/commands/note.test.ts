import {
  Notes,
  conflictCopyDate,
  emptyDrawing,
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessionStore,
  DrawingInvalidError,
  EntryNameInvalidError,
  ItemTooLargeError,
  loadOrCreateDeviceKeys,
  NotSignedInError,
  parseDrawing,
  randomKey,
  RecordStoreSyncItems,
  RemoteUnavailableError,
  SessionEndedError,
  storedKeyRing,
  storedSigningDevice,
  SyncEngine,
  TemplatesFolderNotSetError,
  VaultKeyStore,
  VaultLockedError,
  type AccountDetails,
  type AccountDevice,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import { indexRebuild } from './index-rebuild';
import { listTrash } from './trash';
import { formatIndexRebuilt } from './vault-scan';
import { createFakeServices } from '../testing';
import type { DiagramImages, DrawingImages } from '../drawings/drawing-assets';
import type { NoteInput } from '../platform/note-input';
import { OutputExistsError, type OutputFiles } from '../platform/output-files';
import type { Services, SignedInAccounts } from '../services';
import {
  attachToNote,
  createDrawing,
  DrawingNotFoundError,
  exportDrawing,
  formatDrawingCreated,
  formatDrawingExported,
  formatDrawings,
  listDrawings,
  createFolder,
  createNote,
  formatAttachmentsFolder,
  formatNoteAttached,
  setAttachmentsFolder,
  editNote,
  formatFolderCreated,
  formatOrganized,
  moveFolder,
  moveNote,
  renameFolder,
  renameNote,
  formatNoteBacklinks,
  formatNoteCreated,
  formatNoteEdited,
  formatNoteLinks,
  noteBacklinks,
  noteLinks,
  formatNoteTemplates,
  formatTemplatesFolder,
  noteTemplates,
  setTemplatesFolder,
  formatNoteSearch,
  formatNoteTags,
  noteTags,
  searchNotes,
  formatNotePinned,
  formatPinnedNotes,
  pinNote,
  pinnedNotes,
  deleteAttachment,
  deleteDrawing,
  deleteFolder,
  deleteNote,
  formatDeleted,
  formatNoteConflicts,
  noteConflicts,
  formatNotes,
  formatNoteShown,
  listNotes,
  showNote,
  moveAttachment,
  moveDrawing,
  renameAttachment,
  renameDrawing,
  exportDiagram,
  formatDiagramExported,
  formatDiagrams,
  listDiagrams,
} from './note';

const KEY_ID = 'c3333333-0000-4000-8000-000000000000';
const CLI_ID = 'c0ffee00-0000-4000-8000-000000000001';
const PHONE_ID = 'c0ffee00-0000-4000-8000-000000000002';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

function listed(id: string, signingPublicKey: Uint8Array): AccountDevice {
  return {
    id,
    name: id,
    platform: 'Linux',
    client: 'Cli',
    kind: 'Full',
    projects: null,
    signedInAt: new Date('2026-12-05T10:00:00Z'),
    lastActiveAt: new Date('2026-12-05T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

type Holds = 'vault' | 'agent' | 'nothing';

/** A device of the vault: its secure storage holding a session and the keys it `holds`, its records and vault folder. */
async function deviceOf(remote: MemoryRemote, id: string, contentKey: Uint8Array, holds: Holds = 'vault') {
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
  if (holds === 'vault') {
    await new VaultKeyStore(storage).save({
      vaultKey: await randomKey(),
      personalKeyId: KEY_ID,
      contentKeys: new Map([[KEY_ID, contentKey]]),
      projectKeys: new Map(),
    });
  } else if (holds === 'agent') {
    await new AgentKeyStore(storage).save({ contentKeys: new Map([['project', new Uint8Array(32)]]) });
  }
  remote.addDevice(listed(id, keys.signingPublicKey));
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const vault = new MemoryVaultStore();
  const trash = new MemoryVaultStore();
  const engine = new SyncEngine({
    remote: () => remote,
    items: () => Promise.resolve(new RecordStoreSyncItems(store, { vault, trash })),
    keys: () => storedKeyRing(storage),
    device: () => storedSigningDevice(storage),
  });
  return { storage, store, vault, trash, engine };
}

/** Where a test's edited text comes from: the bytes an editor, a file or standard input give. */
function noteInputOf(given: Uint8Array, editor: string | null = 'vi') {
  const opened: Uint8Array[] = [];
  const edit = vi.fn((_path: string, bytes: Uint8Array) => {
    opened.push(bytes);
    return Promise.resolve(given);
  });
  const readFile = vi.fn<(path: string) => Promise<Uint8Array>>(() => Promise.resolve(given));
  const readStdin = vi.fn(() => Promise.resolve(given));
  const input: NoteInput = { editor, edit, readFile, readStdin };
  return { input, opened, edit, readFile, readStdin };
}

async function setup(
  options: {
    holds?: Holds;
    signedIn?: boolean;
    server?: boolean;
    interactive?: boolean;
    noteInput?: NoteInput;
    /** What `GET /api/accounts/me` answers (UC-07); by default the server's account endpoints are not expected. */
    account?: () => Promise<AccountDetails>;
    /** Other services, as `mosaic drawing export`'s images and files (UC-27). */
    services?: Partial<Services>;
  } = {},
) {
  const remote = new MemoryRemote();
  const contentKey = await randomKey();
  const cli = await deviceOf(remote, CLI_ID, contentKey, options.holds);
  if (options.signedIn === false) {
    await new DeviceSessionStore(cli.storage).clear();
  }
  const phone = await deviceOf(remote, PHONE_ID, contentKey);
  const server = options.server ?? true;
  const account = options.account;
  const signedIn =
    server && account !== undefined
      ? (): SignedInAccounts => ({
          signOut: () => Promise.reject(new Error('Not expected.')),
          account,
          closeAccount: () => Promise.reject(new Error('Not expected.')),
        })
      : null;
  const services = createFakeServices({
    sessions: server ? () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }) : null,
    signedIn,
    vaultRemote: server ? () => remote : null,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage: cli.storage }),
    ...(options.noteInput === undefined ? {} : { noteInput: options.noteInput }),
    terminal: {
      interactive: options.interactive ?? false,
      ask: () => Promise.reject(new Error('asked')),
      readStdin: () => Promise.reject(new Error('read as text')),
    },
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store: cli.store,
        vault: cli.vault,
        trash: cli.trash,
        migration: { applied: 0, schemaVersion: 3 },
        close: () => undefined,
      }),
    ...options.services,
  });
  return { remote, cli, phone, services };
}

async function text(vault: MemoryVaultStore, path: string): Promise<string> {
  return decoder.decode(await vault.read(path));
}

const warn = () => undefined;

describe('createNote', () => {
  it('given a name and a folder, when a note is created, then its file is in the vault folder, it is uploaded, and another device gets it (main flow)', async () => {
    // Arrange
    const { cli, phone, services } = await setup();

    // Act
    const report = await createNote(services, warn, { name: 'Idea', folder: 'Projects' });

    // Assert
    expect(report).toEqual({ itemId: expect.any(String) as string, path: 'Projects/Idea.md', synced: true });
    expect(await text(cli.vault, 'Projects/Idea.md')).toBe('');
    await phone.engine.sync();
    expect(await phone.vault.stat('Projects/Idea.md')).not.toBeNull();
  });

  it('given a templates folder, when a note is created from a template, then it holds a copy of it (FR-NO-02)', async () => {
    // Arrange
    const { cli, services } = await setup();
    await cli.vault.write('Templates/Meeting.md', encoder.encode('# Meeting\n'));
    await setTemplatesFolder(services, 'Templates');

    // Act
    const report = await createNote(services, warn, { name: 'Standup', template: 'Meeting' });

    // Assert
    expect(report.path).toBe('Standup.md');
    expect(await text(cli.vault, 'Standup.md')).toBe('# Meeting\n');
  });

  it.each([
    ['', 'empty'],
    ['a:b', 'forbidden-character'],
    ['Idea', 'taken'],
  ])(
    'given the name %j, when a note is created, then it fails with code name-invalid, exit 2 (AF-01)',
    async (name, problem) => {
      // Arrange
      const { cli, services } = await setup();
      await cli.vault.write('Idea.md', new Uint8Array());

      // Act
      const act = createNote(services, warn, { name });

      // Assert
      await expect(act).rejects.toBeInstanceOf(EntryNameInvalidError);
      await expect(act).rejects.toMatchObject({ code: 'name-invalid', problem });
      expect(exitCodeFor('name-invalid')).toBe(2);
    },
  );

  it('given a folder the vault cannot hold, when a note is created, then it fails with code folder-name-invalid, exit 2', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const act = createNote(services, warn, { name: 'Idea', folder: 'a|b' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'folder-name-invalid' });
    expect(exitCodeFor('folder-name-invalid')).toBe(2);
  });

  it('given no templates folder, when a note is created from a template, then it fails saying to set one, exit 2 (AF-02)', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const act = createNote(services, warn, { name: 'Standup', template: 'Meeting' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(TemplatesFolderNotSetError);
    await expect(act).rejects.toMatchObject({
      message: expect.stringContaining('mosaic note templates-folder') as string,
    });
    expect(exitCodeFor('templates-folder-not-set')).toBe(2);
    expect(exitCodeFor('template-not-found')).toBe(2);
  });

  it('given the server unreachable, when a note is created, then it is kept, waits to upload, and a warning says so', async () => {
    // Arrange
    const { cli, remote, services } = await setup();
    remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await createNote(services, warned, { name: 'Offline' });

    // Assert
    expect(report).toMatchObject({ path: 'Offline.md', synced: false });
    expect(await cli.vault.stat('Offline.md')).not.toBeNull();
    expect(warned).toHaveBeenCalledExactlyOnceWith('sync-pending', expect.stringContaining('next sync') as string);
    expect(JSON.stringify(warned.mock.calls)).not.toContain('Offline');
  });

  it('given an agent device, when a note is created, then it is refused and nothing is written', async () => {
    // Arrange
    const { cli, services } = await setup({ holds: 'agent' });

    // Act
    const act = createNote(services, warn, { name: 'Idea' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    expect(await cli.vault.list()).toEqual([]);
  });

  it('given a locked vault, when a note is created, then it asks to unlock it first and nothing is written', async () => {
    // Arrange
    const { cli, services } = await setup({ holds: 'nothing' });

    // Act
    const act = createNote(services, warn, { name: 'Idea' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(VaultLockedError);
    expect(await cli.vault.list()).toEqual([]);
  });

  it('given a signed-out CLI, when a note is created, then it asks to sign in', async () => {
    const { services } = await setup({ signedIn: false });

    await expect(createNote(services, warn, { name: 'Idea' })).rejects.toBeInstanceOf(NotSignedInError);
  });

  it('given no server, when a note is created, then it says there is none', async () => {
    const { services } = await setup({ server: false });

    await expect(createNote(services, warn, { name: 'Idea' })).rejects.toMatchObject({ code: 'no-server' });
  });
});

describe('note templates', () => {
  it('given no templates folder, when the templates are listed, then none is set', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const report = await noteTemplates(services);

    // Assert
    expect(report).toEqual({ folder: null, templates: [] });
    expect(formatNoteTemplates(report)).toBe(
      'No templates folder is set: set one with `mosaic note templates-folder <folder>`.',
    );
  });

  it('given a templates folder, when the templates are listed, then answers them by name', async () => {
    // Arrange
    const { cli, services } = await setup();
    await cli.vault.write('Templates/Meeting.md', new Uint8Array());
    await cli.vault.write('Templates/Work/Weekly.md', new Uint8Array());

    // Act
    const set = await setTemplatesFolder(services, 'Templates');
    const report = await noteTemplates(services);

    // Assert
    expect(set).toEqual({ folder: 'Templates' });
    expect(formatTemplatesFolder(set)).toBe('The templates folder is Templates.');
    expect(report).toEqual({ folder: 'Templates', templates: ['Meeting', 'Work/Weekly'] });
    expect(formatNoteTemplates(report)).toBe(['Templates in Templates:', '  Meeting', '  Work/Weekly'].join('\n'));
  });

  it('given a templates folder without templates, when listed, then says it holds none', () => {
    expect(formatNoteTemplates({ folder: 'Templates', templates: [] })).toBe('Templates holds no templates.');
  });

  it('given a folder the vault cannot hold, when set as the templates folder, then it fails with exit 2', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const act = setTemplatesFolder(services, 'a*b');

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'folder-name-invalid' });
  });
});

describe('formatNoteCreated', () => {
  it.each([
    [true, 'Created Projects/Idea.md and uploaded it.'],
    [false, 'Created Projects/Idea.md.'],
  ])('given a note created, synced %s, when shown as text, then says where it is', (synced, shown) => {
    expect(formatNoteCreated({ itemId: 'i', path: 'Projects/Idea.md', synced })).toBe(shown);
  });
});

/** A note the CLI created and uploaded, holding `bytes`, and the phone holding it too. */
async function syncedNote(bytes: Uint8Array) {
  const env = await setup({ noteInput: noteInputOf(bytes).input });
  await createNote(env.services, warn, { name: 'Groceries' });
  await editNote(env.services, warn, { note: 'Groceries', stdin: true, input: false });
  await env.phone.engine.sync();
  return env;
}

describe('editNote (UC-19 AF-03)', () => {
  it('given a CRLF note and a file whose text adds a line with LF breaks, when edited with --from, then only that line is new, the breaks stay CRLF, it syncs once and the phone has it', async () => {
    // Arrange
    const env = await syncedNote(encoder.encode('# List\r\nmilk\r\n'));
    const { input, readFile } = noteInputOf(encoder.encode('# List\nmilk\neggs\n'));
    const services = { ...env.services, noteInput: input };

    // Act
    const report = await editNote(services, warn, { note: 'groceries.md', from: 'list.md', input: false });

    // Assert
    expect(readFile).toHaveBeenCalledExactlyOnceWith('list.md');
    expect(report).toEqual({
      itemId: expect.any(String) as string,
      path: 'Groceries.md',
      changed: true,
      outcome: 'saved',
      conflictCopy: null,
      synced: true,
    });
    expect(await text(env.cli.vault, 'Groceries.md')).toBe('# List\r\nmilk\r\neggs\r\n');
    await env.phone.engine.sync();
    expect(await text(env.phone.vault, 'Groceries.md')).toBe('# List\r\nmilk\r\neggs\r\n');
  });

  it('given the editor, when the note is edited at a terminal, then the editor gets its bytes and what it saved is the note', async () => {
    // Arrange
    const bytes = Uint8Array.from([0xef, 0xbb, 0xbf, ...encoder.encode('olá\tmundo')]);
    const env = await syncedNote(bytes);
    const { input, opened, edit } = noteInputOf(Uint8Array.from([0xef, 0xbb, 0xbf, ...encoder.encode('olá\tmundo!')]));

    // Act
    const report = await editNote(
      { ...env.services, noteInput: input, terminal: { ...env.services.terminal, interactive: true } },
      warn,
      {
        note: 'Groceries',
        input: true,
      },
    );

    // Assert
    expect(opened).toEqual([bytes]);
    expect(edit).toHaveBeenCalledWith('Groceries.md', bytes);
    expect(report).toMatchObject({ changed: true, synced: true });
    expect([...(await env.cli.vault.read('Groceries.md'))]).toEqual([
      0xef,
      0xbb,
      0xbf,
      ...encoder.encode('olá\tmundo!'),
    ]);
  });

  it('given the same text, when edited with --stdin, then nothing is saved and nothing syncs', async () => {
    // Arrange
    const env = await syncedNote(encoder.encode('milk\r\n'));
    const { input } = noteInputOf(encoder.encode('milk\n'));
    const sync = vi.spyOn(SyncEngine.prototype, 'sync');

    // Act
    const report = await editNote({ ...env.services, noteInput: input }, warn, {
      note: 'Groceries',
      stdin: true,
      input: false,
    });

    // Assert
    expect(report).toMatchObject({ changed: false, outcome: 'unchanged', synced: false });
    expect(sync).not.toHaveBeenCalled();
    expect(await text(env.cli.vault, 'Groceries.md')).toBe('milk\r\n');
    sync.mockRestore();
  });

  it('given --no-input, when edited without --from or --stdin, then it fails naming them and opens nothing (FR-CL-10)', async () => {
    // Arrange
    const { input, edit } = noteInputOf(new Uint8Array());
    const { services } = await setup({ noteInput: input, interactive: true });

    // Act
    const act = editNote(services, warn, { note: 'Groceries', input: false });

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'usage',
      message: expect.stringMatching(/--from <file>.*--stdin/u) as string,
    });
    expect(edit).not.toHaveBeenCalled();
    expect(exitCodeFor('usage')).toBe(2);
  });

  it('given no terminal, when edited without --from or --stdin, then it fails naming them', async () => {
    const { services } = await setup({ noteInput: noteInputOf(new Uint8Array()).input, interactive: false });

    await expect(editNote(services, warn, { note: 'Groceries', input: true })).rejects.toMatchObject({
      code: 'usage',
      message: expect.stringMatching(/--from <file>.*--stdin/u) as string,
    });
  });

  it('given no editor set, when edited at a terminal, then it fails naming $VISUAL, $EDITOR and the options', async () => {
    const { services } = await setup({ noteInput: noteInputOf(new Uint8Array(), null).input, interactive: true });

    await expect(editNote(services, warn, { note: 'Groceries', input: true })).rejects.toMatchObject({
      code: 'usage',
      message: expect.stringMatching(/VISUAL.*EDITOR.*--from.*--stdin/u) as string,
    });
  });

  it('given --from and --stdin, when edited, then it fails saying to give one', async () => {
    const { services } = await setup({ noteInput: noteInputOf(new Uint8Array()).input });

    await expect(
      editNote(services, warn, { note: 'Groceries', from: 'a.md', stdin: true, input: false }),
    ).rejects.toMatchObject({ code: 'usage' });
  });

  it('given a note that is not there, when edited, then it fails with code note-not-found, exit 2', async () => {
    // Arrange
    const { services } = await setup({ noteInput: noteInputOf(encoder.encode('x')).input });

    // Act
    const act = editNote(services, warn, { note: 'Missing', stdin: true, input: false });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'note-not-found' });
    expect(exitCodeFor('note-not-found')).toBe(2);
  });

  it('given a note in a folder, when named with its path in another case and without .md, then it is the one edited', async () => {
    // Arrange
    const env = await setup({ noteInput: noteInputOf(encoder.encode('done')).input });
    await createNote(env.services, warn, { name: 'Idea', folder: 'Projects' });

    // Act
    const report = await editNote(env.services, warn, { note: 'projects/idea', stdin: true, input: false });

    // Assert
    expect(report.path).toBe('Projects/Idea.md');
    expect(await text(env.cli.vault, 'Projects/Idea.md')).toBe('done');
  });

  it("given the note changed by the phone on the same lines, when edited from an older copy, then the note is the edit and the phone's version is a conflict copy (AF-01)", async () => {
    // Arrange
    const env = await syncedNote(encoder.encode('milk\n'));
    await env.phone.vault.write('Groceries.md', encoder.encode('bread\n'));
    const phoneItem = await new RecordStoreSyncItems(env.phone.store, { vault: env.phone.vault }).itemAt(
      'Groceries.md',
    );
    await env.phone.engine.save({
      itemId: phoneItem ?? '',
      kind: 'note',
      name: 'Groceries.md',
      body: encoder.encode('bread\n'),
    });
    await env.phone.engine.sync();
    // The CLI pulls the phone's change while its editor is open.
    const { input } = noteInputOf(encoder.encode('eggs\n'));
    input.readStdin = vi.fn(async () => {
      await env.cli.engine.sync();
      return encoder.encode('eggs\n');
    });

    // Act
    const report = await editNote({ ...env.services, noteInput: input }, warn, {
      note: 'Groceries',
      stdin: true,
      input: false,
    });

    // Assert
    expect(report).toMatchObject({ outcome: 'conflict-copy', synced: true });
    expect(await text(env.cli.vault, 'Groceries.md')).toBe('eggs\n');
    expect(report.conflictCopy).toMatch(/^Groceries \(conflict copy from .+, \d{4}-\d{2}-\d{2}\)\.md$/u);
    expect(await text(env.cli.vault, report.conflictCopy ?? '')).toBe('bread\n');
  });

  it('given an agent device, when a note is edited, then it is refused and nothing is read', async () => {
    // Arrange
    const { input, readStdin } = noteInputOf(encoder.encode('x'));
    const { services } = await setup({ holds: 'agent', noteInput: input });

    // Act
    const act = editNote(services, warn, { note: 'Groceries', stdin: true, input: false });

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    expect(readStdin).not.toHaveBeenCalled();
  });

  it('given a locked vault, when a note is edited, then it asks to unlock it first', async () => {
    const { services } = await setup({ holds: 'nothing', noteInput: noteInputOf(encoder.encode('x')).input });

    await expect(editNote(services, warn, { note: 'Groceries', stdin: true, input: false })).rejects.toBeInstanceOf(
      VaultLockedError,
    );
  });

  it('given the server unreachable, when a note is edited, then it is saved, waits to upload, and the warning holds none of it', async () => {
    // Arrange
    const env = await syncedNote(encoder.encode('milk'));
    env.remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await editNote(
      { ...env.services, noteInput: noteInputOf(encoder.encode('secret words')).input },
      warned,
      {
        note: 'Groceries',
        stdin: true,
        input: false,
      },
    );

    // Assert
    expect(report).toMatchObject({ changed: true, synced: false });
    expect(await text(env.cli.vault, 'Groceries.md')).toBe('secret words');
    expect(warned).toHaveBeenCalledExactlyOnceWith('sync-pending', expect.stringContaining('next sync') as string);
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/secret|Groceries/u);
  });
});

describe('formatNoteEdited', () => {
  it.each([
    [{ changed: false, outcome: 'unchanged', conflictCopy: null, synced: false }, 'No change to Idea.md.'],
    [{ changed: true, outcome: 'saved', conflictCopy: null, synced: true }, 'Saved Idea.md and uploaded it.'],
    [
      { changed: true, outcome: 'merged', conflictCopy: null, synced: false },
      'Saved Idea.md, merged with a change found in it.',
    ],
    [
      {
        changed: true,
        outcome: 'conflict-copy',
        conflictCopy: 'Idea (conflict copy from Phone, 2026-12-05).md',
        synced: true,
      },
      'Saved Idea.md and uploaded it. It had changed on the same lines: that version is Idea (conflict copy from Phone, 2026-12-05).md.',
    ],
  ] as const)('given %j, when shown, then says %j', (report, message) => {
    expect(formatNoteEdited({ itemId: 'id', path: 'Idea.md', ...report })).toBe(message);
  });
});

describe('organizing the vault (UC-20)', () => {
  /** A CLI whose vault holds notes, every one synced, so the phone has them too. */
  async function organized(files: Record<string, string>) {
    const env = await setup();
    for (const [path, content] of Object.entries(files)) {
      await env.cli.engine.save({ kind: 'note', name: path, body: encoder.encode(content) });
    }
    await env.cli.engine.sync();
    await env.phone.engine.sync();
    return env;
  }

  async function paths(vault: MemoryVaultStore) {
    return (await vault.list()).map((entry) => entry.path).sort();
  }

  it('given a folder path, when created, then the folder is made empty, uploaded, and the phone has it (step 1)', async () => {
    // Arrange
    const { cli, phone, services } = await organized({});

    // Act
    const report = await createFolder(services, warn, 'Projects/Later');

    // Assert
    expect(report).toEqual({ itemId: expect.any(String) as string, path: 'Projects/Later', synced: true });
    expect(await cli.vault.list()).toEqual([]);
    await phone.engine.sync();
    expect((await new RecordStoreSyncItems(phone.store, { vault: phone.vault }).folders()).map((f) => f.path)).toEqual([
      'Projects/Later',
    ]);
  });

  it('given a folder name taken, when created, then it fails with code name-invalid, exit 2 (AF-01)', async () => {
    // Arrange
    const { services } = await organized({ 'Projects/Later/x.md': '' });

    // Act
    const act = createFolder(services, warn, 'projects/later');

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'name-invalid' });
    expect(exitCodeFor('name-invalid')).toBe(2);
  });

  it('given a note linked from another, when renamed, then it is the same item renamed, the link follows, and the phone has both', async () => {
    // Arrange
    const { cli, phone, services } = await organized({ 'Idea.md': 'idea', 'Index.md': 'See [[Idea|the idea]]\r\n' });
    const itemId = await new RecordStoreSyncItems(cli.store, { vault: cli.vault }).itemAt('Idea.md');

    // Act
    const report = await renameNote(services, warn, { note: 'idea', name: 'Plan' });

    // Assert
    expect(report).toEqual({
      kind: 'note',
      from: 'Idea.md',
      to: 'Plan.md',
      moved: [{ from: 'Idea.md', to: 'Plan.md' }],
      updated: ['Index.md'],
      links: 1,
      synced: true,
    });
    expect(await new RecordStoreSyncItems(cli.store, { vault: cli.vault }).itemAt('Plan.md')).toBe(itemId);
    await phone.engine.sync();
    expect(await paths(phone.vault)).toEqual(['Index.md', 'Plan.md']);
    expect(await text(phone.vault, 'Index.md')).toBe('See [[Plan|the idea]]\r\n');
  });

  it('given a note, when moved into a new folder, then it is there and path links follow', async () => {
    // Arrange
    const { cli, services } = await organized({ 'Inbox/Idea.md': '', 'Index.md': '[i](Inbox/Idea.md)' });

    // Act
    const report = await moveNote(services, warn, { note: 'Inbox/Idea', folder: 'Archive/2026' });

    // Assert
    expect(report).toMatchObject({ kind: 'note', to: 'Archive/2026/Idea.md', links: 1 });
    expect(await text(cli.vault, 'Index.md')).toBe('[i](Archive/2026/Idea.md)');
  });

  it('given a note in a folder, when moved to "/", then it is at the top of the vault', async () => {
    // Arrange
    const { cli, services } = await organized({ 'Inbox/Idea.md': '', 'Inbox/Other.md': '' });

    // Act
    const report = await moveNote(services, warn, { note: 'Inbox/Idea', folder: '/' });

    // Assert
    expect(report.to).toBe('Idea.md');
    expect(await paths(cli.vault)).toEqual(['Idea.md', 'Inbox/Other.md']);
  });

  it('given a folder, when renamed, then everything in it moves, links follow, and the phone has the new structure', async () => {
    // Arrange
    const { phone, services } = await organized({
      'Work/One.md': '',
      'Work/Sub/Two.md': '',
      'Index.md': '[[Work/One]] [[Work/Sub/Two]]',
    });

    // Act
    const report = await renameFolder(services, warn, { folder: 'work', name: 'Jobs' });

    // Assert
    expect(report).toMatchObject({ kind: 'folder', from: 'Work', to: 'Jobs', links: 2, synced: true });
    expect(report.moved).toHaveLength(2);
    await phone.engine.sync();
    expect(await paths(phone.vault)).toEqual(['Index.md', 'Jobs/One.md', 'Jobs/Sub/Two.md']);
    expect(await text(phone.vault, 'Index.md')).toBe('[[Jobs/One]] [[Jobs/Sub/Two]]');
  });

  it('given a folder, when moved into another, then it is inside it', async () => {
    // Arrange
    const { cli, services } = await organized({ 'Work/One.md': '', 'Archive/x.md': '' });

    // Act
    const report = await moveFolder(services, warn, { folder: 'Work', to: 'Archive' });

    // Assert
    expect(report).toMatchObject({ kind: 'folder', from: 'Work', to: 'Archive/Work' });
    expect(await paths(cli.vault)).toEqual(['Archive/Work/One.md', 'Archive/x.md']);
  });

  it('given a folder, when moved into a folder inside it, then it fails with code folder-into-itself, exit 2 (AF-02)', async () => {
    // Arrange
    const { cli, services } = await organized({ 'Work/Sub/One.md': '' });

    // Act
    const act = moveFolder(services, warn, { folder: 'Work', to: 'Work/Sub' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'folder-into-itself' });
    expect(exitCodeFor('folder-into-itself')).toBe(2);
    expect(await paths(cli.vault)).toEqual(['Work/Sub/One.md']);
  });

  it.each([
    ['a note named as a folder', () => renameFolder, { folder: 'Idea.md', name: 'X' }],
    ['a folder that is not there', () => moveFolder, { folder: 'Nothing', to: '' }],
  ])(
    'given %s, when a folder command runs, then it fails with code entry-not-found, exit 2',
    async (_case, command, options) => {
      // Arrange
      const { services } = await organized({ 'Idea.md': '' });

      // Act
      const act = (command() as (s: typeof services, w: typeof warn, o: typeof options) => Promise<unknown>)(
        services,
        warn,
        options,
      );

      // Assert
      await expect(act).rejects.toMatchObject({ code: 'entry-not-found' });
      expect(exitCodeFor('entry-not-found')).toBe(2);
    },
  );

  it('given a note that is not there, when renamed, then it fails with code note-not-found', async () => {
    const { services } = await organized({});

    await expect(renameNote(services, warn, { note: 'Nothing', name: 'X' })).rejects.toMatchObject({
      code: 'note-not-found',
    });
  });

  it.each([
    ['createFolder', (s: Services) => createFolder(s, warn, 'X')],
    ['renameNote', (s: Services) => renameNote(s, warn, { note: 'Idea', name: 'X' })],
    ['moveNote', (s: Services) => moveNote(s, warn, { note: 'Idea', folder: 'X' })],
    ['renameFolder', (s: Services) => renameFolder(s, warn, { folder: 'X', name: 'Y' })],
    ['moveFolder', (s: Services) => moveFolder(s, warn, { folder: 'X', to: 'Y' })],
  ])('given an agent device, when %s runs, then it is refused', async (_name, run) => {
    // Arrange
    const { services } = await setup({ holds: 'agent' });

    // Act
    const act = run(services);

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });

  it('given the server unreachable, when a note is renamed, then it is renamed here, waits to upload, and the warning names nothing', async () => {
    // Arrange
    const env = await organized({ 'Secret plan.md': 'secret words' });
    env.remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await renameNote(env.services, warned, { note: 'Secret plan', name: 'Hidden idea' });

    // Assert
    expect(report.synced).toBe(false);
    expect(await paths(env.cli.vault)).toEqual(['Hidden idea.md']);
    expect(warned).toHaveBeenCalledExactlyOnceWith('sync-pending', expect.stringContaining('next sync') as string);
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/secret|Secret|Hidden/u);
  });
});

describe('organizing drawings and attachments (UC-20, FR-CL-02, UC-70)', () => {
  async function withFiles() {
    const env = await setup();
    await env.cli.engine.save({ kind: 'drawing', name: 'Sketch.excalidraw', body: encoder.encode('{}') });
    await env.cli.engine.save({ kind: 'attachment', name: 'scan.png', body: new Uint8Array([1]) });
    await env.cli.engine.save({
      kind: 'note',
      name: 'Index.md',
      body: encoder.encode('![[Sketch.excalidraw]] ![[scan.png]]'),
    });
    await env.cli.engine.sync();
    await env.phone.engine.sync();
    return env;
  }

  it('given a drawing, when renamed without its extension, then it keeps .excalidraw, the embed follows, and the phone has it', async () => {
    // Arrange
    const { cli, phone, services } = await withFiles();

    // Act
    const report = await renameDrawing(services, warn, { drawing: 'sketch', name: 'Plan' });

    // Assert
    expect(report).toMatchObject({
      kind: 'file',
      from: 'Sketch.excalidraw',
      to: 'Plan.excalidraw',
      links: 1,
      synced: true,
    });
    expect(new TextDecoder().decode(await cli.vault.read('Index.md'))).toContain('![[Plan.excalidraw]]');
    await phone.engine.sync();
    expect((await phone.vault.list()).map((entry) => entry.path).sort()).toEqual([
      'Index.md',
      'Plan.excalidraw',
      'scan.png',
    ]);
  });

  it('given a drawing and an attachment, when each is moved into a folder, then each goes there and the embeds follow', async () => {
    // Arrange
    const { cli, services } = await withFiles();

    // Act
    const drawing = await moveDrawing(services, warn, { drawing: 'Sketch', folder: 'Drawings' });
    const file = await moveAttachment(services, warn, { file: 'scan.png', folder: 'Attachments' });

    // Assert
    expect(drawing).toMatchObject({ from: 'Sketch.excalidraw', to: 'Drawings/Sketch.excalidraw', synced: true });
    expect(file).toMatchObject({ from: 'scan.png', to: 'Attachments/scan.png', synced: true });
    expect((await cli.vault.list()).map((entry) => entry.path).sort()).toEqual([
      'Attachments/scan.png',
      'Drawings/Sketch.excalidraw',
      'Index.md',
    ]);
  });

  it('given an attachment, when renamed, then its new name is taken whole', async () => {
    // Arrange
    const { services } = await withFiles();

    // Act
    const report = await renameAttachment(services, warn, { file: 'scan.png', name: 'receipt.png' });

    // Assert
    expect(report).toMatchObject({ from: 'scan.png', to: 'receipt.png', synced: true });
  });

  it.each([
    ['a note as a drawing', () => renameDrawing, { drawing: 'Index', name: 'X' }, 'drawing-not-found'],
    ['a drawing as an attachment', () => moveAttachment, { file: 'Sketch.excalidraw', folder: 'X' }, 'entry-not-found'],
    ['an attachment name taken', () => renameAttachment, { file: 'scan.png', name: 'Index.md' }, 'name-invalid'],
  ])('given %s, when organized, then it is refused (%s)', async (_case, command, options, code) => {
    // Arrange
    const { services } = await withFiles();

    // Act
    const act = (command() as (s: Services, w: typeof warn, o: typeof options) => Promise<unknown>)(
      services,
      warn,
      options,
    );

    // Assert
    await expect(act).rejects.toMatchObject({ code });
  });
});

describe('formatOrganized and formatFolderCreated', () => {
  it.each([
    [
      { kind: 'note', from: 'Idea.md', to: 'Plan.md', moved: [], updated: [], links: 0, synced: true },
      'Renamed Idea.md to Plan.md and uploaded it.',
    ],
    [
      { kind: 'folder', from: 'Work', to: 'Archive/Work', moved: [], updated: ['A.md'], links: 1, synced: false },
      'Moved Work to Archive/Work. 1 link updated in 1 note.',
    ],
    [
      { kind: 'note', from: 'A.md', to: 'B.md', moved: [], updated: ['C.md', 'D.md'], links: 3, synced: false },
      'Renamed A.md to B.md. 3 links updated in 2 notes.',
    ],
  ] as const)('given %j, when formatted, then says what was done', (report, expected) => {
    expect(formatOrganized({ ...report, moved: [], updated: [...report.updated] })).toBe(expected);
  });

  it.each([
    [{ itemId: 'x', path: 'Projects', synced: true }, 'Created the folder Projects and uploaded it.'],
    [{ itemId: 'x', path: 'Projects', synced: false }, 'Created the folder Projects.'],
  ])('given %j, when formatted, then says what was done', (report, expected) => {
    expect(formatFolderCreated(report)).toBe(expected);
  });
});

describe('note links and backlinks (UC-21)', () => {
  async function linked(files: Record<string, string>) {
    const env = await setup();
    for (const [path, content] of Object.entries(files)) {
      await env.cli.engine.save({ kind: 'note', name: path, body: encoder.encode(content) });
    }
    await env.cli.engine.sync();
    return env;
  }

  it("given a note's links, when listed, then it syncs first and answers each link, where it leads, or that nothing is there", async () => {
    // Arrange
    const env = await linked({ 'Index.md': '# Index\n[[Idea#Plan|the plan]]\n![[pic.png]] [[Later]]\n' });
    await env.phone.engine.sync();
    await env.phone.engine.save({ kind: 'note', name: 'Projects/Idea.md', body: encoder.encode('## Plan') });
    await env.phone.engine.sync();

    // Act
    const report = await noteLinks(env.services, warn, 'index');

    // Assert
    expect(report).toEqual({
      path: 'Index.md',
      links: [
        {
          syntax: 'wikilink',
          embed: false,
          path: 'Idea',
          subpath: '#Plan',
          display: 'the plan',
          target: 'Projects/Idea.md',
          line: 2,
        },
        { syntax: 'wikilink', embed: true, path: 'pic.png', subpath: null, display: null, target: null, line: 3 },
        { syntax: 'wikilink', embed: false, path: 'Later', subpath: null, display: null, target: null, line: 3 },
      ],
    });
  });

  it('given notes linking to a note, from this device and from another, when its backlinks are listed, then each comes with the line of each link', async () => {
    // Arrange
    const env = await linked({ 'Idea.md': '', 'Index.md': 'one\nSee [[Idea]] and [[Idea|again]].\n' });
    await env.phone.engine.sync();
    await env.phone.engine.save({ kind: 'note', name: 'Phone.md', body: encoder.encode('[i](Idea.md)') });
    await env.phone.engine.sync();

    // Act
    const report = await noteBacklinks(env.services, warn, 'Idea.md');

    // Assert
    expect(report).toEqual({
      path: 'Idea.md',
      backlinks: [
        {
          source: 'Index.md',
          links: [
            {
              embed: false,
              subpath: null,
              display: null,
              context: { line: 2, text: 'See [[Idea]] and [[Idea|again]].', start: 4, end: 12 },
            },
            {
              embed: false,
              subpath: null,
              display: 'again',
              context: { line: 2, text: 'See [[Idea]] and [[Idea|again]].', start: 17, end: 31 },
            },
          ],
        },
        {
          source: 'Phone.md',
          links: [
            {
              embed: false,
              subpath: null,
              display: 'i',
              context: { line: 1, text: '[i](Idea.md)', start: 0, end: 12 },
            },
          ],
        },
      ],
    });
  });

  it('given a note changed by another app since the last command, when its backlinks are listed again, then they follow the files', async () => {
    // Arrange
    const env = await linked({ 'Idea.md': '', 'Index.md': '[[Idea]]\n' });
    const first = await noteBacklinks(env.services, warn, 'Idea');
    await env.cli.vault.write('Index.md', encoder.encode('no link now\n'));
    await env.cli.vault.write('Other.md', encoder.encode('[[Idea]]\n'));

    // Act
    const second = await noteBacklinks(env.services, warn, 'Idea');

    // Assert
    expect(first.backlinks.map((backlink) => backlink.source)).toEqual(['Index.md']);
    expect(second.backlinks.map((backlink) => backlink.source)).toEqual(['Other.md']);
  });

  it('given the server unreachable, when links are listed, then they come from this device and a warning without any note says so', async () => {
    // Arrange
    const env = await linked({ 'Idea.md': '', 'Secret plan.md': '[[Idea]] secret words\n' });
    env.remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await noteBacklinks(env.services, warned, 'Idea');

    // Assert
    expect(report.backlinks.map((backlink) => backlink.source)).toEqual(['Secret plan.md']);
    expect(warned).toHaveBeenCalledExactlyOnceWith(
      'notes-out-of-date',
      expect.stringContaining('last synced') as string,
    );
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/secret|Idea/iu);
  });

  it('given an agent device, when links or backlinks are listed, then it is refused', async () => {
    const { services } = await setup({ holds: 'agent' });

    await expect(noteLinks(services, warn, 'Idea')).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(noteBacklinks(services, warn, 'Idea')).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });

  it('given a note that is not there, when its links are listed, then it fails with code note-not-found, exit 2', async () => {
    const { services } = await linked({});

    await expect(noteLinks(services, warn, 'Gone')).rejects.toMatchObject({ code: 'note-not-found' });
    expect(exitCodeFor('note-not-found')).toBe(2);
  });
});

describe('formatNoteLinks', () => {
  it('given links, when formatted, then each says its line and where it leads, or that nothing is there', () => {
    // Act
    const text = formatNoteLinks({
      path: 'Index.md',
      links: [
        {
          syntax: 'wikilink',
          embed: false,
          path: 'Idea',
          subpath: '#Plan',
          display: 'the plan',
          target: 'Idea.md',
          line: 2,
        },
        { syntax: 'wikilink', embed: false, path: 'Later', subpath: null, display: null, target: null, line: 3 },
        { syntax: 'wikilink', embed: true, path: 'pic.png', subpath: null, display: null, target: null, line: 4 },
      ],
    });

    // Assert
    expect(text).toBe(
      [
        'Index.md has 3 links:',
        '  line 2: Idea.md#Plan',
        '  line 3: Later (no note yet)',
        '  line 4: pic.png (embed, not in the vault)',
      ].join('\n'),
    );
  });

  it('given no links, when formatted, then says so', () => {
    expect(formatNoteLinks({ path: 'Idea.md', links: [] })).toBe('Idea.md links to nothing.');
  });
});

describe('formatNoteBacklinks', () => {
  it('given backlinks, when formatted, then each note is listed with the line of each link', () => {
    // Act
    const text = formatNoteBacklinks({
      path: 'Idea.md',
      backlinks: [
        {
          source: 'Index.md',
          links: [
            {
              embed: false,
              subpath: null,
              display: null,
              context: { line: 2, text: 'See [[Idea]].', start: 4, end: 12 },
            },
          ],
        },
      ],
    });

    // Assert
    expect(text).toBe(['1 note links to Idea.md:', 'Index.md', '  line 2: See [[Idea]].'].join('\n'));
  });

  it('given no backlinks, when formatted, then says so', () => {
    expect(formatNoteBacklinks({ path: 'Idea.md', backlinks: [] })).toBe('No note links to Idea.md.');
  });
});

describe('note search and tags (UC-22)', () => {
  async function written(files: Record<string, string>) {
    const env = await setup();
    for (const [path, content] of Object.entries(files)) {
      await env.cli.engine.save({ kind: 'note', name: path, body: encoder.encode(content) });
    }
    await env.cli.engine.sync();
    return env;
  }

  it('given notes here and on another device, when searched, then it syncs first and answers the matches, best first, with their context (main flow)', async () => {
    // Arrange
    const env = await written({ 'Plan.md': '# Plan\n\nThe launch plan.\n', 'Other.md': 'Nothing.\n' });
    await env.phone.engine.sync();
    await env.phone.engine.save({
      kind: 'note',
      name: 'Phone/Café.md',
      body: encoder.encode('A Plan for the café.\n'),
    });
    await env.phone.engine.sync();

    // Act
    const report = await searchNotes(env.services, warn, { query: 'PLAN cafe' });

    // Assert
    expect(report).toEqual({
      tag: null,
      total: 1,
      results: [
        {
          path: 'Phone/Café.md',
          title: { text: 'Café', matches: [{ start: 0, end: 4 }] },
          context: {
            text: 'A Plan for the café.',
            matches: [
              { start: 2, end: 6 },
              { start: 15, end: 19 },
            ],
          },
          line: 1,
        },
      ],
    });
  });

  it('given notes with a tag, when searched by the tag alone or with words, then the notes with it are answered', async () => {
    // Arrange
    const env = await written({ 'a.md': 'Plan. #Work\n', 'b.md': '#work/next\n', 'c.md': 'Plan.\n' });

    // Act
    const tagged = await searchNotes(env.services, warn, { query: '', tag: '#WORK' });
    const both = await searchNotes(env.services, warn, { query: 'plan', tag: 'work' });

    // Assert
    expect(tagged.tag).toBe('work');
    expect(tagged.results.map((result) => [result.path, result.line])).toEqual([
      ['a.md', 1],
      ['b.md', 1],
    ]);
    expect(both.results.map((result) => result.path)).toEqual(['a.md']);
  });

  it('given many matches, when searched with a limit, then the best up to it are answered with the total', async () => {
    // Arrange
    const env = await written(Object.fromEntries(Array.from({ length: 4 }, (_, n) => [`n${String(n)}.md`, 'plan\n'])));

    // Act
    const report = await searchNotes(env.services, warn, { query: 'plan', limit: '2' });

    // Assert
    expect(report.total).toBe(4);
    expect(report.results).toHaveLength(2);
  });

  it.each([['0'], ['-1'], ['two'], ['1.5']])(
    'given the limit %j, when searched, then it fails as a usage error naming --limit',
    async (limit) => {
      const { services } = await written({});

      await expect(searchNotes(services, warn, { query: 'plan', limit })).rejects.toMatchObject({
        code: 'usage',
        message: expect.stringContaining('--limit') as string,
      });
    },
  );

  it('given neither words nor a tag, when searched, then it fails as a usage error saying what to give', async () => {
    const { services } = await written({});

    await expect(searchNotes(services, warn, { query: '  ' })).rejects.toMatchObject({
      code: 'usage',
      message: expect.stringContaining('--tag') as string,
    });
  });

  it('given a search nothing matches, when run, then it answers no result (AF-01)', async () => {
    // Arrange
    const env = await written({ 'a.md': 'plan\n' });

    // Act
    const report = await searchNotes(env.services, warn, { query: '"zebra" AND NOT(*)' });

    // Assert
    expect(report).toEqual({ tag: null, total: 0, results: [] });
  });

  it('given notes another app changed since the last command, when searched, then the search follows the files', async () => {
    // Arrange
    const env = await written({ 'a.md': 'before\n' });
    await searchNotes(env.services, warn, { query: 'before' });
    await env.cli.vault.write('a.md', encoder.encode('after the change\n'));

    // Act
    const report = await searchNotes(env.services, warn, { query: 'after' });

    // Assert
    expect(report.results.map((result) => result.path)).toEqual(['a.md']);
  });

  it('given the server unreachable, when searched, then it answers from this device with a warning naming neither notes nor the search', async () => {
    // Arrange
    const env = await written({ 'Secret plan.md': 'secret words\n' });
    env.remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await searchNotes(env.services, warned, { query: 'secret' });

    // Assert
    expect(report.results.map((result) => result.path)).toEqual(['Secret plan.md']);
    expect(warned).toHaveBeenCalledExactlyOnceWith(
      'notes-out-of-date',
      expect.stringContaining('last synced') as string,
    );
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/secret/iu);
  });

  it('given notes with tags, when the tags are listed, then each comes once, lowercased, with its notes counted', async () => {
    // Arrange
    const env = await written({ 'a.md': '#Work #idea\n', 'b.md': '#WORK\n' });

    // Act
    const report = await noteTags(env.services, warn);

    // Assert
    expect(report).toEqual({
      tags: [
        { tag: 'idea', notes: 1 },
        { tag: 'work', notes: 2 },
      ],
    });
  });

  it('given an agent device, when searching or listing tags, then it is refused', async () => {
    const { services } = await setup({ holds: 'agent' });

    await expect(searchNotes(services, warn, { query: 'plan' })).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(noteTags(services, warn)).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });
});

describe('formatNoteSearch', () => {
  const result = {
    path: 'Projects/Plan.md',
    title: { text: 'Plan', matches: [{ start: 0, end: 4 }] },
    context: { text: 'The launch plan.', matches: [{ start: 11, end: 15 }] },
    line: 3,
  };

  it('given results, when formatted, then each note comes with its line and its matches in bold', () => {
    // Act
    const text = formatNoteSearch({
      tag: null,
      total: 2,
      results: [result, { ...result, path: 'Name only.md', context: { text: 'Text.', matches: [] }, line: null }],
    });

    // Assert
    expect(text).toBe(
      ['2 notes match:', 'Projects/Plan.md', '  line 3: The launch **plan**.', 'Name only.md', '  Text.'].join('\n'),
    );
  });

  it('given more matches than shown, a tag, or a note without text, when formatted, then the header says so', () => {
    // Act
    const text = formatNoteSearch({
      tag: 'work',
      total: 7,
      results: [{ ...result, context: { text: '', matches: [] }, line: null }],
    });

    // Assert
    expect(text).toBe(['7 notes match with #work, the first 1 shown (see --limit):', 'Projects/Plan.md'].join('\n'));
  });

  it('given no result, when formatted, then says no note matches (AF-01)', () => {
    expect(formatNoteSearch({ tag: null, total: 0, results: [] })).toBe('No notes match.');
    expect(formatNoteSearch({ tag: 'work', total: 0, results: [] })).toBe('No notes match with #work.');
    expect(formatNoteSearch({ tag: null, total: 1, results: [result] }).split('\n')[0]).toBe('1 note matches:');
  });
});

describe('formatNoteTags', () => {
  it('given tags, when formatted, then each is listed with its notes', () => {
    expect(
      formatNoteTags({
        tags: [
          { tag: 'idea', notes: 1 },
          { tag: 'work/plan', notes: 2 },
        ],
      }),
    ).toBe(['2 tags:', '  #idea (1 note)', '  #work/plan (2 notes)'].join('\n'));
  });

  it('given no tag, when formatted, then says so', () => {
    expect(formatNoteTags({ tags: [] })).toBe('No note has a tag.');
  });
});

describe('attachToNote (UC-23, FR-CL-02)', () => {
  const PDF = encoder.encode('%PDF-1.7 a small document');

  const ACCOUNT: AccountDetails = {
    name: null,
    email: null,
    createdAt: '2026-12-01T09:30:00+00:00',
    plan: null,
    storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
  };

  /** The account's details as the server answers them, with `itemBytes` as its item limit. */
  function accountLimited(itemBytes: number | null) {
    return vi.fn(() => Promise.resolve({ ...ACCOUNT, storage: { ...ACCOUNT.storage, itemBytes } }));
  }

  async function withNote(text: string, file: Uint8Array = PDF, account?: () => Promise<AccountDetails>) {
    const env = await setup({ noteInput: noteInputOf(file).input, ...(account === undefined ? {} : { account }) });
    const { itemId: noteId } = await env.cli.engine.save({ kind: 'note', name: 'Trip.md', body: encoder.encode(text) });
    await env.cli.engine.sync();
    return { ...env, noteId };
  }

  /**
   * The server refusing the attached file for its size: every upload but the note's. Not `failNext`, which refuses
   * whichever upload comes first: the file and the note's new text, saved in the same millisecond, upload in the order
   * of their random ids, so the note's would be refused instead about half the time.
   */
  function refuseFileForItsSize(remote: MemoryRemote, noteId: string) {
    const putItem = remote.putItem.bind(remote);
    vi.spyOn(remote, 'putItem').mockImplementation((upload) =>
      upload.itemId === noteId
        ? putItem(upload)
        : Promise.reject(new ItemTooLargeError(PDF.length + 100, 2 * 1024 * 1024, false)),
    );
  }

  it('given a note and a file, when attached, then the file is in the attachments folder, its embed ends the note, a sync uploads both, and another device gets the same bytes (main flow)', async () => {
    // Arrange
    const { cli, phone, services } = await withNote('# Trip\n');

    // Act
    const report = await attachToNote(services, warn, { note: 'trip', file: '/home/user/Downloads/ticket.pdf' });

    // Assert
    expect(report).toEqual({
      itemId: expect.any(String) as string,
      path: 'attachments/ticket.pdf',
      note: 'Trip.md',
      embed: '![[ticket.pdf]]',
      synced: true,
    });
    expect(await text(cli.vault, 'Trip.md')).toBe('# Trip\n![[ticket.pdf]]\n');
    await phone.engine.sync();
    expect(await phone.vault.read('attachments/ticket.pdf')).toEqual(PDF);
    expect(await text(phone.vault, 'Trip.md')).toBe('# Trip\n![[ticket.pdf]]\n');
  });

  it.each([
    ['', '![[ticket.pdf]]'],
    ['no line break', 'no line break\n![[ticket.pdf]]'],
    ['crlf\r\n', 'crlf\r\n![[ticket.pdf]]\r\n'],
  ])(
    'given the note %j, when a file is attached, then the embed goes on a line of its own, as its line breaks are',
    async (before, after) => {
      // Arrange
      const { cli, services } = await withNote(before);

      // Act
      await attachToNote(services, warn, { note: 'Trip', file: 'ticket.pdf' });

      // Assert
      expect(await text(cli.vault, 'Trip.md')).toBe(after);
    },
  );

  it('given a file of the same name in the attachments folder, when attached, then it is numbered (step 2)', async () => {
    // Arrange
    const { cli, services } = await withNote('');
    await cli.vault.write('attachments/ticket.pdf', encoder.encode('older'));

    // Act
    const report = await attachToNote(services, warn, { note: 'Trip', file: 'ticket.pdf' });

    // Assert
    expect(report.path).toBe('attachments/ticket 1.pdf');
    expect(report.embed).toBe('![[ticket 1.pdf]]');
  });

  it('given an attachments folder chosen, when attached, then the file goes there', async () => {
    // Arrange
    const { services } = await withNote('');
    const chosen = await setAttachmentsFolder(services, 'Files/Media');

    // Act
    const report = await attachToNote(services, warn, { note: 'Trip', file: 'ticket.pdf' });

    // Assert
    expect(chosen).toEqual({ folder: 'Files/Media' });
    expect(report.path).toBe('Files/Media/ticket.pdf');
  });

  it('given a file larger than the server takes, when attached, then it fails with code item-too-large saying the limit, and the file waits on this device (AF-01)', async () => {
    // Arrange
    const { cli, remote, services, noteId } = await withNote('# Trip\n');
    refuseFileForItsSize(remote, noteId);

    // Act
    const act = attachToNote(services, warn, { note: 'Trip', file: 'ticket.pdf' });

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'item-too-large',
      message: '“ticket.pdf” is larger than the item limit (2.0 MB): it stays on this device and is not uploaded.',
    });
    expect(exitCodeFor('item-too-large')).toBe(8);
    expect(await cli.vault.read('attachments/ticket.pdf')).toEqual(PDF);
  });

  it("given a file larger than the account's item limit, when attached, then it fails with code attachment-too-large saying the limit, exit 8, before anything is copied or uploaded (AF-01)", async () => {
    // Arrange
    const account = accountLimited(PDF.length);
    const { cli, remote, services } = await withNote('# Trip\n', PDF, account);
    const put = vi.spyOn(remote, 'putItem');

    // Act
    const act = attachToNote(services, warn, { note: 'Trip', file: 'ticket.pdf' });

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'attachment-too-large',
      message: `“ticket.pdf” is larger than the item limit (${String(PDF.length)} bytes): it was not added.`,
    });
    expect(exitCodeFor('attachment-too-large')).toBe(8);
    expect(account).toHaveBeenCalledOnce();
    expect((await cli.vault.list()).map((entry) => entry.path)).toEqual(['Trip.md']);
    expect(await text(cli.vault, 'Trip.md')).toBe('# Trip\n');
    expect(put).not.toHaveBeenCalled();
  });

  it("given a file within the account's item limit, when attached, then it is added and uploaded", async () => {
    // Arrange
    const { cli, services } = await withNote('', PDF, accountLimited(2 * 1024 * 1024));

    // Act
    const report = await attachToNote(services, warn, { note: 'Trip', file: 'ticket.pdf' });

    // Assert
    expect(report.synced).toBe(true);
    expect(await cli.vault.read('attachments/ticket.pdf')).toEqual(PDF);
  });

  it("given the account's details read before and the server unreachable now, when a file larger than the kept item limit is attached, then it is refused before it is copied", async () => {
    // Arrange
    let online = true;
    const account = vi.fn(() =>
      online
        ? Promise.resolve({ ...ACCOUNT, storage: { ...ACCOUNT.storage, itemBytes: PDF.length } })
        : Promise.reject(new RemoteUnavailableError()),
    );
    const { cli, services } = await withNote('', PDF, account);
    await attachToNote(services, warn, { note: 'Trip', file: 'small.pdf' }).catch(() => undefined);
    online = false;

    // Act
    const act = attachToNote(services, warn, { note: 'Trip', file: 'ticket.pdf' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'attachment-too-large' });
    expect((await cli.vault.list()).map((entry) => entry.path)).toEqual(['Trip.md']);
  });

  it.each([
    ['the server does not say it (an older server)', () => Promise.resolve(ACCOUNT)],
    ['the details cannot be read', () => Promise.reject(new RemoteUnavailableError())],
  ])(
    "given the account's item limit not known because %s, when attached, then the file is copied and the server's refusal says the limit (UC-15 AF-05)",
    async (_, account) => {
      // Arrange
      const { cli, remote, services, noteId } = await withNote('# Trip\n', PDF, account);
      refuseFileForItsSize(remote, noteId);

      // Act
      const act = attachToNote(services, warn, { note: 'Trip', file: 'ticket.pdf' });

      // Assert
      await expect(act).rejects.toMatchObject({ code: 'item-too-large' });
      expect(await cli.vault.read('attachments/ticket.pdf')).toEqual(PDF);
    },
  );

  it('given the server unreachable, when attached, then both wait on this device and a warning says so', async () => {
    // Arrange
    const { cli, remote, services } = await withNote('');
    remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await attachToNote(services, warned, { note: 'Trip', file: 'ticket.pdf' });

    // Assert
    expect(report.synced).toBe(false);
    expect(await cli.vault.read('attachments/ticket.pdf')).toEqual(PDF);
    expect(warned).toHaveBeenCalledExactlyOnceWith('sync-pending', expect.stringContaining('next sync') as string);
  });

  it('given no such note, when attached, then it fails saying so and nothing is copied', async () => {
    // Arrange
    const { cli, services } = await withNote('');

    // Act
    const act = attachToNote(services, warn, { note: 'Elsewhere', file: 'ticket.pdf' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'note-not-found' });
    expect((await cli.vault.list()).map((entry) => entry.path)).toEqual(['Trip.md']);
  });

  it('given an agent device, when a file is attached, then it is refused and nothing is written', async () => {
    // Arrange
    const { cli, services } = await setup({ holds: 'agent', noteInput: noteInputOf(PDF).input });

    // Act
    const act = attachToNote(services, warn, { note: 'Trip', file: 'ticket.pdf' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    expect(await cli.vault.list()).toEqual([]);
  });

  it('given a folder that cannot be one, when chosen as the attachments folder, then it fails with exit 2', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const act = setAttachmentsFolder(services, 'a|b');

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'folder-name-invalid' });
  });
});

describe('formatNoteAttached and formatAttachmentsFolder', () => {
  it.each([
    [true, 'Added attachments/ticket.pdf to Trip.md as ![[ticket.pdf]] and uploaded them.'],
    [false, 'Added attachments/ticket.pdf to Trip.md as ![[ticket.pdf]].'],
  ])('given synced %s, when shown, then it says what was added where', (synced, shown) => {
    expect(
      formatNoteAttached({
        itemId: 'i',
        path: 'attachments/ticket.pdf',
        note: 'Trip.md',
        embed: '![[ticket.pdf]]',
        synced,
      }),
    ).toBe(shown);
  });

  it.each([
    ['Files', 'Files added to notes go to Files.'],
    ['', 'Files added to notes go to the top of the vault folder.'],
  ])('given the folder %j, when shown, then it says where files go', (folder, shown) => {
    expect(formatAttachmentsFolder({ folder })).toBe(shown);
  });
});

describe('note pins (UC-24, FR-CL-02)', () => {
  /** A CLI whose vault holds notes, every one synced, so the phone has them too. */
  async function pinning(paths: readonly string[]) {
    const env = await setup();
    for (const path of paths) {
      await env.cli.engine.save({ kind: 'note', name: path, body: encoder.encode('text') });
    }
    await env.cli.engine.sync();
    await env.phone.engine.sync();
    return env;
  }

  /** The notes of a device, as the app reads them there. */
  function notesOf(device: Awaited<ReturnType<typeof deviceOf>>): Notes {
    const items = new RecordStoreSyncItems(device.store, { vault: device.vault });
    return new Notes({
      vault: () => Promise.resolve(device.vault),
      items: () => Promise.resolve(items),
      sync: device.engine,
      settings: () => Promise.resolve(device.store),
    });
  }

  it('given a note, when pinned, then the pin is uploaded and the phone lists it among its pinned notes (main flow)', async () => {
    // Arrange
    const { phone, services } = await pinning(['Work/Plan.md']);

    // Act
    const report = await pinNote(services, warn, { note: 'work/plan', pinned: true });

    // Assert
    expect(report).toEqual({
      itemId: expect.any(String) as string,
      path: 'Work/Plan.md',
      pinned: true,
      changed: true,
      synced: true,
    });
    await phone.engine.sync();
    expect(await notesOf(phone).pinnedNotes()).toEqual([
      { itemId: report.itemId, path: 'Work/Plan.md', title: 'Plan' },
    ]);
  });

  it('given a note pinned on the phone that this CLI has not synced, when pinned or unpinned here, then it acts on the pin as the phone left it', async () => {
    // Arrange
    const { phone, services } = await pinning(['Plan.md']);
    await notesOf(phone).setPinned('Plan.md', true);
    await phone.engine.sync();

    // Act
    const pinned = await pinNote(services, warn, { note: 'Plan', pinned: true });
    const unpinned = await pinNote(services, warn, { note: 'Plan', pinned: false });

    // Assert
    expect(pinned).toMatchObject({ pinned: true, changed: false, synced: true });
    expect(unpinned).toMatchObject({ pinned: false, changed: true, synced: true });
    await phone.engine.sync();
    expect(await notesOf(phone).isPinned('Plan.md')).toBe(false);
  });

  it('given pinned notes, one renamed on the phone, when listed, then they come by title at their paths now', async () => {
    // Arrange
    const { cli, phone, services } = await pinning(['zebra.md', 'Work/Plan.md', 'Idea.md']);
    await pinNote(services, warn, { note: 'zebra', pinned: true });
    await pinNote(services, warn, { note: 'Work/Plan', pinned: true });
    await phone.engine.sync();
    await notesOf(phone).rename('Work/Plan.md', 'Apple');
    await phone.engine.sync();

    // Act
    const report = await pinnedNotes(services, warn);

    // Assert
    const items = new RecordStoreSyncItems(cli.store, { vault: cli.vault });
    expect(report).toEqual({
      notes: [
        { itemId: await items.itemAt('Work/Apple.md'), path: 'Work/Apple.md', title: 'Apple' },
        { itemId: await items.itemAt('zebra.md'), path: 'zebra.md', title: 'zebra' },
      ],
    });
  });

  it('given a pinned note the phone put in the Trash, when listed, then it is not among them and its pin is released and uploaded (AF-02)', async () => {
    // Arrange
    const { phone, services } = await pinning(['Plan.md', 'Idea.md']);
    await pinNote(services, warn, { note: 'Plan', pinned: true });
    await pinNote(services, warn, { note: 'Idea', pinned: true });
    await phone.engine.sync();
    const phoneItems = new RecordStoreSyncItems(phone.store, { vault: phone.vault });
    const itemId = (await phoneItems.itemAt('Plan.md')) ?? '';
    await phone.engine.save({
      itemId,
      kind: 'note',
      name: 'Plan.md',
      body: encoder.encode('text'),
      trashedAt: new Date(),
    });
    await phone.engine.sync();

    // Act
    const report = await pinnedNotes(services, warn);

    // Assert
    expect(report.notes.map((note) => note.path)).toEqual(['Idea.md']);
    const pins = await phoneItems.ofKind('pin');
    await phone.engine.sync();
    expect((await phoneItems.ofKind('pin')).filter((pin) => pin.trashedAt !== null)).toHaveLength(1);
    expect(pins.filter((pin) => pin.trashedAt !== null)).toHaveLength(0);
  });

  it('given no pinned note, when listed, then the list is empty', async () => {
    // Arrange
    const { services } = await pinning(['Plan.md']);

    // Act
    const report = await pinnedNotes(services, warn);

    // Assert
    expect(report).toEqual({ notes: [] });
  });

  it('given a path no note has, when pinned, then it fails with note-not-found, exit 2', async () => {
    // Arrange
    const { services } = await pinning([]);

    // Act
    const act = pinNote(services, warn, { note: 'Nothing', pinned: true });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'note-not-found' });
    expect(exitCodeFor('note-not-found')).toBe(2);
  });

  it.each([
    ['pin', (s: Services) => pinNote(s, warn, { note: 'Plan', pinned: true })],
    ['unpin', (s: Services) => pinNote(s, warn, { note: 'Plan', pinned: false })],
    ['pinned', (s: Services) => pinnedNotes(s, warn)],
  ])('given an agent device, when %s runs, then it is refused', async (_name, run) => {
    // Arrange
    const { services } = await setup({ holds: 'agent' });

    // Act
    const act = run(services);

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });

  it('given the server unreachable, when a note is pinned, then it is pinned here, waits to upload, and the warning names nothing', async () => {
    // Arrange
    const env = await pinning(['Secret plan.md']);
    env.remote.failNext('listChanges', new RemoteUnavailableError());
    env.remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await pinNote(env.services, warned, { note: 'Secret plan', pinned: true });

    // Assert
    expect(report).toMatchObject({ pinned: true, changed: true, synced: false });
    expect(warned).toHaveBeenCalledWith('sync-pending', expect.stringContaining('next sync') as string);
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/secret|Secret/u);
  });
});

describe('formatNotePinned and formatPinnedNotes', () => {
  it.each([
    [true, true, true, 'Pinned Plan.md and uploaded the pin.'],
    [true, true, false, 'Pinned Plan.md.'],
    [true, false, true, 'Plan.md was already pinned.'],
    [false, true, true, 'Unpinned Plan.md and uploaded the change.'],
    [false, true, false, 'Unpinned Plan.md.'],
    [false, false, true, 'Plan.md was not pinned.'],
  ])(
    'given pinned %s, changed %s and synced %s, when shown, then it says what was done',
    (pinned, changed, synced, shown) => {
      expect(formatNotePinned({ itemId: 'i', path: 'Plan.md', pinned, changed, synced })).toBe(shown);
    },
  );

  it('given pinned notes, when shown, then each path is on its line', () => {
    expect(
      formatPinnedNotes({
        notes: [
          { itemId: 'a', path: 'Idea.md', title: 'Idea' },
          { itemId: 'b', path: 'Work/Plan.md', title: 'Plan' },
        ],
      }),
    ).toBe('Pinned notes:\n  Idea.md\n  Work/Plan.md');
  });

  it('given no pinned note, when shown, then it says so and how to pin one', () => {
    expect(formatPinnedNotes({ notes: [] })).toBe('No note is pinned: pin one with `mosaic note pin <note>`.');
  });
});

describe('createDrawing (UC-26)', () => {
  it('given a name and a folder, when a drawing is created, then an empty drawing is in the vault folder, uploaded, and another device gets it (FR-DG-04)', async () => {
    // Arrange
    const { cli, phone, services } = await setup();

    // Act
    const report = await createDrawing(services, warn, { name: 'Plan', folder: 'Sketches' });

    // Assert
    expect(report).toEqual({
      itemId: expect.any(String) as string,
      path: 'Sketches/Plan.excalidraw',
      synced: true,
    });
    expect(await cli.vault.read('Sketches/Plan.excalidraw')).toEqual(emptyDrawing());
    await phone.engine.sync();
    expect(await phone.vault.read('Sketches/Plan.excalidraw')).toEqual(emptyDrawing());
  });

  it.each([
    ['', 'empty'],
    ['a:b', 'forbidden-character'],
    ['plan', 'taken'],
  ])(
    'given the name %j, when a drawing is created, then it fails with code name-invalid, exit 2 (AF-01)',
    async (name, problem) => {
      // Arrange
      const { cli, services } = await setup();
      await cli.vault.write('Plan.excalidraw', emptyDrawing());

      // Act
      const act = createDrawing(services, warn, { name });

      // Assert
      await expect(act).rejects.toBeInstanceOf(EntryNameInvalidError);
      await expect(act).rejects.toMatchObject({ code: 'name-invalid', problem });
      expect(exitCodeFor('name-invalid')).toBe(2);
    },
  );

  it('given the server unreachable, when a drawing is created, then it stays here, waits to upload, and the warning names nothing', async () => {
    // Arrange
    const env = await setup();
    env.remote.failNext('listChanges', new RemoteUnavailableError());
    env.remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await createDrawing(env.services, warned, { name: 'Secret plan' });

    // Assert
    expect(report).toMatchObject({ path: 'Secret plan.excalidraw', synced: false });
    expect(warned).toHaveBeenCalledWith('sync-pending', expect.stringContaining('next sync') as string);
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/secret|Secret/u);
  });

  it('given an agent device, when a drawing is created, then it is refused and nothing is written', async () => {
    // Arrange
    const { cli, services } = await setup({ holds: 'agent' });

    // Act
    const act = createDrawing(services, warn, { name: 'Plan' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    expect(await cli.vault.list()).toEqual([]);
  });

  it('given a locked vault, when a drawing is created, then it asks to unlock it first and nothing is written', async () => {
    // Arrange
    const { cli, services } = await setup({ holds: 'nothing' });

    // Act
    const act = createDrawing(services, warn, { name: 'Plan' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(VaultLockedError);
    expect(await cli.vault.list()).toEqual([]);
  });
});

describe('note list and note show (FR-CL-02, UC-70)', () => {
  it('given notes made here and on the phone, a drawing and a file, when listed, then each note is listed by path with its item and title, and --folder keeps those in a folder', async () => {
    // Arrange
    const { cli, phone, services } = await setup();
    await createNote(services, warn, { name: 'Plan', folder: 'Work' });
    await phone.engine.save({ kind: 'note', name: 'Index.md', body: encoder.encode('# Index') });
    await phone.engine.sync();
    await createDrawing(services, warn, { name: 'Sketch', folder: '' });

    // Act
    const all = await listNotes(services, warn, {});
    const work = await listNotes(services, warn, { folder: 'work/' });

    // Assert
    const items = new RecordStoreSyncItems(cli.store, { vault: cli.vault });
    expect(all).toEqual({
      notes: [
        { path: 'Index.md', itemId: await items.itemAt('Index.md'), title: 'Index' },
        { path: 'Work/Plan.md', itemId: await items.itemAt('Work/Plan.md'), title: 'Plan' },
      ],
    });
    expect(work.notes.map((note) => note.path)).toEqual(['Work/Plan.md']);
    expect(formatNotes(all)).toBe('Index.md\nWork/Plan.md');
    expect(formatNotes({ notes: [] })).toBe('No notes: create one with `mosaic note create <name>`.');
  });

  it('given a note, when shown by its path or by the start of its id, then its text comes as it is, with its item and title', async () => {
    // Arrange
    const { cli, services } = await setup();
    await savedNote(cli, 'Work/Plan.md', '# Plan\n\n- [ ] Paint\n');
    const itemId = (await new RecordStoreSyncItems(cli.store, { vault: cli.vault }).itemAt('Work/Plan.md')) ?? '';

    // Act
    const byPath = await showNote(services, warn, { note: 'work/plan' });
    const byId = await showNote(services, warn, { note: itemId.slice(0, 8) });

    // Assert
    expect(byPath).toEqual({ itemId, path: 'Work/Plan.md', title: 'Plan', text: '# Plan\n\n- [ ] Paint\n' });
    expect(byId).toEqual(byPath);
    expect(formatNoteShown(byPath)).toBe('# Plan\n\n- [ ] Paint');
  });

  it.each([
    ['a note that is not there', { note: 'Nothing' }, 'note-not-found'],
    ['a drawing', { note: 'Sketch.excalidraw' }, 'note-not-found'],
  ])('given %s, when shown, then it fails as not found', async (_case, options, code) => {
    // Arrange
    const { services } = await setup();
    await createDrawing(services, warn, { name: 'Sketch', folder: '' });

    // Act
    const act = showNote(services, warn, options);

    // Assert
    await expect(act).rejects.toMatchObject({ code });
  });

  it('given an agent device, when notes are listed or shown, then it is refused', async () => {
    // Arrange
    const { services } = await setup({ holds: 'agent' });

    // Act + Assert
    await expect(listNotes(services, warn, {})).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(showNote(services, warn, { note: 'Plan' })).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });
});

/** A note at `path` holding `text`, saved and synced on `cli`. */
async function savedNote(cli: { engine: SyncEngine }, path: string, text: string): Promise<void> {
  await cli.engine.save({ kind: 'note', name: path, body: encoder.encode(text) });
  await cli.engine.sync();
}

describe('listDrawings (FR-CL-02)', () => {
  it('given drawings made here and on the phone, when listed, then each is listed by path with its item after a sync', async () => {
    // Arrange
    const { cli, phone, services } = await setup();
    await createDrawing(services, warn, { name: 'Plan', folder: 'Work' });
    await phone.engine.sync();
    const phoneNotes = new Notes({
      vault: () => Promise.resolve(phone.vault),
      items: () => Promise.resolve(new RecordStoreSyncItems(phone.store, { vault: phone.vault })),
      sync: phone.engine,
      settings: () => Promise.resolve(phone.store),
    });
    await phoneNotes.createDrawing({ name: 'Route', folder: '' });
    await phone.engine.sync();
    await cli.vault.write('Idea.md', encoder.encode('x'));

    // Act
    const report = await listDrawings(services, warn);

    // Assert
    const items = new RecordStoreSyncItems(cli.store, { vault: cli.vault });
    expect(report).toEqual({
      drawings: [
        { path: 'Route.excalidraw', itemId: await items.itemAt('Route.excalidraw') },
        { path: 'Work/Plan.excalidraw', itemId: await items.itemAt('Work/Plan.excalidraw') },
      ],
    });
  });

  it('given an agent device, when drawings are listed, then it is refused', async () => {
    // Arrange
    const { services } = await setup({ holds: 'agent' });

    // Act
    const act = listDrawings(services, warn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });
});

/** `mosaic drawing export`'s images and files, faked: an image of a few bytes, written nowhere. */
function exporting(write: OutputFiles['write'] = (path) => Promise.resolve(`/home/user/${path}`)) {
  const render = vi.fn<DrawingImages['render']>(() => Promise.resolve(new Uint8Array([1, 2, 3, 4])));
  const written = vi.fn<OutputFiles['write']>(write);
  return { render, written, services: { drawingImages: { render }, outputFiles: { write: written } } };
}

/** A drawing of one rectangle, as Excalidraw saves it. */
function drawingWith(id: string): Uint8Array {
  return encoder.encode(
    JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id, type: 'rectangle' }], appState: {}, files: {} }),
  );
}

describe('exportDrawing (UC-27, FR-DG-08)', () => {
  it('given a drawing made on the phone, when exported as PNG, then after one sync its scene is drawn and written as its name in the working folder', async () => {
    // Arrange
    const images = exporting();
    const { phone, services } = await setup({ services: images.services });
    const phoneNotes = new Notes({
      vault: () => Promise.resolve(phone.vault),
      items: () => Promise.resolve(new RecordStoreSyncItems(phone.store, { vault: phone.vault })),
      sync: phone.engine,
      settings: () => Promise.resolve(phone.store),
    });
    await phoneNotes.createDrawing({ name: 'Plan', folder: 'Work' });
    await phone.engine.sync();

    // Act
    const report = await exportDrawing(services, warn, { drawing: 'Work/Plan', format: 'png', force: false });

    // Assert
    expect(images.render).toHaveBeenCalledWith(parseDrawing(emptyDrawing()), 'png');
    expect(images.written).toHaveBeenCalledWith('Plan.png', new Uint8Array([1, 2, 3, 4]), { force: false });
    expect(report).toEqual({
      path: 'Work/Plan.excalidraw',
      format: 'png',
      output: '/home/user/Plan.png',
      bytes: 4,
    });
  });

  it('given --output and --force, when exported as SVG, then the image is written there, replacing a file', async () => {
    // Arrange
    const images = exporting();
    const { cli, services } = await setup({ services: images.services });
    await cli.vault.write('Plan.excalidraw', drawingWith('r1'));

    // Act
    await exportDrawing(services, warn, {
      drawing: 'plan.EXCALIDRAW',
      format: 'svg',
      output: 'out/plan.svg',
      force: true,
    });

    // Assert
    expect(images.render).toHaveBeenCalledWith(
      { elements: [{ id: 'r1', type: 'rectangle' }], appState: {}, files: {} },
      'svg',
    );
    expect(images.written).toHaveBeenCalledWith('out/plan.svg', new Uint8Array([1, 2, 3, 4]), { force: true });
  });

  it.each([
    ['no drawing at that path', 'Missing'],
    ['a note at that path', 'Idea'],
  ])(
    'given %s, when exported, then it fails with code drawing-not-found, exit 2, and nothing is drawn or written',
    async (_given, drawing) => {
      // Arrange
      const images = exporting();
      const { cli, services } = await setup({ services: images.services });
      await cli.vault.write('Idea.md', encoder.encode('x'));

      // Act
      const act = exportDrawing(services, warn, { drawing, format: 'png', force: false });

      // Assert
      await expect(act).rejects.toBeInstanceOf(DrawingNotFoundError);
      await expect(act).rejects.toMatchObject({ code: 'drawing-not-found' });
      expect(exitCodeFor('drawing-not-found')).toBe(2);
      expect(images.render).not.toHaveBeenCalled();
      expect(images.written).not.toHaveBeenCalled();
    },
  );

  it('given a file that is not a valid drawing, when exported, then it fails with code drawing-invalid, exit 4, and nothing is drawn or written', async () => {
    // Arrange
    const images = exporting();
    const { cli, services } = await setup({ services: images.services });
    await cli.vault.write('Broken.excalidraw', encoder.encode('{"type":"not excalidraw"}'));

    // Act
    const act = exportDrawing(services, warn, { drawing: 'Broken', format: 'svg', force: false });

    // Assert
    await expect(act).rejects.toBeInstanceOf(DrawingInvalidError);
    await expect(act).rejects.toMatchObject({ code: 'drawing-invalid' });
    expect(exitCodeFor('drawing-invalid')).toBe(4);
    expect(images.render).not.toHaveBeenCalled();
    expect(images.written).not.toHaveBeenCalled();
  });

  it('given a file already where the image would go, when exported without --force, then it fails with code output-exists and the drawing is unchanged', async () => {
    // Arrange
    const images = exporting(() => Promise.reject(new OutputExistsError()));
    const { cli, services } = await setup({ services: images.services });
    await cli.vault.write('Plan.excalidraw', drawingWith('r1'));

    // Act
    const act = exportDrawing(services, warn, { drawing: 'Plan', format: 'png', force: false });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'output-exists' });
    expect(await cli.vault.read('Plan.excalidraw')).toEqual(drawingWith('r1'));
  });

  it('given the server unreachable, when exported, then the copy here is drawn and a warning says it may be out of date', async () => {
    // Arrange
    const images = exporting();
    const env = await setup({ services: images.services });
    await env.cli.vault.write('Plan.excalidraw', drawingWith('r1'));
    env.remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await exportDrawing(env.services, warned, { drawing: 'Plan', format: 'png', force: false });

    // Assert
    expect(report.path).toBe('Plan.excalidraw');
    expect(warned).toHaveBeenCalledWith('notes-out-of-date', expect.stringContaining('cannot be reached') as string);
  });

  it('given an agent device, when a drawing is exported, then it is refused and nothing is drawn or written', async () => {
    // Arrange
    const images = exporting();
    const { services } = await setup({ holds: 'agent', services: images.services });

    // Act
    const act = exportDrawing(services, warn, { drawing: 'Plan', format: 'png', force: false });

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    expect(images.render).not.toHaveBeenCalled();
    expect(images.written).not.toHaveBeenCalled();
  });

  it('given a locked vault, when a drawing is exported, then it asks to unlock it first', async () => {
    // Arrange
    const { services } = await setup({ holds: 'nothing', services: exporting().services });

    // Act
    const act = exportDrawing(services, warn, { drawing: 'Plan', format: 'png', force: false });

    // Assert
    await expect(act).rejects.toBeInstanceOf(VaultLockedError);
  });
});

describe('diagram list and diagram export (UC-27, FR-DG-07, FR-CL-02, UC-70)', () => {
  const PLAN = [
    '# Plan',
    '',
    '```mermaid',
    'flowchart LR',
    '  A --> B',
    '```',
    '',
    '```mermaid',
    'pie title Time',
    '  "Work" : 8',
    '```',
    '',
  ].join('\n');

  /** The diagram images, faked: an image of a few bytes, or the error given. */
  function diagramsDrawn(error?: string) {
    const render = vi.fn<DiagramImages['render']>(() =>
      Promise.resolve(error === undefined ? { image: new Uint8Array([7, 8, 9]) } : { error }),
    );
    const written = vi.fn<OutputFiles['write']>((path) => Promise.resolve(`/home/user/${path}`));
    return { render, written, services: { diagramImages: { render }, outputFiles: { write: written } } };
  }

  async function withPlan(error?: string) {
    const drawn = diagramsDrawn(error);
    const env = await setup({ services: drawn.services });
    await env.cli.engine.save({ kind: 'note', name: 'Work/Plan.md', body: encoder.encode(PLAN) });
    await env.cli.engine.sync();
    return { ...env, render: drawn.render, written: drawn.written };
  }

  it('given a note with two diagrams, when its diagrams are listed, then each comes with its number, line and type', async () => {
    // Arrange
    const { services } = await withPlan();

    // Act
    const report = await listDiagrams(services, warn, { note: 'work/plan' });

    // Assert
    expect(report).toEqual({
      path: 'Work/Plan.md',
      diagrams: [
        { number: 1, line: 3, type: 'flowchart' },
        { number: 2, line: 8, type: 'pie' },
      ],
    });
    expect(formatDiagrams(report)).toBe('1  line 3  flowchart\n2  line 8  pie');
    expect(formatDiagrams({ path: 'Idea.md', diagrams: [] })).toBe('Idea.md has no Mermaid diagram.');
  });

  it('given --format mmd, when a diagram is exported, then its source is written as it is in the note, without drawing it', async () => {
    // Arrange
    const { services, render, written } = await withPlan();

    // Act
    const report = await exportDiagram(services, warn, { note: 'Work/Plan', number: '2', format: 'mmd', force: false });

    // Assert
    expect(render).not.toHaveBeenCalled();
    expect(written).toHaveBeenCalledWith('Plan 2.mmd', encoder.encode('pie title Time\n  "Work" : 8\n'), {
      force: false,
    });
    expect(report).toEqual({
      path: 'Work/Plan.md',
      number: 2,
      format: 'mmd',
      output: '/home/user/Plan 2.mmd',
      bytes: 28,
    });
    expect(formatDiagramExported(report)).toBe(
      'Exported diagram 2 of Work/Plan.md as /home/user/Plan 2.mmd (28 bytes).',
    );
  });

  it('given a note with one diagram, when exported as PNG with --output and --force, then it is drawn and written there', async () => {
    // Arrange
    const drawn = diagramsDrawn();
    const { cli, services } = await setup({ services: drawn.services });
    await cli.engine.save({
      kind: 'note',
      name: 'Flow.md',
      body: encoder.encode('```mermaid\nflowchart LR\n  A --> B\n```\n'),
    });

    // Act
    const report = await exportDiagram(services, warn, {
      note: 'Flow',
      format: 'png',
      output: 'out/flow.png',
      force: true,
    });

    // Assert
    expect(drawn.render).toHaveBeenCalledWith('flowchart LR\n  A --> B\n', 'png');
    expect(drawn.written).toHaveBeenCalledWith('out/flow.png', new Uint8Array([7, 8, 9]), { force: true });
    expect(report).toMatchObject({ path: 'Flow.md', number: 1, format: 'png', bytes: 3 });
  });

  it.each([
    [
      'several diagrams and no --number',
      { note: 'Work/Plan', format: 'svg' },
      'diagram-not-found',
      'holds 2 Mermaid diagrams: pass --number',
    ],
    [
      'a number past the last',
      { note: 'Work/Plan', number: '3', format: 'svg' },
      'diagram-not-found',
      'holds 2 Mermaid diagrams',
    ],
    ['a number that is not one', { note: 'Work/Plan', number: 'two', format: 'svg' }, 'usage', '--number'],
    ['a format it has not', { note: 'Work/Plan', number: '1', format: 'jpeg' }, 'usage', 'png, svg or mmd'],
    ['a note that is not there', { note: 'Nothing', number: '1', format: 'svg' }, 'note-not-found', ''],
  ])('given %s, when exported, then it is refused and nothing is written', async (_case, options, code, said) => {
    // Arrange
    const { services, written } = await withPlan();

    // Act
    const error: unknown = await exportDiagram(services, warn, { force: false, ...options }).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toMatchObject({ code, message: expect.stringContaining(said) as string });
    expect(written).not.toHaveBeenCalled();
  });

  it('given a note with no diagram, when exported, then it says so', async () => {
    // Arrange
    const { cli, services } = await setup({ services: diagramsDrawn().services });
    await cli.engine.save({ kind: 'note', name: 'Idea.md', body: encoder.encode('Just words.') });

    // Act
    const act = exportDiagram(services, warn, { note: 'Idea', format: 'png', force: false });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'diagram-not-found', message: 'Idea.md has no Mermaid diagram.' });
  });

  it("given a diagram whose text cannot be drawn, when exported as an image, then it fails with the renderer's reason, exit 4, and nothing is written (UC-27 AF-01)", async () => {
    // Arrange
    const { services, written } = await withPlan('Parse error on line 2');

    // Act
    const error: unknown = await exportDiagram(services, warn, {
      note: 'Work/Plan',
      number: '1',
      format: 'svg',
      force: false,
    }).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({
      code: 'diagram-not-drawn',
      message: 'Diagram 1 of Work/Plan.md cannot be drawn, so it cannot be exported: Parse error on line 2',
    });
    expect(exitCodeFor('diagram-not-drawn')).toBe(4);
    expect(written).not.toHaveBeenCalled();
  });

  it('given an agent device, when diagrams are listed or exported, then it is refused', async () => {
    // Arrange
    const { services } = await setup({ holds: 'agent', services: diagramsDrawn().services });

    // Act + Assert
    await expect(listDiagrams(services, warn, { note: 'Plan' })).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(exportDiagram(services, warn, { note: 'Plan', format: 'mmd', force: false })).rejects.toBeInstanceOf(
      AgentDeviceRefusedError,
    );
  });
});

describe('formatDrawingExported', () => {
  it('given an export, when shown, then it says which drawing went where, and as what', () => {
    expect(
      formatDrawingExported({ path: 'Work/Plan.excalidraw', format: 'png', output: '/home/user/Plan.png', bytes: 4 }),
    ).toBe('Exported Work/Plan.excalidraw as PNG to /home/user/Plan.png.');
  });
});

describe('formatDrawingCreated and formatDrawings', () => {
  it.each([
    [
      true,
      'Created Plan.excalidraw and uploaded it. Open it in the app to draw: drawings are not edited in a terminal.',
    ],
    [false, 'Created Plan.excalidraw. Open it in the app to draw: drawings are not edited in a terminal.'],
  ])('given synced %s, when shown, then it says what was done and where to draw', (synced, shown) => {
    expect(formatDrawingCreated({ itemId: 'i', path: 'Plan.excalidraw', synced })).toBe(shown);
  });

  it('given drawings, when shown, then each path is on its line', () => {
    expect(
      formatDrawings({
        drawings: [
          { path: 'Plan.excalidraw', itemId: 'a' },
          { path: 'Work/Route.excalidraw', itemId: null },
        ],
      }),
    ).toBe('Drawings:\n  Plan.excalidraw\n  Work/Route.excalidraw');
  });

  it('given no drawing, when shown, then it says so and how to make one', () => {
    expect(formatDrawings({ drawings: [] })).toBe(
      'The vault has no drawing: make one with `mosaic drawing create <name>`.',
    );
  });
});

describe('deleting to the Trash (UC-50, FR-CL-02)', () => {
  /** A CLI whose vault holds files, every one synced, so the phone has them too. */
  async function holding(files: Record<string, string>) {
    const env = await setup();
    for (const [path, content] of Object.entries(files)) {
      const kind = path.endsWith('.md') ? 'note' : path.endsWith('.excalidraw') ? 'drawing' : 'attachment';
      await env.cli.engine.save({ kind, name: path, body: encoder.encode(content) });
    }
    await env.cli.engine.sync();
    await env.phone.engine.sync();
    return env;
  }

  async function paths(vault: MemoryVaultStore) {
    return (await vault.list()).map((entry) => entry.path).sort();
  }

  it('given a note pinned and synced, when deleted, then it goes to the Trash with its pin, is uploaded marked trashed, and the phone moves it to its own Trash area (main flow)', async () => {
    // Arrange
    const { cli, phone, services } = await holding({ 'Work/Plan.md': 'the plan', 'Index.md': '[[Plan]]' });
    await pinNote(services, warn, { note: 'Work/Plan', pinned: true });
    const itemId = await new RecordStoreSyncItems(cli.store, { vault: cli.vault }).itemAt('Work/Plan.md');

    // Act
    const report = await deleteNote(services, warn, { note: 'work/plan' });

    // Assert
    expect(report).toEqual({
      kind: 'note',
      path: 'Work/Plan.md',
      trashedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u) as string,
      files: ['Work/Plan.md'],
      folders: [],
      unpinned: 1,
      synced: true,
    });
    expect(await paths(cli.vault)).toEqual(['Index.md']);
    expect(decoder.decode(await cli.trash.read(itemId ?? ''))).toBe('the plan');
    await phone.engine.sync();
    expect(await paths(phone.vault)).toEqual(['Index.md']);
    expect(decoder.decode(await phone.trash.read(itemId ?? ''))).toBe('the plan');
    const onPhone = await new RecordStoreSyncItems(phone.store, { vault: phone.vault }).all();
    expect(onPhone.find((item) => item.itemId === itemId)?.trashedAt?.toISOString()).toBe(report.trashedAt);
  });

  it('given a folder with notes, a drawing and a file, when deleted, then all of it goes at one time and the phone keeps no folder (AF-01)', async () => {
    // Arrange
    const { cli, phone, services } = await holding({
      'Projects/Plan.md': 'plan',
      'Projects/Later/Map.excalidraw': '{}',
      'Projects/scan.png': 'png',
      'Index.md': '',
    });

    // Act
    const report = await deleteFolder(services, warn, { folder: 'projects' });

    // Assert
    expect(report).toMatchObject({
      kind: 'folder',
      path: 'Projects',
      files: ['Projects/Later/Map.excalidraw', 'Projects/Plan.md', 'Projects/scan.png'],
      folders: ['Projects'],
      synced: true,
    });
    expect(await paths(cli.vault)).toEqual(['Index.md']);
    await phone.engine.sync();
    expect(await paths(phone.vault)).toEqual(['Index.md']);
    const trashed = (await new RecordStoreSyncItems(phone.store, { vault: phone.vault }).all()).filter(
      (item) => item.trashedAt !== null,
    );
    expect(trashed.map((item) => item.name).sort()).toEqual([
      'Projects',
      'Projects/Later/Map.excalidraw',
      'Projects/Plan.md',
      'Projects/scan.png',
    ]);
    expect(new Set(trashed.map((item) => item.trashedAt?.toISOString()))).toEqual(new Set([report.trashedAt]));
  });

  it('given a drawing and an attachment, when each is deleted by its path in any case, then each goes to the Trash', async () => {
    // Arrange
    const { cli, services } = await holding({ 'Sketch.excalidraw': '{}', 'attachments/Scan.PNG': 'png', 'A.md': '' });

    // Act
    const drawing = await deleteDrawing(services, warn, { drawing: 'sketch' });
    const attachment = await deleteAttachment(services, warn, { file: 'Attachments/scan.png' });

    // Assert
    expect(drawing).toMatchObject({ kind: 'file', path: 'Sketch.excalidraw', synced: true });
    expect(attachment).toMatchObject({ kind: 'file', path: 'attachments/Scan.PNG', synced: true });
    expect(await paths(cli.vault)).toEqual(['A.md']);
  });

  it('given a note, a drawing, an attachment and a folder, when each is deleted by the first 8 characters of its id, then each goes to the Trash; by 4, it is refused naming the rule (FR-CL-05)', async () => {
    // Arrange
    const { cli, services } = await holding({
      'Work/Plan.md': '',
      'Sketch.excalidraw': '{}',
      'scan.png': 'png',
      'Keep.md': '',
    });
    const items = new RecordStoreSyncItems(cli.store, { vault: cli.vault });
    const idOf = async (path: string) => ((await items.itemAt(path)) ?? '').slice(0, 8);
    const folder = (await createFolder(services, warn, 'Archive')).itemId.slice(0, 8);
    const [note, drawing, file] = [await idOf('Work/Plan.md'), await idOf('Sketch.excalidraw'), await idOf('scan.png')];
    const keep = (await idOf('Keep.md')).slice(0, 4);

    // Act
    const reports = [
      await deleteNote(services, warn, { note }),
      await deleteDrawing(services, warn, { drawing }),
      await deleteAttachment(services, warn, { file }),
      await deleteFolder(services, warn, { folder }),
    ];
    const short = deleteNote(services, warn, { note: keep });

    // Assert
    expect(reports.map((report) => report.path)).toEqual(['Work/Plan.md', 'Sketch.excalidraw', 'scan.png', 'Archive']);
    await expect(short).rejects.toMatchObject({ code: 'id-prefix-too-short' });
    expect(await paths(cli.vault)).toEqual(['Keep.md']);
  });

  it.each([
    ['a note', () => deleteNote, { note: 'Nothing' }, 'note-not-found'],
    ['a note given a drawing', () => deleteNote, { note: 'Sketch.excalidraw' }, 'note-not-found'],
    ['a drawing', () => deleteDrawing, { drawing: 'Nothing' }, 'drawing-not-found'],
    ['a folder given a note', () => deleteFolder, { folder: 'A.md' }, 'entry-not-found'],
    ['an attachment given a note', () => deleteAttachment, { file: 'A.md' }, 'entry-not-found'],
    ['an attachment', () => deleteAttachment, { file: 'nothing.png' }, 'entry-not-found'],
  ])(
    'given %s that is not there, when deleted, then it fails as not found, exit 2, and nothing changes',
    async (_case, command, options, code) => {
      // Arrange
      const { cli, services } = await holding({ 'A.md': '', 'Sketch.excalidraw': '{}' });

      // Act
      const act = (command() as (s: Services, w: typeof warn, o: typeof options) => Promise<unknown>)(
        services,
        warn,
        options,
      );

      // Assert
      await expect(act).rejects.toMatchObject({ code });
      expect(exitCodeFor(code)).toBe(2);
      expect(await paths(cli.vault)).toEqual(['A.md', 'Sketch.excalidraw']);
    },
  );

  it.each([
    ['deleteNote', (s: Services) => deleteNote(s, warn, { note: 'Idea' }), 'delete notes'],
    ['deleteDrawing', (s: Services) => deleteDrawing(s, warn, { drawing: 'Idea' }), 'delete drawings'],
    ['deleteFolder', (s: Services) => deleteFolder(s, warn, { folder: 'X' }), 'delete folders'],
    ['deleteAttachment', (s: Services) => deleteAttachment(s, warn, { file: 'x.png' }), 'delete attachments'],
  ])(
    'given an agent device, when %s runs, then it is refused, exit 2, and nothing is deleted (AF-05)',
    async (_name, run, action) => {
      // Arrange
      const { services } = await setup({ holds: 'agent' });

      // Act
      const act = run(services);

      // Assert
      await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
      await expect(act).rejects.toThrow(`An agent device cannot ${action}. Use a full device.`);
    },
  );

  it('given the server unreachable, when a note is deleted, then it is in the Trash here, waits to upload, and the warning names nothing', async () => {
    // Arrange
    const env = await holding({ 'Secret plan.md': 'secret words' });
    env.remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await deleteNote(env.services, warned, { note: 'Secret plan' });

    // Assert
    expect(report.synced).toBe(false);
    expect(await paths(env.cli.vault)).toEqual([]);
    expect(warned).toHaveBeenCalledExactlyOnceWith('sync-pending', expect.stringContaining('next sync') as string);
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/secret|Secret/u);
  });
});

describe('formatDeleted', () => {
  const base = { trashedAt: '2027-01-14T09:00:00.000Z', unpinned: 0, synced: true };

  it.each([
    [
      { kind: 'note', path: 'Plan.md', files: ['Plan.md'], folders: [] },
      'Moved Plan.md to the Trash and uploaded the change.',
    ],
    [
      { kind: 'file', path: 'scan.png', files: ['scan.png'], folders: [], synced: false },
      'Moved scan.png to the Trash.',
    ],
    [
      { kind: 'note', path: 'Plan.md', files: ['Plan.md'], folders: [], unpinned: 1 },
      'Moved Plan.md to the Trash and uploaded the change. Its pin was released.',
    ],
    [
      { kind: 'folder', path: 'Work', files: ['Work/a.md', 'Work/b/c.md'], folders: ['Work', 'Work/b'], unpinned: 2 },
      'Moved the folder Work to the Trash with 2 files and 1 folder in it, and uploaded the change. 2 pins were released.',
    ],
    [
      { kind: 'folder', path: 'Work', files: ['Work/a.md'], folders: ['Work'], unpinned: 1, synced: false },
      'Moved the folder Work to the Trash with 1 file in it. 1 pin was released.',
    ],
    [
      { kind: 'folder', path: 'Empty', files: [], folders: ['Empty'], synced: false },
      'Moved the folder Empty to the Trash.',
    ],
  ] as const)('given %j, when shown, then says %j', (report, message) => {
    expect(formatDeleted({ ...base, ...report, files: [...report.files], folders: [...report.folders] })).toBe(message);
  });
});

describe('noteConflicts (UC-16, FR-CL-02)', () => {
  it("given the same line changed here and on the phone, when the conflicts are listed, then the sync keeps this version in the note and the phone's as one copy beside it, listed here and on the phone; deleting the copy clears it on both (main flow, step 4)", async () => {
    // Arrange
    const { cli, phone, services } = await setup();
    const { itemId } = await phone.engine.save({ kind: 'note', name: 'Plan.md', body: encoder.encode('milk\n') });
    await phone.engine.sync();
    await cli.engine.sync();
    await cli.engine.save({ itemId, kind: 'note', name: 'Plan.md', body: encoder.encode('rye bread\n') });
    await phone.engine.save({ itemId, kind: 'note', name: 'Plan.md', body: encoder.encode('white bread\n') });
    await phone.engine.sync();
    const copy = `Plan (conflict copy from ${PHONE_ID}, ${conflictCopyDate(new Date())}).md`;

    // Act
    const report = await noteConflicts(services, warn);

    // Assert
    expect(report).toEqual({
      files: [{ path: 'Plan.md', kind: 'note', copies: [{ path: copy, device: PHONE_ID, date: copy.slice(-14, -4) }] }],
    });
    expect(await text(cli.vault, 'Plan.md')).toBe('rye bread\n');
    expect(await text(cli.vault, copy)).toBe('white bread\n');
    await phone.engine.sync();
    expect(await text(phone.vault, 'Plan.md')).toBe('rye bread\n');
    expect(await text(phone.vault, copy)).toBe('white bread\n');
    await deleteNote(services, warn, { note: copy });
    expect(await noteConflicts(services, warn)).toEqual({ files: [] });
    await phone.engine.sync();
    expect((await phone.vault.list()).map((entry) => entry.path)).toEqual(['Plan.md']);
  });

  it('given changes to different lines here and on the phone, when the conflicts are listed, then they merged and there is none (AF-03)', async () => {
    // Arrange
    const { cli, phone, services } = await setup();
    const { itemId } = await phone.engine.save({ kind: 'note', name: 'Plan.md', body: encoder.encode('a\nb\nc\n') });
    await phone.engine.sync();
    await cli.engine.sync();
    await cli.engine.save({ itemId, kind: 'note', name: 'Plan.md', body: encoder.encode('A\nb\nc\n') });
    await phone.engine.save({ itemId, kind: 'note', name: 'Plan.md', body: encoder.encode('a\nb\nC\n') });
    await phone.engine.sync();

    // Act
    const report = await noteConflicts(services, warn);

    // Assert
    expect(report).toEqual({ files: [] });
    expect(await text(cli.vault, 'Plan.md')).toBe('A\nb\nC\n');
  });

  it('given a drawing and an attachment with copies, when listed, then each is there with its kind (AF-01)', async () => {
    // Arrange
    const { cli, services } = await setup();
    for (const [kind, name] of [
      ['drawing', 'Plan.excalidraw'],
      ['drawing', 'Plan (conflict copy from Laptop, 2026-12-05).excalidraw'],
      ['attachment', 'scan.png'],
      ['attachment', 'scan (conflict copy from Laptop, 2026-12-05).png'],
    ] as const) {
      await cli.engine.save({ kind, name, body: encoder.encode('x') });
    }

    // Act
    const report = await noteConflicts(services, warn);

    // Assert
    expect(report.files.map((file) => [file.path, file.kind, file.copies.length])).toEqual([
      ['Plan.excalidraw', 'drawing', 1],
      ['scan.png', 'attachment', 1],
    ]);
  });

  it('given the server unreachable, when listed, then it lists what this device holds and warns notes-out-of-date', async () => {
    // Arrange
    const { cli, remote, services } = await setup();
    await cli.engine.save({ kind: 'note', name: 'Plan.md', body: encoder.encode('x') });
    await cli.engine.save({
      kind: 'note',
      name: 'Plan (conflict copy from Laptop, 2026-12-05).md',
      body: encoder.encode('y'),
    });
    remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await noteConflicts(services, warned);

    // Assert
    expect(report.files.map((file) => file.path)).toEqual(['Plan.md']);
    expect(warned).toHaveBeenCalledWith('notes-out-of-date', expect.any(String));
  });

  it('given an agent device, when the conflicts are listed, then it is refused', async () => {
    // Arrange
    const { services } = await setup({ holds: 'agent' });

    // Act
    const act = noteConflicts(services, warn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });
});

describe('formatNoteConflicts', () => {
  it('given no conflict copy, when shown, then says so', () => {
    expect(formatNoteConflicts({ files: [] })).toBe('No note, drawing or file has a conflict copy.');
  });

  it('given files with copies, when shown, then each file is listed with its copies under it', () => {
    expect(
      formatNoteConflicts({
        files: [
          {
            path: 'Work/Plan.md',
            kind: 'note',
            copies: [
              { path: 'Work/Plan (conflict copy from Phone, 2026-12-05).md', device: 'Phone', date: '2026-12-05' },
              { path: 'Work/Plan (conflict copy from Phone, 2026-12-05) 2.md', device: 'Phone', date: '2026-12-05' },
            ],
          },
        ],
      }),
    ).toBe(
      [
        'Files with conflict copies:',
        '  Work/Plan.md',
        '    Work/Plan (conflict copy from Phone, 2026-12-05).md',
        '    Work/Plan (conflict copy from Phone, 2026-12-05) 2.md',
        "Once resolved, delete a copy with `mosaic note delete <copy>` (a drawing's or a file's with `mosaic drawing",
        'delete` or `mosaic attachment delete`).',
      ].join('\n'),
    );
  });
});

describe('outside changes (UC-17)', () => {
  it('given a note another app added to the vault folder, when the notes are searched, then it is found and uploaded', async () => {
    // Arrange
    const { cli, phone, services } = await setup();
    await cli.engine.sync();
    await cli.vault.write('Inbox/From Obsidian.md', new TextEncoder().encode('# From Obsidian\nthe harbour plan\n'));

    // Act
    const report = await searchNotes(services, warn, { query: 'harbour' });

    // Assert
    expect(report.results.map((result) => result.path)).toEqual(['Inbox/From Obsidian.md']);
    await phone.engine.sync();
    expect(await text(phone.vault, 'Inbox/From Obsidian.md')).toBe('# From Obsidian\nthe harbour plan\n');
  });

  it('given a note another app deleted, when the Trash is listed, then it is there and the phone sees it deleted', async () => {
    // Arrange
    const { cli, phone, services } = await setup();
    await createNote(services, warn, { name: 'Keep' });
    await createNote(services, warn, { name: 'Plan' });
    await cli.vault.delete('Plan.md');

    // Act
    const report = await listTrash(services, warn);

    // Assert
    expect(report.entries.map((entry) => [entry.kind, entry.path])).toEqual([['note', 'Plan.md']]);
    await phone.engine.sync();
    expect((await phone.engine.items()).find((item) => item.name === 'Plan.md')?.trashedAt).not.toBeNull();
  });

  it('given a file that cannot be read, when a note command runs, then it warns with the file and why, and goes on', async () => {
    // Arrange
    const { cli, services } = await setup();
    await cli.engine.sync();
    await cli.vault.write('Locked.md', new TextEncoder().encode('# Locked'));
    cli.vault.makeUnreadable('Locked.md');
    const warnings: [string, string][] = [];

    // Act
    const report = await createNote(services, (code, message) => warnings.push([code, message]), { name: 'New' });

    // Assert
    expect(report.path).toBe('New.md');
    expect(warnings).toEqual([
      ['unreadable-files', '1 file of the vault folder could not be read: Locked.md (permission denied).'],
    ]);
  });

  it('given the vault folder gone, when a note command runs, then it warns and nothing is deleted (AF-03)', async () => {
    // Arrange
    const { cli, services } = await setup();
    await createNote(services, warn, { name: 'Plan' });
    cli.vault.setFolderState('missing');
    const warnings: string[] = [];

    // Act
    await noteTags(services, (code) => warnings.push(code));

    // Assert
    expect(warnings).toEqual(['vault-folder-unavailable']);
    expect((await cli.engine.items())[0]?.trashedAt).toBeNull();
  });
});

describe('indexRebuild (UC-17 AF-01, FR-NO-19)', () => {
  it('given notes and one changed by another app, when the index is rebuilt, then every file is read, the change taken in and nothing duplicated or uploaded again', async () => {
    // Arrange
    const { cli, remote, services } = await setup();
    await createNote(services, warn, { name: 'A' });
    await createNote(services, warn, { name: 'B' });
    await cli.vault.write('B.md', new TextEncoder().encode('# B\nchanged\n'));
    const putsBefore = remote.calls.filter((call) => call.method === 'putItem').length;

    // Act
    const report = await indexRebuild(services, warn);

    // Assert
    expect(report).toEqual({
      files: 2,
      added: [],
      changed: ['B.md'],
      moved: [],
      trashed: [],
      forgotten: [],
      waiting: [],
      unreadable: [],
    });
    expect((await cli.engine.items()).map((item) => item.name).sort()).toEqual(['A.md', 'B.md']);
    expect(remote.calls.filter((call) => call.method === 'putItem').length).toBe(putsBefore);
    expect(formatIndexRebuilt(report)).toBe('Index rebuilt from 2 files: 0 added, 1 changed, 0 moved, 0 to the Trash.');
  });

  it('given a file that cannot be read, when the index is rebuilt, then it is listed with why', async () => {
    // Arrange
    const { cli, services } = await setup();
    await cli.engine.sync();
    await cli.vault.write('Locked.md', new TextEncoder().encode('x'));
    cli.vault.makeUnreadable('Locked.md');

    // Act
    const report = await indexRebuild(services, warn);

    // Assert
    expect(report.unreadable).toEqual([{ path: 'Locked.md', reason: 'permission' }]);
    expect(formatIndexRebuilt(report)).toContain('Locked.md: permission denied.');
  });

  it('given an agent device, when the index is rebuilt, then it is refused', async () => {
    // Arrange
    const { services } = await setup({ holds: 'agent' });

    // Act
    const act = indexRebuild(services, warn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });
});
