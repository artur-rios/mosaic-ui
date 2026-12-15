import {
  ANOTHER_DEVICE,
  AccountsClient,
  BillingClient,
  ServerOfferClient,
  AccountView,
  AddDevice,
  AgentKeyStore,
  AgentProjects,
  Calendar,
  CalendarSubscriptions,
  CloseAccount,
  createDeviceVault,
  createRecordStore,
  createServerLiveConnection,
  DeviceManagement,
  DriveNotConnectedError,
  DropboxClient,
  DropboxFiles,
  DropboxRemote,
  FolderPairing,
  FolderRemote,
  folderSelf,
  DeviceSessions,
  DeviceSessionStore,
  LocalDeviceStore,
  directFeedSource,
  Events,
  InAppReminders,
  InAppSessionAlarm,
  Comments,
  HistoryReview,
  VaultTrash,
  ItemHistory,
  joinProjectWorkItems,
  Milestones,
  JoinByPairing,
  KeyReplacer,
  NoteIndex,
  LiveSignOut,
  VaultScan,
  loadOrCreateDeviceKeys,
  Notes,
  noPendingUploads,
  noServerFeedSource,
  passThroughFeedSource,
  NOTIFIED_REMINDERS_KEY,
  NOTIFIED_SESSION_END_KEY,
  PomodoroSessions,
  ProjectContentKeys,
  Projects,
  ProjectViews,
  recordStoreLastViews,
  recordStoreRoadmapPlaces,
  Today,
  WorkItems,
  RecordStoreContentKeyUploads,
  DeletedVaultRecord,
  MovedVaultRecord,
  RecordStoreSyncItems,
  RecordStoreAccountCache,
  RecordStoreCalendarFeeds,
  RecordStorePomodoroNotices,
  RecordStoreReminderMemory,
  removeDeviceData,
  SCHEDULED_REMINDERS_KEY,
  SCHEDULED_SESSION_END_KEY,
  ServerClient,
  ServerPairing,
  ServerRemote,
  SignOut,
  storedKeyRing,
  storedSigningDevice,
  SyncEngine,
  SystemReminders,
  SystemSessionAlarm,
  syncHandOff,
  VaultInbox,
  VaultKeptOnDeviceError,
  VaultCreation,
  VaultKeyStore,
  VaultUnlock,
  VaultPassphraseChange,
  VaultRecovery,
  watchedVault,
  type AccountCache,
  type Argon2idLimits,
  type DeviceProjects,
  type DeviceKeys,
  type ExclusiveLock,
  type FetchLike,
  type Keeping,
  type LiveConnection,
  type Notifier,
  type PendingUploads,
  type RecordStore,
  type ReminderScheduler,
  type SecureStorage,
  type SessionEndReason,
  type SqlExecutor,
  type VaultStore,
} from '@mosaic/core';

import type { ProjectChoices } from '../stores/devices-store';
import type { VaultFolderPicker } from '../stores/keeping-store';
import {
  AppDropbox,
  createDropboxConnector,
  dropboxClient,
  dropboxSetup,
  type DropboxAuthorization,
  type DropboxConnector,
} from './dropbox-connector';
import type { RemoteFolders } from './remote-folders';
import { AppMovedVault, AppVaultMove, type VaultMoveParts } from './vault-move';
import type { Updater } from '../stores/update-store';
import type { BuildConfig } from './build-config';
import type { CheckoutOpener } from './checkout';
import type { PlatformKind } from './detect';
import { describeDevice } from './device';
import type { GoogleClients, GoogleIdentity } from './google-identity';

/** How a vault kept on the device names the device itself (UC-54). */
export { THIS_DEVICE } from '@mosaic/core';

/** How long after a change of the vault folder the note index takes it in: changes close together go as one. */
const NOTE_INDEX_DELAY_MS = 50;

/** A file the app made, to save outside the vault (UC-27 step 2): its name, its bytes and their media type. */
export interface FileToSave {
  name: string;
  bytes: Uint8Array;
  mediaType: string;
}

/** What a platform supplies to the composition root: its own implementations of the core's interfaces (IR-12). */
export interface PlatformAdapters {
  kind: PlatformKind;
  /** How the app reaches a server: the browser's fetch by default. */
  fetch?: FetchLike;
  openSqlExecutor: () => Promise<SqlExecutor>;
  openVaultStore: () => Promise<VaultStore>;
  /**
   * Opens the device's Trash area (UC-50): a folder of the app's own, outside the vault folder, where the files of notes,
   * drawings and attachments in the Trash are kept by item, out of reach of other apps and the note index.
   */
  openTrashStore: () => Promise<VaultStore>;
  openSecureStorage: () => Promise<SecureStorage>;
  /**
   * Choosing the vault folder (UC-54 step 2, FR-VK-06): the installed apps'; none on the web, whose vault is in the
   * browser's storage (OPFS).
   */
  vaultFolders?: VaultFolderPicker;
  /** The folder the vault syncs through (UC-56): the Windows and Linux apps' only (FR-RM-02). */
  remoteFolders?: RemoteFolders;
  /** How the platform sends the person to Dropbox's page to connect it (UC-57): a redirect, or the shell's loopback. */
  dropboxAuthorization?: DropboxAuthorization;
  notifier: Notifier;
  /**
   * Where the system shows the events' reminders at their time while the app is closed (UC-41: Android); elsewhere the
   * app notifies them while it runs.
   */
  reminderScheduler?: ReminderScheduler;
  /** The installed app's updater, where it has one (Windows and Linux). */
  updater?: Updater;
  /** How the platform signs in to Google (UC-03), with the clients the build names; null when it names none for it. */
  googleIdentity?: (clients: GoogleClients) => GoogleIdentity | null;
  /**
   * Serializes the device session's renewals with the app's other windows (UC-05), where it has several (the
   * browser's tabs); none where the app has one window.
   */
  sessionLock?: ExclusiveLock;
  /**
   * Opens a file of the vault with the system (UC-23 AF-03): in its app on Windows, Linux and Android, as a download on
   * the web.
   */
  openVaultFile?: (vault: VaultStore, path: string) => Promise<void>;
  /**
   * Saves a file the app made where the User chooses (UC-27 steps 2 and 3): the system's save dialog in the installed
   * apps, a download on the web. Answers false when the User cancelled.
   */
  saveFile?: (file: FileToSave) => Promise<boolean>;
  /**
   * Opens Paddle's checkout (UC-72 step 3): a tab of the browser on the web, the system's browser in the installed apps.
   * Absent where no checkout can be opened.
   */
  checkout?: CheckoutOpener;
  /**
   * Opens Paddle's customer portal (UC-74 step 1), as a checkout opens. Absent where none can be opened.
   */
  portal?: CheckoutOpener;
  /**
   * Opens Paddle's buyer support site, where a refund is asked (UC-74 AF-02), answering whether it opened: the installed
   * apps' system browser. Absent on the web, where it is a plain link.
   */
  buyerSupport?: () => Promise<boolean>;
}

/**
 * The events' reminders on this device (UC-41, FR-CA-04): scheduled with the system on Android, notified while the app
 * runs elsewhere, each at most once.
 */
export interface EventReminders {
  /** The device is signed in: notifies the reminders missed in the last 15 minutes, or schedules them, and waits. */
  start(): Promise<void>;
  /** The events changed, here or synced in: the reminders are decided again. */
  changed(): Promise<void>;
  /** The device is signed out: nothing more is notified. */
  stop(): void;
}

/**
 * The notification of a Pomodoro session's end on this device (UC-45, FR-PO-04): an exact alarm with the system on
 * Android, notified while the app runs elsewhere.
 */
export type SessionAlarm = EventReminders;

