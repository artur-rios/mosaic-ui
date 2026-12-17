import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  CalendarSubscriptions,
  DeviceSessionStore,
  folderUnreachableText,
  KeyReplacer,
  MosaicError,
  DeletedVaultRecord,
  MovedVaultRecord,
  NotSignedInError,
  ProjectContentKeys,
  RecordStoreCalendarFeeds,
  RecordStoreContentKeyUploads,
  RecordStoreSyncItems,
  RemoteBadResponseError,
  SessionEndedError,
  storedKeyRing,
  storedSigningDevice,
  SyncEngine,
  TakenAwayProjectsRecord,
  takenAwayText,
  VaultKeptOnDeviceError,
  VaultKeyStore,
  VaultLockedError,
  type DeviceSessions,
  type Remote,
  type SecureStorage,
  type SyncFailure,
  type SyncReport as EngineReport,
  type SyncStatus,
  type UploadFailure,
  type VaultMove,
} from '@mosaic/core';

import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type DataFolder, type Services } from '../services';
import { keptFiles, openKept, type KeptFiles } from './kept-remote';
import { NoVaultError, requireSyncing } from './keeping';
import { reasonText, scanVault, vaultScanOver } from './vault-scan';
import { deviceSessionsIn } from './session';
import { subscription } from './subscribe';

type Warn = (code: string, message: string) => void;

/** `mosaic sync --json`'s shape: kept within a major version (NFR-24). No content, key or name is in it. */
export interface SyncReport {
  status: SyncStatus;
  /** Revisions downloaded and applied. */
  pulled: number;
  /** Changes uploaded. */
  pushed: number;
  /** Items merged with another device's change (AF-01). */
  merged: number;
  /** Conflict copies made (UC-16). */
  conflictCopies: number;
  /** Revisions from other devices set aside (AF-08). */
  rejected: number;
  /** Changes still waiting to upload. */
  pending: number;
  /** Items on this device. */
  items: number;
}

/** An item whose upload the server refused, and why. */
export interface SyncStatusFailure {
  itemId: string;
  name: string;
  reason: UploadFailure;
}

/** `mosaic sync status --json`'s shape: kept within a major version (NFR-24). */
export interface SyncStatusReport {
  items: number;
  pending: number;
  rejected: number;
  failures: SyncStatusFailure[];
  /** Files of the vault folder the last scan could not read, with why, until a scan reads them (UC-17 AF-02). */
  unreadable: { path: string; reason: 'permission' | 'unknown' }[];
}

export interface OpenSyncOptions {
  /**
   * Takes in what other apps changed in the vault folder first (UC-17): for the commands that read or write notes or
   * files, and for syncing.
   */
  scan?: boolean;
  /** Through a folder (UC-56), syncs before the command reads anything: unless false, as `mosaic sync` itself is. */
  syncFirst?: boolean;
}

/** The server could not be reached: what waits stays on this device (UC-15 AF-02). */
export class SyncOfflineError extends MosaicError {
  constructor(pending: number) {
    super(
      'remote-unavailable',
      pending === 0
        ? 'The server cannot be reached: nothing waits on this device.'
        : `The server cannot be reached: ${changes(pending)} ${pending === 1 ? 'waits' : 'wait'} on this device and ${pending === 1 ? 'uploads' : 'upload'} at the next sync.`,
    );
  }
}

/**
 * Dropbox asked Mosaic to slow down (UC-57 AF-02): the sync is delayed, no sooner than it asked, and the changes wait
 * here. Exit 6, as the remote not answering: a script tries again later.
 */
export class SyncDelayedError extends MosaicError {
  constructor(pending: number, retryAt: Date | undefined) {
    const when =
      retryAt === undefined
        ? 'shortly'
        : `in ${String(Math.max(1, Math.ceil((retryAt.getTime() - Date.now()) / 1000)))} s`;
    super(
      'drive-rate-limited',
      `Sync delayed: Dropbox asked Mosaic to wait. Sync again ${when}; ${changes(pending)} ${pending === 1 ? 'waits' : 'wait'} on this device.`,
    );
  }
}

function changes(count: number): string {
  return count === 1 ? '1 change' : `${String(count)} changes`;
}

