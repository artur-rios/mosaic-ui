import {
  createDeviceVault,
  DeviceSessionStore,
  keepingOfExistingInstall,
  LocalDeviceStore,
  MosaicError,
  VaultCreation,
  VaultInbox,
  VaultKeyStore,
  type Keeping,
  type Remote,
  type SecureStorage,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import type { Services } from '../services';
import { connectDropbox, dropboxConnected, openDropbox, requireDropbox } from './dropbox';
import { checkFolder, openFolder } from './folder';
import type { KeptFiles } from './kept-remote';
import { formatPair, pair, type PairReport } from './pair';
import { signIn, type SignInReport } from './sign-in';
import { openDeviceSync, openFolderSyncAt } from './sync';
import { unlockVault, type UnlockVaultReport } from './vault';

export { KeptOnThisComputerError, NoVaultError, requireServerKeeping, requireSyncing } from './keeping';

type Warn = (code: string, message: string) => void;

/** `mosaic init`'s options, as commander parses them. */
export interface InitOptions {
  /** Where to keep the data: `device`, `folder`, `dropbox` or `server`; asked at a terminal when omitted. */
  keep?: string;
  /** The server's address, with `--keep server`: the configured one by default. */
  server?: string;
  /** The folder to sync through, with `--keep folder` (UC-56). */
  folder?: string;
  /** With `--keep folder` or `--keep dropbox` and nothing there yet: the new vault's passphrase on standard input. */
  passphraseStdin?: boolean;
  /** With `--keep folder` or `--keep dropbox` and nothing there yet: create the vault without asking. */
  yes?: boolean;
  /** With `--keep dropbox`: the code Dropbox showed for the connection the previous `mosaic init` started (UC-57). */
  dropboxCode?: string;
  /** Joins the vault there with the code another device shows, as the full or agent device it was opened for. */
  pairCode?: string;
  /** With --pair-code: this device's name in the device list. */
  name?: string;
  /** With --keep server: the account's email, to sign in before joining with the vault passphrase. */
  email?: string;
  /** With --email: the password on standard input, its first line when --passphrase-stdin takes the second. */
  passwordStdin?: boolean;
  /** With --email: the code of the account's second factor, or one of its recovery codes. */
  code?: string;
  recoveryCode?: string;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/**
 * `mosaic init --json`'s shape: kept within a major version (NFR-24). `next` names the commands to run next, in the
 * order they are offered: none when the vault is ready here.
 */
export interface InitReport {
  keeping: Keeping;
  /** Whether this CLI is a device of the vault now, holding its keys or a project's (UC-70 step 2). */
  joined: boolean;
  next: string[];
  /** Joined with a pairing code: the pairing, as `mosaic pair --json` gives it. */
  paired?: PairReport;
  /** Signed in to the server first: as `mosaic sign-in --json` gives it. */
  signedIn?: SignInReport;
  /** Joined with the vault passphrase: as `mosaic vault unlock --json` gives it. */
  unlocked?: UnlockVaultReport;
  /** A vault made in an empty folder (UC-56): its recovery key, shown this once and never again (UC-09 step 4). */
  recoveryKey?: string;
  /** Dropbox's address to open, when its code is taken by the next command (UC-57): nothing is kept until then. */
  url?: string;
}

type Kind = 'device' | 'folder' | 'dropbox' | 'server';

/** Where the data is kept, before joining: `next` the commands that join it, none when it is ready here. */
type Kept = Omit<InitReport, 'joined' | 'paired' | 'signedIn' | 'unlocked'>;

/** The ways of keeping the data that come later (UC-58): listed, never chosen. */
const LATER: Readonly<Record<string, string>> = { onedrive: 'OneDrive' };

function question(dropbox: boolean): string {
  return [
    'Where should Mosaic keep your data?',
    '  1. On this computer only: no account, and it does not sync.',
    '  2. A folder on this computer: the Mosaic app here syncs with this CLI through it, no account.',
    dropbox
      ? "  3. Dropbox: Mosaic's own folder in your Dropbox, end-to-end encrypted, no Mosaic account."
      : '  3. Dropbox: not configured in this build.',
    '  4. OneDrive: comes later.',
    '  5. A Mosaic server: an account, and your devices in sync.',
    dropbox ? 'Choose 1, 2, 3 or 5: ' : 'Choose 1, 2 or 5: ',
  ].join('\n');
}

const ANSWERS: Readonly<Record<string, Kind | 'onedrive'>> = {
  '1': 'device',
  device: 'device',
  '2': 'folder',
  folder: 'folder',
  '3': 'dropbox',
  dropbox: 'dropbox',
  '4': 'onedrive',
  onedrive: 'onedrive',
  '5': 'server',
  server: 'server',
};

/** Asks where to keep the data until it is answered with a way available now. */
async function askKind(services: Services): Promise<Kind> {
  let note = '';
  const dropbox = services.dropbox !== null;
  for (;;) {
    const typed = (await services.terminal.ask(`${note}${question(dropbox)}`)).trim().toLowerCase();
    const answer = ANSWERS[typed];
    if (answer === 'device' || answer === 'folder' || answer === 'server' || (answer === 'dropbox' && dropbox)) {
      return answer;
    }
    note =
      answer === undefined
        ? `Answer ${dropbox ? '1, 2, 3' : '1, 2'} or 5.\n`
        : answer === 'dropbox'
          ? 'Dropbox is not configured in this build of Mosaic.\n'
          : `${LATER[answer] ?? 'That'} comes later.\n`;
  }
}

/** The kind `--keep` names: a later one fails as not available yet, an unknown one as a usage error. */
function kindOf(keep: string): Kind {
  const kind = keep.trim().toLowerCase();
  if (kind === 'device' || kind === 'folder' || kind === 'dropbox' || kind === 'server') {
    return kind;
  }
  const later = LATER[kind];
  if (later !== undefined) {
    throw new MosaicError('not-available-yet', `${later} to keep the data in comes later.`);
  }
  throw new UsageError('--keep must be device, folder, dropbox or server.');
}

function described(keeping: Keeping): string {
  switch (keeping.kind) {
    case 'device':
      return 'on this computer only';
    case 'server':
      return `through the Mosaic server at ${keeping.url}`;
    case 'folder':
      return `through the folder ${keeping.path}`;
    case 'dropbox':
      return 'through Dropbox';
  }
}

/** The new vault's passphrase, typed twice at a terminal, or once on standard input. */
async function newPassphrase(
  services: Services,
  options: InitOptions,
  ask: boolean,
): Promise<{ passphrase: string; repeated: string }> {
  if (options.passphraseStdin === true) {
    const passphrase = (await services.terminal.readStdin()).replace(/\r?\n$/u, '');
    return { passphrase, repeated: passphrase };
  }
  if (!ask) {
    throw new UsageError('A new vault needs a passphrase: pass it on standard input with --passphrase-stdin.');
  }
  const passphrase = await services.terminal.ask('New vault passphrase: ', { hidden: true });
  const repeated = await services.terminal.ask('Repeat the new vault passphrase: ', { hidden: true });
  return { passphrase, repeated };
}

/**
 * The folder at `typed` (UC-56 step 1), checked: outside the vault folder, readable and writable, and empty or holding a
 * vault. A vault there is joined next, with `mosaic vault unlock` or `mosaic pair`. In an empty folder this CLI makes
 * the vault's keys, as `mosaic move` does for a vault kept here (UC-09 around them): the passphrase chosen twice, or
 * once on standard input, a recovery key shown once, then the vault there with its Inbox.
 */
async function keepInFolder(
  services: Services,
  typed: string,
  storage: SecureStorage,
  options: InitOptions,
  ask: boolean,
): Promise<Kept> {
  const { path, contents } = await checkFolder(services, typed);
  const keeping: Keeping = { kind: 'folder', path };
  if (contents === 'vault') {
    await services.keepKeeping(keeping);
    const holds = (await new VaultKeyStore(storage).load()) !== null;
    return { keeping, next: holds ? [] : ['mosaic vault unlock', 'mosaic pair'] };
  }
  const { remote } = openFolder(services, storage, path, { joined: false });
  return createVaultThere(services, storage, { kind: 'folder', path }, remote, options, ask, path);
}

/**
 * Dropbox (UC-57): connected first, the person opening the address printed and pasting the code Dropbox shows; then, as
 * for a folder, a vault in Mosaic's app folder there is joined next, or a new one is made there. Without a terminal the
 * code comes with the next `mosaic init --keep dropbox --dropbox-code`, and nothing is kept until then.
 */
async function keepInDropbox(
  services: Services,
  storage: SecureStorage,
  options: InitOptions,
  ask: boolean,
  warn: Warn,
): Promise<Kept> {
  requireDropbox(services);
  const keeping: Keeping = { kind: 'dropbox' };
  if (options.dropboxCode !== undefined || !(await dropboxConnected(storage))) {
    const connection = await connectDropbox(services, storage, { code: options.dropboxCode, input: ask }, warn);
    if (!connection.connected) {
      return { keeping, next: ['mosaic init --keep dropbox --dropbox-code <code>'], url: connection.url };
    }
  }
  const { remote } = openDropbox(services, storage, { joined: false });
  if ((await remote.dropboxFiles.stat('vault/envelopes')) !== null) {
    await services.keepKeeping(keeping);
    const holds = (await new VaultKeyStore(storage).load()) !== null;
    return { keeping, next: holds ? [] : ['mosaic vault unlock', 'mosaic pair'] };
  }
  return createVaultThere(services, storage, { kind: 'dropbox' }, remote, options, ask, 'Dropbox');
}

/**
 * A new vault in an empty folder or app folder (UC-56, UC-57): this CLI makes the vault's keys, as `mosaic move` does
 * for a vault kept here (UC-09 around them), the passphrase chosen twice, or once on standard input, a recovery key
 * shown once, then the vault there with its Inbox.
 */
async function createVaultThere(
  services: Services,
  storage: SecureStorage,
  kept: KeptFiles,
  remote: Remote,
  options: InitOptions,
  ask: boolean,
  where: string,
): Promise<Kept> {
  const keeping: Keeping = kept.kind === 'folder' ? { kind: 'folder', path: kept.path } : { kind: 'dropbox' };
  const { passphrase, repeated } = await newPassphrase(services, options, ask);
  await new LocalDeviceStore(storage).ensure();
  const creation = new VaultCreation({ remote: () => remote, keys: () => Promise.resolve(new VaultKeyStore(storage)) });
  const prepared = await creation.prepare(passphrase, repeated);
  const recoveryKey = prepared.recoveryKey;
  try {
    await confirm(
      services,
      options,
      ask,
      `Create a new vault in ${where}? Its recovery key is shown once, at the end.`,
    );
  } catch (error) {
    await prepared.discard();
    throw error;
  }
  await prepared.store();
  await services.keepKeeping(keeping);
  const opened = await openFolderSyncAt(services, storage, kept);
  try {
    await new VaultInbox({
      keys: opened.contentKeys,
      items: () => Promise.resolve(opened.items),
      sync: opened.engine,
    }).ensure();
    await opened.engine.sync();
  } finally {
    opened.close();
  }
  return { keeping, next: [], recoveryKey };
}

/** Asks to go on, unless --yes said so; without a terminal, --yes is needed. */
async function confirm(services: Services, options: InitOptions, ask: boolean, question: string): Promise<void> {
  if (options.yes === true) {
    return;
  }
  if (!ask) {
    throw new UsageError('Pass --yes to create the vault without being asked.');
  }
  const answer = (await services.terminal.ask(`${question} [y/N] `)).trim().toLowerCase();
  if (answer !== 'y' && answer !== 'yes') {
    throw new MosaicError('cancelled', 'Nothing was changed.');
  }
}

/** The answer already given here, kept or held from before (UC-54's existing installs); null when there is none. */
async function answered(services: Services, storage: SecureStorage | null): Promise<Keeping | null> {
  if (services.keeping !== null) {
    return services.keeping;
  }
  return storage === null ? null : keepingOfExistingInstall(storage, services.serverUrl);
}

/** The vault kept on this computer, made when it is not (UC-54 step 3, FR-VK-23): its keys and its Inbox. */
async function keepOnDevice(services: Services, storage: SecureStorage): Promise<Kept> {
  await createDeviceVault(storage);
  const opened = await openDeviceSync(services, storage);
  try {
    await new VaultInbox({
      keys: opened.contentKeys,
      items: () => Promise.resolve(opened.items),
      sync: opened.engine,
    }).ensure();
  } finally {
    opened.close();
  }
  const keeping: Keeping = { kind: 'device' };
  await services.keepKeeping(keeping);
  return { keeping, next: [] };
}

/** The server at `address`, once it answers as Mosaic (AF-03), kept; then what to run next (UC-01 to UC-03, UC-11). */
async function keepOnServer(services: Services, address: string, storage: SecureStorage | null): Promise<Kept> {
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
      break;
  }
  const keeping: Keeping = { kind: 'server', url: check.url };
  await services.keepKeeping(keeping);
  const signedIn = storage !== null && (await new DeviceSessionStore(storage).load()) !== null;
  return { keeping, next: signedIn ? [] : ['mosaic sign-in', 'mosaic pair'] };
}

/**
 * `mosaic init` (UC-54, the part of UC-70 that asks where the data is kept): asks, or takes from `--keep`, how this CLI
 * keeps the vault. On this computer only, the vault is made here, with its Inbox, no account and no passphrase; through
 * a folder on this computer (UC-56), the folder is checked, and a new vault made there, or the one there joined next;
 * through a Mosaic server, the address is checked first (AF-03), then kept, and the commands that sign in or join a
 * vault are named. Dropbox and OneDrive are listed, and come later. Answered already, the same answer changes nothing,
 * and another one is a move of the vault (UC-55, `mosaic move`). The CLI's data stays in its own data folder.
 */
export async function init(services: Services, options: InitOptions, warn: Warn): Promise<InitReport> {
  const ask = options.input && services.terminal.interactive;
  refuseJoiningMix(options);
  if (options.keep?.trim().toLowerCase() === 'device' && joiningGiven(options)) {
    throw new UsageError(
      '--pair-code, --email and --password-stdin join a vault kept through a folder, Dropbox or a server: one kept on this computer only has no other device to join.',
    );
  }
  const kept = await keep(services, options, ask, warn);
  if (kept.next.length === 0 || kept.url !== undefined) {
    return reported(kept, kept.url === undefined);
  }
  return join(services, options, ask, kept, warn);
}

/** Where the data is kept, as `mosaic init` answers it: the vault ready here, or what joins it next. */
async function keep(services: Services, options: InitOptions, ask: boolean, warn: Warn): Promise<Kept> {
  let kind: Kind;
  if (options.keep !== undefined) {
    kind = kindOf(options.keep);
  } else if (ask) {
    kind = await askKind(services);
  } else {
    throw new UsageError(
      'Where to keep the data is missing: pass --keep device, --keep folder, --keep dropbox or --keep server.',
    );
  }
  if (options.server !== undefined && kind !== 'server') {
    throw new UsageError('Pass --server with --keep server.');
  }
  if (options.folder !== undefined && kind !== 'folder') {
    throw new UsageError('Pass --folder with --keep folder.');
  }
  if (options.dropboxCode !== undefined && kind !== 'dropbox') {
    throw new UsageError('Pass --dropbox-code with --keep dropbox.');
  }
  let typedFolder = options.folder?.trim() ?? '';
  if (kind === 'folder' && typedFolder === '') {
    typedFolder = ask ? (await services.terminal.ask('Folder to sync through: ')).trim() : '';
    if (typedFolder === '') {
      throw new UsageError('The folder is missing: pass --folder.');
    }
  }
  let address = options.server?.trim() ?? '';
  if (kind === 'server' && address === '') {
    const configured = services.serverUrl ?? '';
    address =
      options.server === undefined && ask
        ? (
            await services.terminal.ask(configured === '' ? 'Server address: ' : `Server address [${configured}]: `)
          ).trim()
        : '';
    address = address === '' ? configured : address;
    if (address === '') {
      throw new UsageError('The server address is missing: pass --server.');
    }
  }
  const choice = await services.chooseSecureStorage(warn);
  const { storage } = choice;
  const before = await answered(services, storage);
  const folderPath = kind === 'folder' ? await services.resolveFolder(typedFolder) : null;
  if (
    before !== null &&
    (before.kind !== kind ||
      (before.kind === 'server' && before.url !== stripped(address)) ||
      (before.kind === 'folder' && before.path !== folderPath))
  ) {
    throw new MosaicError(
      'not-available-yet',
      `This CLI keeps its data ${described(before)}: to change where it is kept, move the vault with \`mosaic move\`.`,
    );
  }
  switch (kind) {
    case 'device':
      return keepOnDevice(services, requireSecureStorage(choice));
    case 'folder':
      return keepInFolder(services, folderPath ?? typedFolder, requireSecureStorage(choice), options, ask);
    case 'dropbox':
      return keepInDropbox(services, requireSecureStorage(choice), options, ask, warn);
    case 'server':
      return keepOnServer(services, address, storage);
  }
}

/** The report: where the data is kept, whether this CLI joined, what joins next, then how it joined. */
function reported(
  kept: Kept,
  joined: boolean,
  how: Pick<InitReport, 'paired' | 'signedIn' | 'unlocked'> = {},
): InitReport {
  const { keeping, ...rest } = kept;
  return { keeping, joined, ...rest, ...how };
}

/** Whether a way of joining the vault was given: a pairing code, or an account's email or password. */
function joiningGiven(options: InitOptions): boolean {
  return options.pairCode !== undefined || options.email !== undefined || options.passwordStdin === true;
}

/** A pairing code joins on its own: the passphrase, the email and the password are another way. */
function refuseJoiningMix(options: InitOptions): void {
  if (
    options.pairCode !== undefined &&
    (options.email !== undefined || options.passwordStdin === true || options.passphraseStdin === true)
  ) {
    throw new UsageError(
      'Join with --pair-code, or with the vault passphrase (--passphrase-stdin, and --email with --password-stdin on a server), not both.',
    );
  }
  if (options.name !== undefined && options.pairCode === undefined) {
    throw new UsageError('Pass --name with --pair-code.');
  }
  if ((options.code !== undefined || options.recoveryCode !== undefined) && options.email === undefined) {
    throw new UsageError('Pass --code or --recovery-code with --email.');
  }
}

const HOW_TO_JOIN = [
  'How should this CLI join the vault?',
  '  1. With a pairing code another device shows: as the full or the agent device it is added as.',
  '  2. With the vault passphrase: as a full device.',
  '  3. Later: with `mosaic pair` or `mosaic vault unlock`.',
  'Choose 1, 2 or 3 [3]: ',
].join('\n');

/** Asks how to join until answered: null for later, the answer given by just pressing Enter. */
async function askHowToJoin(services: Services): Promise<'pairing' | 'passphrase' | null> {
  let note = '';
  for (;;) {
    const typed = (await services.terminal.ask(`${note}${HOW_TO_JOIN}`)).trim().toLowerCase();
    if (typed === '1') {
      return 'pairing';
    }
    if (typed === '2') {
      return 'passphrase';
    }
    if (typed === '3' || typed === '') {
      return null;
    }
    note = 'Answer 1, 2 or 3.\n';
  }
}

/** Services whose standard input holds `text`: one line of what came, read once, for each step that reads it. */
function withStdin(services: Services, text: string): Services {
  return { ...services, terminal: { ...services.terminal, readStdin: () => Promise.resolve(text) } };
}

/**
 * Joins the vault kept where `kept` says (UC-70 step 2, FR-CL-06): with a pairing code, as the full or agent device
 * the other device opened the pairing for; or with the vault passphrase as a full device, through a server signing in
 * first with the email and password. At a terminal with no way given, it asks how; without one, and with none given,
 * nothing is joined and `next` names the commands that join. A way given with a value it needs missing fails naming
 * the option, before anything is sent. On standard input the password comes first and the passphrase second when
 * both are read from it.
 */
async function join(
  services: Services,
  options: InitOptions,
  ask: boolean,
  kept: Kept,
  warn: Warn,
): Promise<InitReport> {
  const server = kept.keeping.kind === 'server';
  if (!server && (options.email !== undefined || options.passwordStdin === true)) {
    throw new UsageError('Pass --email and --password-stdin with --keep server: a folder or Dropbox has no account.');
  }
  let how: 'pairing' | 'passphrase' | null =
    options.pairCode !== undefined
      ? 'pairing'
      : options.email !== undefined || options.passwordStdin === true || options.passphraseStdin === true
        ? 'passphrase'
        : null;
  if (how === null && ask) {
    how = await askHowToJoin(services);
  }
  if (how === null) {
    return reported(kept, false);
  }
  const reloaded = services.reload();
  if (how === 'pairing') {
    const paired = await pair(reloaded, { code: options.pairCode, name: options.name, input: options.input }, warn);
    return reported({ ...kept, next: [] }, true, { paired });
  }
  if (!ask) {
    const missing = server
      ? [
          options.email === undefined ? '--email' : null,
          options.passwordStdin === true ? null : '--password-stdin',
          options.passphraseStdin === true ? null : '--passphrase-stdin',
        ]
      : [options.passphraseStdin === true ? null : '--passphrase-stdin'];
    const named = missing.filter((option) => option !== null);
    if (named.length > 0) {
      throw new UsageError(`Joining with the vault passphrase needs ${named.join(', ')}: nothing was joined.`);
    }
  }
  const both = options.passwordStdin === true && options.passphraseStdin === true;
  const stdin =
    both || options.passwordStdin === true || options.passphraseStdin === true
      ? await services.terminal.readStdin()
      : '';
  const [first = '', second = ''] = both ? stdin.split(/\r?\n/u) : [stdin, stdin];
  let signedIn: SignInReport | undefined;
  if (server) {
    signedIn = await signIn(
      withStdin(reloaded, first),
      {
        email: options.email,
        passwordStdin: options.passwordStdin,
        code: options.code,
        recoveryCode: options.recoveryCode,
        input: options.input,
      },
      warn,
    );
  }
  const unlocked = await unlockVault(
    withStdin(services.reload(), both ? second : first),
    { passphraseStdin: options.passphraseStdin, input: options.input },
    warn,
  );
  return reported({ ...kept, next: [] }, true, { ...(signedIn === undefined ? {} : { signedIn }), unlocked });
}

/** An address as a check answers it: without the slash it may end with. */
function stripped(address: string): string {
  return address.trim().replace(/\/+$/u, '');
}

export function formatInit(report: InitReport): string {
  const kept = formatKept(report);
  if (report.paired !== undefined) {
    return `${kept.split('\n')[0] ?? kept}\n${formatPair(report.paired)}`;
  }
  if (report.unlocked !== undefined) {
    return `${kept.split('\n')[0] ?? kept}\nJoined the vault with its passphrase: this CLI holds its keys as a full device.`;
  }
  return kept;
}

function formatKept(report: InitReport): string {
  if (report.keeping.kind === 'device') {
    return 'Mosaic keeps your data on this computer only: it does not sync. The vault is ready, with its Inbox.';
  }
  if (report.keeping.kind === 'folder' || report.keeping.kind === 'dropbox') {
    if (report.url !== undefined) {
      return 'Nothing is kept yet. Run `mosaic init --keep dropbox --dropbox-code <code>` with the code Dropbox shows.';
    }
    const kept =
      report.keeping.kind === 'folder'
        ? `Mosaic syncs your data through the folder ${report.keeping.path}. Each command syncs with it first.`
        : 'Mosaic syncs your data through its own folder in your Dropbox. Each command syncs with it first.';
    if (report.recoveryKey !== undefined) {
      return `${kept}\nThe vault is ready, with its Inbox.\n\nRecovery key, shown once. Write it down and keep it safe:\n\n  ${report.recoveryKey}\n\nIf you lose both the vault passphrase and the recovery key, nobody can open the vault again: not you, and not Mosaic.`;
    }
    return report.next.length === 0
      ? `${kept}\nThis CLI holds the vault's keys already.`
      : `${kept}\nNext: unlock the vault with \`mosaic vault unlock\`, or join it from the app with \`mosaic pair\`.`;
  }
  const kept = `Mosaic keeps your data through the Mosaic server at ${report.keeping.url}.`;
  return report.next.length === 0
    ? `${kept}\nThis CLI is signed in there already.`
    : `${kept}\nNext: sign in with \`mosaic sign-in\`, or join a vault from another device with \`mosaic pair\`.`;
}

/**
 * After signing in or joining a vault through the configured server with nothing answered yet, that server is the
 * answer (UC-54: a device that holds a session keeps its vault through its server).
 */
export async function serverAnswered(services: Services): Promise<void> {
  if (services.keeping === null && services.serverUrl !== null) {
    await services.keepKeeping({ kind: 'server', url: services.serverUrl });
  }
}
