import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessions,
  DeviceSessionStore,
  joinMovedVault,
  joinsWithHeldKeys,
  keepMovedVaultCopy,
  LocalDeviceStore,
  loadOrCreateDeviceKeys,
  MoveNotPossibleError,
  NoMoveError,
  MovedVaultRecord,
  MoveRecords,
  MosaicError,
  NotSignedInError,
  RecordStoreSyncItems,
  removeDeviceData,
  VaultKeyStore,
  VaultMover,
  VaultSecretWrongError,
  VaultUnlock,
  type DeviceSession,
  type Keeping,
  type MoveCancelled,
  type MoveSource,
  type MoveTarget,
  type MoveUnderWay,
  type Remote,
  type SecureStorage,
  type VaultMove,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import type { OtherServer, Services } from '../services';
import { forgetAccount } from './account-data';
import { NoVaultError } from './keeping';
import { connectDropbox, dropboxConnected, openDropbox, requireDropbox } from './dropbox';
import { checkFolder, openFolder } from './folder';
import { scanVault } from './vault-scan';
import { answerChallenge, cliDevice, passwordFrom, type SignInOptions } from './sign-in';
import { openDeviceSync, openingSync, openSync, type OpenedSync } from './sync';

type Warn = (code: string, message: string) => void;

/** Where the session on the server a vault moves to is kept until the move is done (UC-55 AF-02): beside this CLI's own. */
export const MOVE_SESSION_SECRET = 'mosaic.move-session';