/** The error a failing sync ends `mosaic sync` with, its code naming why (FR-CL-03). */
function failureError(failure: SyncFailure, pending: number): MosaicError {
  const waiting = `${changes(pending)} ${pending === 1 ? 'waits' : 'wait'} on this device.`;
  switch (failure.reason) {
    case 'quota-exceeded':
      return new MosaicError('quota-exceeded', `The vault's storage quota is full: ${waiting}`);
    case 'item-too-large':
      return new MosaicError(
        'item-too-large',
        `${failure.itemName === undefined ? 'An item' : `“${failure.itemName}”`} is larger than the item limit: ${waiting}`,
      );
    case 'subscription-required':
      return new MosaicError(
        'subscription-required',
        `Syncing through this server needs an active subscription: ${waiting}`,
      );
    case 'payment-overdue':
      // FR-BL-15: syncing is paused, nothing is deleted, and it goes on once the bill is paid.
      return new MosaicError(
        'payment-overdue',
        `A payment of the subscription is overdue: syncing is paused and ${changes(pending)} ${pending === 1 ? 'waits' : 'wait'} on this computer. Pay it in the customer area: \`mosaic subscription portal\`.`,
      );
    case 'agent-refused':
      return new AgentDeviceRefusedError("The server refused a change outside this device's projects.");
    case 'key-unknown':
      return new MosaicError(
        'content-key-unavailable',
        `A change uses a content key this device does not hold: ${waiting}`,
      );
    case 'signed-out':
      return new SessionEndedError();
    case 'unexpected':
      return new RemoteBadResponseError();
    case 'folder-unreachable':
      return new MosaicError(
        'remote-unavailable',
        `${folderUnreachableText(failure.folder ?? 'unreadable')} ${waiting} It goes at the next sync.`,
      );
    case 'folder-locked':
      return new MosaicError(
        'remote-folder-locked',
        `The remote folder is locked by ${failure.holder ?? 'another program'}: ${waiting} It goes at the next sync.`,
      );
    case 'drive-signed-out':
      return new MosaicError(
        'drive-signed-out',
        `The ${failure.drive ?? 'Dropbox'} sign-in expired or was revoked: connect it again with \`mosaic dropbox connect\`. ${waiting}`,
      );
    case 'drive-not-connected':
      return new MosaicError(
        'drive-not-connected',
        `${failure.drive ?? 'Dropbox'} is not connected on this computer: connect it with \`mosaic dropbox connect\`. ${waiting}`,
      );
    case 'drive-full':
      return new MosaicError(
        'drive-full',
        `Your ${failure.drive ?? 'Dropbox'} is full: free some space there. ${waiting} It goes at the next sync.`,
      );
  }
}

export interface OpenedSync {
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  /** The projects' content keys made here, stored ahead of their items (UC-28). */
  contentKeys: ProjectContentKeys;
  /** The secure storage holding the session and the keys. */
  storage: SecureStorage;
  /** The remote the engine syncs with. */
  remote: () => Remote;
  /** The data folder the items and the vault folder are in. */
  folder: DataFolder;
  /**
   * The device session the engine's requests carry, renewed as needed: for the command's other requests too. Null for a
   * vault kept on this computer (UC-54), which has none.
   */
  sessions: DeviceSessions | null;
  close: () => void;
}

/** The items, keys and engine over this CLI's data folder and keychain. */
function opening(
  storage: SecureStorage,
  folder: DataFolder,
  sessions: DeviceSessions | null,
  remote: () => Remote,
  movedAway: VaultMove | null = null,
  keptOnDevice = sessions === null,
  warn?: Warn,
): OpenedSync {
  const items = new RecordStoreSyncItems(folder.store, { vault: folder.vault, trash: folder.trash });
  // The projects' content keys made here (UC-28) wait in the data folder's records until the server stores them.
  const contentKeys = new ProjectContentKeys({
    storage: () => Promise.resolve(storage),
    uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(folder.store)),
  });
  const engine = new SyncEngine({
    remote,
    keptOnDevice,
    // The vault was moved (UC-55 step 5): this device no longer syncs with its server, and keeps where it went.
    movedAway,
    onMoved: (move) => new MovedVaultRecord(folder.store).save(move),
    // The server deleted the vault after its subscription ended (UC-76): kept, so every sync stops at once until the
    // vault is uploaded again.
    deletion: {
      load: () => new DeletedVaultRecord(folder.store).load(),
      save: (deletion) => new DeletedVaultRecord(folder.store).save(deletion),
    },
    // Projects taken from this agent device (UC-60 step 5): refused from then on, and what was lost said once, by the
    // command whose sync dropped them, or else by the next one.
    onProjectsTakenAway: async (taken) => {
      const record = new TakenAwayProjectsRecord(() => Promise.resolve(folder.store));
      await record.add(taken);
      const notice = warn === undefined ? null : await record.takeNotice();
      if (notice !== null) {
        warn?.('projects-taken-away', takenAwayText(notice));
      }
    },
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys,
    device: () => storedSigningDevice(storage),
  });
  return {
    engine,
    items,
    contentKeys,
    storage,
    remote,
    folder,
    sessions,
    close: () => {
      folder.close();
    },
  };
}