/** Everything the screens and stores reach the platform and the remotes through, made once at start. */
export interface AppServices {
  readonly version: string;
  readonly platform: PlatformKind;
  /**
   * How this device keeps the vault (UC-54): on the device only, or through a Mosaic server at the address chosen, the
   * build's by default; null when there is no answer and no server to keep it through.
   */
  readonly keeping: Keeping | null;
  /** The server's address: the one chosen (UC-54), the build's by default; null on a vault kept on the device. */
  readonly serverUrl: string | null;
  /**
   * Keeps the vault on this device (UC-54 step 3, step 5, FR-VK-23): the device's key pairs and the vault's keys in
   * secure storage, with no passphrase, and the Inbox with its columns and Board view (FR-PJ-03, FR-PJ-04, FR-VW-02);
   * nothing more on a device that keeps it already. Null unless the vault is kept on the device.
   */
  readonly openDeviceVault: (() => Promise<void>) | null;
  /** The vault folder now, as the User reads it (UC-54 step 2, AF-04); null on the web, whose vault is in the browser. */
  readonly vaultFolder: (() => Promise<string>) | null;
  /**
   * The configured server's remote, made on first use; InvalidServerAddressError when the address is not an
   * HTTPS URL. Null when no server is configured.
   */
  readonly server: (() => ServerRemote) | null;
  /** The configured server's account endpoints (UC-01 onwards), on the same client; null without a server. */
  readonly accounts: (() => AccountsClient) | null;
  /**
   * What the server the vault is kept through offers (UC-71): its plans, or its limits; anonymous, on the same client.
   * Null without a server: a vault kept on the device, a folder or a drive has no plans.
   */
  readonly serverOffer: (() => ServerOfferClient) | null;
  /**
   * The account's subscription on the server the vault is kept through, and starting a checkout for a plan (UC-72), on
   * the same client with the device session. Null without a server.
   */
  readonly billing: (() => BillingClient) | null;
  /** Prepares where Paddle's checkout shows (UC-72 step 3); null where the platform opens none. */
  readonly openCheckout: CheckoutOpener | null;
  /** Prepares where Paddle's customer portal shows (UC-74 step 1); null where the platform opens none. */
  readonly openPortal: CheckoutOpener | null;
  /** Opens Paddle's buyer support site (UC-74 AF-02); null where it is a plain link, as on the web. */
  readonly openBuyerSupport: (() => Promise<boolean>) | null;
  /**
   * How this platform obtains a Google ID token (UC-03); null without a server, or when the build names no Google
   * client for this platform: Google sign-in is then not offered.
   */
  readonly googleIdentity: GoogleIdentity | null;
  /** The device's records, opened and brought up to date (IR-13) the first time they are asked for. */
  readonly recordStore: () => Promise<RecordStore>;
  /**
   * The account's details as the account screen shows them (UC-07): from the server with the device session, or,
   * offline, the ones kept in the device's records (AF-01). One view for the app, whose item limit the notes check a
   * file against before copying it (UC-23 AF-01). Null without a server.
   */
  readonly account: (() => AccountView) | null;
  readonly vaultStore: () => Promise<VaultStore>;
  readonly secureStorage: () => Promise<SecureStorage>;
  /** This device's keys, kept in secure storage and made the first time they are asked for. */
  readonly deviceKeys: () => Promise<DeviceKeys>;
  /** The device session, kept in secure storage. */
  readonly deviceSessions: () => Promise<DeviceSessionStore>;
  /**
   * The device session as the server's requests use it (UC-05): their access token, renewed when it is about to
   * expire or the server refuses it. Null without a server.
   */
  readonly session: (() => DeviceSessions) | null;
  /**
   * Registers `listener`, told why when the session is found ended after the stored session, the device's keys and the
   * account details it kept are removed: a renewal found it ended (UC-05 AF-01, AF-02), or the server said so live
   * because another device removed this one (UC-14 step 5) or closed the account (UC-08 step 5); answers what
   * unregisters it.
   */
  readonly onSessionEnded: (listener: (reason: SessionEndReason) => void) => () => void;
  /**
   * Keeps the live connection to the configured server's sync hub while the device is signed in, and signs the device
   * out when the server says so (UC-14 step 5, UC-08 step 5). One per app; null without a server.
   */
  readonly liveSignOut: (() => LiveSignOut) | null;
  /**
   * The live connection to the configured server's sync hub, which `liveSignOut` starts and stops and sync listens to
   * (UC-15 step 3): SignalR's own in the browser, long polling through the platform's fetch in the installed apps, whose
   * content security policy admits no other connection. Null without a server.
   */
  readonly live: (() => LiveConnection) | null;
  /**
   * Syncing the vault's items with the configured server or through the folder kept (UC-15, UC-56): the changes saved on
   * the device, encrypted, signed and uploaded, and the other devices' downloaded, checked and merged. Null without a
   * remote, and on a vault kept on this device, whose engine never reaches one.
   */
  readonly sync: SyncEngine | null;
  /**
   * The folder on this computer the vault syncs through (UC-56): its path, and a watcher of the other programs' changes
   * in it, which answers what stops it. Null unless the vault is kept through a folder.
   */
  readonly remoteFolder: { path: string; watch: (onChange: () => void) => Promise<() => void> } | null;
  /**
   * Dropbox as the vault syncs through it (UC-57): its long poll of Mosaic's app folder, and connecting and
   * disconnecting this device. Null unless the vault is kept through Dropbox.
   */
  readonly dropbox: AppDropbox | null;
  /**
   * Connecting Dropbox (UC-57 step 1), for the first-open question, a move and connecting again: null when the build
   * names no app key (VITE_DROPBOX_APP_KEY), which offers Dropbox as not configured in this build.
   */
  readonly dropboxConnector: DropboxConnector | null;
  /**
   * The vault's notes (UC-18): the vault folder's file tree, creating a note, blank or from a template, and its text. A
   * note syncs as an item, so there are none without a server, until UC-54 lets a vault be kept on the device.
   */
  readonly notes: (() => Notes) | null;
  /**
   * Picking up other apps' changes to the vault folder (UC-17): on the installed apps, whose folder other apps reach;
   * null in the browser, whose vault no other app reaches, and without notes.
   */
  readonly vaultScan: Pick<VaultScan, 'scan' | 'rebuild' | 'onScanned'> | null;
  /** The browser's rebuild of the index (UC-17 AF-01, FR-NO-19): the note index from the files it holds. */
  readonly rebuildNoteIndex: (() => Promise<void>) | null;
  /** UC-54's chooser of the vault folder, asked again when the folder went (UC-17 AF-03); null in the browser. */
  readonly vaultFolders: VaultFolderPicker | null;
  /**
   * The vault's projects (UC-28): the list, a project's board and creating a project with its own content key. A project
   * syncs as items, so there are none without a server, until UC-54 lets a vault be kept on the device.
   */
  readonly projects: (() => Projects) | null;
  /**
   * The projects' work items (UC-32): creating a task in a normal project or the Inbox, and the tasks of a board. Plugged
   * into the projects, whose boards and deletions hold them; none without a server, as projects.
   */
  readonly workItems: (() => WorkItems) | null;
  /**
   * The issues' threads (UC-64): writing, editing and deleting comments, each the writing device's, its name and kind
   * from the device list. None without a server, as the work items.
   */
  readonly comments: (() => Comments) | null;
  /**
   * The issue projects' milestones (UC-65): listed with their progress, created, edited, closed, reopened and deleted.
   * None without a server, as the work items.
   */
  readonly milestones: (() => Milestones) | null;
  /**
   * The vault's history (UC-69): an item's history and a device's changes, and undoing a change through the item's own
   * write path. None without a server, as the work items.
   */
  readonly history: (() => HistoryReview) | null;
  /**
   * The projects' views (UC-66): listed, added, renamed, given another type, filtered, sorted, grouped and deleted, the
   * one each project was last shown in kept on this device. None without a server, as the work items.
   */
  readonly views: (() => ProjectViews) | null;
  /**
   * The Today dashboard's lists (UC-38): the work items due today or overdue, those planned for today and the
   * suggestions (UC-39), and the recent and pinned notes. None without a server, as the projects and the notes.
   */
  readonly today: (() => Today) | null;
  /**
   * The calendar's entries (UC-40): the work items with a due date and Mosaic's events' occurrences (UC-41), by day; the
   * subscribed calendars' with UC-43. None without a server, as the projects.
   */
  readonly calendar: (() => Calendar) | null;
  /**
   * The vault's subscribed calendars (UC-43), synced as items, and their feeds, cached on this device alone: none
   * without a server, as the events.
   */
  readonly subscriptions: (() => CalendarSubscriptions) | null;
  /**
   * Where this device fetches the subscribed calendars' feeds (FR-CA-09, FR-CA-12): itself (`direct`, the installed
   * apps), through the server's pass-through (`server`, the web version, which says so before subscribing), or
   * nowhere (`none`, the web version without a server, AF-06).
   */
  readonly calendarFeeds: 'direct' | 'server' | 'none';
  /** Mosaic's events (UC-41): synced as items, so none without a server, as the projects. */
  readonly events: (() => Events) | null;
  /** The events' reminders on this device (UC-41); none without events. */
  readonly reminders: EventReminders | null;
  /** The vault's Pomodoro sessions (UC-45); none without a vault to sync. */
  readonly pomodoro: (() => PomodoroSessions) | null;
  /** The notification of a session's end on this device (UC-45); none without Pomodoro. */
  readonly sessionAlarm: SessionAlarm | null;
  /** Opens the vault's file at `path` with the system (UC-23 AF-03); null where the platform cannot. */
  readonly openFile: ((path: string) => Promise<void>) | null;
  /**
   * Saves a file the app made where the User chooses (UC-27 step 2), answering false when they cancelled; null where the
   * platform cannot.
   */
  readonly saveFile: ((file: FileToSave) => Promise<boolean>) | null;
  /**
   * Managing the account's devices (UC-14) on the configured server: the list, and removing another device. Null without
   * a server, until a folder or a drive carries a signed device list (UC-56 to UC-58).
   */
  readonly deviceManagement: (() => DeviceManagement) | null;
  /**
   * Replacing the keys a removed device held (UC-59): after a removal, and at start or unlock when keys are due. Null
   * for a vault kept on the device, and where there is no sync.
   */
  readonly keyReplacement: (() => KeyReplacer) | null;
  /**
   * Changing an agent device's projects (UC-60) from this full device, on the server, a folder or Dropbox: a project
   * taken away has its key replaced at once. Null where devices are not managed, or keys not replaced.
   */
  readonly agentProjects: (() => AgentProjects) | null;
  /** The vault's projects, to name and choose an agent device's from (UC-60 step 1); null where there are none. */
  readonly projectChoices: (() => Promise<ProjectChoices>) | null;
  /**
   * Signing this device out (UC-06): the server ends its session, then its session and keys leave secure storage, the
   * account details kept for the account screen leave its records, and the keys read from it are forgotten, so the
   * next sign-in makes new ones. Without a server, only the local part.
   */
  readonly signOut: () => Promise<SignOut>;
  /**
   * Closing the account (UC-08): the server re-authenticates the User and deletes the account, then this device
   * removes what signing out removes. Null without a server.
   */
  readonly closeAccount: (() => Promise<CloseAccount>) | null;
  /**
   * Creating the vault's keys (UC-09) on the configured server: the envelopes and the content keys go to the server,
   * and the keys into secure storage. Null without a server, until a folder or a drive can be the remote (UC-56).
   */
  readonly vaultCreation: (() => VaultCreation) | null;
  /**
   * Unlocking the vault (UC-10) on the configured server: the envelopes and the content keys come from the server, are
   * opened on the device with the passphrase, and the keys go into secure storage. Null without a server, until a folder
   * or a drive can be the remote (UC-56).
   */
  readonly vaultUnlock: (() => VaultUnlock) | null;
  /**
   * Changing the vault passphrase (UC-12) on the configured server: the passphrase envelope is read from the server,
   * opened with the current passphrase on the device, and replaced with one made from the new passphrase. Null without
   * a server, until a folder or a drive can be the remote (UC-56).
   */
  readonly vaultPassphraseChange: (() => VaultPassphraseChange) | null;
  /**
   * Recovering the vault with its recovery key (UC-13) on the configured server: the envelopes and the content keys are
   * read from the server and opened on the device with the recovery key, the passphrase envelope is replaced with one
   * made from the new passphrase, and the keys go into secure storage. Null without a server, until a folder or a drive
   * can be the remote (UC-56).
   */
  readonly vaultRecovery: (() => VaultRecovery) | null;
  /**
   * Adding a device from this one (UC-11, the Other device's side) through the configured server, with this device's
   * session and the vault keys it holds. Null without a server, until a folder or a drive carries pairings (UC-56).
   */
  readonly addDevice: (() => AddDevice) | null;
  /**
   * Joining the vault from another device (UC-11, the new device's side): anonymous until the claim answers this
   * device's session, which it keeps with the keys sealed to it. Null without a server.
   */
  readonly joinByPairing: (() => JoinByPairing) | null;
  readonly notifier: Notifier;
  /** Null on the platforms without one. */
  readonly updater: Updater | null;
  /**
   * Moving the vault to another remote (UC-55), by this device, named `deviceName` for the history it signed; null
   * without a vault here.
   */
  readonly vaultMove: ((deviceName: string) => AppVaultMove) | null;
  /** Following a move of the vault made on another device (UC-55 step 5, AF-05); null without a vault here. */
  readonly movedVault: (() => AppMovedVault) | null;
}