/** `mosaic move`'s options, as commander parses them. */
export interface MoveOptions {
  /** Where to keep the data now: `device`, `folder`, `dropbox` or `server`. */
  keep?: string;
  /** With `--keep dropbox`: the code Dropbox showed for the connection the previous command started (UC-57). */
  dropboxCode?: string;
  /** With `--keep server`: the server's address. */
  server?: string;
  /** With `--keep folder`: the folder on this computer (UC-56). */
  folder?: string;
  email?: string;
  /** Read the password from standard input; with --passphrase-stdin too, the password is its first line. */
  passwordStdin?: boolean;
  /** Read the vault passphrase from standard input, for a vault kept on this computer: its last line. */
  passphraseStdin?: boolean;
  code?: string;
  recoveryCode?: string;
  /** Move without asking for confirmation. */
  yes?: boolean;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/**
 * `mosaic move --json`'s shape: kept within a major version (NFR-24). `recoveryKey` is there only when a vault kept on
 * this computer moved to a server: shown once, and never again (UC-09 step 4).
 */
export interface MoveReport {
  keeping: Keeping;
  items: number;
  recoveryKey?: string;
}

/** `mosaic move status --json`'s shape: the move under way on this computer, and the move found on the server left. */
export interface MoveStatusReport {
  underWay: {
    address: string | null;
    from: MoveUnderWay['source']['kind'];
    /** Where it goes: a server, a folder, Dropbox (UC-57) or this computer. */
    to: MoveUnderWay['destination']['kind'];
    uploaded: number;
  } | null;
  moved: VaultMove | null;
}

/** `mosaic move follow`'s options. */
export interface FollowOptions {
  email?: string;
  passwordStdin?: boolean;
  passphraseStdin?: boolean;
  code?: string;
  recoveryCode?: string;
  keepCopy?: boolean;
  remove?: boolean;
  yes?: boolean;
  /** Moved to Dropbox: the code Dropbox showed for the connection the previous command started (UC-57). */
  dropboxCode?: string;
  input: boolean;
}

/**
 * Connecting Dropbox needs the code it shows (UC-57): without a terminal, the command is run again with it. The address
 * to open went out as the `dropbox-connect` warning. Exit 2, as a missing option.
 */
export class DropboxCodeNeededError extends MosaicError {
  constructor(command: string) {
    super(
      'dropbox-code-needed',
      `Open the address above, allow Mosaic, then run \`${command} --dropbox-code <code>\` with the code Dropbox shows.`,
    );
  }
}

/** Connects Dropbox when this CLI holds no tokens yet, or a code was given; DropboxCodeNeededError without one. */
async function ensureDropbox(
  services: Services,
  storage: SecureStorage,
  options: { dropboxCode?: string; input: boolean },
  command: string,
  warn: Warn,
): Promise<void> {
  requireDropbox(services);
  if (options.dropboxCode === undefined && (await dropboxConnected(storage))) {
    return;
  }
  const ask = options.input && services.terminal.interactive;
  const connection = await connectDropbox(services, storage, { code: options.dropboxCode, input: ask }, warn);
  if (!connection.connected) {
    throw new DropboxCodeNeededError(command);
  }
}

/** Where the vault is kept, as a question names it. */
function placeOf(keeping: Keeping): string {
  switch (keeping.kind) {
    case 'device':
      return 'this computer';
    case 'server':
      return keeping.url;
    case 'folder':
      return keeping.path;
    case 'dropbox':
      return 'Dropbox';
  }
}

/** `mosaic move follow --json`'s shape: how this CLI keeps the vault now, and whether it holds the vault's keys there. */
export interface FollowReport {
  keeping: Keeping | null;
  outcome: 'joined' | 'signed-in' | 'kept-copy' | 'removed';
}

const LATER: Readonly<Record<string, string>> = { onedrive: 'OneDrive' };

function kindOf(keep: string | undefined): 'device' | 'server' | 'folder' | 'dropbox' {
  const kind = keep?.trim().toLowerCase() ?? '';
  if (kind === 'device' || kind === 'server' || kind === 'folder' || kind === 'dropbox') {
    return kind;
  }
  const later = LATER[kind];
  if (later !== undefined) {
    throw new MosaicError('not-available-yet', `Moving the vault to ${later} comes later.`);
  }
  throw new UsageError(
    'Where to move the vault is missing: pass --keep device, --keep folder, --keep dropbox or --keep server.',
  );
}

function stripped(address: string): string {
  return address.trim().replace(/\/+$/u, '');
}

/** An unlocked full device moves the vault (step 1 and the brief): an agent device never does. */
export async function requireFullDevice(storage: SecureStorage, what = 'move the vault'): Promise<void> {
  if ((await new VaultKeyStore(storage).load()) !== null) {
    return;
  }
  if ((await new AgentKeyStore(storage).load()) !== null) {
    throw new AgentDeviceRefusedError(`An agent device cannot ${what}. Use a full device.`);
  }
  throw new MosaicError(
    'vault-locked',
    'This CLI does not hold the vault key: unlock the vault with `mosaic vault unlock` first.',
  );
}

/** Asks to go on, unless --yes said so; without a terminal, --yes is needed. */
export async function confirm(
  services: Services,
  yes: boolean | undefined,
  input: boolean,
  question: string,
): Promise<void> {
  if (yes === true) {
    return;
  }
  if (!input || !services.terminal.interactive) {
    throw new UsageError('Pass --yes to go on without being asked.');
  }
  const answer = (await services.terminal.ask(`${question} [y/N] `)).trim().toLowerCase();
  if (answer !== 'y' && answer !== 'yes') {
    throw new MosaicError('cancelled', 'Nothing was changed.');
  }
}

/** The password and, for a vault kept on this computer, the passphrase, as standard input holds them: one line each. */
export async function stdinLines(services: Services, options: { passwordStdin?: boolean; passphraseStdin?: boolean }) {
  if (options.passwordStdin !== true && options.passphraseStdin !== true) {
    return { password: undefined, passphrase: undefined };
  }
  const lines = (await services.terminal.readStdin()).split(/\r?\n/u);
  const password = options.passwordStdin === true ? passwordFrom(lines.shift() ?? '') : undefined;
  const passphrase = options.passphraseStdin === true ? passwordFrom(lines.shift() ?? '') : undefined;
  return { password, passphrase };
}

/** Signs this CLI in to `server` (step 1), keeping the session apart from its own until the move is done. */
async function signInThere(
  services: Services,
  server: OtherServer,
  storage: SecureStorage,
  options: { email?: string; code?: string; recoveryCode?: string; input: boolean },
  password: string | undefined,
  warn: Warn,
): Promise<DeviceSession> {
  const ask = options.input && services.terminal.interactive ? services.terminal.ask.bind(services.terminal) : null;
  const email = (options.email ?? (ask === null ? '' : await ask('Email on that server: '))).trim();
  if (email === '') {
    throw new UsageError('The email is missing: pass --email.');
  }
  const typed = password ?? (ask === null ? '' : await ask('Password on that server: ', { hidden: true }));
  if (typed === '') {
    throw new UsageError('The password is missing: pass it on standard input with --password-stdin.');
  }
  const device = cliDevice(services, await loadOrCreateDeviceKeys(storage));
  const accounts = server.accounts();
  const result = await accounts.signIn({ email, password: typed, device });
  const signInOptions: SignInOptions = { code: options.code, recoveryCode: options.recoveryCode, input: options.input };
  const signedIn =
    result.kind === 'challenge'
      ? await answerChallenge(accounts, result, device, signInOptions, password === undefined ? ask : null, warn)
      : result;
  return signedIn.session;
}

/** The session there, renewed as needed, kept in `store`. */
function sessionsThere(server: OtherServer, store: DeviceSessionStore): DeviceSessions {
  return new DeviceSessions({
    store,
    renew: (renewalToken) => server.accounts().renewSession(renewalToken),
    forget: () => store.clear(),
  });
}

export function moverOf(opened: OpenedSync): VaultMover {
  return new VaultMover({
    engine: opened.engine,
    items: () => Promise.resolve(opened.items),
    store: () => Promise.resolve(opened.folder.store),
    storage: () => Promise.resolve(opened.storage),
    contentKeys: opened.contentKeys,
  });
}

/**
 * Ends this CLI's session on the server it uses, best effort: the session alone. A session found ended is forgotten,
 * never the keys or the data, which stay with the vault.
 */
async function endOwnSession(services: Services, storage: SecureStorage): Promise<void> {
  const { signedIn, sessions: anonymous } = services;
  if (signedIn === null || anonymous === null) {
    return;
  }
  const store = new DeviceSessionStore(storage);
  const sessions = new DeviceSessions({
    store,
    renew: (renewalToken) => anonymous().renewSession(renewalToken),
    forget: () => Promise.resolve(),
  });
  await signedIn(sessions)
    .signOut()
    .catch(() => undefined);
}

/** Where the vault is now: this computer alone, the server this CLI is signed in to, or a folder (UC-56). */
function sourceOf(services: Services, opened: OpenedSync, deviceId: string | null): MoveSource {
  const keeping = services.keeping;
  if (keeping?.kind === 'folder') {
    return {
      kind: 'folder',
      address: keeping.path,
      remote: openFolder(services, opened.storage, keeping.path).remote,
      end: () => Promise.resolve(),
    };
  }
  if (keeping?.kind === 'dropbox') {
    // Dropbox keeps no session of Mosaic's: its tokens stay, for connecting it again.
    return {
      kind: 'dropbox',
      address: null,
      remote: openDropbox(services, opened.storage).remote,
      end: () => Promise.resolve(),
    };
  }
  if (keeping?.kind === 'server') {
    const { sessions } = opened;
    const { vaultRemote } = services;
    if (sessions === null || vaultRemote === null) {
      throw new NotSignedInError();
    }
    return {
      kind: 'server',
      address: keeping.url,
      remote: vaultRemote(sessions),
      end: () => endOwnSession(services, opened.storage),
    };
  }
  if (deviceId === null) {
    throw new NoVaultError();
  }
  return { kind: 'device', deviceId, deviceName: `Mosaic CLI on ${services.devicePlatform}` };
}

/**
 * `mosaic move` (UC-55): moves the vault to a Mosaic server, from this computer or another server, or from a server to
 * this computer alone (AF-05). The server is checked first, then signed in to (step 1); a vault kept on this computer
 * gets a passphrase and a recovery key around the keys it has (step 2, UC-09), shown once; every item goes there
 * (step 3), told as "n of m"; the server left records the move, this CLI's session there ends, and the answer to where
 * the data is kept becomes the new one (step 4). Stopped midway, the move goes on from where it was at the next
 * `mosaic move` there (AF-02). An agent device never moves the vault.
 */
export async function move(services: Services, options: MoveOptions, warn: Warn): Promise<MoveReport> {
  const kind = kindOf(options.keep);
  if (options.server !== undefined && kind !== 'server') {
    throw new UsageError('Pass --server with --keep server.');
  }
  if (options.folder !== undefined && kind !== 'folder') {
    throw new UsageError('Pass --folder with --keep folder.');
  }
  if (options.dropboxCode !== undefined && kind !== 'dropbox') {
    throw new UsageError('Pass --dropbox-code with --keep dropbox.');
  }
  const current = services.keeping;
  if (current === null) {
    throw new NoVaultError();
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  await requireFullDevice(storage);

  if (kind === 'device') {
    if (current.kind === 'device') {
      throw new MoveNotPossibleError('This CLI keeps its vault on this computer already.');
    }
    await confirm(
      services,
      options.yes,
      options.input,
      `Move the vault from ${placeOf(current)} to this computer only? Your other devices stop syncing with it.`,
    );
    const opened = await openSync(services, warn, 'move the vault', { scan: true });
    try {
      const local =
        current.kind === 'folder' || current.kind === 'dropbox' ? await new LocalDeviceStore(storage).load() : null;
      const done = await moverOf(opened).move(sourceOf(services, opened, local), { kind: 'device' });
      await new DeviceSessionStore(storage).clear();
      await services.keepKeeping(done.keeping);
      return { keeping: done.keeping, items: done.items };
    } finally {
      opened.close();
    }
  }

  const ask = options.input && services.terminal.interactive;
  const opened =
    current.kind === 'device'
      ? await openDeviceSync(services, storage)
      : await openSync(services, warn, 'move the vault');
  try {
    // What other apps changed in the vault folder goes too (UC-17).
    await scanVault(opened, warn);
    const mover = moverOf(opened);
    const local = current.kind === 'server' ? null : await new LocalDeviceStore(storage).load();
    const source = sourceOf(services, opened, local);
    const { password, passphrase } = await stdinLines(services, options);
    const own = await loadOrCreateDeviceKeys(storage);
    const under = await mover.underWay();
    let address: string;
    let target: Exclude<MoveTarget, { kind: 'device' }>;
    if (kind === 'dropbox') {
      if (current.kind === 'dropbox') {
        throw new MoveNotPossibleError('This CLI syncs its vault through Dropbox already.');
      }
      refuseOtherMove(under, 'dropbox', null);
      await ensureDropbox(services, storage, options, 'mosaic move --keep dropbox', warn);
      address = 'Dropbox';
      // This CLI goes on in Dropbox under the identifier its history names: the server's, or its own.
      const id = current.kind === 'server' ? ((await new DeviceSessionStore(storage).load())?.deviceId ?? null) : local;
      if (id === null) {
        throw new NotSignedInError();
      }
      target = {
        kind: 'dropbox',
        address: null,
        remote: openDropbox(services, storage, { joined: false, identifier: () => Promise.resolve(id) }).remote,
        device: { id, signingPrivateKey: own.signingPrivateKey },
        adopt: async () => {
          await new LocalDeviceStore(storage).keep(id);
          await new DeviceSessionStore(storage).clear();
        },
        forget: () => Promise.resolve(),
      };
    } else if (kind === 'folder') {
      const typed =
        options.folder?.trim() ?? (ask ? (await services.terminal.ask('Folder to move the vault to: ')).trim() : '');
      if (typed === '') {
        throw new UsageError('The folder is missing: pass --folder.');
      }
      const checked = await checkFolder(services, typed);
      address = checked.path;
      if (current.kind === 'folder' && current.path === address) {
        throw new MoveNotPossibleError(`This CLI syncs its vault through ${address} already.`);
      }
      refuseOtherMove(under, 'folder', address);
      // This CLI goes on in the folder under the identifier its history names: the server's, or its own.
      const id = current.kind === 'server' ? ((await new DeviceSessionStore(storage).load())?.deviceId ?? null) : local;
      if (id === null) {
        throw new NotSignedInError();
      }
      target = {
        kind: 'folder',
        address,
        remote: openFolder(services, storage, address, { joined: false, identifier: () => Promise.resolve(id) }).remote,
        device: { id, signingPrivateKey: own.signingPrivateKey },
        adopt: async () => {
          await new LocalDeviceStore(storage).keep(id);
          await new DeviceSessionStore(storage).clear();
        },
        forget: () => Promise.resolve(),
      };
    } else {
      address = stripped(options.server ?? (ask ? await services.terminal.ask('Server address: ') : ''));
      if (address === '') {
        throw new UsageError('The server address is missing: pass --server.');
      }
      address = await checkedServer(services, address);
      if (current.kind === 'server' && stripped(current.url) === address) {
        throw new MoveNotPossibleError(`This CLI keeps its vault through ${address} already.`);
      }
      refuseOtherMove(under, 'server', address);
      const server = services.serverAt(address);
      const store = new DeviceSessionStore(storage, MOVE_SESSION_SECRET);
      let session = under === null ? null : await store.load();
      if (session === null) {
        session = await signInThere(services, server, storage, options, password, warn);
        await store.save(session);
      }
      const sessions = sessionsThere(server, store);
      target = {
        kind: 'server',
        address,
        remote: server.vaultRemote(sessions),
        device: { id: session.deviceId, signingPrivateKey: own.signingPrivateKey },
        adopt: async () => {
          const there = await store.load();
          if (there !== null) {
            await new DeviceSessionStore(storage).save(there);
          }
          await store.clear();
        },
        forget: async () => {
          await server
            .signedIn(sessions)
            .signOut()
            .catch(() => undefined);
          await store.clear();
        },
      };
    }

    // AF-01 and AF-03 before anything is sent, or asked.
    const check = await mover.check(source, target);
    let recoveryKey: string | undefined;
    if (source.kind === 'device' && !check.resuming) {
      let chosen = passphrase;
      let repeated = passphrase;
      if (chosen === undefined) {
        if (!ask) {
          throw new UsageError(
            `The vault needs a passphrase ${kind === 'folder' ? 'in a folder' : kind === 'dropbox' ? 'in Dropbox' : 'on a server'}: pass it on standard input with --passphrase-stdin.`,
          );
        }
        chosen = await services.terminal.ask('New vault passphrase: ', { hidden: true });
        repeated = await services.terminal.ask('Repeat the new vault passphrase: ', { hidden: true });
      }
      recoveryKey = await mover.prepareKeys(source, chosen, repeated ?? '');
    }
    await confirm(
      services,
      options.yes,
      options.input,
      `Move the vault, ${String(check.items)} items, to ${address}? Your other devices stop syncing until they connect there.`,
    );
    let told = -1;
    const there = kind === 'folder' ? 'in the folder' : kind === 'dropbox' ? 'in Dropbox' : 'on the new server';
    const done = await mover.move(source, target, ({ done: sent, total }) => {
      const step = total === 0 ? 10 : Math.floor((sent * 10) / total);
      if (step !== told) {
        told = step;
        warn('move-progress', `${String(sent)} of ${String(total)} items ${there}.`);
      }
    });
    await services.keepKeeping(done.keeping);
    return { keeping: done.keeping, items: done.items, ...(recoveryKey === undefined ? {} : { recoveryKey }) };
  } finally {
    opened.close();
  }
}

/** A move under way elsewhere is cancelled first (AF-02). */
function refuseOtherMove(
  under: MoveUnderWay | null,
  kind: 'server' | 'folder' | 'dropbox',
  address: string | null,
): void {
  if (under !== null && (under.destination.kind !== kind || under.destination.address !== address)) {
    throw new MoveNotPossibleError(
      `A move to ${destinationName(under.destination)} is under way: cancel it with \`mosaic move cancel\` first.`,
    );
  }
}

/** Where a move goes, as the User reads it. */
function destinationName(destination: MoveUnderWay['destination']): string {
  switch (destination.kind) {
    case 'device':
      return 'this computer';
    case 'dropbox':
      return 'Dropbox';
    default:
      return destination.address;
  }
}

/** The server at `address` once it answers as Mosaic (step 1, UC-54 AF-03): its address as it answers. */
async function checkedServer(services: Services, address: string): Promise<string> {
  const check = await services.checkServer(address);
  switch (check.outcome) {
    case 'invalid-address':
      throw new MosaicError('invalid-server-address', 'The server address must be an https:// URL.');
    case 'no-answer':
      throw new MosaicError(
        'remote-unavailable',
        `The server at ${check.url} does not answer: check the address and your connection.`,
      );
    case 'not-mosaic':
      throw new MosaicError(
        'not-mosaic-server',
        `${check.url} answers, but not as a Mosaic server: check the address.`,
      );
    case 'mosaic':
      return check.url;
  }
}

/** `mosaic move status` (AF-02): the move under way on this computer, and the move the server left answered. */
export async function moveStatus(services: Services): Promise<MoveStatusReport> {
  const folder = await services.openDataFolder();
  try {
    const records = new MoveRecords(folder.store);
    const under: MoveUnderWay | null = await records.load();
    const moved = await new MovedVaultRecord(folder.store).load();
    return {
      underWay:
        under === null
          ? null
          : {
              address: under.destination.kind === 'device' ? null : under.destination.address,
              from: under.source.kind,
              to: under.destination.kind,
              uploaded: (await records.uploads()).size,
            },
      moved,
    };
  } finally {
    folder.close();
  }
}

/**
 * `mosaic move cancel` (AF-02): the move under way stops; the vault stays where it is, and the session on the new
 * server ends. Says what stays there.
 */
export async function cancelMove(services: Services, options: { yes?: boolean; input: boolean }, warn: Warn) {
  // Nothing under way is said before anything else is asked or reached.
  const records = await services.openDataFolder();
  try {
    if ((await new MoveRecords(records.store).load()) === null) {
      throw new NoMoveError();
    }
  } finally {
    records.close();
  }
  await confirm(services, options.yes, options.input, 'Cancel the move of the vault?');
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  const opened =
    services.keeping?.kind === 'device'
      ? await openDeviceSync(services, storage)
      : await openSync(services, warn, 'cancel the move');
  try {
    const mover = moverOf(opened);
    const under = await mover.underWay();
    if (under === null) {
      return await mover.cancel();
    }
    const address = under.destination.kind === 'server' ? under.destination.address : null;
    const store = new DeviceSessionStore(storage, MOVE_SESSION_SECRET);
    if (address === null || (await store.load()) === null) {
      return await mover.cancel();
    }
    const server = services.serverAt(address);
    const sessions = sessionsThere(server, store);
    const own = await loadOrCreateDeviceKeys(storage);
    return await mover.cancel({
      kind: 'server',
      address,
      remote: server.vaultRemote(sessions),
      device: { id: (await store.load())?.deviceId ?? '', signingPrivateKey: own.signingPrivateKey },
      adopt: () => Promise.resolve(),
      forget: async () => {
        await server
          .signedIn(sessions)
          .signOut()
          .catch(() => undefined);
        await store.clear();
      },
    });
  } finally {
    opened.close();
  }
}

/**
 * `mosaic move follow` (UC-55 step 5, AF-05): this CLI found the vault moved. Moved to a server, it signs in there and
 * joins the vault: with the keys it holds when it was a device of the server left and they open the vault there (the
 * owner's rule), else with the passphrase, or later with `mosaic vault unlock`, `mosaic vault recover` or `mosaic pair`.
 * Moved to another device, it keeps a copy on this computer alone, or removes it (confirmed).
 */
export async function followMove(services: Services, options: FollowOptions, warn: Warn): Promise<FollowReport> {
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  const folder = await services.openDataFolder();
  const record = new MovedVaultRecord(folder.store);
  let moved: VaultMove | null;
  try {
    moved = await record.load();
  } finally {
    folder.close();
  }
  if (moved === null) {
    throw new MoveNotPossibleError('The vault was not moved: there is nothing to follow. Run `mosaic sync` to check.');
  }
  if (options.keepCopy === true && options.remove === true) {
    throw new UsageError('Pass --keep-copy or --remove, not both.');
  }

  if (options.keepCopy === true || options.remove === true) {
    if (moved.kind !== 'Device') {
      throw new UsageError(
        `The vault was moved to ${moved.address ?? 'another server'}: connect to it with \`mosaic move follow\`.`,
      );
    }
    if (options.keepCopy === true) {
      const opened = await openingSync(services, storage);
      try {
        const keeping = await keepMovedVaultCopy(opened.engine, storage, new MovedVaultRecord(opened.folder.store));
        await services.keepKeeping(keeping);
        return { keeping, outcome: 'kept-copy' };
      } finally {
        opened.close();
      }
    }
    await confirm(
      services,
      options.yes,
      options.input,
      'Remove the vault from this computer? Its notes and files here are deleted, and its keys forgotten.',
    );
    await removeDeviceData(storage, {
      localData: [
        async () => {
          const opened = await services.openDataFolder();
          try {
            await new RecordStoreSyncItems(opened.store, {
              vault: opened.vault,
              trash: opened.trash,
              onClear: 'delete-files',
            }).clear();
            await new MovedVaultRecord(opened.store).clear();
          } finally {
            opened.close();
          }
        },
        () => forgetAccount(services),
      ],
    });
    return { keeping: null, outcome: 'removed' };
  }

  if (moved.kind === 'Folder' && moved.address !== null) {
    return followToFolder(services, storage, moved.address, options, warn);
  }
  if (moved.kind === 'Dropbox') {
    await ensureDropbox(services, storage, options, 'mosaic move follow', warn);
    return followToRemote(services, storage, { kind: 'dropbox' }, openDropbox(services, storage).remote, options, warn);
  }
  if (moved.kind !== 'Server' || moved.address === null) {
    throw new UsageError(
      'The vault was moved to another device: keep a copy with --keep-copy, or remove it with --remove --yes.',
    );
  }
  const address = moved.address;
  const old = await new DeviceSessionStore(storage).load();
  const formerId = old?.deviceId ?? null;
  const { password, passphrase } = await stdinLines(services, options);
  const server = services.serverAt(address);
  const session = await signInThere(services, server, storage, options, password, warn);
  // The session on the server left ends, best effort: it answers nothing for this vault any more.
  if (old !== null) {
    await endOwnSession(services, storage);
  }
  await new DeviceSessionStore(storage).save(session);
  const keeping: Keeping = { kind: 'server', url: address };
  await services.keepKeeping(keeping);
  const sessions = new DeviceSessions({
    store: new DeviceSessionStore(storage),
    renew: (renewalToken) => server.accounts().renewSession(renewalToken),
    forget: () => Promise.resolve(),
  });
  const remote = server.vaultRemote(sessions);
  let joined = formerId !== null && (await joinsWithHeldKeys(remote, storage, formerId));
  if (!joined) {
    // The keys held here open nothing there: they go, and the vault is unlocked there as a new device's is.
    await new VaultKeyStore(storage).clear();
    if (passphrase !== undefined) {
      try {
        await new VaultUnlock({ remote: () => remote, keys: () => Promise.resolve(new VaultKeyStore(storage)) }).unlock(
          passphrase,
        );
        joined = true;
      } catch (error) {
        if (!(error instanceof VaultSecretWrongError)) {
          throw error;
        }
        warn(error.code, 'This passphrase does not open the vault there: unlock it with `mosaic vault unlock`.');
      }
    }
  }
  const opened = await openingSync(services, storage);
  try {
    await joinMovedVault(opened.engine, new MovedVaultRecord(opened.folder.store));
  } finally {
    opened.close();
  }
  return { keeping, outcome: joined ? 'joined' : 'signed-in' };
}

/**
 * Follows the vault to the folder at `path` on this computer (UC-55 step 5, UC-56): this CLI goes on there under the
 * identifier its history names, and joins with the keys it holds when the folder lists it among its former devices and
 * they open the vault there, else with the passphrase, or later with `mosaic vault unlock` or `mosaic pair`.
 */
async function followToFolder(
  services: Services,
  storage: SecureStorage,
  path: string,
  options: FollowOptions,
  warn: Warn,
): Promise<FollowReport> {
  const { contents } = await checkFolder(services, path);
  if (contents !== 'vault') {
    throw new MoveNotPossibleError(
      `The folder ${path} holds no vault: it was moved again, or its drive is not mounted.`,
    );
  }
  const old = await new DeviceSessionStore(storage).load();
  const formerId = old?.deviceId ?? (await new LocalDeviceStore(storage).load());
  const { passphrase } = await stdinLines(services, { passphraseStdin: options.passphraseStdin });
  // The session on the server left ends, best effort: it answers nothing for this vault any more.
  if (old !== null) {
    await endOwnSession(services, storage);
    await new DeviceSessionStore(storage).clear();
  }
  const id = formerId ?? (await new LocalDeviceStore(storage).ensure());
  await new LocalDeviceStore(storage).keep(id);
  const keeping: Keeping = { kind: 'folder', path };
  await services.keepKeeping(keeping);
  const { remote } = openFolder(services, storage, path);
  return joinThere(services, storage, keeping, remote, formerId, passphrase, warn);
}

/**
 * Follows the vault to Dropbox (UC-55 step 5, UC-57), once connected: as for a folder, this CLI goes on there under the
 * identifier its history names, and joins with the keys it holds when it is among the vault's former devices there.
 */
async function followToRemote(
  services: Services,
  storage: SecureStorage,
  keeping: Keeping,
  remote: Remote,
  options: FollowOptions,
  warn: Warn,
): Promise<FollowReport> {
  const old = await new DeviceSessionStore(storage).load();
  const formerId = old?.deviceId ?? (await new LocalDeviceStore(storage).load());
  const { passphrase } = await stdinLines(services, { passphraseStdin: options.passphraseStdin });
  if (old !== null) {
    await endOwnSession(services, storage);
    await new DeviceSessionStore(storage).clear();
  }
  const id = formerId ?? (await new LocalDeviceStore(storage).ensure());
  await new LocalDeviceStore(storage).keep(id);
  await services.keepKeeping(keeping);
  return joinThere(services, storage, keeping, remote, formerId, passphrase, warn);
}

/** Joins the vault on the remote followed to: with the keys held here when they open it, else with the passphrase. */
async function joinThere(
  services: Services,
  storage: SecureStorage,
  keeping: Keeping,
  remote: Remote,
  formerId: string | null,
  passphrase: string | undefined,
  warn: Warn,
): Promise<FollowReport> {
  // Keys that are not this vault's fail the device list's check there: they open nothing.
  let joined = formerId !== null && (await joinsWithHeldKeys(remote, storage, formerId).catch(() => false));
  if (!joined) {
    await new VaultKeyStore(storage).clear();
    if (passphrase !== undefined) {
      try {
        await new VaultUnlock({ remote: () => remote, keys: () => Promise.resolve(new VaultKeyStore(storage)) }).unlock(
          passphrase,
        );
        joined = true;
      } catch (error) {
        if (!(error instanceof VaultSecretWrongError)) {
          throw error;
        }
        warn(error.code, 'This passphrase does not open the vault there: unlock it with `mosaic vault unlock`.');
      }
    }
  }
  const opened = await openingSync(services, storage);
  try {
    await joinMovedVault(opened.engine, new MovedVaultRecord(opened.folder.store));
  } finally {
    opened.close();
  }
  return { keeping, outcome: joined ? 'joined' : 'signed-in' };
}

export function formatMove(report: MoveReport): string {
  const where =
    report.keeping.kind === 'device'
      ? 'The vault is kept on this computer only now: it no longer syncs, and your other devices stop syncing with it.'
      : report.keeping.kind === 'folder'
        ? `The vault was moved to the folder ${report.keeping.path}, ${String(report.items)} items. The Mosaic app on this computer connects to it there.`
        : report.keeping.kind === 'dropbox'
          ? `The vault was moved to Dropbox, ${String(report.items)} items. Your other devices connect to it there.`
          : `The vault was moved to ${report.keeping.url}, ${String(report.items)} items. Your other devices connect to it there.`;
  return report.recoveryKey === undefined
    ? where
    : `${where}\n\nRecovery key, shown once. Write it down and keep it safe:\n\n  ${report.recoveryKey}\n\nIf you lose both the vault passphrase and the recovery key, nobody can open the vault again: not you, and not Mosaic.`;
}

export function formatMoveStatus(report: MoveStatusReport): string {
  const lines: string[] = [];
  if (report.underWay !== null) {
    lines.push(
      `A move to ${report.underWay.to === 'dropbox' ? 'Dropbox' : (report.underWay.address ?? 'this computer')} is under way: ${String(report.underWay.uploaded)} items are there. Run \`mosaic move\` again to go on, or \`mosaic move cancel\`.`,
    );
  }
  if (report.moved !== null) {
    lines.push(
      report.moved.kind === 'Device'
        ? `The vault was moved to ${report.moved.deviceName} and no longer syncs.`
        : `The vault was moved to ${report.moved.kind === 'Dropbox' ? 'Dropbox' : (report.moved.address ?? 'another remote')}: connect to it with \`mosaic move follow\`.`,
    );
  }
  return lines.length === 0 ? 'No move of the vault is under way, and it was not moved.' : lines.join('\n');
}

export function formatCancelMove(report: MoveCancelled): string {
  const where = report.address ?? 'the new remote';
  const stay = `The move was cancelled. The vault's keys and ${String(report.items)} ${report.items === 1 ? 'item stay' : 'items stay'} in that account on ${where}.`;
  return report.resumable
    ? `${stay} Moving there again goes on from them.`
    : `${stay} To move there again, close that account on that server first.`;
}

export function formatFollow(report: FollowReport): string {
  switch (report.outcome) {
    case 'joined':
      return `This computer syncs the vault through ${report.keeping?.kind === 'server' ? report.keeping.url : report.keeping?.kind === 'folder' ? `the folder ${report.keeping.path}` : report.keeping?.kind === 'dropbox' ? 'Dropbox' : 'its new server'} now. Run \`mosaic sync\`.`;
    case 'signed-in':
      return report.keeping?.kind === 'folder' || report.keeping?.kind === 'dropbox'
        ? `Connected to ${report.keeping.kind === 'dropbox' ? 'Dropbox' : 'the folder'}. Unlock the vault with \`mosaic vault unlock\`, or join it from the app with \`mosaic pair\`.`
        : 'Signed in there. Unlock the vault with `mosaic vault unlock`, `mosaic vault recover`, or join it from another device with `mosaic pair`.';
    case 'kept-copy':
      return 'This computer keeps its own copy of the vault now: it does not sync.';
    case 'removed':
      return 'The vault was removed from this computer.';
  }
}