/**
 * The vault kept on this computer only (UC-54, FR-VK-23): its items in the data folder, its keys in the keychain, and
 * an engine that never reaches a server, which numbers the issues made here. NoVaultError when its keys are not here.
 */
export async function openDeviceSync(services: Services, chosen: Warn | SecureStorage): Promise<OpenedSync> {
  const storage =
    typeof chosen === 'function' ? requireSecureStorage(await services.chooseSecureStorage(chosen)) : chosen;
  if ((await new VaultKeyStore(storage).load()) === null) {
    throw new NoVaultError();
  }
  const folder = await services.openDataFolder();
  return opening(storage, folder, null, () => {
    throw new VaultKeptOnDeviceError();
  });
}

/**
 * The items and the engine over this CLI's data folder and keychain, reaching no remote: for what changes the sync
 * records alone, as following a moved vault does (UC-55 step 5).
 */
export async function openingSync(services: Services, storage: SecureStorage): Promise<OpenedSync> {
  const folder = await services.openDataFolder();
  return opening(storage, folder, null, () => {
    throw new VaultKeptOnDeviceError();
  });
}

/**
 * The sync engine over this CLI's data folder and keychain, with its session renewed as needed; over the vault kept on
 * this computer, when it is kept there (UC-54).
 */
export async function openSync(
  services: Services,
  warn: Warn,
  purpose = 'sync',
  options: OpenSyncOptions = {},
): Promise<OpenedSync> {
  const opened = await openSyncOnly(services, warn, purpose);
  try {
    if (options.scan === true) {
      await scanVault(opened, warn);
    }
    if (options.syncFirst !== false && keptFiles(services.keeping) !== null) {
      // Through a folder (UC-56 step 4) or Dropbox (UC-57), each command syncs first, so it reads what the app changed: the CLI watches
      // nothing between commands. Failing, the command goes on with what is here; `mosaic sync` says why.
      const done = await opened.engine.sync();
      if ((done.state.status === 'failing' || done.state.status === 'paused') && done.state.failure !== null) {
        warn('sync-failing', failureError(done.state.failure, done.pending).message);
      }
      if (done.state.status === 'delayed') {
        warn('sync-delayed', new SyncDelayedError(done.pending, done.state.retryAt).message);
      }
    }
    await sayTakenAway(opened, warn);
  } catch (error) {
    opened.close();
    throw error;
  }
  return opened;
}

/**
 * Says, once, which projects a full device took from this agent device and what was lost with them (UC-60 step 5): the
 * first command after the sync that dropped them says it, on standard error.
 */
export async function sayTakenAway(opened: OpenedSync, warn: Warn): Promise<void> {
  const notice = await new TakenAwayProjectsRecord(() => Promise.resolve(opened.folder.store)).takeNotice();
  if (notice !== null) {
    warn('projects-taken-away', takenAwayText(notice));
  }
}