export interface AppServicesOptions {
  version: string;
  buildConfig: BuildConfig;
  /**
   * How this device keeps the vault (UC-54): the answer to the first-open question, or the server of an existing
   * install. Absent, the build's server, when it names one.
   */
  keeping?: Keeping | null;
  platform: PlatformAdapters;
  /** The changes waiting to upload, which signing out warns about: sync's (UC-15) by default. */
  pendingUploads?: PendingUploads;
  /** The Argon2id limits of new vault envelopes: libsodium's moderate ones, or lighter ones in tests. */
  argon2idLimits?: Argon2idLimits;
  /** The projects an agent device is paired with (UC-11 AF-07): the vault's when absent. */
  projects?: DeviceProjects;
  /** Waits between a new device's claims (UC-11); tests pass one that does not wait. */
  pairingWait?: (ms: number) => Promise<void>;
  /** The browser's user agent, which names this device in a folder vault's device list (UC-56). */
  userAgent?: string;
  /**
   * Makes the live connection to a server's sync hub: SignalR's, or a fake in tests. Given a fetch, it reaches the hub
   * through it by long polling (the installed apps).
   */
  liveConnection?: (baseUrl: string, accessToken: () => Promise<string | null>, fetch?: FetchLike) => LiveConnection;
}

const serverLiveConnection = (
  baseUrl: string,
  accessToken: () => Promise<string | null>,
  fetch?: FetchLike,
): LiveConnection => createServerLiveConnection({ baseUrl, accessToken, fetch });

/** What `once` makes: the shared value, and a way to forget it so the next call opens it again. */
interface Once<T> {
  (): Promise<T>;
  forget: () => void;
}

/** Opens something once and shares it; a failure is not kept, so asking again tries again. */
function once<T>(open: () => Promise<T>): Once<T> {
  let opening: Promise<T> | undefined;
  const shared = () => {
    opening ??= open().catch((error: unknown) => {
      opening = undefined;
      throw error;
    });
    return opening;
  };
  return Object.assign(shared, {
    forget: () => {
      opening = undefined;
    },
  });
}

