import { readFileSync } from 'node:fs';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

import {
  AccountsClient,
  BillingClient,
  GrantsClient,
  checkMosaicServer,
  createRecordStore,
  directFeedSource,
  MosaicError,
  RecordStoreSyncItems,
  obtainGoogleIdTokenWithCode,
  parseKeeping,
  serializeKeeping,
  ServerClient,
  ServerOfferClient,
  ServerPairing,
  ServerRemote,
  vaultFile,
  type CalendarFeedSource,
  type DevicePlatform,
  type DeviceProjects,
  type DeviceSession,
  type DeviceSessions,
  type PairingGuest,
  type PairingHost,
  type FetchLike,
  type Keeping,
  type MigrationReport,
  type PendingUploads,
  type RecordStore,
  type Remote,
  type ServerCheck,
  type VaultStore,
  dropboxFetch,
} from '@mosaic/core';
import { NodeVaultStore, openNodeSqlite } from '@mosaic/core/node';

import { listProjects } from './commands/project';
import { buildConfig, type GoogleClient } from './build-config';
import type { DiagramImages, DrawingImages, Renderer } from './drawings/drawing-assets';
import { loadRenderer } from './drawings/load-renderer';
import { seaDrawingAssets } from './drawings/sea-assets';
import { resolveDataDir } from './platform/data-dir';
import { DataFolderUnusableError } from './platform/errors';
import { authorizeThroughLoopback, GOOGLE_SIGN_IN_TIMEOUT_MS } from './platform/google-loopback';
import { defaultAddonEnvironment, loadKeyringAddon, type KeyringAddon } from './platform/keyring-addon';
import { chooseSecureStorage, KEY_FILE_OPT_IN, type SecureStorageChoice } from './platform/secure-storage';
import { createNodeNoteInput, type NoteInput } from './platform/note-input';
import { createNodeOutputFiles, type OutputFiles } from './platform/output-files';
import { openInBrowser } from './platform/open-url';
import { createNodeTerminal, type Terminal } from './platform/terminal';
import { version } from './version';

/** The CLI's data folder, opened: its database migrated (IR-13), its copy of the vault and its Trash area. */
export interface DataFolder {
  dataDir: string;
  store: RecordStore;
  vault: VaultStore;
  /** The Trash area (UC-50): `trash` in the data folder, beside the vault, where files in the Trash are kept by item. */
  trash: VaultStore;
  /** What opening it applied. */
  migration: MigrationReport;
  close(): void;
}

/** The server's account endpoints the CLI signs in with (UC-02, UC-03). */
export type SignInAccounts = Pick<
  AccountsClient,
  'signIn' | 'verifyTwoFactor' | 'resendTwoFactorCode' | 'signInWithGoogle'
>;

/** The server's registration endpoints (UC-01): an invitation checked, then the account registered with it. */
export type RegisterAccounts = Pick<AccountsClient, 'checkInvitation' | 'register'>;

/** The account's subscription on the server, and starting a checkout for a plan (UC-72). */
export type CliBilling = Pick<
  BillingClient,
  'read' | 'startCheckout' | 'previewChange' | 'changePlan' | 'keepPlan' | 'openPortal'
>;

/** The owner's grants (UC-77): granting a plan to an account, and removing it. */
export type CliGrants = Pick<GrantsClient, 'grant' | 'removeGrant'>;

/** The server's session endpoints the CLI renews its device session with (UC-05). */
export type SessionAccounts = Pick<AccountsClient, 'renewSession'>;

/** The access token a signed-in command's requests carry, renewed as they need (UC-05). */
export type SessionTokens = Pick<DeviceSessions, 'accessToken' | 'refused'>;

/**
 * The server's endpoints that need the CLI's device session: signing out (UC-06), the account (UC-07) and closing it
 * (UC-08).
 */
export type SignedInAccounts = Pick<AccountsClient, 'signOut' | 'account' | 'closeAccount'>;

/** The server's account endpoints the CLI resets a forgotten password with (UC-04). */
export type PasswordResetAccounts = Pick<AccountsClient, 'requestPasswordReset' | 'resetPassword'>;