async function openSyncOnly(services: Services, warn: Warn, purpose: string): Promise<OpenedSync> {
  if (services.keeping?.kind === 'device') {
    return openDeviceSync(services, warn);
  }
  const kept = keptFiles(services.keeping);
  if (kept !== null) {
    return openFolderSync(services, warn, kept);
  }
  const { sessions: anonymous, vaultRemote } = services;
  if (anonymous === null || vaultRemote === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to ${purpose} through: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  if ((await new DeviceSessionStore(storage).load()) === null) {
    throw new NotSignedInError();
  }
  // A session found ended takes its keys, the account details and the sync records with it (UC-05 AF-01).
  const sessions = deviceSessionsIn(services, storage, (renewalToken) => anonymous().renewSession(renewalToken));
  const folder = await services.openDataFolder();
  const moved = await new MovedVaultRecord(folder.store).load().catch(() => null);
  return opening(storage, folder, sessions, () => vaultRemote(sessions), moved, false, warn);
}

/**
 * The vault synced through the folder at `path` (UC-56): its items in the data folder, its keys in the keychain, the
 * folder remote beside them, and no session. NoVaultError when its keys are not here: unlock it, or pair, first.
 */
async function openFolderSync(services: Services, warn: Warn, kept: KeptFiles): Promise<OpenedSync> {
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  if ((await new VaultKeyStore(storage).load()) === null && (await new AgentKeyStore(storage).load()) === null) {
    throw new FolderVaultLockedError();
  }
  return openFolderSyncAt(services, storage, kept, warn);
}

/** The engine over the vault synced through the folder or Dropbox `kept` names, with the keys in `storage`. */
export async function openFolderSyncAt(
  services: Services,
  storage: SecureStorage,
  kept: KeptFiles,
  warn?: Warn,
): Promise<OpenedSync> {
  const { remote } = openKept(services, storage, kept);
  const folder = await services.openDataFolder();
  const moved = await new MovedVaultRecord(folder.store).load().catch(() => null);
  return opening(storage, folder, null, () => remote, moved, false, warn);
}

/** This CLI keeps its vault through a folder, but holds no key of it yet (UC-56 step 5). */
export class FolderVaultLockedError extends MosaicError {
  constructor() {
    super(
      'vault-locked',
      "This CLI does not hold the vault's keys yet: unlock it with `mosaic vault unlock`, or join it from the app with `mosaic pair`.",
    );
  }
}

/**
 * The vault was moved to another remote (UC-55 step 5): this device no longer syncs with the server it left, and keeps
 * its data until `mosaic move follow` joins the new remote, keeps a copy or removes it. Exit 10, the address in the
 * message, so a script tells a moved vault from a refusal.
 */
export class VaultMovedAwayError extends MosaicError {
  readonly move: VaultMove;

  constructor(move: VaultMove) {
    super(
      'vault-moved',
      move.kind === 'Server'
        ? `The vault was moved to the Mosaic server at ${move.address ?? 'another address'} and no longer syncs here. Connect to it with \`mosaic move follow\`; your data stays on this computer until then.`
        : move.kind === 'Device'
          ? `The vault was moved to ${move.deviceName} and no longer syncs. Keep a copy here with \`mosaic move follow --keep-copy\`, or remove it with \`mosaic move follow --remove --yes\`.`
          : move.kind === 'Folder'
            ? `The vault was moved to the folder ${move.address ?? 'on this computer'} and no longer syncs here. Connect to it with \`mosaic move follow\`; your data stays on this computer until then.`
            : move.kind === 'Dropbox'
              ? 'The vault was moved to Dropbox and no longer syncs here. Connect to it with `mosaic move follow`; your data stays on this computer until then.'
              : 'The vault was moved to another remote and no longer syncs here.',
    );
    this.move = move;
  }
}

function reportOf(done: EngineReport, items: number): SyncReport {
  return {
    status: done.state.status,
    pulled: done.pulled,
    pushed: done.pushed,
    merged: done.merged,
    conflictCopies: done.conflictCopies,
    rejected: done.rejected,
    pending: done.pending,
    items,
  };
}

/**
 * `mosaic sync` (UC-15, FR-CL-02): one sync, then done. Downloads every change since the last one seen, checked,
 * decrypted and merged (AF-01, AF-03, AF-08), and uploads every change waiting, encrypted and signed. Unreachable, it
 * fails as such, exit 6, and the changes wait (AF-02); refused uploads fail with why (AF-04, AF-05, AF-09, AF-10). The
 * copies of subscribed calendars' feeds whose subscriptions a sync removed are forgotten (UC-44 step 2).
 */
export async function syncNow(services: Services, warn: Warn): Promise<SyncReport> {
  requireSyncing(services, 'it does not sync');
  const opened = await openSync(services, warn, 'sync', { scan: true, syncFirst: false });
  const { engine, items, contentKeys, folder, close } = opened;
  try {
    const done = await engine.sync();
    await new CalendarSubscriptions({
      items: () => Promise.resolve(items),
      sync: engine,
      keys: contentKeys,
      feeds: () => Promise.resolve(new RecordStoreCalendarFeeds(folder.store)),
      source: services.feedSource,
    }).forgetRemoved();
    const { status, failure } = done.state;
    if (status === 'moved' && done.state.moved !== undefined) {
      throw new VaultMovedAwayError(done.state.moved);
    }
    if (status === 'deleted') {
      throw deletedError(done.state.deletedAt ?? null, done.state.uploadedAgain === true);
    }
    if (status === 'locked') {
      throw new VaultLockedError();
    }
    if (status === 'offline') {
      throw new SyncOfflineError(done.pending);
    }
    if (status === 'delayed') {
      throw new SyncDelayedError(done.pending, done.state.retryAt);
    }
    if (failure?.reason === 'subscription-required') {
      throw (await endedError(services, done.pending, warn)) ?? failureError(failure, done.pending);
    }
    if (failure !== null) {
      throw failureError(failure, done.pending);
    }
    await keysDueAfterSync(opened, warn);
    return reportOf(done, (await items.states()).length);
  } finally {
    close();
  }
}

/** A date the server sent, as `mosaic subscription` prints dates: the day, in UTC. */
function dayOf(value: Date | string): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString().slice(0, 10);
}