/**
 * The composition root (IR-12): wires the core's interfaces to the implementations of the platform the app runs
 * on, so that the features never know where they run.
 */
export function createAppServices({
  version,
  buildConfig,
  keeping: chosen,
  platform,
  pendingUploads,
  argon2idLimits,
  projects: deviceProjects,
  pairingWait,
  userAgent = '',
  liveConnection = serverLiveConnection,
}: AppServicesOptions): AppServices {
  const keeping: Keeping | null =
    chosen !== undefined
      ? chosen
      : buildConfig.serverUrl === null
        ? null
        : { kind: 'server', url: buildConfig.serverUrl };
  const serverUrl = keeping?.kind === 'server' ? keeping.url : null;
  // A vault kept on this device (UC-54, FR-VK-23): the same items, keys and features as one that syncs, through the same
  // sync engine, which is never started and has no remote, so every change stays on the device.
  const keptOnDevice = keeping?.kind === 'device';
  // A vault synced through a folder on this computer (UC-56): the same engine, its remote the folder, with no account.
  const folderPath = keeping?.kind === 'folder' && platform.remoteFolders !== undefined ? keeping.path : null;
  // Through Dropbox (UC-57): the folder's logic over Mosaic's app folder there, reached with this device's tokens.
  const throughDropbox = keeping?.kind === 'dropbox';
  // Synced through files, a folder's or Dropbox's: no account, the vault open from the start (UC-56, UC-57).
  const throughFiles = folderPath !== null || throughDropbox;
  let client: ServerClient | undefined;
  let remote: ServerRemote | undefined;
  let accounts: AccountsClient | undefined;
  let session: DeviceSessions | undefined;
  let liveSignOut: LiveSignOut | undefined;
  let live: LiveConnection | undefined;
  // The vault left this server (UC-55): set once the move or its follow-up ends the session there.
  let leaving = false;
  const secureStorage = once(() => platform.openSecureStorage());
  const deviceSessions = once(async () => new DeviceSessionStore(await secureStorage()));
  const deviceKeys = once(async () => loadOrCreateDeviceKeys(await secureStorage()));
  const endedListeners = new Set<(reason: SessionEndReason) => void>();
  const dropbox = dropboxSetup(buildConfig, platform.fetch, secureStorage);
  // One client and one listing of the app folder for everything that reaches Dropbox: its pause after a rate limit
  // (AF-02) holds for all of them. `expectsVault` as for a folder: a vault joined reads an app folder without it as
  // unreachable, never as every item deleted.
  let dropboxShared: { client: DropboxClient; files: DropboxFiles } | undefined;
  const dropboxRemotes = new Map<boolean, DropboxRemote>();
  const dropboxRemoteOf = (expectsVault = true): DropboxRemote => {
    if (dropbox === null) {
      // A build without the app key cannot reach the Dropbox this vault is kept in: nothing is read as deleted.
      throw new DriveNotConnectedError('Dropbox');
    }
    let remote = dropboxRemotes.get(expectsVault);
    if (remote === undefined) {
      const client = dropboxClient(dropbox);
      dropboxShared ??= { client, files: new DropboxFiles(client) };
      const identity = describeDevice(platform.kind, userAgent);
      remote = new DropboxRemote(
        dropboxShared.client,
        {
          program: 'the Mosaic app',
          expectsVault,
          self: folderSelf(secureStorage, () => ({ ...identity, client: 'App' })),
        },
        dropboxShared.files,
      );
      dropboxRemotes.set(expectsVault, remote);
    }
    return remote;
  };
  // The folder's files and its remote, this app the device its own identifier names (the folder's device list).
  let folderFiles: VaultStore | undefined;
  const folderRemotes = new Map<boolean, FolderRemote>();
  const folderOf = (path: string): VaultStore => {
    if (platform.remoteFolders === undefined) {
      throw new Error('This app syncs through no folder.');
    }
    folderFiles ??= platform.remoteFolders.open(path);
    return folderFiles;
  };
  // `expectsVault`: the remote of a device that joined the vault, which reads a folder without it as unreachable (AF-03);
  // creating the vault in an empty folder uses the other.
  const folderRemote = (path: string, expectsVault = true): FolderRemote => {
    let remote = folderRemotes.get(expectsVault);
    if (remote === undefined) {
      const identity = describeDevice(platform.kind, userAgent);
      remote = new FolderRemote(folderOf(path), {
        program: 'the Mosaic app',
        expectsVault,
        self: folderSelf(secureStorage, () => ({ ...identity, client: 'App' })),
      });
      folderRemotes.set(expectsVault, remote);
    }
    return remote;
  };
  // The remote the vault syncs through as files (UC-56, UC-57), and those files, which pairing goes through.
  const filesRemote = (expectsVault = true): FolderRemote =>
    throughDropbox ? dropboxRemoteOf(expectsVault) : folderRemote(folderPath ?? '', expectsVault);
  const remoteFiles = () => (throughDropbox ? dropboxRemoteOf().dropboxFiles : folderOf(folderPath ?? ''));
  // The vault's keys on a device joining a folder vault: it makes its own identifier first, which the folder's device
  // list names it by once it syncs (FR-RM-04).
  const folderVaultKeys = async () => {
    const storage = await secureStorage();
    await new LocalDeviceStore(storage).ensure();
    return new VaultKeyStore(storage);
  };
  const recordStore = once(async () => {
    const store = createRecordStore(await platform.openSqlExecutor());
    await store.migrate();
    return store;
  });
  // The account details kept for the account screen (UC-07 AF-01): in the device's records, never a secret.
  const accountCache: AccountCache = {
    load: async () => new RecordStoreAccountCache(await recordStore()).load(),
    save: async (account) => {
      await new RecordStoreAccountCache(await recordStore()).save(account);
    },
    clear: async () => {
      // Records that cannot be opened kept nothing on this run; signing out goes on without them.
      const store = await recordStore().catch(() => null);
      if (store !== null) {
        await new RecordStoreAccountCache(store).clear();
      }
    },
  };
  const platformVault = once(() => platform.openVaultStore());
  // The index of the notes' links, tags and text (UC-21, UC-22): kept in the device's records, built from the vault
  // folder when missing, and told of every change the app makes there, which it indexes in the background so backlinks
  // and searches follow.
  const noteIndex = once(
    async () =>
      new NoteIndex({
        vault: await platformVault(),
        store: await recordStore(),
        schedule: (run) => {
          setTimeout(run, NOTE_INDEX_DELAY_MS);
        },
      }),
  );
  // The vault folder as the app writes to it: each change reaches the note index.
  const vaultStore = once(async () =>
    watchedVault(await platformVault(), (paths) => {
      noteIndex()
        .then((index) => {
          index.changed(paths);
        })
        // Records that cannot be opened index nothing; the index is compared with the files when next used.
        .catch(() => undefined);
    }),
  );
  // The vault's items as sync keeps them (UC-15): their state in the device's SQLite, notes' bodies as files of the vault
  // folder (UC-18), and those in the Trash in the platform's Trash area, which the note index never sees (UC-50).
  // Signing out leaves an installed app's vault folder in place, and takes the browser's copy and the Trash area with it
  // (FR-DV-04).
  const syncItems = once(
    async () =>
      new RecordStoreSyncItems(await recordStore(), {
        vault: await vaultStore(),
        trash: await platform.openTrashStore(),
        onClear: platform.kind === 'web' ? 'delete-files' : 'keep-files',
      }),
  );
  // The projects' content keys made here (UC-28): kept in secure storage, and wrapped in the device's records until the
  // server stores them, ahead of the projects' items.
  const projectKeys = new ProjectContentKeys({
    storage: secureStorage,
    uploads: async () => new RecordStoreContentKeyUploads(await recordStore()),
  });
  // The vault's sync (UC-15) on the configured server: its records in the device's SQLite, its keys in secure storage.
  // Kept on the device, the same engine keeps the items and numbers the issues, and never asks for a remote.
  // Authenticated, on the same client: a refused access token is renewed and the request sent again (AF-06).
  const syncRemote = () => {
    if (throughFiles) {
      return filesRemote();
    }
    if (serverUrl === null) {
      throw new VaultKeptOnDeviceError();
    }
    return serverRemote(serverUrl);
  };
  const sync =
    serverUrl === null && !keptOnDevice && !throughFiles
      ? null
      : new SyncEngine({
          remote: syncRemote,
          keptOnDevice,
          items: syncItems,
          keys: async () => storedKeyRing(await secureStorage()),
          contentKeys: projectKeys,
          device: async () => storedSigningDevice(await secureStorage()),
          // The vault was moved (UC-55 step 5): kept, so the app says where it went until this device follows it.
          onMoved: async (moved) => {
            await new MovedVaultRecord(await recordStore()).save(moved);
          },
          // The server deleted the vault after its subscription ended (UC-76): kept across restarts, so the device
          // stays stopped until the vault is uploaded again.
          deletion: {
            load: async () => new DeletedVaultRecord(await recordStore()).load(),
            save: async (deletion) => {
              await new DeletedVaultRecord(await recordStore()).save(deletion);
            },
          },
        });
  // Replacing the keys a removed device held (UC-59): on a device syncing with a server, a folder or Dropbox; never on
  // a vault kept on the device, which has no other device. An agent device holds no vault key and is refused.
  const keyReplacer =
    sync === null || keptOnDevice
      ? null
      : new KeyReplacer({ remote: syncRemote, storage: secureStorage, keys: projectKeys, sync });
  // The vault's Inbox (FR-PJ-03): made by a full device once it holds the vault's keys, after the first sync.
  const inbox = sync === null ? null : new VaultInbox({ keys: projectKeys, items: syncItems, sync });
  const syncOrNone = sync === null || inbox === null ? undefined : syncHandOff(sync, inbox);
  // This device's identifier: the one its session names, or, keeping the vault on itself, its own (UC-54).
  const thisDeviceId = async () =>
    (await (await deviceSessions()).load())?.deviceId ?? (await new LocalDeviceStore(await secureStorage()).load());
  // The vault's devices as the history, the threads and Pomodoro name them: from the device list sync reads, or, kept on
  // the device, this device alone (THIS_DEVICE), which no list names.
  const deviceOf = (deviceId: string): Promise<{ name: string; kind: 'Full' | 'Agent' | null; removed?: boolean }> =>
    sync === null ? Promise.resolve({ name: ANOTHER_DEVICE, kind: null }) : sync.deviceOf(deviceId);
  // The account's details (UC-07): one view, so the notes find the item limit of the details it last loaded.
  const accountView =
    serverUrl === null
      ? null
      : new AccountView({
          accountId: async () => (await (await deviceSessions()).load())?.accountId ?? null,
          // Authenticated, on the same client: a refused access token is renewed and the read retried (AF-02).
          fetch: () => accountsOf(serverUrl).account(),
          cache: accountCache,
        });
  const notes =
    sync === null
      ? null
      : new Notes({
          vault: vaultStore,
          items: syncItems,
          sync,
          settings: recordStore,
          index: noteIndex,
          // A file larger than the account's item limit is refused before it is copied (UC-23 AF-01).
          ...(accountView === null ? {} : { itemLimit: () => accountView.itemLimit() }),
        });
  // Other apps' changes to the vault folder (UC-17): compared on the installed apps, where other apps reach it, by a
  // device holding the vault's notes (§7: an agent device holds none).
  const vaultScan =
    sync === null || notes === null || platform.kind === 'web'
      ? null
      : new VaultScan({
          vault: vaultStore,
          items: syncItems,
          sync,
          notes: () => notes,
          index: noteIndex,
          store: recordStore,
          holdsNotes: async () => (await storedKeyRing(await secureStorage()))?.personalKeyId != null,
        });
  // The history of the tasks, issues, projects and views (FR-HI-01): each change made here, signed by this device.
  const vaultHistory: ItemHistory | null =
    sync === null
      ? null
      : new ItemHistory({
          items: syncItems,
          sync,
          device: async () => storedSigningDevice(await secureStorage()),
        });
  // The vault's projects (UC-28), synced as records, and their tasks (UC-32), which the projects' boards and deletions
  // hold, and which link the vault folder's notes.
  const vaultWorkItems: WorkItems | null =
    sync === null
      ? null
      : new WorkItems({
          items: syncItems,
          sync,
          keys: projectKeys,
          projects: (): Projects => {
            if (vaultProjects === null) {
              throw new Error('The projects are not available here.');
            }
            return vaultProjects;
          },
          vault: vaultStore,
          ...(vaultHistory === null ? {} : { history: vaultHistory }),
          milestones: (): Milestones => {
            if (vaultMilestones === null) {
              throw new Error('The milestones are not available here.');
            }
            return vaultMilestones;
          },
        });
  // The issue projects' milestones (UC-65): synced as their project's records, their progress counted from its issues,
  // moved and trashed with them when the project is deleted (FR-PJ-10).
  const vaultMilestones: Milestones | null =
    sync === null || vaultWorkItems === null
      ? null
      : new Milestones({
          items: syncItems,
          sync,
          keys: projectKeys,
          projects: (): Projects => {
            if (vaultProjects === null) {
              throw new Error('The projects are not available here.');
            }
            return vaultProjects;
          },
          workItems: () => vaultWorkItems,
          ...(vaultHistory === null ? {} : { history: vaultHistory }),
        });
  // The projects' views (UC-66): synced as their project's records, each project opening here on the view last shown
  // here, which this device keeps in its own records, never synced (FR-VW-08), as it does where each roadmap was left
  // (UC-68 AF-02).
  const vaultViews: ProjectViews | null =
    sync === null || vaultWorkItems === null
      ? null
      : new ProjectViews({
          items: syncItems,
          sync,
          keys: projectKeys,
          projects: (): Projects => {
            if (vaultProjects === null) {
              throw new Error('The projects are not available here.');
            }
            return vaultProjects;
          },
          workItems: () => vaultWorkItems,
          lastViews: recordStoreLastViews(recordStore),
          roadmapPlaces: recordStoreRoadmapPlaces(recordStore),
          ...(vaultHistory === null ? {} : { history: vaultHistory }),
        });
  const vaultProjects: Projects | null =
    sync === null || vaultWorkItems === null || vaultMilestones === null
      ? null
      : new Projects({
          items: syncItems,
          sync,
          keys: projectKeys,
          workItems: vaultWorkItems.board,
          projectWorkItems: joinProjectWorkItems(vaultWorkItems.project, vaultMilestones.project),
          ...(vaultViews === null ? {} : { views: vaultViews }),
          ...(vaultHistory === null ? {} : { history: vaultHistory }),
        });
  // The projects an agent device can be given when it is paired (UC-11 AF-07): the vault's, unless a test names them.
  const pairableProjects: DeviceProjects | undefined =
    deviceProjects ??
    (vaultProjects === null
      ? undefined
      : { list: async () => (await vaultProjects.list()).map((project) => project.id) });
  // The issues' threads (UC-64): each comment this device writes is its own, signed and recorded in its history; the
  // writer of each is named, and an agent device marked, from the device list sync reads.
  const vaultComments: Comments | null =
    sync === null
      ? null
      : new Comments({
          items: syncItems,
          sync,
          keys: projectKeys,
          device: async () => storedSigningDevice(await secureStorage()),
          devices: deviceOf,
          ...(vaultHistory === null ? {} : { history: vaultHistory }),
        });
  // Reviewing and undoing the history (UC-69): an undo goes through each item's own write path, a deletion's through the
  // Trash, as restoring it there does (UC-51).
  const vaultReview: HistoryReview | null =
    sync === null ||
    vaultHistory === null ||
    vaultWorkItems === null ||
    vaultMilestones === null ||
    vaultProjects === null ||
    vaultViews === null ||
    vaultComments === null ||
    notes === null
      ? null
      : new HistoryReview({
          history: () => vaultHistory,
          items: syncItems,
          devices: deviceOf,
          device: async () => storedSigningDevice(await secureStorage()),
          keys: projectKeys,
          targets: () => ({
            workItems: vaultWorkItems,
            milestones: vaultMilestones,
            projects: vaultProjects,
            views: vaultViews,
            comments: vaultComments,
            trash: new VaultTrash({
              notes,
              projects: vaultProjects,
              workItems: vaultWorkItems,
              milestones: vaultMilestones,
              ...(vaultEvents === null ? {} : { events: vaultEvents }),
            }),
          }),
        });
  // The dashboard's lists (UC-38), for today on this device's calendar.
  const vaultToday: Today | null =
    vaultWorkItems === null
      ? null
      : new Today({
          workItems: () => vaultWorkItems,
          notes: notes === null ? null : () => notes,
          keys: projectKeys,
          ...(vaultMilestones === null ? {} : { milestones: () => vaultMilestones }),
        });
  // The calendar's events (UC-41), synced as records, their times on this device's clock.
  const vaultEvents: Events | null = sync === null ? null : new Events({ items: syncItems, sync, keys: projectKeys });
  // The subscribed calendars (UC-43): the installed apps fetch their feeds themselves, through the platform's fetch,
  // which follows no redirect itself; the web version cannot reach other sites, so the server fetches them for it, and
  // without a server none can be (AF-06). Each device caches the feeds in its own records, never synced.
  const calendarFeeds = platform.kind !== 'web' ? 'direct' : serverUrl === null ? 'none' : 'server';
  const feedSource =
    calendarFeeds === 'direct'
      ? directFeedSource({ fetch: platform.fetch ?? ((url, init) => globalThis.fetch(url, init)) })
      : serverUrl === null
        ? noServerFeedSource
        : passThroughFeedSource(() => serverClient(serverUrl));
  const vaultSubscriptions: CalendarSubscriptions | null =
    sync === null
      ? null
      : new CalendarSubscriptions({
          items: syncItems,
          sync,
          keys: projectKeys,
          feeds: async () => new RecordStoreCalendarFeeds(await recordStore()),
          source: () => feedSource,
        });
  // The calendar (UC-40), its today on this device's calendar: the work items with a due date, the events and the
  // subscribed calendars' events.
  const vaultCalendar: Calendar | null =
    vaultWorkItems === null
      ? null
      : new Calendar({
          workItems: () => vaultWorkItems,
          ...(vaultEvents === null ? {} : { events: () => vaultEvents }),
          ...(vaultSubscriptions === null ? {} : { subscriptions: () => vaultSubscriptions }),
        });
  // The events' reminders (UC-41): Android schedules them with the system, so they show while the app is closed; the
  // desktop apps and the web version notify them while they run. Each device keeps what it notified in its settings.
  const reminders: (EventReminders & { forget: () => Promise<void> }) | null =
    vaultEvents === null ? null : eventReminders(vaultEvents, platform, recordStore);
  // The vault's Pomodoro sessions (UC-45), synced as records: this device is the one the device session names, and the
  // device whose later start stopped one of its sessions is named from the device list sync reads.
  const vaultPomodoro: PomodoroSessions | null =
    sync === null || vaultWorkItems === null
      ? null
      : new PomodoroSessions({
          items: syncItems,
          sync,
          keys: projectKeys,
          workItems: () => vaultWorkItems,
          deviceId: thisDeviceId,
          deviceName: async (deviceId) => (await deviceOf(deviceId)).name,
          notices: async () => new RecordStorePomodoroNotices(await recordStore()),
        });
  // The notification of a session's end (UC-45, FR-PO-04): Android gives it to the system as an exact alarm (the owner's
  // decision of 2026-12-10), so it rings on time with the app closed; the desktop apps and the web version notify it
  // while they run.
  const sessionAlarm: (SessionAlarm & { forget: () => Promise<void> }) | null =
    vaultPomodoro === null ? null : sessionAlarmOf(vaultPomodoro, platform, recordStore);
  // What signing out, closing the account or an ended session removes from the device's records: the account details
  // kept for the account screen, the vault's sync records, and the subscribed calendars' feeds.
  const localData = [
    () => accountCache.clear(),
    async () => {
      // Android's reminders still to come are cancelled, so no title of the account's shows after it.
      await reminders?.forget().catch(() => undefined);
      // So is the end of a session still to ring, and what this device was told of its sessions.
      await sessionAlarm?.forget().catch(() => undefined);
      await recordStore()
        .then((store) => new RecordStorePomodoroNotices(store).clear())
        .catch(() => undefined);
    },
    async () => {
      // Records that cannot be opened kept nothing on this run.
      await sync?.clear().catch(() => undefined);
    },
    async () => {
      await vaultSubscriptions?.clear().catch(() => undefined);
    },
    async () => {
      // The note index goes with them, the notes' text with it; the vault folder's files, where they stay, rebuild it
      // when next used.
      await noteIndex()
        .then((index) => index.clear())
        .catch(() => undefined);
    },
  ];
  const accountsOf = (baseUrl: string): AccountsClient => {
    accounts ??= new AccountsClient(serverClient(baseUrl));
    return accounts;
  };
  // Every authenticated request reaches the server with the session's access token, renewed on the way (UC-05); the
  // renewal itself is anonymous, on the same client.
  const sessionOf = (baseUrl: string): DeviceSessions => {
    session ??= new DeviceSessions({
      store: {
        load: async () => (await deviceSessions()).load(),
        // Once the vault left this server (UC-55), the store holds the new server's session: nothing of this one
        // replaces or removes it.
        save: async (renewed) => {
          if (!leaving) {
            await (await deviceSessions()).save(renewed);
          }
        },
        clear: async () => {
          if (!leaving) {
            await (await deviceSessions()).clear();
          }
        },
      },
      renew: (renewalToken) => accountsOf(baseUrl).renewSession(renewalToken),
      lock: platform.sessionLock,
      // An ended session leaves nothing of the account behind (UC-08 step 5): the keys and details go as at sign-out.
      // Once the vault left this server (UC-55), its session ending removes nothing: the keys go on with the vault.
      forget: async () => {
        if (leaving) {
          return;
        }
        await removeDeviceData(await secureStorage(), { localData });
        deviceKeys.forget();
      },
      onEnded: (reason) => {
        if (leaving) {
          return;
        }
        for (const listener of [...endedListeners]) {
          listener(reason);
        }
      },
    });
    return session;
  };
  // The hub's token is the session's, renewed on the way; one that cannot be had connects without one and is refused.
  const liveSignOutOf = (baseUrl: string): LiveSignOut => {
    liveSignOut ??= new LiveSignOut({ connection: liveOf(baseUrl), sessions: sessionOf(baseUrl) });
    return liveSignOut;
  };
  // The browser connects to the hub itself; the installed apps through Tauri's HTTP plugin, by long polling.
  const liveOf = (baseUrl: string): LiveConnection => {
    live ??= liveConnection(
      baseUrl,
      () =>
        sessionOf(baseUrl)
          .accessToken()
          .catch(() => null),
      platform.kind === 'web' ? undefined : platform.fetch,
    );
    return live;
  };
  const serverRemote = (baseUrl: string): ServerRemote => {
    remote ??= new ServerRemote(serverClient(baseUrl));
    return remote;
  };
  const serverClient = (baseUrl: string): ServerClient => {
    client ??= new ServerClient({
      baseUrl,
      fetch: platform.fetch,
      accessToken: () => sessionOf(baseUrl).accessToken(),
      renewAccessToken: (refused) => sessionOf(baseUrl).refused(refused),
    });
    return client;
  };
  // Moving the vault, and following a move (UC-55): over the same engine, records and keys. The session on the server
  // left ends with its own access token, never renewed: a renewal that found it ended would take the keys with it.
  const remoteFolders = platform.remoteFolders;
  const moveParts = (engine: SyncEngine, deviceName: string): VaultMoveParts => ({
    platform: platform.kind,
    keeping,
    fetch: platform.fetch,
    sync: engine,
    items: syncItems,
    recordStore,
    secureStorage,
    contentKeys: projectKeys,
    limits: argon2idLimits,
    deviceName,
    currentRemote: throughFiles ? () => filesRemote() : serverUrl === null ? null : () => serverRemote(serverUrl),
    endCurrentSession: async () => {
      // Nothing reaches this server again before the app opens anew: no sync, no live connection, and a session found
      // ended there takes nothing with it.
      leaving = true;
      await engine.stop().catch(() => undefined);
      await liveSignOut?.stop().catch(() => undefined);
      await live?.stop().catch(() => undefined);
      const held = await (await deviceSessions()).load();
      if (serverUrl === null || held === null) {
        return;
      }
      await new AccountsClient(
        new ServerClient({
          baseUrl: serverUrl,
          fetch: platform.fetch,
          accessToken: () => Promise.resolve(held.accessToken),
        }),
      )
        .signOut()
        .catch(() => undefined);
    },
    chooseFolder: remoteFolders?.choose ?? null,
    folderRemote:
      remoteFolders === undefined
        ? null
        : (path, identifier) => {
            const identity = describeDevice(platform.kind, userAgent);
            return new FolderRemote(remoteFolders.open(path), {
              program: 'the Mosaic app',
              self: folderSelf(secureStorage, () => ({ ...identity, client: 'App' }), identifier),
            });
          },
    dropbox:
      dropbox === null
        ? null
        : {
            connector: createDropboxConnector(dropbox, platform.dropboxAuthorization),
            remote: (identifier) => {
              const identity = describeDevice(platform.kind, userAgent);
              return new DropboxRemote(dropboxClient(dropbox), {
                program: 'the Mosaic app',
                self: folderSelf(secureStorage, () => ({ ...identity, client: 'App' }), identifier),
              });
            },
            connected: () => new AppDropbox(dropbox, null).connected(),
          },
    removeLocalData: async () => {
      // Removing a moved vault's copy (AF-05) takes the vault folder's files too, on every platform.
      await new RecordStoreSyncItems(await recordStore(), {
        vault: await vaultStore(),
        trash: await platform.openTrashStore(),
        onClear: 'delete-files',
      })
        .clear()
        .catch(() => undefined);
      await removeDeviceData(await secureStorage(), { localData });
      deviceKeys.forget();
    },
  });
  return {
    vaultMove: sync === null ? null : (deviceName) => new AppVaultMove(moveParts(sync, deviceName)),
    movedVault: sync === null ? null : () => new AppMovedVault(moveParts(sync, '')),
    version,
    platform: platform.kind,
    keeping,
    serverUrl,
    remoteFolder:
      folderPath === null || platform.remoteFolders === undefined
        ? null
        : {
            path: folderPath,
            watch: (onChange) =>
              platform.remoteFolders?.watch(folderPath, onChange) ?? Promise.resolve(() => undefined),
          },
    dropbox: throughDropbox ? new AppDropbox(dropbox, dropbox === null ? null : () => dropboxRemoteOf().client) : null,
    dropboxConnector: createDropboxConnector(dropbox, platform.dropboxAuthorization),
    openDeviceVault:
      !keptOnDevice || inbox === null
        ? null
        : async () => {
            await createDeviceVault(await secureStorage());
            await inbox.ensure();
          },
    vaultFolder: platform.vaultFolders?.current ?? null,
    server: serverUrl === null ? null : () => serverRemote(serverUrl),
    accounts: serverUrl === null ? null : () => accountsOf(serverUrl),
    serverOffer: serverUrl === null ? null : () => new ServerOfferClient(serverClient(serverUrl)),
    billing: serverUrl === null ? null : () => new BillingClient(serverClient(serverUrl)),
    openCheckout: platform.checkout ?? null,
    openPortal: platform.portal ?? null,
    openBuyerSupport: platform.buyerSupport ?? null,
    googleIdentity:
      serverUrl === null
        ? null
        : (platform.googleIdentity?.({
            webClientId: buildConfig.googleClientId,
            desktopClientId: buildConfig.googleDesktopClientId,
            desktopClientSecret: buildConfig.googleDesktopClientSecret,
          }) ?? null),
    recordStore,
    account: accountView === null ? null : () => accountView,
    vaultStore,
    secureStorage,
    deviceKeys,
    deviceSessions,
    session: serverUrl === null ? null : () => sessionOf(serverUrl),
    onSessionEnded: (listener) => {
      endedListeners.add(listener);
      return () => {
        endedListeners.delete(listener);
      };
    },
    liveSignOut: serverUrl === null ? null : () => liveSignOutOf(serverUrl),
    live: serverUrl === null ? null : () => liveOf(serverUrl),
    sync,
    notes: notes === null ? null : () => notes,
    vaultScan,
    rebuildNoteIndex:
      notes === null || vaultScan !== null
        ? null
        : async () => {
            await (await noteIndex()).rebuild();
          },
    vaultFolders: platform.kind === 'web' ? null : (platform.vaultFolders ?? null),
    projects: vaultProjects === null ? null : () => vaultProjects,
    workItems: vaultWorkItems === null ? null : () => vaultWorkItems,
    comments: vaultComments === null ? null : () => vaultComments,
    milestones: vaultMilestones === null ? null : () => vaultMilestones,
    history: vaultReview === null ? null : () => vaultReview,
    views: vaultViews === null ? null : () => vaultViews,
    today: vaultToday === null ? null : () => vaultToday,
    calendar: vaultCalendar === null ? null : () => vaultCalendar,
    subscriptions: vaultSubscriptions === null ? null : () => vaultSubscriptions,
    calendarFeeds,
    events: vaultEvents === null ? null : () => vaultEvents,
    reminders,
    pomodoro: vaultPomodoro === null ? null : () => vaultPomodoro,
    sessionAlarm,
    openFile:
      platform.openVaultFile === undefined
        ? null
        : async (path) => {
            await platform.openVaultFile?.(await vaultStore(), path);
          },
    saveFile: platform.saveFile ?? null,
    deviceManagement: throughFiles
      ? () => new DeviceManagement({ remote: () => filesRemote(), keyReplacement: keyReplacer ?? undefined })
      : serverUrl === null
        ? null
        : () =>
            // Authenticated, on the same client: the access token is renewed first when it has expired.
            new DeviceManagement({ remote: () => serverRemote(serverUrl), keyReplacement: keyReplacer ?? undefined }),
    keyReplacement: keyReplacer === null ? null : () => keyReplacer,
    agentProjects:
      keyReplacer === null || (!throughFiles && serverUrl === null)
        ? null
        : () =>
            new AgentProjects({
              remote: throughFiles ? () => filesRemote() : () => serverRemote(serverUrl ?? ''),
              storage: secureStorage,
              replacement: keyReplacer,
            }),
    projectChoices:
      vaultProjects === null
        ? null
        : async () => ({
            projects: (await vaultProjects.list()).map(({ id, name, contentKeyId }) => ({ id, name, contentKeyId })),
            successors:
              (await new VaultKeyStore(await secureStorage()).load())?.successors ?? new Map<string, string>(),
          }),
    signOut: async () =>
      new SignOut({
        storage: await secureStorage(),
        // Authenticated, on the same client: the access token is renewed first when it has expired.
        endSession: serverUrl === null ? null : () => accountsOf(serverUrl).signOut(),
        pendingUploads: pendingUploads ?? sync?.pendingUploads ?? noPendingUploads,
        localData,
        onSignedOut: deviceKeys.forget,
      }),
    closeAccount:
      serverUrl === null
        ? null
        : async () =>
            new CloseAccount({
              storage: await secureStorage(),
              // Authenticated, on the same client: the access token is renewed first when it has expired.
              close: (reauth) => accountsOf(serverUrl).closeAccount(reauth),
              localData,
              onClosed: deviceKeys.forget,
            }),
    vaultCreation: throughFiles
      ? () =>
          new VaultCreation({
            // The folder holds no vault yet: the remote that reads an empty folder as empty.
            remote: () => filesRemote(false),
            keys: folderVaultKeys,
            limits: argon2idLimits,
            sync: syncOrNone,
          })
      : serverUrl === null
        ? null
        : () =>
            new VaultCreation({
              // Authenticated, on the same client: the access token is renewed first when it has expired.
              remote: () => serverRemote(serverUrl),
              keys: async () => new VaultKeyStore(await secureStorage()),
              limits: argon2idLimits,
              sync: syncOrNone,
            }),
    vaultUnlock: throughFiles
      ? () =>
          new VaultUnlock({
            // An empty folder says there is no vault there yet, which is created instead.
            remote: () => filesRemote(false),
            keys: folderVaultKeys,
            sync: syncOrNone,
          })
      : serverUrl === null
        ? null
        : () =>
            new VaultUnlock({
              // Authenticated, on the same client: the access token is renewed first when it has expired.
              remote: () => serverRemote(serverUrl),
              keys: async () => new VaultKeyStore(await secureStorage()),
              sync: syncOrNone,
            }),
    vaultPassphraseChange: throughFiles
      ? () =>
          new VaultPassphraseChange({
            remote: () => filesRemote(),
            keys: async () => new VaultKeyStore(await secureStorage()),
            limits: argon2idLimits,
          })
      : serverUrl === null
        ? null
        : () =>
            new VaultPassphraseChange({
              // Authenticated, on the same client: the access token is renewed first when it has expired.
              remote: () => serverRemote(serverUrl),
              keys: async () => new VaultKeyStore(await secureStorage()),
              limits: argon2idLimits,
            }),
    vaultRecovery: throughFiles
      ? () =>
          new VaultRecovery({
            remote: () => filesRemote(),
            keys: folderVaultKeys,
            limits: argon2idLimits,
            sync: syncOrNone,
          })
      : serverUrl === null
        ? null
        : () =>
            new VaultRecovery({
              // Authenticated, on the same client: the access token is renewed first when it has expired.
              remote: () => serverRemote(serverUrl),
              keys: async () => new VaultKeyStore(await secureStorage()),
              limits: argon2idLimits,
              sync: syncOrNone,
            }),
    addDevice: throughFiles
      ? () =>
          new AddDevice({
            // The pairing goes through files in the folder (UC-56): the device list, signed, names the device added.
            host: () => new FolderPairing(remoteFiles(), filesRemote()),
            keys: async () => new VaultKeyStore(await secureStorage()),
            projects: pairableProjects,
          })
      : serverUrl === null
        ? null
        : () =>
            new AddDevice({
              // Authenticated, on the same client: the access token is renewed first when it has expired.
              host: () => new ServerPairing(serverClient(serverUrl)),
              keys: async () => new VaultKeyStore(await secureStorage()),
              projects: pairableProjects,
            }),
    joinByPairing: throughFiles
      ? () =>
          new JoinByPairing({
            guest: () => new FolderPairing(remoteFiles(), filesRemote()),
            deviceKeys,
            // A folder answers no session: this device keeps the identifier it made for the request.
            saveSession: () => Promise.resolve(),
            saveDeviceId: async (id) => {
              await new LocalDeviceStore(await secureStorage()).keep(id);
            },
            remoteFor: () => filesRemote(),
            vaultKeys: async () => new VaultKeyStore(await secureStorage()),
            agentKeys: async () => new AgentKeyStore(await secureStorage()),
            wait: pairingWait,
            sync: syncOrNone,
          })
      : serverUrl === null
        ? null
        : () =>
            new JoinByPairing({
              // The request and the claim are anonymous: this device has no session until the claim answers one.
              guest: () => new ServerPairing(serverClient(serverUrl)),
              deviceKeys,
              saveSession: async (paired) => {
                await (await deviceSessions()).save(paired);
              },
              // The content keys are read with the session just claimed, before it is kept: nothing is kept unless
              // every key opens.
              remoteFor: (paired) =>
                new ServerRemote(
                  new ServerClient({
                    baseUrl: serverUrl,
                    fetch: platform.fetch,
                    // A server's claim answers a session; it is never null here.
                    accessToken: () => Promise.resolve(paired?.accessToken ?? null),
                  }),
                ),
              vaultKeys: async () => new VaultKeyStore(await secureStorage()),
              agentKeys: async () => new AgentKeyStore(await secureStorage()),
              wait: pairingWait,
              sync: syncOrNone,
            }),
    notifier: platform.notifier,
    updater: platform.updater ?? null,
  };
}