/**
 * Obtains a Google ID token bound to `nonce` (UC-03): `show` gives the person the address to open in a browser, and
 * the token comes back through a loopback redirect.
 */
export type GoogleSignInSource = (nonce: string, show: (url: string) => void) => Promise<string>;

/** The environment variable that names the server instead of the build's default. */
export const SERVER_URL_OVERRIDE = 'MOSAIC_CLI_SERVER_URL';

/** A Mosaic server other than this CLI's, which the vault is moved to (UC-55): its endpoints, as the move reaches them. */
export interface OtherServer {
  /** Its sign-in and session endpoints: anonymous. */
  accounts: () => SignInAccounts & SessionAccounts;
  /** Its endpoints that carry a session there. */
  signedIn: (session: SessionTokens) => SignedInAccounts;
  /** It as the vault's remote, its requests carrying a session there. */
  vaultRemote: (session: SessionTokens) => Remote;
}

/** Mosaic's Dropbox app as this build reaches it (UC-57): its key, and the fetch the SDK sends its requests with. */
export interface CliDropbox {
  appKey: string;
  fetch: FetchLike;
}

/** What the commands reach the platform through, so their tests can stand in for it. */
export interface Services {
  readonly version: string;
  /**
   * The server: MOSAIC_CLI_SERVER_URL, or the one `mosaic init` kept (UC-54), or the build's default
   * (VITE_MOSAIC_API_URL), or null.
   */
  readonly serverUrl: string | null;
  /** How this CLI keeps the vault (UC-54): the answer `mosaic init` kept, or null before it. */
  readonly keeping: Keeping | null;
  /** Keeps the answer in the data folder, for the next commands. */
  keepKeeping(keeping: Keeping): Promise<void>;
  /**
   * The services as the next command would make them: the answer `keepKeeping` kept, and the server it names, read
   * again. `mosaic init` joins the vault through them once it kept where the data is (UC-70 step 2).
   */
  reload(): Services;
  /** Whether an address answers as a Mosaic server (UC-54 AF-03). */
  checkServer(address: string): Promise<ServerCheck>;
  /** The platform this device registers as. */
  readonly devicePlatform: DevicePlatform;
  /** The server's account endpoints, or null when there is no server. */
  readonly accounts: (() => SignInAccounts) | null;
  /** The server's registration endpoints (UC-01); null when there is no server. */
  readonly registration: (() => RegisterAccounts) | null;
  /** The server's password-reset endpoints, or null when there is no server. */
  readonly passwordReset: (() => PasswordResetAccounts) | null;
  /** The server's session endpoints, or null when there is no server. */
  readonly sessions: (() => SessionAccounts) | null;
  /** What the server offers (UC-71): its plans, or its limits; anonymous. Null when there is no server. */
  readonly serverOffer: (() => Pick<ServerOfferClient, 'read'>) | null;
  /**
   * The account's subscription, and starting a checkout for a plan (UC-72), its requests carrying the access token taken
   * from `session`; null when there is no server.
   */
  readonly billing: ((session: SessionTokens) => CliBilling) | null;
  /** The owner's grants (UC-77), with the access token taken from `session`; null when there is no server. */
  readonly grants: ((session: SessionTokens) => CliGrants) | null;
  /**
   * Opens an address in the system's browser (`xdg-open`, or Windows' URL handler), without waiting for it: the
   * checkout (UC-72 step 3) or the customer area (UC-74 step 1). Answers whether a browser could be started.
   */
  openUrl(url: string): Promise<boolean>;
  /**
   * The server's endpoints that carry the device session, its access token taken from `session`; null when there is
   * no server.
   */
  readonly signedIn: ((session: SessionTokens) => SignedInAccounts) | null;
  /**
   * The server as the vault's remote (UC-10), its requests carrying the access token taken from `session`; null when
   * there is no server.
   */
  readonly vaultRemote: ((session: SessionTokens) => Remote) | null;
  /**
   * The server's pairing endpoints as the device adding another reaches them (UC-11), with the access token taken from
   * `session`; null when there is no server.
   */
  readonly pairingHost: ((session: SessionTokens) => PairingHost) | null;
  /** The Mosaic server at an address checked first (UC-55): the one a vault is moved to. */
  readonly serverAt: (address: string) => OtherServer;
  /** The projects of the vault on this device, which an agent device is paired with (UC-11 AF-07). */
  readonly projects: DeviceProjects;
  /** The server's pairing endpoints as a new device reaches them (UC-11): anonymous. Null when there is no server. */
  readonly pairingGuest: (() => PairingGuest) | null;
  /**
   * The server as the vault's remote for a device that just paired (UC-11), its requests carrying the access token of
   * the session the claim answered; null when there is no server.
   */
  readonly pairedRemote: ((session: DeviceSession) => Remote) | null;
  /** Waits `ms` milliseconds, between a new device's claims (UC-11); tests pass one that does not wait. */
  readonly wait: (ms: number) => Promise<void>;
  /** The changes waiting to upload, which signing out warns about (UC-06 AF-01): those in the data folder (UC-15). */
  readonly pendingUploads: PendingUploads;
  /** Google sign-in with the build's desktop client, or null when the build has none. */
  readonly google: GoogleSignInSource | null;
  /** Dropbox with the build's app key (UC-57), or null when the build names none: Dropbox is not configured in it. */
  readonly dropbox: CliDropbox | null;
  /** Standard input: a person to ask, or data. */
  readonly terminal: Terminal;
  /** Where `mosaic note edit` takes a note's text from: the editor, a file or standard input (UC-19 AF-03). */
  readonly noteInput: NoteInput;
  /** What `mosaic drawing export` draws a drawing's image with (UC-27). */
  readonly drawingImages: DrawingImages;
  /** What `mosaic diagram export` draws a note's Mermaid diagrams as images with (UC-27, FR-DG-07). */
  readonly diagramImages: DiagramImages;
  /** Where `mosaic drawing export` writes the image, on this computer. */
  readonly outputFiles: OutputFiles;
  /**
   * Where the subscribed calendars' feeds come from (UC-43): fetched directly from their providers, within the same
   * bounds as the server's pass-through.
   */
  readonly feedSource: () => CalendarFeedSource;
  openDataFolder(): Promise<DataFolder>;
  chooseSecureStorage(warn: (code: string, message: string) => void): Promise<SecureStorageChoice>;
  /**
   * A folder on this computer that a vault syncs through (UC-56), as a store of its files: never made, so one that is
   * gone stays gone (AF-03).
   */
  folderFiles(path: string): VaultStore;
  /**
   * The absolute path of the folder `typed` names, from the working folder, its links resolved up to the nearest folder
   * that exists: a folder not made yet is opened, and found missing, after the check against the vault folder.
   */
  resolveFolder(typed: string): Promise<string>;
  /** The CLI's vault folder, which a remote folder is never inside or around (UC-56 step 1), its links resolved. */
  vaultFolderPath(): Promise<string>;
}

