import {
  createDeviceVault,
  DeviceSessionStore,
  keepingOfExistingInstall,
  MosaicError,
  VaultInbox,
  type Keeping,
  type SecureStorage,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import type { Services } from '../services';
import { openDeviceSync } from './sync';

export { KeptOnThisComputerError, NoVaultError, requireServerKeeping } from './keeping';

type Warn = (code: string, message: string) => void;

/** `mosaic init`'s options, as commander parses them. */
export interface InitOptions {
  /** Where to keep the data: `device` or `server`; asked at a terminal when omitted. */
  keep?: string;
  /** The server's address, with `--keep server`: the configured one by default. */
  server?: string;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/**
 * `mosaic init --json`'s shape: kept within a major version (NFR-24). `next` names the commands to run next, in the
 * order they are offered: none when the vault is ready here.
 */
export interface InitReport {
  keeping: Keeping;
  next: string[];
}

/** The ways of keeping the data that come later (UC-57, UC-58): listed, never chosen. */
const LATER: Readonly<Record<string, string>> = { dropbox: 'Dropbox', onedrive: 'OneDrive', folder: 'A folder' };

const QUESTION = [
  'Where should Mosaic keep your data?',
  '  1. On this computer only: no account, and it does not sync.',
  '  2. Dropbox: comes later.',
  '  3. OneDrive: comes later.',
  '  4. A Mosaic server: an account, and your devices in sync.',
  'Choose 1 or 4: ',
].join('\n');

const ANSWERS: Readonly<Record<string, 'device' | 'server' | 'dropbox' | 'onedrive'>> = {
  '1': 'device',
  device: 'device',
  '2': 'dropbox',
  dropbox: 'dropbox',
  '3': 'onedrive',
  onedrive: 'onedrive',
  '4': 'server',
  server: 'server',
};

/** Asks where to keep the data until it is answered with a way available now. */
async function askKind(services: Services): Promise<'device' | 'server'> {
  let note = '';
  for (;;) {
    const typed = (await services.terminal.ask(`${note}${QUESTION}`)).trim().toLowerCase();
    const answer = ANSWERS[typed];
    if (answer === 'device' || answer === 'server') {
      return answer;
    }
    note = answer === undefined ? 'Answer 1 or 4.\n' : `${LATER[answer] ?? 'That'} comes later.\n`;
  }
}

/** The kind `--keep` names: a later one fails as not available yet, an unknown one as a usage error. */
function kindOf(keep: string): 'device' | 'server' {
  const kind = keep.trim().toLowerCase();
  if (kind === 'device' || kind === 'server') {
    return kind;
  }
  const later = LATER[kind];
  if (later !== undefined) {
    throw new MosaicError('not-available-yet', `${later} to keep the data in comes later.`);
  }
  throw new UsageError('--keep must be device or server.');
}

function described(keeping: Keeping): string {
  return keeping.kind === 'device' ? 'on this computer only' : `through the Mosaic server at ${keeping.url}`;
}

/** The answer already given here, kept or held from before (UC-54's existing installs); null when there is none. */
async function answered(services: Services, storage: SecureStorage | null): Promise<Keeping | null> {
  if (services.keeping !== null) {
    return services.keeping;
  }
  return storage === null ? null : keepingOfExistingInstall(storage, services.serverUrl);
}

/** The vault kept on this computer, made when it is not (UC-54 step 3, FR-VK-23): its keys and its Inbox. */
async function keepOnDevice(services: Services, storage: SecureStorage): Promise<InitReport> {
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
async function keepOnServer(services: Services, address: string, storage: SecureStorage | null): Promise<InitReport> {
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
 * a Mosaic server, the address is checked first (AF-03), then kept, and the commands that sign in or join a vault are
 * named. Dropbox and OneDrive are listed, and come later. Answered already, the same answer changes nothing, and another
 * one is a move of the vault (UC-55, `mosaic move`). The CLI's data stays in its own data folder.
 */
export async function init(services: Services, options: InitOptions, warn: Warn): Promise<InitReport> {
  const ask = options.input && services.terminal.interactive;
  let kind: 'device' | 'server';
  if (options.keep !== undefined) {
    kind = kindOf(options.keep);
  } else if (ask) {
    kind = await askKind(services);
  } else {
    throw new UsageError('Where to keep the data is missing: pass --keep device or --keep server.');
  }
  if (options.server !== undefined && kind !== 'server') {
    throw new UsageError('Pass --server with --keep server.');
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
  if (before !== null && (before.kind !== kind || (before.kind === 'server' && before.url !== stripped(address)))) {
    throw new MosaicError(
      'not-available-yet',
      `This CLI keeps its data ${described(before)}: to change where it is kept, move the vault with \`mosaic move\`.`,
    );
  }
  return kind === 'device'
    ? keepOnDevice(services, requireSecureStorage(choice))
    : keepOnServer(services, address, storage);
}

/** An address as a check answers it: without the slash it may end with. */
function stripped(address: string): string {
  return address.trim().replace(/\/+$/u, '');
}

export function formatInit(report: InitReport): string {
  if (report.keeping.kind === 'device') {
    return 'Mosaic keeps your data on this computer only: it does not sync. The vault is ready, with its Inbox.';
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