/**
 * The server deleted the vault after its subscription ended (UC-76 step 3): nothing syncs until a full device uploads it
 * again; an agent device, once it is up again, waits to be given its projects again (UC-60).
 */
function deletedError(deletedAt: Date | null, uploadedAgain: boolean): MosaicError {
  if (uploadedAgain) {
    return new MosaicError(
      'vault-uploaded-again',
      'The vault was deleted from the server and uploaded again: give this device its projects again from a full device (`mosaic device projects <id> --add <project>`, or Account › Devices in the app), and it syncs.',
    );
  }
  return new MosaicError(
    'vault-deleted',
    `The server deleted its copy of the vault${deletedAt === null ? '' : ` on ${dayOf(deletedAt)}`}, after the subscription ended. Your data stays on this computer: subscribe again, then upload it again from a full device with \`mosaic vault upload-again\`.`,
  );
}

/**
 * Syncing refused for want of a subscription, when the account's subscription ended (UC-76 step 2): what stopped, that
 * the data stays, and the day the server deletes its copy. Null when it never had one, or the account cannot be read.
 */
async function endedError(services: Services, pending: number, warn: Warn): Promise<MosaicError | null> {
  const read = await subscription(services, warn).catch(() => null);
  if (read === null || read.subscription?.active === true) {
    return null;
  }
  const deletesAt = read.vaultDeletesAt ?? null;
  if (deletesAt === null && read.subscription?.status !== 'Ended') {
    return null;
  }
  return new MosaicError(
    'subscription-ended',
    [
      `The subscription ended, so syncing stopped: ${changes(pending)} ${pending === 1 ? 'waits' : 'wait'} on this computer, and your data stays here.`,
      deletesAt === null
        ? 'The server deletes its copy of the vault 30 days after the end.'
        : `The server deletes its copy of the vault on ${dayOf(deletesAt)}.`,
      'Subscribe again with `mosaic subscribe <plan> --period monthly|yearly`, or move the vault with `mosaic move` before then.',
    ].join(' '),
  );
}

/**
 * UC-59 step 2 on a full device: keys due from a removal are found at a sync. An agent device's are replaced without
 * asking, and a replacement this CLI started goes on (AF-01); the vault key waits for `mosaic keys replace`, which asks
 * for the passphrase. Said on standard error; the sync's own result stands whatever becomes of it.
 */