export interface NodeServicesOptions {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  homedir: string;
  loadAddon?: () => Promise<KeyringAddon>;
  terminal?: Terminal;
  /** How the CLI reaches the server and Google: Node's fetch by default. */
  fetch?: FetchLike;
  /** Google's desktop client: the build's by default. */
  googleClient?: GoogleClient | null;
  /** Dropbox's app key and a test build's fake: the build's by default. */
  dropbox?: { appKey: string | null; testApiUrl: string | null };
  /** The working folder: the process's by default. */
  cwd?: () => string;
}

/** The file in the data folder that holds how this CLI keeps the vault (UC-54). */
export const KEEPING_FILE = 'keeping.json';

/** The answer kept in `file`; null when there is none, or none this version reads. */
function keptIn(file: string): Keeping | null {
  try {
    return parseKeeping(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function createNodeServices(options: NodeServicesOptions): Services {
  const dataDir = () => resolveDataDir(options);
  const loadAddon = options.loadAddon ?? (() => loadKeyringAddon(defaultAddonEnvironment()));
  const keepingFile = () => join(dataDir(), KEEPING_FILE);
  const keeping = keptIn(keepingFile());
  const override = options.env[SERVER_URL_OVERRIDE]?.trim() ?? '';
  const serverUrl = override !== '' ? override : keeping?.kind === 'server' ? keeping.url : buildConfig.serverUrl;
  let accounts: AccountsClient | undefined;
  // A refused address throws here, and the command reports it.
  const accountsClient =
    serverUrl === null
      ? null
      : () => (accounts ??= new AccountsClient(new ServerClient({ baseUrl: serverUrl, fetch: options.fetch })));
  const googleClient = options.googleClient === undefined ? buildConfig.googleClient : options.googleClient;
  const fetch: FetchLike = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const dropboxBuild = options.dropbox ?? {
    appKey: buildConfig.dropboxAppKey,
    testApiUrl: buildConfig.dropboxTestApiUrl,
  };
  let renderer: Renderer | undefined;
  // A client of its own for each use: its requests carry the access token, renewed with the anonymous client's renewal.
  const authenticated = (baseUrl: string, session: SessionTokens) =>
    new ServerClient({
      baseUrl,
      fetch: options.fetch,
      accessToken: () => session.accessToken(),
      renewAccessToken: (refused) => session.refused(refused),
    });

  const services: Services = {
    version,
    serverUrl,
    keeping,
    async keepKeeping(answer) {
      const folder = dataDir();
      try {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await writeFile(keepingFile(), `${serializeKeeping(answer)}\n`, { mode: 0o600 });
      } catch (error) {
        throw new DataFolderUnusableError(folder, { cause: error });
      }
    },
    reload: () => createNodeServices(options),
    checkServer: (address) => checkMosaicServer(address, { fetch: options.fetch }),
    devicePlatform: options.platform === 'win32' ? 'Windows' : 'Linux',
    accounts: accountsClient,
    registration: accountsClient,
    passwordReset: accountsClient,
    sessions: accountsClient,
    serverOffer:
      serverUrl === null
        ? null
        : () => new ServerOfferClient(new ServerClient({ baseUrl: serverUrl, fetch: options.fetch })),
    billing: serverUrl === null ? null : (session) => new BillingClient(authenticated(serverUrl, session)),
    grants: serverUrl === null ? null : (session) => new GrantsClient(authenticated(serverUrl, session)),
    openUrl: (url) => openInBrowser(url, options.platform),
    signedIn: serverUrl === null ? null : (session) => new AccountsClient(authenticated(serverUrl, session)),
    vaultRemote: serverUrl === null ? null : (session) => new ServerRemote(authenticated(serverUrl, session)),
    pairingHost: serverUrl === null ? null : (session) => new ServerPairing(authenticated(serverUrl, session)),
    serverAt: (address) => {
      let anonymous: AccountsClient | undefined;
      return {
        accounts: () =>
          (anonymous ??= new AccountsClient(new ServerClient({ baseUrl: address, fetch: options.fetch }))),
        signedIn: (session) => new AccountsClient(authenticated(address, session)),
        vaultRemote: (session) => new ServerRemote(authenticated(address, session)),
      };
    },
    // The vault's projects, as `mosaic project list` reads them after a sync (UC-11 AF-07).
    projects: {
      list: async () => (await listProjects(services, () => undefined)).projects.map((project) => project.id),
    },
    pairingGuest:
      serverUrl === null
        ? null
        : () => new ServerPairing(new ServerClient({ baseUrl: serverUrl, fetch: options.fetch })),
    pairedRemote:
      serverUrl === null
        ? null
        : (session) =>
            new ServerRemote(
              new ServerClient({
                baseUrl: serverUrl,
                fetch: options.fetch,
                accessToken: () => Promise.resolve(session.accessToken),
              }),
            ),
    wait: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
    // The changes waiting in the data folder's sync records (UC-15), which signing out warns about (UC-06 AF-01). A data
    // folder that cannot be opened holds none.
    pendingUploads: {
      count: async () => {
        let folder;
        try {
          folder = await services.openDataFolder();
        } catch {
          return 0;
        }
        try {
          return await new RecordStoreSyncItems(folder.store, {
            vault: folder.vault,
            trash: folder.trash,
          }).countPending();
        } finally {
          folder.close();
        }
      },
    },
    // Dropbox's requests go to Dropbox, or, in a test build, to the suite's fake on this computer.
    dropbox:
      dropboxBuild.appKey === null
        ? null
        : { appKey: dropboxBuild.appKey, fetch: dropboxFetch(fetch, dropboxBuild.testApiUrl) },
    google:
      googleClient === null
        ? null
        : (nonce, show) =>
            obtainGoogleIdTokenWithCode({
              ...googleClient,
              nonce,
              fetch,
              authorize: (url) => authorizeThroughLoopback(url, { show, timeoutMs: GOOGLE_SIGN_IN_TIMEOUT_MS }),
            }),
    terminal: options.terminal ?? createNodeTerminal(),
    noteInput: createNodeNoteInput({ env: options.env, platform: options.platform }),
    drawingImages: {
      // The renderer, with jsdom, Excalidraw and resvg, is loaded by this command alone (src/drawings/load-renderer.ts).
      render(scene, format) {
        renderer ??= loadRenderer();
        return renderer.renderDrawing(scene, format, seaDrawingAssets());
      },
    },
    diagramImages: {
      // Pele, which draws Mermaid diagrams, is in the same renderer: only these two commands load it.
      render(text, format) {
        renderer ??= loadRenderer();
        return renderer.renderDiagram(text, format, seaDrawingAssets());
      },
    },
    outputFiles: createNodeOutputFiles({ cwd: options.cwd ?? (() => process.cwd()) }),
    feedSource: () => directFeedSource({ fetch }),

    async openDataFolder() {
      const folder = dataDir();
      let sqlite;
      try {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        sqlite = openNodeSqlite(join(folder, 'mosaic.db'));
      } catch (error) {
        throw new DataFolderUnusableError(folder, { cause: error });
      }
      const store = createRecordStore(sqlite.executor);
      let migration: MigrationReport;
      try {
        migration = await store.migrate();
      } catch (error) {
        sqlite.close();
        throw error instanceof MosaicError ? error : new DataFolderUnusableError(folder, { cause: error });
      }
      // The vault folder is made while nothing of it is indexed, and not again once it held files: one that went is the
      // User's to put back (UC-17 AF-03), never one to fill anew, which would read as every other file deleted.
      const vaultFolder = join(folder, 'vault');
      try {
        if ((await store.db.select({ path: vaultFile.path }).from(vaultFile).limit(1)).length === 0) {
          await mkdir(vaultFolder, { recursive: true });
        }
      } catch (error) {
        sqlite.close();
        throw new DataFolderUnusableError(folder, { cause: error });
      }
      return {
        dataDir: folder,
        store,
        vault: new NodeVaultStore(vaultFolder, { makesRoot: false }),
        trash: new NodeVaultStore(join(folder, 'trash')),
        migration,
        close: () => {
          sqlite.close();
        },
      };
    },

    folderFiles: (path) => new NodeVaultStore(path, { makesRoot: false }),
    async resolveFolder(typed) {
      const absolute = resolve((options.cwd ?? (() => process.cwd()))(), typed);
      // Links followed up to the nearest folder that exists: one not made yet is still checked against the vault
      // folder, then found missing when it is opened (UC-56 AF-03).
      const rest: string[] = [];
      let folder = absolute;
      for (;;) {
        try {
          return join(await realpath(folder), ...rest);
        } catch {
          const parent = dirname(folder);
          if (parent === folder) {
            return absolute;
          }
          rest.unshift(basename(folder));
          folder = parent;
        }
      }
    },
    async vaultFolderPath() {
      const folder = join(dataDir(), 'vault');
      return realpath(folder).catch(() => resolve(folder));
    },

    chooseSecureStorage(warn) {
      return chooseSecureStorage({
        loadAddon,
        keyFilePath: join(dataDir(), 'keys.json'),
        allowKeyFile: options.env[KEY_FILE_OPT_IN] === '1',
        warn,
      });
    },
  };
  return services;
}
