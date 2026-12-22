import { LocalDeviceStore, SecureDropboxTokens, VaultKeyStore, type Keeping, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, FakeDropbox, MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { exitCodeFor } from '../output';
import type { Services } from '../services';
import { createFakeServices } from '../testing';
import { addDevice } from './device';
import { listDevices } from './devices';
import { DROPBOX_ATTEMPT_SECRET, dropboxConnect, dropboxDisconnect, formatDropboxDisconnect } from './dropbox';
import { init } from './init';
import { requireServerKeeping } from './keeping';
import { followMove, move, moveStatus } from './move';
import { createNote } from './note';
import { pair } from './pair';
import { syncNow, syncStatus } from './sync';
import { unlockVault } from './vault';

// UC-57 in the CLI: `mosaic dropbox connect` with the code Dropbox shows, at a terminal or with --code; `mosaic init
// --keep dropbox` making a vault in Mosaic's app folder or joining one; two CLIs syncing through it, joined by passphrase
// or by pairing; Dropbox's limits (AF-02), an expired or revoked sign-in (AF-03), `mosaic dropbox disconnect` (AF-04)
// and a full Dropbox (AF-05); and moving the vault to and from Dropbox (UC-55). A fake Dropbox answers every request.

const FOLDER = '/home/ada/Sync/Mosaic';
const PASSPHRASE = 'correct horse battery staple';
const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

async function openStore(): Promise<RecordStore> {
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  return store;
}

const warn = () => undefined;

/** A CLI on this computer: its keychain and data folder, Dropbox (or none) and a folder, and its answer as kept. */
async function cli(
  dropbox: FakeDropbox | null,
  options: { remoteFolder?: MemoryVaultStore; answers?: (() => string)[]; stdin?: string } = {},
) {
  const storage = new MemorySecureStorage();
  const store = await openStore();
  const vault = new MemoryVaultStore();
  const trash = new MemoryVaultStore();
  const warnings: { code: string; message: string }[] = [];
  let keeping: Keeping | null = null;
  const answers = options.answers ?? [];
  const services = (): Services =>
    createFakeServices({
      keeping,
      keepKeeping: (answer) => {
        keeping = answer;
        return Promise.resolve();
      },
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
      openDataFolder: () =>
        Promise.resolve({
          dataDir: '/home/ada/.local/share/mosaic-cli',
          store,
          vault,
          trash,
          migration: { applied: 0, schemaVersion: 1 },
          close: () => undefined,
        }),
      dropbox: dropbox === null ? null : { appKey: dropbox.appKey, fetch: dropbox.fetch },
      folderFiles: (path) => {
        if (path !== FOLDER || options.remoteFolder === undefined) {
          throw new Error(`Another folder was opened: ${path}`);
        }
        return options.remoteFolder;
      },
      wait: () =>
        new Promise((resolve) => {
          setTimeout(resolve, 2);
        }),
      terminal: {
        interactive: answers.length > 0,
        ask: () => Promise.resolve(answers.shift()?.() ?? ''),
        readStdin: () => Promise.resolve(options.stdin ?? `${PASSPHRASE}\n`),
      },
    });
  const told = (code: string, message: string) => {
    warnings.push({ code, message });
  };
  return { storage, services, warnings, told };
}

/** Allows Mosaic into `account`'s Dropbox at the address the CLI printed: the code Dropbox shows. */
function consent(dropbox: FakeDropbox, url: string | undefined, account: string): string {
  if (url === undefined) {
    throw new Error('No address was printed.');
  }
  return dropbox.authorizeUrl(url, account).code;
}

/** A CLI connected to `account`'s Dropbox, with --code after the address it printed. */
async function connected(dropbox: FakeDropbox, account: string, options: Parameters<typeof cli>[1] = {}) {
  const one = await cli(dropbox, options);
  const started = await dropboxConnect(one.services(), { input: false }, warn);
  await dropboxConnect(one.services(), { code: consent(dropbox, started.url, account), input: false }, warn);
  return one;
}

/** Dropbox with an account where the first CLI made the vault, and that CLI. */
async function dropboxWithVault() {
  const dropbox = new FakeDropbox({ longpollScale: 0.01 });
  const account = dropbox.createAccount();
  const first = await connected(dropbox, account);
  const report = await init(
    first.services(),
    { keep: 'dropbox', passphraseStdin: true, yes: true, input: false },
    warn,
  );
  return { dropbox, account, first, report };
}

/** A second CLI on the same Dropbox account, unlocked with the passphrase. */
async function secondUnlocked(dropbox: FakeDropbox, account: string) {
  const second = await connected(dropbox, account);
  await init(second.services(), { keep: 'dropbox', input: false }, warn);
  await unlockVault(second.services(), { passphraseStdin: true, input: false }, warn);
  return second;
}

describe('mosaic dropbox connect (UC-57 step 1)', () => {
  it('given no terminal, when connect runs, then it prints the address and --code finishes, the tokens in the keychain only', async () => {
    // Arrange
    const dropbox = new FakeDropbox();
    const account = dropbox.createAccount();
    const one = await cli(dropbox);

    // Act
    const started = await dropboxConnect(one.services(), { input: false }, one.told);
    const pendingKept = await one.storage.get(DROPBOX_ATTEMPT_SECRET);
    const finished = await dropboxConnect(
      one.services(),
      { code: consent(dropbox, started.url, account), input: false },
      warn,
    );

    // Assert
    expect(started).toMatchObject({ connected: false, next: ['mosaic dropbox connect --code <code>'] });
    expect(new URL(started.url ?? '').searchParams.get('token_access_type')).toBe('offline');
    expect(new URL(started.url ?? '').searchParams.get('redirect_uri')).toBeNull();
    expect(one.warnings[0]).toMatchObject({
      code: 'dropbox-connect',
      message: expect.stringContaining(started.url ?? '') as string,
    });
    expect(pendingKept).not.toBeNull();
    expect(finished).toEqual({ connected: true, next: [] });
    expect(await one.storage.get(DROPBOX_ATTEMPT_SECRET)).toBeNull();
    expect(await new SecureDropboxTokens(() => Promise.resolve(one.storage)).load()).toMatchObject({
      accountId: account,
    });
    expect(dropbox.hasTokens(account)).toBe(true);
  });

  it('given a terminal, when connect runs, then it asks for the code Dropbox shows', async () => {
    // Arrange
    const dropbox = new FakeDropbox();
    const account = dropbox.createAccount();
    let printed: string | undefined;
    const one = await cli(dropbox, { answers: [() => consent(dropbox, printed, account)] });

    // Act
    const report = await dropboxConnect(one.services(), { input: true }, (_code, message) => {
      printed = /https:\S+/u.exec(message)?.[0];
    });

    // Assert
    expect(report.connected).toBe(true);
    expect(dropbox.hasTokens(account)).toBe(true);
  });

  it('given a code with no connection started, when connect runs, then the sign-in fails, exit 8', async () => {
    // Arrange
    const one = await cli(new FakeDropbox());

    // Act
    const error = await dropboxConnect(one.services(), { code: 'code-1234', input: false }, warn).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toMatchObject({ code: 'dropbox-sign-in-failed' });
    expect(exitCodeFor('dropbox-sign-in-failed')).toBe(8);
  });

  it('given a build without the Dropbox app key, when connect or init runs, then Dropbox is not configured, exit 3', async () => {
    // Arrange
    const one = await cli(null);

    // Act
    const connecting = await dropboxConnect(one.services(), { input: false }, warn).catch((caught: unknown) => caught);
    const initing = await init(one.services(), { keep: 'dropbox', input: false }, warn).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(connecting).toMatchObject({ code: 'dropbox-not-configured' });
    expect(initing).toMatchObject({ code: 'dropbox-not-configured' });
    expect(exitCodeFor('dropbox-not-configured')).toBe(3);
  });
});

describe('mosaic init --keep dropbox (UC-57 steps 1 to 3)', () => {
  it('given an empty app folder, when init keeps Dropbox, then the CLI makes the vault there, its recovery key shown once', async () => {
    // Act
    const { dropbox, account, first, report } = await dropboxWithVault();

    // Assert
    expect(report.keeping).toEqual({ kind: 'dropbox' });
    expect(report.next).toEqual([]);
    expect(report.recoveryKey).toMatch(/\S{20,}/u);
    expect(dropbox.paths(account)).toContain('/vault/envelopes');
    const devices = await listDevices(first.services(), warn);
    expect(devices.devices.map((device) => [device.client, device.kind, device.current])).toEqual([
      ['Cli', 'Full', true],
    ]);
  });

  it('given no terminal and no connection, when init keeps Dropbox, then it prints the address and keeps nothing until --dropbox-code', async () => {
    // Arrange
    const dropbox = new FakeDropbox();
    const account = dropbox.createAccount();
    const one = await cli(dropbox);

    // Act
    const started = await init(one.services(), { keep: 'dropbox', input: false }, warn);
    const keptBefore = one.services().keeping;
    const finished = await init(
      one.services(),
      {
        keep: 'dropbox',
        dropboxCode: consent(dropbox, started.url, account),
        passphraseStdin: true,
        yes: true,
        input: false,
      },
      warn,
    );

    // Assert
    expect(started).toMatchObject({
      keeping: { kind: 'dropbox' },
      next: ['mosaic init --keep dropbox --dropbox-code <code>'],
    });
    expect(keptBefore).toBeNull();
    expect(finished.recoveryKey).toMatch(/\S{20,}/u);
    expect(one.services().keeping).toEqual({ kind: 'dropbox' });
  });

  it('given a terminal and a build with Dropbox, when init asks and Dropbox is chosen, then it connects and makes the vault there', async () => {
    // Arrange
    const dropbox = new FakeDropbox();
    const account = dropbox.createAccount();
    let printed: string | undefined;
    const asked: string[] = [];
    const one = await cli(dropbox, {
      answers: [() => '3', () => consent(dropbox, printed, account), () => PASSPHRASE, () => PASSPHRASE, () => 'y'],
    });
    const services = one.services();
    const terminal = services.terminal;
    const asking = createFakeServices({
      ...services,
      terminal: {
        ...terminal,
        ask: (question, options) => {
          asked.push(question);
          return terminal.ask(question, options);
        },
      },
    });

    // Act
    const report = await init(asking, { input: true }, (_code, message) => {
      printed = /https:\S+/u.exec(message)?.[0];
    });

    // Assert
    expect(asked[0]).toContain(
      "3. Dropbox: Mosaic's own folder in your Dropbox, end-to-end encrypted, no Mosaic account.",
    );
    expect(asked[0]).toContain('Choose 1, 2, 3 or 5: ');
    expect(asked[1]).toBe('Code from Dropbox: ');
    expect(report.keeping).toEqual({ kind: 'dropbox' });
    expect(report.recoveryKey).toMatch(/\S{20,}/u);
    expect(dropbox.paths(account)).toContain('/vault/envelopes');
  });

  it('given --dropbox-code with another --keep, when init runs, then it is a usage error', async () => {
    // Arrange
    const one = await cli(new FakeDropbox());

    // Act
    const error = await init(one.services(), { keep: 'device', dropboxCode: 'code', input: false }, warn).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toMatchObject({ code: 'usage', message: 'Pass --dropbox-code with --keep dropbox.' });
  });

  it('given an app folder holding a vault, when another CLI keeps Dropbox, then unlocking or pairing comes next', async () => {
    // Arrange
    const { dropbox, account } = await dropboxWithVault();
    const second = await connected(dropbox, account);

    // Act
    const report = await init(second.services(), { keep: 'dropbox', input: false }, warn);

    // Assert
    expect(report).toEqual({
      keeping: { kind: 'dropbox' },
      joined: false,
      next: ['mosaic vault unlock', 'mosaic pair'],
    });
  });
});

describe('two CLIs syncing through Dropbox (UC-57 steps 4 and 5)', () => {
  it('given a second CLI unlocked with the passphrase, when each command syncs, then each sees the notes of the other', async () => {
    // Arrange
    const { dropbox, account, first } = await dropboxWithVault();
    const second = await secondUnlocked(dropbox, account);

    // Act
    const note = await createNote(first.services(), warn, { name: 'Groceries' });
    const synced = await syncNow(second.services(), warn);
    const status = await syncStatus(second.services(), warn);

    // Assert
    expect(note.synced).toBe(true);
    expect(synced.status).toBe('synced');
    expect(status.pending).toBe(0);
    expect(status.items).toBeGreaterThan(1);
    expect((await listDevices(first.services(), warn)).devices).toHaveLength(2);
  });

  it('given the first CLI adds a device, when the second pairs with the code, then it joins as a full device with no account', async () => {
    // Arrange
    const { dropbox, account, first } = await dropboxWithVault();
    const second = await connected(dropbox, account);
    await init(second.services(), { keep: 'dropbox', input: false }, warn);
    const host = await cli(dropbox, { answers: [() => 'y'] });
    const services = createFakeServices({ ...first.services(), terminal: host.services().terminal });
    let paired: Promise<unknown> = Promise.resolve();

    // Act
    const report = await addDevice(services, { kind: 'full', project: [], input: true }, (code, message) => {
      if (code === 'pairing-code') {
        const typed = /type (\S{4}-\S{4})/u.exec(message)?.[1] ?? '';
        paired = pair(second.services(), { code: typed, input: false }, warn);
      }
    });
    const joined = await paired;

    // Assert
    expect(report).toMatchObject({ approved: true, deviceKind: 'Full', requester: { client: 'Cli' } });
    expect(joined).toMatchObject({ paired: true, accountId: null, deviceKind: 'Full' });
    expect(await new VaultKeyStore(second.storage).load()).not.toBeNull();
    expect((await syncNow(second.services(), warn)).status).toBe('synced');
  });

  it('given an agent pairing through Dropbox, when the CLI opens it, then it warns that the agent reaches every file (FR-RM-06)', async () => {
    // Arrange
    const { dropbox, first } = await dropboxWithVault();
    const host = await cli(dropbox, { answers: [() => 'y'] });
    const services = createFakeServices({ ...first.services(), terminal: host.services().terminal });

    // Act
    await addDevice(services, { kind: 'agent', project: ['project-a'], input: true }, first.told).catch(
      () => undefined,
    );

    // Assert
    expect(first.warnings.find((warning) => warning.code === 'agent-reach')).toMatchObject({
      message: expect.stringContaining('every file') as string,
    });
  });

  it('given a vault synced through Dropbox, when a command needs a server, then it is refused naming Dropbox, exit 3', () => {
    // Arrange
    const services = createFakeServices({ keeping: { kind: 'dropbox' } });

    // Act
    const act = () => {
      requireServerKeeping(services, 'there is no account to sign in to');
    };

    // Assert
    expect(act).toThrow(expect.objectContaining({ code: 'kept-in-dropbox' }) as Error);
    expect(exitCodeFor('kept-in-dropbox')).toBe(3);
  });
});

describe("Dropbox's failures (UC-57 AF-02 to AF-05)", () => {
  it('given Dropbox limiting the requests, when the CLI syncs, then the sync is delayed, exit 6, and the change goes next time (AF-02)', async () => {
    // Arrange
    const { dropbox, first } = await dropboxWithVault();
    await createNote(first.services(), warn, { name: 'Later' });
    dropbox.limitRequests(1, 30);

    // Act
    const error = await syncNow(first.services(), warn).catch((caught: unknown) => caught);
    const back = await syncNow(first.services(), warn);

    // Assert
    expect(error).toMatchObject({
      code: 'drive-rate-limited',
      message: expect.stringMatching(
        /^Sync delayed: Dropbox asked Mosaic to wait\. Sync again in (29|30) s/u,
      ) as string,
    });
    expect(exitCodeFor('drive-rate-limited')).toBe(6);
    expect(back).toMatchObject({ status: 'synced', pending: 0 });
  });

  it('given the access revoked in Dropbox, when the CLI syncs, then it asks to connect again, exit 7, and the change waits for it (AF-03)', async () => {
    // Arrange
    const { dropbox, account, first } = await dropboxWithVault();
    dropbox.revokeTokens(account);
    await createNote(first.services(), warn, { name: 'Queued' });

    // Act
    const error = await syncNow(first.services(), warn).catch((caught: unknown) => caught);
    const pending = (await syncStatus(first.services(), warn)).pending;
    const started = await dropboxConnect(first.services(), { input: false }, warn);
    await dropboxConnect(first.services(), { code: consent(dropbox, started.url, account), input: false }, warn);
    const back = await syncNow(first.services(), warn);

    // Assert
    expect(error).toMatchObject({
      code: 'drive-signed-out',
      message: expect.stringContaining('mosaic dropbox connect') as string,
    });
    expect(exitCodeFor('drive-signed-out')).toBe(7);
    expect(pending).toBeGreaterThan(0);
    expect(back).toMatchObject({ status: 'synced', pending: 0 });
  });

  it('given expired access, when the CLI syncs, then it refreshes it silently (AF-03)', async () => {
    // Arrange
    const { dropbox, first } = await dropboxWithVault();
    await createNote(first.services(), warn, { name: 'Refreshed' });
    dropbox.expireAccessTokens();

    // Act
    const report = await syncNow(first.services(), warn);

    // Assert
    expect(report).toMatchObject({ status: 'synced', pending: 0 });
  });

  it('given mosaic dropbox disconnect, when it runs, then the access is revoked, the tokens forgotten, and syncing asks to connect (AF-04)', async () => {
    // Arrange
    const { dropbox, account, first } = await dropboxWithVault();

    // Act
    const report = await dropboxDisconnect(first.services(), warn);
    const error = await syncNow(first.services(), warn).catch((caught: unknown) => caught);

    // Assert
    expect(report).toEqual({ revoked: true });
    expect(formatDropboxDisconnect(report)).toContain('The vault stays on this computer');
    expect(dropbox.hasTokens(account)).toBe(false);
    expect(await new SecureDropboxTokens(() => Promise.resolve(first.storage)).load()).toBeNull();
    expect(error).toMatchObject({ code: 'drive-not-connected' });
    expect(exitCodeFor('drive-not-connected')).toBe(7);
  });

  it('given Dropbox unreachable, when the CLI disconnects, then it forgets the tokens here and says the access was not revoked (AF-04)', async () => {
    // Arrange
    const { dropbox, first } = await dropboxWithVault();
    dropbox.failRequests(10, 503);

    // Act
    const report = await dropboxDisconnect(first.services(), warn);

    // Assert
    expect(report).toEqual({ revoked: false });
    expect(formatDropboxDisconnect(report)).toContain('could not be reached');
    expect(await new SecureDropboxTokens(() => Promise.resolve(first.storage)).load()).toBeNull();
  });

  it('given a full Dropbox, when the CLI syncs, then it says the storage is full, exit 8, and the change waits (AF-05)', async () => {
    // Arrange
    const { dropbox, account, first } = await dropboxWithVault();
    dropbox.setAllocation(account, 1);
    await createNote(first.services(), warn, { name: 'Too much' });

    // Act
    const error = await syncNow(first.services(), warn).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({
      code: 'drive-full',
      message: expect.stringContaining('Your Dropbox is full') as string,
    });
    expect(exitCodeFor('drive-full')).toBe(8);
    expect((await syncStatus(first.services(), warn)).pending).toBeGreaterThan(0);
  });
});

describe('moving the vault to and from Dropbox (UC-55, UC-57)', () => {
  it('given a vault kept on this computer, when it is moved to Dropbox, then a second CLI joins it there with the passphrase', async () => {
    // Arrange
    const dropbox = new FakeDropbox({ longpollScale: 0.01 });
    const account = dropbox.createAccount();
    const first = await connected(dropbox, account);
    await init(first.services(), { keep: 'device', input: false }, warn);
    await createNote(first.services(), warn, { name: 'Plans' });

    // Act
    const moved = await move(
      first.services(),
      { keep: 'dropbox', passphraseStdin: true, yes: true, input: false },
      warn,
    );
    const second = await secondUnlocked(dropbox, account);
    const status = await syncStatus(second.services(), warn);

    // Assert
    expect(moved).toMatchObject({ keeping: { kind: 'dropbox' }, items: expect.any(Number) as number });
    expect(moved.recoveryKey).toMatch(/\S{20,}/u);
    expect(status.items).toBe(moved.items);
    expect((await listDevices(first.services(), warn)).devices).toHaveLength(2);
  });

  it('given no connection and no terminal, when the vault is moved to Dropbox, then it prints the address and names --dropbox-code, exit 2', async () => {
    // Arrange
    const dropbox = new FakeDropbox();
    const one = await cli(dropbox);
    await init(one.services(), { keep: 'device', input: false }, warn);

    // Act
    const error = await move(one.services(), { keep: 'dropbox', yes: true, input: false }, one.told).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(one.warnings[0]?.code).toBe('dropbox-connect');
    expect(error).toMatchObject({
      code: 'dropbox-code-needed',
      message: expect.stringContaining('mosaic move --keep dropbox --dropbox-code <code>') as string,
    });
    expect(exitCodeFor('dropbox-code-needed')).toBe(2);
    expect(one.services().keeping).toEqual({ kind: 'device' });
  });

  it('given a vault in a folder, when it is moved to Dropbox, then the other CLI is told and follows it there', async () => {
    // Arrange
    const dropbox = new FakeDropbox({ longpollScale: 0.01 });
    const account = dropbox.createAccount();
    const remoteFolder = new MemoryVaultStore();
    const first = await cli(dropbox, { remoteFolder });
    await init(
      first.services(),
      { keep: 'folder', folder: FOLDER, passphraseStdin: true, yes: true, input: false },
      warn,
    );
    const second = await cli(dropbox, { remoteFolder });
    await init(second.services(), { keep: 'folder', folder: FOLDER, input: false }, warn);
    await unlockVault(second.services(), { passphraseStdin: true, input: false }, warn);
    await createNote(second.services(), warn, { name: 'Signed here' });
    const started = await dropboxConnect(first.services(), { input: false }, warn);

    // Act
    const moved = await move(
      first.services(),
      { keep: 'dropbox', dropboxCode: consent(dropbox, started.url, account), yes: true, input: false },
      warn,
    );
    const told = await syncNow(second.services(), warn).catch((caught: unknown) => caught);
    const status = await moveStatus(second.services());
    const following = await dropboxConnect(second.services(), { input: false }, warn);
    const followed = await followMove(
      second.services(),
      { dropboxCode: consent(dropbox, following.url, account), passphraseStdin: true, input: false },
      warn,
    );

    // Assert
    expect(moved.keeping).toEqual({ kind: 'dropbox' });
    expect(told).toMatchObject({ code: 'vault-moved', message: expect.stringContaining('moved to Dropbox') as string });
    expect(status.moved).toMatchObject({ kind: 'Dropbox' });
    expect(followed).toEqual({ keeping: { kind: 'dropbox' }, outcome: 'joined' });
    expect((await syncNow(second.services(), warn)).status).toBe('synced');
    expect(await new LocalDeviceStore(second.storage).load()).not.toBeNull();
  });

  it('given a vault in Dropbox, when it is moved to this computer only, then Dropbox records it and the other CLI is told', async () => {
    // Arrange
    const { dropbox, account, first } = await dropboxWithVault();
    const second = await secondUnlocked(dropbox, account);

    // Act
    const moved = await move(first.services(), { keep: 'device', yes: true, input: false }, warn);
    const error = await syncNow(second.services(), warn).catch((caught: unknown) => caught);

    // Assert
    expect(moved.keeping).toEqual({ kind: 'device' });
    expect(dropbox.paths(account)).toContain('/vault/moved');
    expect(error).toMatchObject({ code: 'vault-moved' });
  });
});