/** The events' reminders of `platform`: with its scheduler where it has one (Android), else in the app. */
function eventReminders(
  events: Events,
  platform: PlatformAdapters,
  recordStore: () => Promise<RecordStore>,
): EventReminders & { forget: () => Promise<void> } {
  const { reminderScheduler } = platform;
  if (reminderScheduler !== undefined) {
    const system = new SystemReminders({
      events: () => events,
      scheduler: reminderScheduler,
      memory: async () => new RecordStoreReminderMemory(await recordStore(), SCHEDULED_REMINDERS_KEY),
    });
    // The events cannot be read while the vault is locked: they are planned again at the next change.
    const plan = () => system.plan().catch(() => undefined);
    return { start: plan, changed: plan, stop: () => undefined, forget: () => system.forget() };
  }
  const inApp = new InAppReminders({
    events: () => events,
    notifier: platform.notifier,
    memory: async () => new RecordStoreReminderMemory(await recordStore(), NOTIFIED_REMINDERS_KEY),
  });
  return {
    start: () => inApp.start(),
    changed: () => inApp.changed(),
    stop: () => {
      inApp.stop();
    },
    forget: () => inApp.forget(),
  };
}

/** The notification of a session's end on `platform`: with its scheduler where it has one (Android), else in the app. */
function sessionAlarmOf(
  sessions: PomodoroSessions,
  platform: PlatformAdapters,
  recordStore: () => Promise<RecordStore>,
): SessionAlarm & { forget: () => Promise<void> } {
  const { reminderScheduler } = platform;
  if (reminderScheduler !== undefined) {
    const system = new SystemSessionAlarm({
      sessions: () => sessions,
      scheduler: reminderScheduler,
      memory: async () => new RecordStoreReminderMemory(await recordStore(), SCHEDULED_SESSION_END_KEY),
    });
    const plan = () => system.plan().catch(() => undefined);
    return { start: plan, changed: plan, stop: () => undefined, forget: () => system.forget() };
  }
  const inApp = new InAppSessionAlarm({
    sessions: () => sessions,
    notifier: platform.notifier,
    memory: async () => new RecordStoreReminderMemory(await recordStore(), NOTIFIED_SESSION_END_KEY),
  });
  return {
    start: () => inApp.start(),
    changed: () => inApp.changed(),
    stop: () => {
      inApp.stop();
    },
    forget: () => inApp.forget(),
  };
}