async function keysDueAfterSync(opened: OpenedSync, warn: Warn): Promise<void> {
  if ((await new VaultKeyStore(opened.storage).load()) === null) {
    return;
  }
  const replacer = new KeyReplacer({
    remote: opened.remote,
    storage: () => Promise.resolve(opened.storage),
    keys: opened.contentKeys,
    sync: opened.engine,
  });
  try {
    const status = await replacer.status();
    if (!status.pending) {
      return;
    }
    if (status.claim !== null) {
      warn(
        'key-replacement-held',
        `${status.claim.deviceName ?? 'Another device'} is replacing the keys removed devices held.`,
      );
      return;
    }
    if (status.needsPassphrase) {
      warn(
        'keys-due',
        "A removed device held the vault's keys, which are due to be replaced: run `mosaic keys replace`, which asks for the vault passphrase.",
      );
      return;
    }
    const result = await replacer.run();
    warn(
      result.state === 'replaced' ? 'keys-replaced' : 'keys-due',
      result.state === 'replaced'
        ? `The keys a removed device held are replaced, ${String(result.reEncrypted)} items re-encrypted.`
        : 'Keys removed devices held are still due to be replaced: run `mosaic keys replace`.',
    );
  } catch {
    warn(
      'keys-due',
      'Keys removed devices held are due to be replaced, which could not be done now: run `mosaic keys replace`.',
    );
  }
}

/** `mosaic sync status` (UC-15 step 5): what this device holds and what waits, read from its data folder only. */
export async function syncStatus(services: Services, warn: Warn): Promise<SyncStatusReport> {
  requireSyncing(services, 'nothing waits to upload');
  // It reaches no server, so it does not scan: the files listed are those the last scan could not read (UC-17 AF-02).
  const opened = await openSync(services, warn);
  const { items, close } = opened;
  try {
    const all = await items.states();
    const unreadable = await vaultScanOver(opened).unreadable();
    return {
      items: all.length,
      pending: all.filter((item) => item.pending).length,
      rejected: all.filter((item) => item.rejection !== null).length,
      failures: all.flatMap((item) =>
        item.pending && item.failure !== null ? [{ itemId: item.itemId, name: item.name, reason: item.failure }] : [],
      ),
      unreadable: unreadable.map(({ path, reason }) => ({ path, reason })),
    };
  } finally {
    close();
  }
}

function setAside(rejected: number): string {
  return rejected === 1
    ? '1 change from another device was set aside: its signature does not hold for a device allowed to make it, or this device cannot open it.'
    : `${String(rejected)} changes from other devices were set aside: their signature does not hold for a device allowed to make them, or this device cannot open them.`;
}

export function formatSync(report: SyncReport): string {
  const parts = [`${String(report.pulled)} downloaded`, `${String(report.pushed)} uploaded`];
  if (report.merged > 0) {
    parts.push(`${String(report.merged)} merged`);
  }
  if (report.conflictCopies > 0) {
    parts.push(`${String(report.conflictCopies)} conflict ${report.conflictCopies === 1 ? 'copy' : 'copies'} made`);
  }
  const lines = [`Synced: ${parts.join(', ')}.`];
  if (report.rejected > 0) {
    lines.push(setAside(report.rejected));
  }
  return lines.join('\n');
}

const FAILURE_TEXT: Readonly<Record<UploadFailure, string>> = {
  'quota-exceeded': "the vault's storage quota is full.",
  'item-too-large': 'larger than the item limit.',
  'subscription-required': 'syncing needs an active subscription.',
  'payment-overdue': 'a payment of the subscription is overdue: pay it with `mosaic subscription portal`.',
  'agent-refused': "outside this device's projects.",
  'key-unknown': 'its content key is not on this device.',
};

export function formatSyncStatus(report: SyncStatusReport): string {
  const items = report.items === 1 ? '1 item' : `${String(report.items)} items`;
  const waiting =
    report.pending === 0
      ? 'nothing waits to upload.'
      : `${changes(report.pending)} ${report.pending === 1 ? 'waits' : 'wait'} to upload.`;
  const lines = [`${items} on this device; ${waiting}`];
  if (report.rejected > 0) {
    lines.push(setAside(report.rejected));
  }
  for (const failure of report.failures) {
    lines.push(`${failure.name}: ${FAILURE_TEXT[failure.reason]}`);
  }
  if (report.unreadable.length > 0) {
    lines.push('Files of the vault folder that could not be read, skipped until they can be:');
    for (const file of report.unreadable) {
      lines.push(`  ${file.path}: ${reasonText(file.reason)}.`);
    }
  }
  return lines.join('\n');
}
