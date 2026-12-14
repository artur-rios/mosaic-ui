import {
  beginDropboxSignIn,
  disconnectDropbox,
  DropboxClient,
  DropboxNotConfiguredError,
  DropboxRemote,
  DropboxSignInFailedError,
  FolderPairing,
  finishDropboxSignIn,
  folderSelf,
  MosaicError,
  SecureDropboxTokens,
  type DropboxAttempt,
  type SecureStorage,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import type { CliDropbox, Services } from '../services';
import { CLI_PROGRAM, cliFolderDevice } from './folder';

// The CLI's side of a vault synced through Dropbox (UC-57): connecting it with OAuth 2.0 and PKCE, the person opening the
// address the CLI prints and pasting the code Dropbox shows (no redirect reaches a terminal), the tokens kept in the
// keychain beside the vault's keys; then the folder remote's logic over Mosaic's app folder there, as for a folder.

type Warn = (code: string, message: string) => void;

/** Where a connection waits for its code between two commands (`--dropbox-code`): its PKCE verifier, in the keychain. */
export const DROPBOX_ATTEMPT_SECRET = 'mosaic.dropbox.attempt';

/** The vault syncs through Dropbox: what reaches a server does not apply; moving it is `mosaic move` (UC-55). */
export class KeptInDropboxError extends MosaicError {
  constructor(what: string) {
    super(
      'kept-in-dropbox',
      `This CLI syncs its vault through Dropbox: ${what}. Move it to a server with \`mosaic move --keep server\`.`,
    );
  }
}

/** Dropbox as this build reaches it: DropboxNotConfiguredError in a build without the app key. */
export function requireDropbox(services: Services): CliDropbox {
  if (services.dropbox === null) {
    throw new DropboxNotConfiguredError();
  }
  return services.dropbox;
}

/** The tokens connecting this CLI to Dropbox, in `storage`. */
export function dropboxTokens(storage: SecureStorage): SecureDropboxTokens {
  return new SecureDropboxTokens(() => Promise.resolve(storage));
}

export interface OpenedDropbox {
  client: DropboxClient;
  remote: DropboxRemote;
  pairing: FolderPairing;
}

/**
 * Mosaic's app folder in Dropbox as the vault's remote, this CLI its device under the identifier it keeps (or
 * `identifier`, during a move into it). `joined`: whether it syncs there already, so an app folder found without its
 * vault is unreachable rather than empty.
 */
export function openDropbox(
  services: Services,
  storage: SecureStorage,
  options: { joined?: boolean; identifier?: () => Promise<string | null> } = {},
): OpenedDropbox {
  const dropbox = requireDropbox(services);
  const client = new DropboxClient({ appKey: dropbox.appKey, tokens: dropboxTokens(storage), fetch: dropbox.fetch });
  const remote = new DropboxRemote(client, {
    program: CLI_PROGRAM,
    expectsVault: options.joined ?? true,
    self: folderSelf(
      () => Promise.resolve(storage),
      () => cliFolderDevice(services),
      options.identifier,
    ),
  });
  return { client, remote, pairing: new FolderPairing(remote.dropboxFiles, remote) };
}

/** What connecting Dropbox answered: connected, or the address to open and the command that takes its code. */
export type DropboxConnection = { connected: true } | { connected: false; url: string };

function isAttempt(value: unknown): value is DropboxAttempt {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { verifier, state, redirectUri } = value as Record<string, unknown>;
  return typeof verifier === 'string' && state === null && redirectUri === null;
}

/**
 * Connects this CLI to Dropbox (UC-57 step 1). With `code`, the code Dropbox showed for the connection started before
 * is exchanged for the tokens. Otherwise a new connection starts: its address is printed, and at a terminal the code is
 * asked for; with --no-input or without one, the address is answered, and `--dropbox-code` takes the code next.
 */
export async function connectDropbox(
  services: Services,
  storage: SecureStorage,
  options: { code?: string; input: boolean },
  warn: Warn,
): Promise<DropboxConnection> {
  const dropbox = requireDropbox(services);
  const finish = async (attempt: DropboxAttempt, code: string) => {
    await finishDropboxSignIn({
      appKey: dropbox.appKey,
      fetch: dropbox.fetch,
      attempt,
      code,
      tokens: dropboxTokens(storage),
    });
    await storage.delete(DROPBOX_ATTEMPT_SECRET);
  };
  const typed = options.code?.trim();
  if (typed !== undefined) {
    if (typed === '') {
      throw new UsageError('The Dropbox code is empty: paste the code Dropbox showed.');
    }
    const kept = await storage.get(DROPBOX_ATTEMPT_SECRET);
    let attempt: unknown;
    try {
      attempt = kept === null ? null : JSON.parse(kept);
    } catch {
      attempt = null;
    }
    if (!isAttempt(attempt)) {
      throw new DropboxSignInFailedError();
    }
    await finish(attempt, typed);
    return { connected: true };
  }
  const { url, attempt } = await beginDropboxSignIn({ appKey: dropbox.appKey, redirectUri: null });
  await storage.set(DROPBOX_ATTEMPT_SECRET, JSON.stringify(attempt));
  warn(
    'dropbox-connect',
    `Open this address in a browser, allow Mosaic into its own folder in your Dropbox, and copy the code Dropbox shows:\n${url}`,
  );
  if (!options.input || !services.terminal.interactive) {
    return { connected: false, url };
  }
  const code = (await services.terminal.ask('Code from Dropbox: ')).trim();
  if (code === '') {
    throw new UsageError('The Dropbox code is empty: paste the code Dropbox showed.');
  }
  await finish(attempt, code);
  return { connected: true };
}

/** Whether this CLI holds Dropbox's tokens. */
export async function dropboxConnected(storage: SecureStorage): Promise<boolean> {
  return (await dropboxTokens(storage).load()) !== null;
}

/** `mosaic dropbox connect --json`'s shape: connected, or the address to open and the command to finish with. */
export interface DropboxConnectReport {
  connected: boolean;
  /** The address to open, when the code is taken by the next command. */
  url?: string;
  next: string[];
}

/** `mosaic dropbox connect` (UC-57 AF-03, AF-04): connects this CLI to Dropbox, or again after it was disconnected. */
export async function dropboxConnect(
  services: Services,
  options: { code?: string; input: boolean },
  warn: Warn,
): Promise<DropboxConnectReport> {
  requireDropbox(services);
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  const connection = await connectDropbox(services, storage, options, warn);
  return connection.connected
    ? { connected: true, next: [] }
    : { connected: false, url: connection.url, next: ['mosaic dropbox connect --code <code>'] };
}

export function formatDropboxConnect(report: DropboxConnectReport): string {
  return report.connected
    ? 'Dropbox is connected: the next command syncs through it.'
    : 'Run `mosaic dropbox connect --code <code>` with the code Dropbox shows.';
}

/** `mosaic dropbox disconnect --json`'s shape: whether Dropbox revoked the access. */
export interface DropboxDisconnectReport {
  revoked: boolean;
}

/**
 * `mosaic dropbox disconnect` (UC-57 AF-04, FR-RM-07): the tokens are revoked when Dropbox answers, and removed from
 * this computer in any case. The vault stays here, unsynced, until `mosaic dropbox connect`.
 */
export async function dropboxDisconnect(services: Services, warn: Warn): Promise<DropboxDisconnectReport> {
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  const tokens = dropboxTokens(storage);
  await storage.delete(DROPBOX_ATTEMPT_SECRET);
  if (services.dropbox === null) {
    await tokens.clear();
    return { revoked: false };
  }
  const { client } = openDropbox(services, storage);
  return { revoked: await disconnectDropbox(client, tokens) };
}

export function formatDropboxDisconnect(report: DropboxDisconnectReport): string {
  const kept = 'The vault stays on this computer, unsynced, until you run `mosaic dropbox connect`.';
  return report.revoked
    ? `Dropbox is disconnected: this computer no longer reaches it. ${kept}`
    : `Dropbox could not be reached to revoke the access, but this computer forgot it. ${kept} You can remove Mosaic from the apps connected in your Dropbox account.`;
}
