import { AgentDeviceRefusedError, NotSignedInError, SessionEndedError } from '../accounts/errors';
import type { PendingUploads } from '../accounts/sign-out';
import type { DeviceKind, DeviceList } from '../devices/devices';
import { sameBytes } from '../encoding';
import { MosaicError } from '../errors';
import { VaultLockedError } from '../pairing/errors';
import { systemClock, type Clock } from '../platform/clock';
import {
  DriveFullError,
  DriveNotConnectedError,
  DriveRateLimitedError,
  DriveSignInExpiredError,
  type DriveName,
  ItemTooLargeError,
  QuotaExceededError,
  RemoteConflictError,
  RemoteContentKeyUnknownError,
  RemoteItemDeletedError,
  RemoteItemNotTrashedError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  FolderUnreachableError,
  type FolderUnreachableReason,
  PaymentOverdueError,
  SubscriptionRequiredError,
  VaultDeletedError,
  VaultMovedError,
} from '../remotes/errors';
import { FolderLockedError } from '../remotes/folder/folder-lock';
import type { LiveConnection, Unsubscribe } from '../remotes/live-connection';
import { revisionNumber, type ItemRevision, type Remote, type VaultMove } from '../remotes/remote';
import { randomUuid } from '../vault/content-keys';
import { latestKeyOf } from '../vault/vault-keys';
import { conflictCopyDate, conflictCopyPath } from '../notes/conflict-copies';
import { isDraftIssue, issueCounterOf, takeIssueNumber, withNextNumber } from '../projects/issue-numbers';
import { readWorkItemRecord } from '../projects/work-item-records';
import { COMMENT_KIND, readCommentRecord } from '../projects/comment-records';
import { movedWorkItemRecords } from '../projects/moved-work-item-records';
import { HISTORY_ENTRY_KIND, historyCutoff, readHistoryEntry } from '../history/history-records';
import {
  changeRecord,
  deletedWithProject,
  holdingProject,
  ISSUE_COUNTER_KIND,
  PROJECT_KIND,
  readProjectRecord,
  readRecordProject,
  WORK_ITEM_KIND,
  MILESTONE_KIND,
  VIEW_KIND,
} from '../projects/project-records';
import { freeEntryName } from '../notes/entry-names';
import { decryptItem, encryptItem, encryptedItemSize, ItemUnreadableError, type ItemPlaintext } from './item-envelope';
import {
  BUILT_IN_ITEM_KINDS,
  mergeItems,
  mergeTrashedAt,
  overruledDeletion,
  REMOVED_AT_ONCE_KINDS,
  type ItemKinds,
} from './item-merge';
import {
  checkComment,
  checkHistoryEntry,
  checkProjectChange,
  checkViewChange,
  checkRevision,
  checkWorkItemLinks,
  checkWorkItemProject,
} from './revision-check';
import { plaintextOf, sealUpload } from './item-seal';
import { signRevision } from './revision-signature';
import {
  contentHash,
  VAULT_FILE_KINDS,
  type DownloadRejection,
  type LocalItem,
  type LocalItemState,
  type SyncItems,
  type UploadFailure,
} from './sync-items';

/** The content keys this device holds: every one on a full device, its projects' on an agent device. */
export interface ContentKeyRing {
  keys: ReadonlyMap<string, Uint8Array>;
  /** The key of items outside a project, which a new item uses unless it names one; null on an agent device. */
  personalKeyId: string | null;
  /**
   * Each key a key replacement replaced, with its successor (UC-59): a change waiting under the one goes up under the
   * other, and a project's records under either belong to it. Absent: none.
   */
  successors?: ReadonlyMap<string, string>;
  /**
   * An agent device given a project since it last read its feed whole (UC-60 step 2): the feed is read from the start,
   * for the project's older items. Absent: false.
   */
  catchingUp?: boolean;
  /** The keys of projects taken from an agent device (UC-60 step 5) whose items it still has to drop. Absent: none. */
  lost?: readonly string[];
}

/**
 * The projects' content keys as sync needs them (UC-28, FR-VK-15): the keys made here are stored on the remote before
 * any item, so no item names a key the remote and the other devices do not have; and the keys made on other devices
 * are read when an item names one this device lacks.
 */
export interface ContentKeySync {
  /** Stores on `remote` the keys made here that wait. */
  push(remote: Remote): Promise<void>;
  /** Reads the keys on `remote` this device lacks; answers its keys now, null when it reads none (an agent device). */
  pull(remote: Remote): Promise<ContentKeyRing | null>;
  /** Forgets the keys waiting. */
  clear(): Promise<void>;
  /** An agent device read its feed whole after it was given a project (UC-60): its mark is cleared. */
  caughtUp?(): Promise<void>;
  /** An agent device dropped the items of the projects taken from it, under `keyIds` (UC-60): they are forgotten. */
  forgetLost?(keyIds: readonly string[]): Promise<void>;
}

/** This device as sync signs with it: its identifier on the remote and its Ed25519 secret key (FR-SY-20). */
export interface SigningDevice {
  id: string;
  signingPrivateKey: Uint8Array;
}

/**
 * The sync state the app shows (UC-15 step 5): synced, syncing, offline with changes queued (AF-02), failing with why
 * (AF-04, AF-05, AF-09, AF-10, or a session that ended), locked while the vault's keys are not on the device, or moved:
 * the vault was moved to another remote (UC-55 step 5), and the device no longer syncs with this one. Delayed: a drive
 * limits the requests (UC-57 AF-02), and the sync goes on at `retryAt`, with the changes queued. Deleted: the server
 * deleted the vault after its subscription ended (UC-76 step 3); the data stays here, and syncing goes on once a device
 * uploads the vault again. Paused: a payment of the subscription is overdue (FR-BL-15, BR-70); the changes wait here,
 * nothing is tried again on a timer, and the next sync (the subscription paid, told live, a reconnection, a save or Sync
 * now) sends them.
 */
export type SyncStatus =
  'idle' | 'synced' | 'syncing' | 'offline' | 'delayed' | 'failing' | 'paused' | 'locked' | 'moved' | 'deleted';

/**
 * Why sync fails: an item's upload refused, the session found ended, or an answer from the remote this version does not
 * understand (`unexpected`), which a retry or an update may cure.
 */
export type SyncFailureReason =
  | UploadFailure
  | 'signed-out'
  | 'unexpected'
  | 'folder-unreachable'
  | 'folder-locked'
  /** The drive's sign-in expired or was revoked (UC-57 AF-03): the User connects it again. */
  | 'drive-signed-out'
  /** The User disconnected the drive (UC-57 AF-04): the vault stays here, unsynced, until it is connected again. */
  | 'drive-not-connected'
  /** The drive's account is full (UC-57 AF-05). */
  | 'drive-full';

export interface SyncFailure {
  reason: SyncFailureReason;
  /** The item an item's own failure is about, by its name (AF-05: which file is too large). */
  itemName?: string;
  storedBytes?: number | null;
  quotaBytes?: number | null;
  itemBytes?: number | null;
  /** Whether the server takes payments, so the app offers its plans (UC-72, UC-73). */
  paymentsEnabled?: boolean;
  /** Why a folder remote cannot be reached (UC-56 AF-03), with `folder-unreachable`. */
  folder?: FolderUnreachableReason;
  /** The program holding a folder remote's lock (UC-56 AF-02), with `folder-locked`. */
  holder?: string;
  /** The drive, with `drive-signed-out`, `drive-not-connected` and `drive-full`. */
  drive?: DriveName;
}

export interface SyncState {
  status: SyncStatus;
  /** How many changes wait to upload. */
  pending: number;
  /** How many downloaded revisions were rejected (AF-08) or could not be read here. */
  rejected: number;
  failure: SyncFailure | null;
  lastSyncedAt: Date | null;
  /** Where the vault was moved, while the status is `moved` (UC-55 step 5). Absent otherwise. */
  moved?: VaultMove;
  /** When a delayed sync goes on (UC-57 AF-02): no sooner than the drive asked. Absent otherwise. */
  retryAt?: Date;
  /**
   * When the server deleted the vault, while the status is `deleted` (UC-76 step 3); null when it did not say. Absent
   * otherwise.
   */
  deletedAt?: Date | null;
  /**
   * With `deleted` on an agent device: a full device uploaded the vault again, without this device's projects, whose keys
   * went with the deletion. It syncs again once a full device gives it its projects again (UC-60). Absent otherwise.
   */
  uploadedAgain?: true;
}

/** What one sync did. */
export interface SyncReport {
  /** Revisions downloaded and applied. */
  pulled: number;
  /** Changes uploaded. */
  pushed: number;
  /** Items merged with another device's change (AF-01). */
  merged: number;
  /** Conflict copies made (UC-16). */
  conflictCopies: number;
  /** Revisions rejected or unreadable. */
  rejected: number;
  /** Changes still waiting. */
  pending: number;
  state: SyncState;
  /** The projects taken from this agent device that this sync dropped (UC-60 step 5). Absent: none. */
  takenAway?: TakenAwayProjects;
  /**
   * Whether this sync found the vault uploaded again by another device after the server deleted it (UC-76), and synced
   * with it from the start. Absent: it did not.
   */
  uploadedAgain?: true;
}

/** A project taken from an agent device, as it knew it when it dropped its items (UC-60 step 5). */
export interface TakenAwayProject {
  id: string;
  key: string;
  name: string;
}

/**
 * What an agent device dropped when projects were taken from it (UC-60 step 5): the projects it knew by their records,
 * and how many of its changes, never uploaded, went with them.
 */
export interface TakenAwayProjects {
  projects: TakenAwayProject[];
  unsentChanges: number;
}

/** A change to save: a new item when it names none. */
export interface ItemChangeInput {
  itemId?: string;
  kind: string;
  name: string;
  body: Uint8Array;
  /** The content key: the personal key when absent and the item is new; required on an agent device. */
  contentKeyId?: string;
  trashedAt?: Date | null;
  /**
   * The body the change was made from (UC-19 AF-01): when the item no longer holds it, another change arrived meanwhile,
   * and the save is refused with ItemChangedError so the caller merges it first.
   */
  expectedBody?: Uint8Array;
  /**
   * When another app made the change (UC-17: the file's change time), which the item's change time becomes (UC-38).
   * Absent: now, or the time it had when only saved again.
   */
  changedOutsideAt?: Date;
}

/** Another version of an item, to keep beside it as a conflict copy (UC-16, FR-SY-05, FR-SY-07). */
export interface ConflictCopyInput {
  /** The item's name: the vault path of the note, drawing or attachment the copy goes beside. */
  of: string;
  kind: string;
  /** The other version's bytes, as they are. */
  body: Uint8Array;
  /** The device whose version it is, which the copy is named after: the one that signed it, or another app. */
  by: string;
  /** The item's content key, so the copy stays where the item is; the personal key when absent. */
  contentKeyId?: string;
  /** Whether the copy is in the Trash: it follows the item. */
  trashedAt?: Date | null;
  /** When the version it keeps last changed (UC-38): the other side's change time; now when absent. */
  revisedAt?: Date;
  /** The names in the item's folder that no item holds (other apps' files), which the copy's name must not take. */
  taken?: readonly string[];
}

/** Another device's change was applied to an item, or merged into this device's (UC-15 step 4, AF-01). */
/**
 * Who changed or deleted an item, when no device of the account can be named: a change signed by a device no longer
 * listed, or a permanent deletion, which no device signs (UC-52).
 */
export const ANOTHER_DEVICE = 'another device';
/** How a device of the remote the vault was moved from (UC-55) is named, by the name it had there when it is known. */
export function formerDeviceName(name: string | null): string {
  return name === null ? 'a device from before the move' : `${name} (before the move)`;
}

/** How a vault kept on the device (UC-54) names the device itself, which no device list names. */
export const THIS_DEVICE = 'This device';

export interface RemoteChange {
  itemId: string;
  kind: string;
  /** The item's name now. */
  name: string;
  /** The name of the device that signed the change. */
  by: string;
  /** Whether the item is in the Trash now (UC-50): put there by the change, or still there. */
  trashed: boolean;
  /**
   * Whether the change brought the item back out of this device's Trash because it was edited, renamed or moved after it
   * was deleted (UC-50, FR-SY-27: a change wins over a deletion). A restoring (UC-51) is never this, even one that gave
   * the item a numbered name (AF-01): only a change that won over the deletion says so, in its upload, or in the merge
   * of this device's own deletion with it.
   */
  cameBack: boolean;
  /**
   * True when the item was deleted permanently on another device (UC-52): this device no longer holds it, in the Trash or
   * out of it. Absent otherwise.
   */
  deleted?: true;
  /**
   * Set when the item was deleted permanently on another device while this device held it out of the Trash with a
   * change to its body or name not uploaded yet (UC-52, FR-SY-27): the id of the item deleted, which this one, a new
   * item holding that change, replaces; `cameBack` is true. `by` names the device that deleted it when known, and is
   * ANOTHER_DEVICE otherwise. Absent otherwise.
   */
  keptFrom?: string;
  /**
   * Set when a project's record came back (`cameBack`): whether its project comes back with it, as it went to the Trash
   * with its project (UC-31) and still names it. False for a work item deleted on its own (UC-33), or moved out of the
   * project deleted with it, which comes back alone. Absent for any other item.
   */
  withProject?: boolean;
}

/**
 * A permanent deletion asked for here that did not happen (UC-52): another device restored the item first, and the
 * restoring won. The item is back where it was restored, or on its way.
 */
export interface DeletionRefusal {
  itemId: string;
  kind: string;
  /** The item's name when the deletion was asked for. */
  name: string;
}

/** What asking to delete an item permanently did (UC-52 step 2). */
export interface PermanentDeletion {
  itemId: string;
  kind: string;
  name: string;
  /**
   * True when the item is gone already: never uploaded, there was nothing to delete on the remote. False when the
   * deletion waits for the next sync, the item out of the Trash's list meanwhile (AF-01).
   */
  removed: boolean;
}

/**
 * Whether `after` is `before`, an item in the Trash here, brought back out of it by a change that won over its deletion:
 * `overruled` when the revision says it did (FR-SY-27), or when this device's waiting deletion lost to it in the merge.
 */
function cameBack(before: LocalItem | null, after: LocalItem | null, overruled: boolean): boolean {
  return overruled && before !== null && after !== null && before.trashedAt !== null && after.trashedAt === null;
}

/**
 * For a project's record that came back out of this device's Trash, `before` there and `after` out of it: whether its
 * project comes back with it (RemoteChange.withProject). Absent for any other item.
 */
function comesWithProject(before: LocalItem | null, after: LocalItem | null): { withProject?: boolean } {
  const holder = before === null ? null : holdingProject(before.kind, before.body);
  if (before === null || after === null || holder === null) {
    return {};
  }
  return {
    withProject:
      deletedWithProject(before.kind, before.body, before.trashedAt) &&
      holdingProject(after.kind, after.body) === holder,
  };
}

/**
 * The body of the revision `revision` was based on, as this device holds it, for checkWorkItemLinks: null for a new
 * item; undefined when this device does not hold that revision.
 */
function baseBodyOf(revision: ItemRevision, local: LocalItem | null): Uint8Array | null | undefined {
  if (revision.baseRevision === null) {
    return null;
  }
  if (local?.revision !== revision.baseRevision) {
    return undefined;
  }
  return local.base?.body ?? (local.pending ? undefined : local.body);
}

/** `item` without the mark of a change that overruled a deletion: once uploaded, or when its Trash time changes here. */
function unmarked(item: LocalItem): LocalItem {
  const copy = { ...item };
  delete copy.overruledDeletion;
  return copy;
}

/** The item changed since the change being saved was made from it (UC-19 AF-01): merge, then save again. */
export class ItemChangedError extends MosaicError {
  constructor() {
    super('item-changed', 'The item changed since this change was made: merge the change in and save again.');
  }
}

/** Only an item in the Trash is deleted permanently (UC-52, FR-TR-04): this one is not. */
export class ItemNotInTrashError extends MosaicError {
  constructor() {
    super('item-not-in-trash', 'Only an item in the Trash can be deleted permanently.');
  }
}

/** An item names a content key this device does not hold (an agent device saving outside its projects). */
export class ContentKeyUnavailableError extends MosaicError {
  constructor() {
    super('content-key-unavailable', 'This device holds no such content key: choose one of its projects.');
  }
}

/** The device list as signatures are checked against it: the vault's devices and the removed signers. */
type Signers = Pick<DeviceList, 'devices' | 'removedSigners'>;

/**
 * Whether a downloaded `revision` would take `local` back (AF-08): it is numbered at or before the revision this device
 * already holds, or its signed base is older than that one, which a revision made after it never is, since each one is
 * based on the item's current revision. A remote replaying an old revision, renumbered or not, is refused, and the
 * device keeps its own version.
 */
function isRollback(revision: ItemRevision, local: LocalItem | null): boolean {
  if (local?.revision === null || local?.revision === undefined) {
    return false;
  }
  const held = revisionNumber(local.revision);
  const base = revision.baseRevision === null ? null : revisionNumber(revision.baseRevision);
  return !(revisionNumber(revision.revision) > held) || base === null || !(base >= held);
}

export interface SyncEngineOptions {
  remote: () => Remote;
  /**
   * Whether the vault is kept on this device only (UC-54, FR-VK-23): the remote is never reached, and a sync does only
   * what the device alone can do, numbering issues from their projects' counters as it holds them (UC-61). Its changes
   * stay waiting, as never uploaded.
   */
  keptOnDevice?: boolean;
  /**
   * Where the vault was moved, when this device found it moved before (UC-55 step 5): it no longer syncs with the remote,
   * and its data stays as it is until the User connects to the new remote or keeps a copy here.
   */
  movedAway?: VaultMove | null;
  /** Told once when a sync finds the vault moved, so the device keeps where it went (UC-55 step 5). */
  onMoved?: (move: VaultMove) => Promise<void> | void;
  /**
   * Where the device keeps that the server deleted the vault (UC-76 step 3), across restarts: while it is kept, a sync
   * first asks the server whether the vault was uploaded again, and syncs with it from the start once it was.
   */
  deletion?: VaultDeletionMark;
  /**
   * Told when an agent device dropped the items of projects taken from it (UC-60 step 5), before they are forgotten, so
   * it refuses those projects from then on and says once what was lost.
   */
  onProjectsTakenAway?: (taken: TakenAwayProjects) => Promise<void> | void;
  items: () => Promise<SyncItems>;
  /** The vault's content keys on this device; null while it holds none (locked, or signed out). */
  keys: () => Promise<ContentKeyRing | null>;
  /** The projects' content keys made here, stored before the items, and those made elsewhere, read when needed. */
  contentKeys?: ContentKeySync;
  /** This device's identifier and signing key; null when it has none (signed out). */
  device: () => Promise<SigningDevice | null>;
  kinds?: ItemKinds;
  clock?: Clock;
  /** How long to wait before trying again while offline, failing or with changes queued. */
  retryMs?: number;
  /** How long after a save the change is uploaded, so quick edits go up together. */
  pushDelayMs?: number;
  /** How many times an upload refused as stale is merged and sent again before it waits for the next sync. */
  conflictRetries?: number;
  newId?: () => string;
}

export interface SyncTriggers {
  /** The server's live connection: `ItemsChanged` and every (re)connection start a sync (FR-SY-10, AF-03). */
  live?: LiveConnection | null;
  /** Registers a handler for the network coming back (the browser's `online` event); answers what unregisters it. */
  onOnline?: (handler: () => void) => Unsubscribe;
  /**
   * Registers a handler for the remote changing under the device: a folder remote's watcher (UC-56), which has no live
   * connection to announce other programs' changes; answers what unregisters it.
   */
  onRemoteChanged?: (handler: () => void) => Unsubscribe;
}

export const DEFAULT_SYNC_RETRY_MS = 30_000;
/**
 * How many times an issue's numbering reads its project's counter again when another device took the number first
 * (UC-61 AF-03), before the issue waits for the next sync.
 */
const NUMBERING_TRIES = 10;
export const DEFAULT_PUSH_DELAY_MS = 500;
const DEVICE_LIST_MAX_AGE_MS = 60_000;

type Work = Omit<SyncReport, 'state' | 'pending' | 'takenAway'>;

/** That the server deleted the vault (UC-76 step 3), and when, as the device keeps it. */
export interface VaultDeletion {
  deletedAt: Date | null;
}

/** Keeps a VaultDeletion across restarts: null when the server holds the vault, as far as the device knows. */
export interface VaultDeletionMark {
  load(): Promise<VaultDeletion | null>;
  save(deletion: VaultDeletion | null): Promise<void>;
}

const nothing = (): Work => ({ pulled: 0, pushed: 0, merged: 0, conflictCopies: 0, rejected: 0 });

class Offline extends Error {}

/** An agent device found the vault uploaded again with none of its projects given to it yet (UC-76, UC-60). */
class NoProjectsYet extends Error {
  constructor(readonly deletedAt: Date | null) {
    super("The vault was uploaded again without this agent device's projects.");
  }
}
class SignedOut extends Error {}

/** The device session is gone: refused by the server, found ended at its renewal, or never there. */
function isSignedOut(error: unknown): boolean {
  return (
    error instanceof SignedOut ||
    error instanceof RemoteUnauthorizedError ||
    error instanceof SessionEndedError ||
    error instanceof NotSignedInError
  );
}

function isOffline(error: unknown): boolean {
  return error instanceof RemoteUnavailableError || error instanceof RemoteTimeoutError;
}

/**
 * A folder remote that cannot be reached or stays locked (UC-56 AF-02, AF-03), or a drive that limits the requests, whose
 * sign-in ended, that was disconnected or is full (UC-57 AF-02 to AF-05): the whole sync fails or waits with why, the
 * changes queued.
 */
function isFolderFailure(
  error: unknown,
): error is FolderUnreachableError | FolderLockedError | DriveRateLimitedError | DriveSignInExpiredError {
  return (
    error instanceof FolderUnreachableError ||
    error instanceof FolderLockedError ||
    error instanceof DriveRateLimitedError ||
    error instanceof DriveSignInExpiredError ||
    error instanceof DriveNotConnectedError ||
    error instanceof DriveFullError
  );
}

/** Whether a key replacement re-encrypts `item` (UC-59): not one on its way to deletion, nor one rejected here. */
/**
 * The kind of the empty item a key replacement puts in the Trash, and deletes, in place of an item under a replaced key
 * that no device accepted (UC-59, `supersedeRejected`): nothing reads it.
 */
const SUPERSEDED_KIND = 'superseded';

function rekeyable(item: LocalItem): boolean {
  return item.deleting !== true && item.rejection === null;
}

/** `item` with the change time `revisedAt` (UC-38), or with none when it is unknown. */
function revised(item: LocalItem, revisedAt: Date | undefined): LocalItem {
  const copy = { ...item };
  delete copy.revisedAt;
  return revisedAt === undefined ? copy : { ...copy, revisedAt };
}

/** The change time a revision's plaintext carries (UC-38); undefined when it carries none. */
function revisedAtOf(plaintext: ItemPlaintext): Date | undefined {
  return plaintext.changedAt === undefined ? undefined : new Date(plaintext.changedAt);
}

/** The later of two change times, either unknown (UC-38): what a merge of two changes keeps. */
function laterOf(a: Date | undefined, b: Date | undefined): Date | undefined {
  if (a === undefined || b === undefined) {
    return a ?? b;
  }
  return a.getTime() >= b.getTime() ? a : b;
}

function sameTime(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}

function sameContent(a: LocalItem, b: LocalItem): boolean {
  return (
    a.name === b.name &&
    a.kind === b.kind &&
    a.contentKeyId === b.contentKeyId &&
    (a.trashedAt?.getTime() ?? null) === (b.trashedAt?.getTime() ?? null) &&
    sameBytes(a.body, b.body)
  );
}

/** The most pressing failure among the items': the account's before an item's own. */
const FAILURE_ORDER: readonly UploadFailure[] = [
  'payment-overdue',
  'subscription-required',
  'quota-exceeded',
  'item-too-large',
  'agent-refused',
  'key-unknown',
];

/**
 * The sync engine (UC-15): every change is encrypted with its content key, signed with the device's key and uploaded
 * on the revision it was based on; every other device's change is fetched from the change feed, checked against the
 * vault's devices, decrypted, and applied or merged. Changes wait in the device's records while it is offline (AF-02)
 * and upload when it is back; the feed is read from the last revision seen (AF-03).
 *
 * One sync runs at a time: one asked for meanwhile runs after it. Nothing of an item, a key or a signature is ever
 * logged or put in an error.
 */
export class SyncEngine {
  private readonly kinds: ItemKinds;
  private readonly clock: Clock;
  private readonly retryMs: number;
  private readonly pushDelayMs: number;
  private readonly conflictRetries: number;
  private readonly newId: () => string;
  /** The content keys of the items removed here as deleted permanently since this engine started (FR-SY-27). */
  private readonly deletedKeys = new Map<string, string>();
  private readonly listeners = new Set<(state: SyncState) => void>();
  private readonly remoteListeners = new Set<(change: RemoteChange) => void>();
  private readonly refusalListeners = new Set<(refusal: DeletionRefusal) => void>();
  /** Set when a deletion was refused as restored meanwhile: the restoring is pulled before the sync ends. */
  private restoredMeanwhile = false;
  /** The item whose upload is on its way to the remote, if any: it may be there once the upload ends. */
  private uploading: string | null = null;
  /** The last task holding each item: an item's record is read and written by one task at a time. */
  private readonly itemLocks = new Map<string, Promise<void>>();
  private readonly sessionRejections = new Set<string>();
  /** The keys this run learned after it began: made here since, or read from the remote (UC-28). */
  private readonly laterKeys = new Map<string, Uint8Array>();
  /** Whether this run read the remote's keys already: once per run. */
  private keysPulled = false;
  /** An agent device reads its feed from the start this run, for a project it was given (UC-60 step 2). */
  private catchingUp = false;
  /** What this run dropped of projects taken from this agent device (UC-60 step 5), for its report. */
  private takenAway: TakenAwayProjects | null = null;
  /** Whether the remote said its keys changed (UC-59 `KeysChanged`): the next run reads them first. */
  private keysChanged = false;
  private current: SyncState = { status: 'idle', pending: 0, rejected: 0, failure: null, lastSyncedAt: null };
  private running: Promise<SyncReport> | null = null;
  /** Work that no sync may run beside (`exclusive`), which a sync starting meanwhile waits for. */
  private holding: Promise<unknown> | null = null;
  private queued: Promise<SyncReport> | null = null;
  private started = false;
  /** Where the vault was moved (UC-55): from then on nothing syncs with the remote. */
  private movedTo: VaultMove | null = null;
  /** That the server deleted the vault (UC-76), as last kept; undefined until read from the mark. */
  private deletion: VaultDeletion | null | undefined = undefined;
  private triggers: Unsubscribe[] = [];
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pushTimer: ReturnType<typeof setTimeout> | undefined;
  /** The remote's device list, which signatures are checked against (AF-08), and when it was read. */
  private deviceList: { list: Signers; at: number } | null = null;
  /** The item limit the remote said when it last refused an item as too large (AF-05); null before. */
  private itemLimit: { bytes: number; paymentsEnabled: boolean } | null = null;

  /** Whether the vault is kept on this device only (UC-54): nothing is ever uploaded or downloaded. */
  readonly keptOnDevice: boolean;

  /** The changes waiting to upload, which signing out warns about (UC-06 AF-01). */
  readonly pendingUploads: PendingUploads = {
    count: async () => (await this.options.items()).countPending(),
  };

  constructor(private readonly options: SyncEngineOptions) {
    this.kinds = options.kinds ?? BUILT_IN_ITEM_KINDS;
    this.clock = options.clock ?? systemClock;
    this.retryMs = options.retryMs ?? DEFAULT_SYNC_RETRY_MS;
    this.pushDelayMs = options.pushDelayMs ?? DEFAULT_PUSH_DELAY_MS;
    this.conflictRetries = options.conflictRetries ?? 3;
    this.newId = options.newId ?? randomUuid;
    this.keptOnDevice = options.keptOnDevice === true;
    this.movedTo = options.movedAway ?? null;
  }

  /** Where the vault was moved, once this device found it moved (UC-55 step 5); null otherwise. */
  get movedAway(): VaultMove | null {
    return this.movedTo;
  }

  get state(): SyncState {
    return this.current;
  }

  /** Registers `listener`, told every new state; answers what unregisters it. */
  subscribe(listener: (state: SyncState) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Registers `listener`, told of every change of another device applied or merged here, so an editor holding the item
   * can take it in (UC-19 AF-01); answers what unregisters it.
   */
  onRemoteChange(listener: (change: RemoteChange) => void): Unsubscribe {
    this.remoteListeners.add(listener);
    return () => this.remoteListeners.delete(listener);
  }

  /**
   * Tells the listeners of `onRemoteChange` of a change another app made to the vault folder, which a scan took in
   * (UC-17): an editor holding the item takes it in as it does another device's (UC-19 AF-01), `by` naming the other app.
   */
  announce(change: RemoteChange): void {
    this.heard(change);
  }

  /**
   * Registers `listener`, told of every permanent deletion asked for here that another device's restoring won over
   * (UC-52); answers what unregisters it.
   */
  onDeletionRefused(listener: (refusal: DeletionRefusal) => void): Unsubscribe {
    this.refusalListeners.add(listener);
    return () => this.refusalListeners.delete(listener);
  }

  /**
   * The item limit the remote said when it refused an item as too large (AF-05, FR-SY-13), in bytes of encrypted
   * content; null while it has said none since this engine started or was cleared. A remote names its limit only then,
   * so a file larger than it is refused before it is added (UC-23 AF-01) and not sent again while it waits.
   */
  knownItemLimit(): number | null {
    return this.itemLimit?.bytes ?? null;
  }

  /** The device's items, the earliest changed first. */
  async items(): Promise<LocalItem[]> {
    return (await this.options.items()).all();
  }

  async item(itemId: string): Promise<LocalItem | null> {
    return (await this.options.items()).get(itemId);
  }

  /**
   * Saves a change on the device (UC-15 step 1) and queues it to upload: at once when the engine is started, at the next
   * sync otherwise. VaultLockedError without the vault's keys, ContentKeyUnavailableError for a key this device lacks.
   */
  async save(change: ItemChangeInput): Promise<LocalItem> {
    const ring = await this.options.keys();
    if (ring === null) {
      throw new VaultLockedError();
    }
    const items = await this.options.items();
    const itemId = change.itemId ?? this.newId();
    const item = await this.locked(itemId, async () => {
      const existing = change.itemId === undefined ? null : await items.get(change.itemId);
      if (change.expectedBody !== undefined && existing !== null && !sameBytes(existing.body, change.expectedBody)) {
        throw new ItemChangedError();
      }
      return this.store(items, ring, itemId, existing, change);
    });
    await this.publish({ pending: await items.countPending() });
    this.schedulePush();
    return item;
  }

  private async store(
    items: SyncItems,
    ring: ContentKeyRing,
    itemId: string,
    existing: LocalItem | null,
    change: ItemChangeInput,
  ): Promise<LocalItem> {
    const contentKeyId = change.contentKeyId ?? existing?.contentKeyId ?? ring.personalKeyId;
    if (contentKeyId === null || !ring.keys.has(contentKeyId)) {
      throw new ContentKeyUnavailableError();
    }
    // Its content or name changed here (UC-38): now; saved again as it is, in or out of the Trash or under another key,
    // it keeps the time it had.
    const kept = existing !== null && existing.name === change.name && sameBytes(existing.body, change.body);
    const item = revised(
      {
        itemId,
        kind: change.kind,
        contentKeyId,
        name: change.name,
        body: change.body.slice(),
        trashedAt: change.trashedAt === undefined ? (existing?.trashedAt ?? null) : change.trashedAt,
        revision: existing?.revision ?? null,
        base: existing?.base ?? null,
        pending: true,
        changedAt: this.clock.now(),
        rejection: existing?.rejection ?? null,
        failure: null,
      },
      change.changedOutsideAt ?? (kept ? existing.revisedAt : this.clock.now()),
    );
    await items.put(item);
    return item;
  }

  /**
   * Keeps another version of an item beside it as a conflict copy (UC-16 step 1, FR-SY-05, FR-SY-07), the one way every
   * conflict copy is made, by this engine's merge and by the editor or the canvas taking in a change made on disk: a new
   * item of the same kind, named after the item, the device `by` and today's date, in the item's folder, free among the
   * items and the `taken` names there, which waits to upload and syncs like any file. Answers the copy as saved.
   * VaultLockedError without the vault's keys.
   */
  async saveConflictCopy(input: ConflictCopyInput): Promise<LocalItem> {
    const ring = await this.options.keys();
    if (ring === null) {
      throw new VaultLockedError();
    }
    const items = await this.options.items();
    const copy = await this.conflictCopy(items, ring.personalKeyId, input);
    if (!ring.keys.has(copy.contentKeyId)) {
      throw new ContentKeyUnavailableError();
    }
    await this.locked(copy.itemId, () => items.put(copy));
    await this.publish({ pending: await items.countPending() });
    this.schedulePush();
    return copy;
  }

  /** The new item a conflict copy is (`saveConflictCopy`): named, keyed and waiting to upload, not stored yet. */
  private async conflictCopy(
    items: SyncItems,
    personalKeyId: string | null,
    { of, kind, body, by, contentKeyId, trashedAt = null, taken = [], revisedAt }: ConflictCopyInput,
  ): Promise<LocalItem> {
    const folder = of.slice(0, of.lastIndexOf('/') + 1);
    const siblings = (await items.states())
      .map((item) => item.name)
      .filter((name) => name.startsWith(folder) && !name.slice(folder.length).includes('/'))
      .map((name) => name.slice(folder.length));
    const keyId = contentKeyId ?? personalKeyId;
    if (keyId === null) {
      throw new ContentKeyUnavailableError();
    }
    return {
      itemId: this.newId(),
      kind,
      contentKeyId: keyId,
      name: conflictCopyPath(of, by, conflictCopyDate(this.clock.now()), [...siblings, ...taken]),
      body: body.slice(),
      trashedAt,
      revision: null,
      base: null,
      pending: true,
      changedAt: this.clock.now(),
      revisedAt: revisedAt ?? this.clock.now(),
      rejection: null,
      failure: null,
    };
  }

  /**
   * Renames or moves an item (UC-20): only its name changes, so it stays the same item, with its history, and the
   * rename uploads as its next revision. Answers the item as saved; null when there is no such item. VaultLockedError
   * without the vault's keys.
   */
  async rename(itemId: string, name: string): Promise<LocalItem | null> {
    if ((await this.options.keys()) === null) {
      throw new VaultLockedError();
    }
    const items = await this.options.items();
    const renamed = await this.locked(itemId, async () => {
      const existing = await items.get(itemId);
      if (existing === null) {
        return null;
      }
      const now = this.clock.now();
      const item: LocalItem = { ...existing, name, pending: true, changedAt: now, revisedAt: now, failure: null };
      await items.put(item);
      return item;
    });
    if (renamed !== null) {
      await this.publish({ pending: await items.countPending() });
      this.schedulePush();
    }
    return renamed;
  }

  /**
   * Puts an item in the Trash at `trashedAt` (UC-50 step 2), or brings it out of it with null (UC-51): only its Trash
   * time changes, so it stays the same item, and the change uploads as its next revision, signed with that time
   * (FR-SY-20, FR-TR-05). Any kind: a file leaves the vault folder for the Trash area; a record stays among its kind,
   * which views leave out while it is in the Trash. Answers the item as saved; null when there is no such item.
   * VaultLockedError without the vault's keys.
   */
  async setTrashed(itemId: string, trashedAt: Date | null): Promise<LocalItem | null> {
    if ((await this.options.keys()) === null) {
      throw new VaultLockedError();
    }
    const items = await this.options.items();
    const changed = await this.locked(itemId, async () => {
      const existing = await items.get(itemId);
      if (existing === null) {
        return null;
      }
      // Put in the Trash or taken out of it here, by the User: no longer a change that won over another's deletion.
      const item: LocalItem = {
        ...unmarked(existing),
        trashedAt,
        pending: true,
        changedAt: this.clock.now(),
        failure: null,
      };
      delete item.deleting;
      await items.put(item);
      return item;
    });
    if (changed !== null) {
      await this.publish({ pending: await items.countPending() });
      this.schedulePush();
    }
    return changed;
  }

  /**
   * Deletes an item in the Trash permanently (UC-52 step 2, FR-TR-04): it leaves the Trash's list at once, and the
   * deletion waits to be sent, as a change does, outliving a restart while the device is offline (AF-01); its Trash
   * change uploads first when it has not yet, since the remote deletes only an item in its Trash. Once the remote
   * deleted it, the item and its file in the Trash area go. An item never uploaded is removed at once, unless its first
   * upload is on its way: the remote may hold it once that ends, so its deletion waits to be sent too. Null when there
   * is no such item; ItemNotInTrashError when it is not in the Trash; VaultLockedError without the vault's keys.
   */
  async deletePermanently(itemId: string): Promise<PermanentDeletion | null> {
    if ((await this.options.keys()) === null) {
      throw new VaultLockedError();
    }
    const items = await this.options.items();
    const asked = await this.locked(itemId, async () => {
      const existing = await items.get(itemId);
      if (existing === null) {
        return null;
      }
      if (existing.trashedAt === null) {
        throw new ItemNotInTrashError();
      }
      const { kind, name } = existing;
      if (existing.revision === null && this.uploading !== itemId) {
        await items.remove(itemId);
        return { itemId, kind, name, removed: true };
      }
      await items.put({ ...existing, deleting: true, pending: true, changedAt: this.clock.now(), failure: null });
      return { itemId, kind, name, removed: false };
    });
    if (asked !== null) {
      await this.publish({ pending: await items.countPending() });
      this.schedulePush();
    }
    return asked;
  }

  /**
   * Takes this device's items onto another remote (UC-55), with no sync beside it (call it within `exclusive`).
   *
   * With `uploads`, the items the device moving the vault uploaded there, each with its revision there and what it
   * uploaded: each item becomes that revision, its merge base what was uploaded, and it waits to upload only when it
   * changed since; an item waiting to be deleted permanently is gone (the new remote never held it), and any other item
   * not uploaded waits to upload as new. Without (null), a device joining the vault there (step 5) or keeping a copy of it
   * (AF-05): every item forgets its revision and keeps its merge base, so the first sync there takes each item's revision
   * as another device's, merging what changed here meanwhile.
   *
   * Either way the feed is read again from the start, and what was learnt of the remote left is forgotten.
   */
  async rebase(uploads: ReadonlyMap<string, { revision: string; uploaded: LocalItem }> | null): Promise<void> {
    const items = await this.forget(uploads);
    this.movedTo = null;
    await this.publish({
      status: 'idle',
      pending: await items.countPending(),
      rejected: 0,
      failure: null,
      lastSyncedAt: null,
    });
    delete this.current.moved;
  }

  /**
   * The device uploaded the vault again after the server deleted it (UC-76), with `uploads` there: its items take their
   * revisions there, as after a move (`rebase`), and the deletion is no longer kept. Call it within `exclusive`.
   */
  async uploadedAgain(uploads: ReadonlyMap<string, { revision: string; uploaded: LocalItem }>): Promise<void> {
    await this.rebase(uploads);
    await this.keepDeletion(null);
  }

  /** What `rebase` does to the items, the feed's cursor and what was learnt of the remote; answers the items. */
  private async forget(
    uploads: ReadonlyMap<string, { revision: string; uploaded: LocalItem }> | null,
  ): Promise<SyncItems> {
    const items = await this.options.items();
    for (const held of await items.all()) {
      await this.locked(held.itemId, async () => {
        const now = await items.get(held.itemId);
        if (now === null) {
          return;
        }
        const moved = uploads?.get(now.itemId);
        if (moved !== undefined) {
          const { uploaded } = moved;
          const changedMeanwhile =
            now.changedAt.getTime() !== uploaded.changedAt.getTime() || !sameContent(now, uploaded);
          await items.put({
            ...unmarked(now),
            revision: moved.revision,
            base: { name: uploaded.name, body: uploaded.body, trashedAt: uploaded.trashedAt },
            pending: changedMeanwhile,
            failure: null,
            rejection: null,
          });
        } else if (uploads !== null && now.deleting === true) {
          await items.remove(now.itemId);
        } else {
          await items.put({
            ...now,
            revision: null,
            pending: uploads !== null || now.pending,
            failure: null,
            rejection: null,
          });
        }
      });
    }
    await items.clearCursor();
    this.sessionRejections.clear();
    this.failureDetails.clear();
    this.deviceList = null;
    this.itemLimit = null;
    return items;
  }

  /** That the server deleted the vault, as the device keeps it (UC-76); null while it holds the vault. */
  private async deletionKept(): Promise<VaultDeletion | null> {
    if (this.deletion === undefined) {
      this.deletion = (await this.options.deletion?.load()) ?? null;
    }
    return this.deletion;
  }

  private async keepDeletion(deletion: VaultDeletion | null): Promise<void> {
    this.deletion = deletion;
    await this.options.deletion?.save(deletion);
  }

  /**
   * Syncs as `work` does, once the vault is on the remote. While the device keeps that the server deleted it (UC-76), the
   * feed says whether a device uploaded it again: still deleted, the sync stops with VaultDeletedError; uploaded again,
   * every item forgets its revision and keeps its merge base, the feed is read from the start, as joining a moved vault
   * does (`rebase(null)`), and what the device that uploaded it lacked, held here and not listed, goes up as new.
   */
  private async syncWith(
    ring: ContentKeyRing,
    device: SigningDevice,
    work: (ring: ContentKeyRing, device: SigningDevice) => Promise<Work>,
  ): Promise<Work & { uploadedAgain?: true }> {
    const deletion = await this.deletionKept();
    if (deletion === null) {
      return work(await this.withNewKeys(ring), device);
    }
    const remote = this.options.remote();
    await remote.listChanges(null);
    // An agent device's projects went with the deletion: it waits for a full device to give them again (UC-60), rather
    // than take every project as taken from it.
    if (ring.personalKeyId === null && (await remote.sealedKeys()).projects?.length === 0) {
      throw new NoProjectsYet(deletion.deletedAt);
    }
    const now = await this.withNewKeys(ring);
    const caughtUp = nothing();
    const items = await this.forget(null);
    await this.pullWith(now, caughtUp);
    for (const held of await items.all()) {
      await this.locked(held.itemId, async () => {
        const item = await items.get(held.itemId);
        if (item !== null && item.revision === null && !item.pending && item.deleting !== true) {
          await items.put({ ...item, pending: true });
        }
      });
    }
    await this.keepDeletion(null);
    const done = await work(now, device);
    return {
      pulled: caughtUp.pulled + done.pulled,
      pushed: caughtUp.pushed + done.pushed,
      merged: caughtUp.merged + done.merged,
      conflictCopies: caughtUp.conflictCopies + done.conflictCopies,
      rejected: caughtUp.rejected + done.rejected,
      uploadedAgain: true,
    };
  }

  /**
   * Runs `work` with no sync beside it (UC-17: a scan of the vault folder, so a download never writes over a file another
   * app changed before the scan saw it): once the sync running now, if any, has ended; a sync asked for meanwhile waits
   * until `work` ends. One such work runs at a time.
   */
  async exclusive<T>(work: () => Promise<T>): Promise<T> {
    for (;;) {
      if (this.holding !== null) {
        await this.holding.catch(() => undefined);
      } else if (this.running !== null) {
        await this.running.catch(() => undefined);
      } else {
        break;
      }
    }
    const held = work();
    this.holding = held;
    try {
      return await held;
    } finally {
      this.holding = null;
    }
  }

  /**
   * Puts in the Trash an attachment or a drawing whose file another app removed (UC-17 step 3, UC-50), when this device
   * has none of its bytes left: those of the revision the remote holds, which this device last synced, are downloaded,
   * checked and kept in the Trash, so the trashing uploads them unchanged with their Trash time.
   *
   * - `trashed`: done, waiting to upload.
   * - `changed-elsewhere`: the remote holds another device's newer revision; its change wins over the deletion (FR-SY-27,
   *   UC-50 AF-06), so nothing is trashed and the next sync brings that version back into the folder.
   * - `unreachable`: offline, or the vault is kept on the device; nothing changes, and a later scan tries again.
   * - `never-uploaded`: no copy of its bytes exists anywhere; nothing changes here, the caller forgets it.
   *
   * Null when there is no such item. VaultLockedError without the vault's keys.
   */
  async trashMissingFile(
    itemId: string,
    trashedAt: Date,
  ): Promise<'trashed' | 'changed-elsewhere' | 'unreachable' | 'never-uploaded' | null> {
    const ring = await this.options.keys();
    if (ring === null) {
      throw new VaultLockedError();
    }
    const items = await this.options.items();
    const local = await items.get(itemId);
    if (local === null) {
      return null;
    }
    if (local.revision === null) {
      return 'never-uploaded';
    }
    if (this.keptOnDevice) {
      return 'unreachable';
    }
    let revision: ItemRevision | null;
    try {
      revision = await this.options.remote().getItem(itemId);
    } catch (error) {
      if (isOffline(error)) {
        return 'unreachable';
      }
      throw error;
    }
    if (revision?.revision !== local.revision || revision.trashedAt !== null) {
      return 'changed-elsewhere';
    }
    const body = await this.heldBody(ring, revision, local);
    if (body === null) {
      return 'changed-elsewhere';
    }
    const done = await this.locked(itemId, async () => {
      const now = await items.get(itemId);
      if (now?.revision !== revision.revision) {
        return 'changed-elsewhere' as const;
      }
      await items.put({
        ...unmarked(now),
        body,
        trashedAt,
        pending: true,
        changedAt: this.clock.now(),
        failure: null,
      });
      return 'trashed' as const;
    });
    await this.publish({ pending: await items.countPending() });
    this.schedulePush();
    return done;
  }

  /**
   * The body of the revision this device holds, read back from the remote (`trashMissingFile`): its signature checked
   * against the vault's devices and its content decrypted, and the same kind and name as held. Null when any of it fails,
   * which records nothing: the revision is one this device accepted before.
   */
  private async heldBody(ring: ContentKeyRing, revision: ItemRevision, local: LocalItem): Promise<Uint8Array | null> {
    const devices = await this.devices(false);
    if ((await checkRevision(revision, devices.devices, false, devices.removedSigners)) !== null) {
      return null;
    }
    const key = await this.keyOf(ring, revision.contentKeyId, 'read');
    if (key === undefined) {
      return null;
    }
    try {
      const plaintext = await decryptItem(key, revision.itemId, revision.contentKeyId, revision.content);
      return plaintext.kind === local.kind && plaintext.name === local.name ? plaintext.body : null;
    } catch (error) {
      if (error instanceof ItemUnreadableError) {
        return null;
      }
      throw error;
    }
  }

  /** Runs `work` once every task before it holding `itemId` is done, and holds it until `work` ends. */
  private async locked<T>(itemId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.itemLocks.get(itemId) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => held);
    this.itemLocks.set(itemId, tail);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.itemLocks.get(itemId) === tail) {
        this.itemLocks.delete(itemId);
      }
    }
  }

  private heard(change: RemoteChange): void {
    for (const listener of [...this.remoteListeners]) {
      listener(change);
    }
  }

  private refusedDeletion(refusal: DeletionRefusal): void {
    for (const listener of [...this.refusalListeners]) {
      listener(refusal);
    }
  }

  /** Downloads and applies every change since the last revision seen, then uploads every queued change. */
  sync(): Promise<SyncReport> {
    return this.serialized(this.fullSync);
  }

  /** Downloads and applies every change since the last revision seen (AF-03). */
  pull(): Promise<SyncReport> {
    return this.serialized(async (ring) => {
      const work = nothing();
      await this.pullWith(ring, work);
      return work;
    });
  }

  /** Uploads every queued change, merging those another device changed first (AF-01). */
  push(): Promise<SyncReport> {
    return this.serialized(async (ring, device) => {
      const work = nothing();
      await this.pushWith(ring, device, work);
      await this.pullRestored(ring, work);
      return work;
    });
  }

  /**
   * Keeps the device in sync: a sync now, at every `ItemsChanged`, `SubscriptionChanged` and (re)connection of `live`,
   * when the network returns, shortly after every save, and every `retryMs` while offline, failing or with changes
   * queued.
   */
  start(triggers: SyncTriggers): void {
    if (this.started) {
      return;
    }
    this.started = true;
    const { live, onOnline, onRemoteChanged } = triggers;
    if (live !== undefined && live !== null) {
      this.triggers.push(
        live.on('ItemsChanged', () => {
          this.syncSoon();
        }),
        // A key replacement stored new keys (UC-59 step 6): the next sync reads them before anything else.
        live.on('KeysChanged', () => {
          this.keysChanged = true;
          this.syncSoon();
        }),
        // The vault was moved (UC-55 step 5): the sync finds where, and stops.
        live.on('VaultMoved', () => {
          this.syncSoon();
        }),
        // The account's subscription changed (UC-72 step 5): the changes its absence held back go up at once.
        live.on('SubscriptionChanged', () => {
          this.syncSoon();
        }),
        live.onStateChange((state) => {
          if (state === 'connected') {
            this.syncSoon();
          }
        }),
      );
    }
    if (onOnline !== undefined) {
      this.triggers.push(
        onOnline(() => {
          this.syncSoon();
        }),
      );
    }
    if (onRemoteChanged !== undefined) {
      this.triggers.push(
        onRemoteChanged(() => {
          this.syncSoon();
        }),
      );
    }
    this.syncSoon();
  }

  /** Stops syncing on its own; answers once a sync running now has ended. */
  async stop(): Promise<void> {
    this.halt();
    await this.running?.catch(() => undefined);
  }

  /**
   * Forgets every item, the cursor and the state: signing out leaves nothing of the vault's sync behind. It does not wait
   * for a sync running now, which may be the one that found the session ended and is waiting for this.
   */
  async clear(): Promise<void> {
    this.halt();
    await (await this.options.items()).clear();
    await this.options.contentKeys?.clear();
    this.sessionRejections.clear();
    this.failureDetails.clear();
    this.deviceList = null;
    this.itemLimit = null;
    this.current = { status: 'idle', pending: 0, rejected: 0, failure: null, lastSyncedAt: null };
    this.emit();
  }

  private halt(): void {
    this.started = false;
    for (const unsubscribe of this.triggers.splice(0)) {
      unsubscribe();
    }
    clearTimeout(this.retryTimer);
    clearTimeout(this.pushTimer);
    this.retryTimer = undefined;
    this.pushTimer = undefined;
  }

  private syncSoon(): void {
    void this.sync().catch(() => undefined);
  }

  private schedulePush(): void {
    if (!this.started) {
      return;
    }
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => {
      this.pushTimer = undefined;
      this.syncSoon();
    }, this.pushDelayMs);
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const { status, pending } = this.current;
    // Kept on the device, or moved away, the changes waiting never upload here: there is nothing to try again. Paused for
    // a payment overdue, they wait for the subscription to be paid, which the server announces (FR-BL-15).
    if (
      !this.started ||
      this.keptOnDevice ||
      status === 'moved' ||
      status === 'deleted' ||
      status === 'paused' ||
      (status !== 'offline' && status !== 'failing' && status !== 'delayed' && pending === 0)
    ) {
      return;
    }
    // A delayed sync waits at least as long as the drive asked (UC-57 AF-02, FR-SY-26).
    const asked = this.current.retryAt === undefined ? 0 : this.current.retryAt.getTime() - this.clock.now().getTime();
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = undefined;
        this.syncSoon();
      },
      Math.max(this.retryMs, asked),
    );
  }

  /**
   * Runs `work` now, or, while a sync runs, once after it: every request made meanwhile shares that one follow-up, a
   * full sync, which does whatever any of them asked.
   */
  private serialized(work: (ring: ContentKeyRing, device: SigningDevice) => Promise<Work>): Promise<SyncReport> {
    if (this.queued !== null) {
      return this.queued;
    }
    if (this.running === null) {
      return this.begin(work);
    }
    const queued = (async () => {
      while (this.running !== null) {
        await this.running.catch(() => undefined);
      }
      this.queued = null;
      return this.begin(this.fullSync);
    })();
    this.queued = queued;
    return queued;
  }

  private begin(work: (ring: ContentKeyRing, device: SigningDevice) => Promise<Work>): Promise<SyncReport> {
    const run = this.run(work).finally(() => {
      this.running = null;
      if (this.queued === null) {
        this.scheduleRetry();
      }
    });
    this.running = run;
    return run;
  }

  private readonly fullSync = async (ring: ContentKeyRing, device: SigningDevice): Promise<Work> => {
    const work = nothing();
    // Where no server purges the Trash (a folder or a drive), a full device does, at most once a day, before it reads
    // the feed, which then no longer lists what went (UC-53 AF-03, FR-TR-07). An agent device never does (§7).
    const remote = this.options.remote();
    if (ring.personalKeyId !== null && remote.purgeExpiredTrash !== undefined) {
      await remote.purgeExpiredTrash(this.clock.now());
    }
    await this.pullWith(ring, work);
    await this.pushWith(ring, device, work);
    await this.pullRestored(ring, work);
    return work;
  };

  /**
   * A sync of a vault kept on the device (UC-54): every issue's draft is numbered from its project's counter as this
   * device holds it, which no other device shares (UC-61 step 3 without the remote). The counter and the issue keep
   * waiting, as every change does here.
   */
  private async onDevice(): Promise<Work> {
    const items = await this.options.items();
    // The issue created first takes the lower number, as when they upload (pushWith).
    const drafts = (await items.pending()).filter((item) => isDraftIssue(item)).sort(draftOrder);
    for (const draft of drafts) {
      const projectId = readRecordProject(draft.body);
      if (projectId === null) {
        continue;
      }
      const counter = issueCounterOf(await items.ofKind(ISSUE_COUNTER_KIND), projectId);
      if (counter === null) {
        continue;
      }
      const number = await this.locked(counter.itemId, async () => {
        const now = await items.get(counter.itemId);
        const taken = now === null ? null : takeIssueNumber(now.body, this.clock.now().getTime());
        if (now === null || taken === null) {
          return null;
        }
        await items.put({ ...now, body: taken.body, pending: true, changedAt: this.clock.now() });
        return taken.number;
      });
      if (number !== null) {
        await this.giveNumber(draft.itemId, number);
      }
    }
    return nothing();
  }

  /** Pulls the restorings that won over deletions this push sent (UC-52), so the items are back before the sync ends. */
  private async pullRestored(ring: ContentKeyRing, work: Work): Promise<void> {
    if (this.restoredMeanwhile) {
      this.restoredMeanwhile = false;
      await this.pullWith(ring, work);
    }
  }

  private async run(work: (ring: ContentKeyRing, device: SigningDevice) => Promise<Work>): Promise<SyncReport> {
    while (this.holding !== null) {
      await this.holding.catch(() => undefined);
    }
    const [ring, device] = await Promise.all([this.options.keys(), this.options.device()]);
    const items = await this.options.items();
    if (this.movedTo !== null) {
      // Moved away (UC-55 step 5): the data stays here, readable, and nothing syncs with the remote it left.
      const state = await this.publish({ status: 'moved', moved: this.movedTo, pending: await items.countPending() });
      return { ...nothing(), pending: state.pending, state };
    }
    if (ring === null || device === null) {
      const state = await this.publish({ status: 'locked', pending: await items.countPending() });
      return { ...nothing(), pending: state.pending, state };
    }
    await this.publish({ status: 'syncing' });
    this.laterKeys.clear();
    this.keysPulled = false;
    this.catchingUp = false;
    this.takenAway = null;
    let status: SyncStatus = 'synced';
    let failed: SyncFailure | null = null;
    let retryAt: Date | undefined;
    let done: Work & { uploadedAgain?: true } = nothing();
    try {
      done = this.keptOnDevice ? await this.onDevice() : await this.syncWith(ring, device, work);
    } catch (error) {
      if (error instanceof NoProjectsYet) {
        const state = await this.publish({
          status: 'deleted',
          deletedAt: error.deletedAt,
          uploadedAgain: true,
          pending: await items.countPending(),
          failure: null,
        });
        return { ...done, pending: state.pending, state };
      }
      if (error instanceof VaultDeletedError) {
        // Deleted after its subscription ended (UC-76 step 3): the data stays here, and nothing goes up until a device
        // uploads the vault again.
        await this.keepDeletion({ deletedAt: error.deletedAt });
        const state = await this.publish({
          status: 'deleted',
          deletedAt: error.deletedAt,
          pending: await items.countPending(),
          failure: null,
        });
        return { ...done, pending: state.pending, state };
      }
      if (error instanceof VaultMovedError) {
        this.movedTo = error.move;
        await this.options.onMoved?.(error.move);
        const state = await this.publish({
          status: 'moved',
          moved: error.move,
          pending: await items.countPending(),
          failure: null,
        });
        return { ...done, pending: state.pending, state };
      }
      if (error instanceof DriveRateLimitedError) {
        status = 'delayed';
        retryAt = error.retryAt;
      } else if (error instanceof DriveSignInExpiredError) {
        status = 'failing';
        failed = { reason: 'drive-signed-out', drive: error.drive };
      } else if (error instanceof DriveNotConnectedError) {
        status = 'failing';
        failed = { reason: 'drive-not-connected', drive: error.drive };
      } else if (error instanceof DriveFullError) {
        status = 'failing';
        failed = { reason: 'drive-full', drive: error.drive };
      } else if (error instanceof FolderUnreachableError) {
        status = 'failing';
        failed = { reason: 'folder-unreachable', folder: error.reason };
      } else if (error instanceof FolderLockedError) {
        status = 'failing';
        failed = { reason: 'folder-locked', holder: error.holder };
      } else if (error instanceof Offline || isOffline(error)) {
        status = 'offline';
      } else if (isSignedOut(error)) {
        status = 'failing';
        failed = { reason: 'signed-out' };
      } else {
        status = 'failing';
        failed = { reason: 'unexpected' };
      }
    }
    const all = await items.states();
    const failure = failed ?? this.failureOf(all);
    const state = await this.publish({
      status:
        status === 'synced' && failure !== null
          ? failure.reason === 'payment-overdue'
            ? 'paused'
            : 'failing'
          : status,
      pending: all.filter((item) => item.pending).length,
      rejected: all.filter((item) => item.rejection !== null).length + this.sessionRejections.size,
      failure,
      lastSyncedAt: status === 'synced' ? this.clock.now() : this.current.lastSyncedAt,
      retryAt,
    });
    const takenAway = this.takeTakenAway();
    return { ...done, pending: state.pending, state, ...(takenAway === null ? {} : { takenAway }) };
  }

  /** What this run dropped of projects taken from this agent device (UC-60), said once: it is cleared as it is read. */
  private takeTakenAway(): TakenAwayProjects | null {
    const taken = this.takenAway;
    this.takenAway = null;
    return taken;
  }

  private failureOf(items: readonly LocalItemState[]): SyncFailure | null {
    for (const reason of FAILURE_ORDER) {
      const item = items.find((each) => each.pending && each.failure === reason);
      if (item !== undefined) {
        const details = this.failureDetails.get(item.itemId);
        return { reason, ...details, ...(reason === 'item-too-large' ? { itemName: item.name } : {}) };
      }
    }
    return null;
  }

  /** The sizes and limits an item's last refusal named, kept for the state while the item waits. */
  private readonly failureDetails = new Map<string, Omit<SyncFailure, 'reason' | 'itemName'>>();

  private async publish(change: Partial<SyncState>): Promise<SyncState> {
    this.current = { ...this.current, ...change };
    if (this.current.status !== 'deleted') {
      delete this.current.deletedAt;
    }
    if (this.current.status !== 'deleted' || change.status === 'deleted') {
      if (change.uploadedAgain === undefined) {
        delete this.current.uploadedAgain;
      }
    }
    this.emit();
    return Promise.resolve(this.current);
  }

  private emit(): void {
    for (const listener of [...this.listeners]) {
      listener(this.current);
    }
  }

  // Pulling ---------------------------------------------------------------------------------------------------------

  private async pullWith(ring: ContentKeyRing, work: Work): Promise<void> {
    const items = await this.options.items();
    const remote = this.options.remote();
    let cursor = await items.cursor();
    // Agent devices' work items naming a project not here yet, which may come later in the feed (UC-32): checked again
    // once the whole feed is read. The cursor is kept before them until then, so a run stopped meanwhile reads them again.
    const deferred: string[] = [];
    for (;;) {
      const feed = await remote.listChanges(cursor);
      if (feed.complete === true) {
        // Every item the remote holds, read whole (UC-56: a folder keeps no tombstone): what this device synced and it
        // no longer lists was deleted permanently there, by another device or the purge.
        await this.removeUnlisted(new Set(feed.changes.map((change) => change.itemId)));
      }
      for (const change of feed.changes) {
        const local = await items.get(change.itemId);
        if (change.deleted === true) {
          await this.removeDeleted(change.itemId);
          continue;
        }
        if (local !== null && local.revision === change.revision) {
          continue;
        }
        const revision = await remote.getItem(change.itemId);
        if (revision === null || (local !== null && local.revision === revision.revision)) {
          continue;
        }
        if ((await this.receive(ring, revision, local, work, true)) === 'deferred') {
          deferred.push(change.itemId);
        }
      }
      cursor = feed.cursor;
      if (deferred.length === 0) {
        await items.saveCursor(cursor);
      }
      if (feed.more !== true || feed.changes.length === 0) {
        break;
      }
    }
    if (deferred.length === 0) {
      await this.caughtUp();
      return;
    }
    for (const itemId of deferred) {
      const local = await items.get(itemId);
      const revision = await remote.getItem(itemId);
      if (revision === null || (local !== null && local.revision === revision.revision)) {
        continue;
      }
      await this.receive(ring, revision, local, work, false);
    }
    await items.saveCursor(cursor);
    await this.caughtUp();
  }

  /** The feed was read whole to its last page: an agent device given a project caught up with it (UC-60 step 2). */
  private async caughtUp(): Promise<void> {
    if (this.catchingUp) {
      this.catchingUp = false;
      await this.options.contentKeys?.caughtUp?.();
    }
  }

  /**
   * Checks, decrypts and applies a downloaded revision, merging it with a change waiting here; with `defer`, an agent
   * device's work item naming a project not here yet is left 'deferred', to be received again once the feed is read.
   */
  private async receive(
    ring: ContentKeyRing,
    revision: ItemRevision,
    local: LocalItem | null,
    work: Work,
    defer: boolean,
  ): Promise<'deferred' | undefined> {
    const theirs = await this.open(ring, revision, local, defer);
    if (theirs === 'deferred') {
      return 'deferred';
    }
    if (theirs === null) {
      work.rejected += 1;
      return undefined;
    }
    const items = await this.options.items();
    const { before, held, lost, restored } = await this.locked(revision.itemId, async () => {
      // Read again: a change saved here while the revision was checked is merged, not overwritten.
      const now = await items.get(revision.itemId);
      let overruled: 'ours' | 'theirs' | null = null;
      let restored = false;
      if (now !== null && removedHereOrThere(now, revision)) {
        await this.keepRemoved(now, revision, theirs.plaintext);
      } else if (now?.deleting === true) {
        // A permanent deletion waits here (UC-52): another device's change to an item still in the Trash keeps it
        // waiting, on the new revision; a restoring wins over it, and the item comes back.
        await this.apply(revision, theirs.plaintext);
        if (revision.trashedAt === null) {
          restored = true;
        } else {
          const applied = await items.get(revision.itemId);
          if (applied !== null) {
            await items.put({ ...applied, deleting: true, pending: true });
          }
        }
      } else if (now?.pending === true) {
        overruled = await this.merge(now, revision, theirs.plaintext, theirs.signer, work);
      } else {
        await this.apply(revision, theirs.plaintext);
      }
      return { before: now, held: await items.get(revision.itemId), lost: overruled === 'ours', restored };
    });
    if (restored && before !== null) {
      this.refusedDeletion({ itemId: before.itemId, kind: before.kind, name: before.name });
    }
    work.pulled += 1;
    const back = cameBack(before, held, lost || theirs.plaintext.overruledDeletion === true);
    this.heard({
      itemId: revision.itemId,
      kind: theirs.plaintext.kind,
      name: held?.name ?? theirs.plaintext.name,
      by: theirs.signer,
      trashed: (held === null ? revision.trashedAt : held.trashedAt) !== null,
      cameBack: back,
      ...(back ? comesWithProject(before, held) : {}),
    });
    return undefined;
  }

  /**
   * The plaintext of a downloaded revision and its signer's name, once its signature holds for a device allowed to make
   * it (AF-08) and its key opens it; null when it is rejected, which is recorded on the device's own copy. With `defer`,
   * an agent device's work item naming a project this device does not hold yet is 'deferred' rather than rejected: the
   * project's record may come later in the same feed (UC-32).
   */
  private async open(
    ring: ContentKeyRing,
    revision: ItemRevision,
    local: LocalItem | null,
    defer: boolean,
  ): Promise<{ plaintext: ItemPlaintext; signer: string } | 'deferred' | null> {
    let devices = await this.devices(false);
    const previouslyTrashed = local === null ? null : local.trashedAt !== null;
    const check = (list: Signers) => checkRevision(revision, list.devices, previouslyTrashed, list.removedSigners);
    let rejection: DownloadRejection | null = isRollback(revision, local) ? 'rollback' : await check(devices);
    if (rejection === 'unknown-device') {
      // A device paired since the list was read is in the next one.
      devices = await this.devices(true);
      rejection = await check(devices);
    }
    let plaintext: ItemPlaintext | null = null;
    if (rejection === null) {
      const key = await this.keyOf(ring, revision.contentKeyId, 'read');
      if (key === undefined) {
        rejection = 'key-unknown';
      } else {
        try {
          plaintext = await decryptItem(key, revision.itemId, revision.contentKeyId, revision.content);
        } catch (error) {
          if (!(error instanceof ItemUnreadableError)) {
            throw error;
          }
          rejection = 'unreadable';
        }
      }
    }
    if (rejection === null && plaintext !== null) {
      const projectKeyId = await this.lineageKeyOf(await this.projectKeyOf(plaintext), revision.contentKeyId);
      rejection =
        checkProjectChange(revision, plaintext.kind, devices.devices, devices.removedSigners) ??
        checkWorkItemProject(revision, plaintext.kind, projectKeyId, devices.devices, devices.removedSigners) ??
        checkWorkItemLinks(
          revision,
          plaintext.kind,
          plaintext.body,
          baseBodyOf(revision, local),
          devices.devices,
          devices.removedSigners,
        ) ??
        checkComment(
          revision,
          plaintext.kind,
          plaintext.body,
          baseBodyOf(revision, local),
          devices.devices,
          devices.removedSigners,
        ) ??
        checkViewChange(
          revision,
          plaintext.kind,
          plaintext.body,
          baseBodyOf(revision, local),
          devices.devices,
          devices.removedSigners,
        ) ??
        (await checkHistoryEntry(
          revision,
          plaintext.kind,
          plaintext.body,
          devices.devices,
          devices.removedSigners,
          async (itemId) => await (await this.options.items()).get(itemId),
        ));
      if (rejection === 'agent-outside-projects' && projectKeyId === null && defer) {
        return 'deferred';
      }
    }
    if (rejection !== null || plaintext === null) {
      await this.reject(revision.itemId, local, rejection ?? 'unreadable');
      return null;
    }
    this.sessionRejections.delete(revision.itemId);
    const signer = devices.devices.find((device) => device.id.toLowerCase() === revision.deviceId.toLowerCase());
    return { plaintext, signer: signer?.name ?? ANOTHER_DEVICE };
  }

  /**
   * The content key of the project whose record holds `plaintext`, as this device holds that project (a work item's,
   * UC-32); null when it holds none, or the item is no project's record.
   */
  private async projectKeyOf(plaintext: ItemPlaintext): Promise<string | null> {
    const projectId =
      plaintext.kind === WORK_ITEM_KIND || plaintext.kind === MILESTONE_KIND || plaintext.kind === VIEW_KIND
        ? holdingProject(plaintext.kind, plaintext.body)
        : null;
    if (projectId === null) {
      return null;
    }
    return (await (await this.options.items()).get(projectId))?.contentKeyId ?? null;
  }

  /**
   * `held`, a project's key as this device holds its record, or `named`, the key a revision names, when a key replacement
   * made one the other's successor (UC-59): the project's records belong to it under either while they are re-encrypted.
   */
  private async lineageKeyOf(held: string | null, named: string): Promise<string | null> {
    if (held === null || held === named) {
      return held;
    }
    const successors = (await this.options.keys())?.successors;
    return latestKeyOf(held, successors) === latestKeyOf(named, successors) ? named : held;
  }

  /**
   * The content key `keyId`: from the run's ring, else from the device's keys now, for a project created since the run
   * began, else, when it reads an item, from the remote's keys, read once a run, for a project created on another
   * device (UC-28). Undefined when none has it.
   */
  private async keyOf(ring: ContentKeyRing, keyId: string, use: 'read' | 'write'): Promise<Uint8Array | undefined> {
    const known = ring.keys.get(keyId) ?? this.laterKeys.get(keyId);
    if (known !== undefined) {
      return known;
    }
    const now = await this.options.keys();
    let key = now?.keys.get(keyId);
    if (key === undefined && use === 'read' && this.options.contentKeys !== undefined && !this.keysPulled) {
      this.keysPulled = true;
      key = (await this.options.contentKeys.pull(this.options.remote()))?.keys.get(keyId);
    } else if (key !== undefined && use === 'write') {
      // Made since the keys were stored at the start of the push: stored now, before the item that names it.
      await this.options.contentKeys?.push(this.options.remote());
    }
    if (key !== undefined) {
      this.laterKeys.set(keyId, key);
    }
    return key;
  }

  private async reject(itemId: string, local: LocalItem | null, rejection: DownloadRejection): Promise<void> {
    if (local === null) {
      this.sessionRejections.add(itemId);
      return;
    }
    const items = await this.options.items();
    await this.locked(itemId, async () => {
      await items.put({ ...((await items.get(itemId)) ?? local), rejection });
    });
  }

  /**
   * The name of the vault's device `deviceId` (UC-45: the device whose later session stopped this one's), from the device
   * list sync reads, read again when it does not name it; "another device" when no device of the list has that id, or the
   * list cannot be read.
   */
  async deviceName(deviceId: string): Promise<string> {
    return (await this.deviceOf(deviceId)).name;
  }

  /**
   * The name and kind of the vault's device `deviceId` (UC-64: the device that wrote a comment, its thread marking agent
   * devices, FR-IS-13), from the device list sync reads, read again when it does not name it. A device removed since is
   * "another device" of the kind it had, marked removed; one no list knows, or when the list cannot be read, "another
   * device" of no kind.
   */
  async deviceOf(deviceId: string): Promise<{ name: string; kind: DeviceKind | null; removed?: boolean }> {
    const wanted = deviceId.toLowerCase();
    if (this.keptOnDevice) {
      // Kept on the device (UC-54): the device alone writes in the vault, and there is no list to read.
      const own = await this.options.device().catch(() => null);
      return own?.id.toLowerCase() === wanted
        ? { name: THIS_DEVICE, kind: 'Full' }
        : { name: ANOTHER_DEVICE, kind: null };
    }
    const found = (list: Signers) => {
      const listed = list.devices.find((device) => device.id.toLowerCase() === wanted);
      if (listed !== undefined) {
        return { name: listed.name, kind: listed.kind };
      }
      // Removed since (UC-69 names it so): its signatures still vouch for what it uploaded before.
      const left = list.removedSigners.find((signer) => signer.id.toLowerCase() === wanted);
      if (left?.former === true) {
        // A device of the remote the vault was moved from (UC-55), by the name it had there.
        return { name: formerDeviceName(left.name ?? null), kind: left.kind };
      }
      return left === undefined ? undefined : { name: ANOTHER_DEVICE, kind: left.kind, removed: true };
    };
    try {
      return (
        found(await this.devices(false)) ?? found(await this.devices(true)) ?? { name: ANOTHER_DEVICE, kind: null }
      );
    } catch {
      return { name: ANOTHER_DEVICE, kind: null };
    }
  }

  private async devices(fresh: boolean): Promise<Signers> {
    const now = this.clock.now().getTime();
    if (!fresh && this.deviceList !== null && now - this.deviceList.at < DEVICE_LIST_MAX_AGE_MS) {
      return this.deviceList.list;
    }
    const { devices, removedSigners } = await this.options.remote().listDevices();
    const list = { devices, removedSigners };
    this.deviceList = { list, at: now };
    return list;
  }

  /**
   * Stores another device's revision as this device's copy and as the merge base (step 4); with `trashedAt` other than
   * the revision's, a merge's (UC-50), the copy keeps that and waits to upload it.
   */
  private async apply(
    revision: ItemRevision,
    plaintext: ItemPlaintext,
    trashedAt: Date | null = revision.trashedAt,
  ): Promise<void> {
    await (
      await this.options.items()
    ).put(
      revised(
        {
          itemId: revision.itemId,
          kind: plaintext.kind,
          contentKeyId: revision.contentKeyId,
          name: plaintext.name,
          body: plaintext.body,
          trashedAt,
          revision: revision.revision,
          base: { name: plaintext.name, body: plaintext.body, trashedAt: revision.trashedAt },
          pending: !sameTime(trashedAt, revision.trashedAt),
          changedAt: this.clock.now(),
          rejection: null,
          failure: null,
        },
        // As its revision says, never this device's clock (UC-38).
        revisedAtOf(plaintext),
      ),
    );
  }

  /**
   * Merges this device's waiting change `local` with another device's `revision` (AF-01, FR-SY-04): a merged item stays
   * queued on the new base. Where both changed the same lines of a note, or both changed a file (FR-SY-05, FR-SY-07),
   * this device's version stays in the item, queued on the other's revision, and the other's is kept beside it as a
   * conflict copy named after the device that signed it (UC-16), a new item queued too: this device uploads both, and
   * the others take both as they are, so every device ends with the same item and the one copy. Whether it is in the
   * Trash merges by `mergeTrashedAt` (UC-50): a change wins over a deletion; a conflict copy follows the item, in the
   * Trash or out of it.
   */
  private async merge(
    local: LocalItem,
    revision: ItemRevision,
    theirs: ItemPlaintext,
    signer: string,
    work: Work,
  ): Promise<'ours' | 'theirs' | null> {
    if (removedHereOrThere(local, revision)) {
      await this.keepRemoved(local, revision, theirs);
      return null;
    }
    const items = await this.options.items();
    const base = local.base === null ? null : { kind: local.kind, name: local.base.name, body: local.base.body };
    const strategy = this.kinds.strategyOf(local.kind);
    // A file's base keeps its name only: whether its bytes changed is told against the bytes deleted.
    const trashBase =
      local.base === null
        ? undefined
        : {
            name: local.base.name,
            body: strategy === 'conflict-copy' ? null : local.base.body,
            trashedAt: local.base.trashedAt ?? null,
          };
    const theirSide = { ...theirs, trashedAt: revision.trashedAt };
    const trashedAt = mergeTrashedAt(trashBase, local, theirSide);
    const overruled = overruledDeletion(trashBase, local, theirSide);
    let merged = mergeItems(strategy, base, plaintextOf(local), theirs);
    if (merged.outcome === 'conflict-copy' && overruled !== null && local.kind === theirs.kind) {
      // A file one side deleted and the other changed (UC-50): the change wins, whole; there is nothing to keep twice.
      const named = mergeItems('name', base, plaintextOf(local), theirs);
      if (named.outcome === 'merged') {
        merged = { ...named, item: { ...named.item, body: overruled === 'ours' ? theirs.body : local.body } };
      }
    }
    const onTheirs = {
      revision: revision.revision,
      base: { name: theirs.name, body: theirs.body, trashedAt: revision.trashedAt },
    };
    // This device's change won over the other's deletion (FR-SY-27), now or in a merge before: its upload says so, for
    // the devices holding the item in their Trash, until it is uploaded.
    const marked = (pending: boolean): Partial<LocalItem> =>
      pending && trashedAt === null && (overruled === 'theirs' || local.overruledDeletion === true)
        ? { overruledDeletion: true }
        : {};
    if (merged.outcome === 'merged') {
      work.merged += 1;
      const contentKeyId = keyOfMerged(local, revision.contentKeyId, theirs, merged.item);
      // Under another key than theirs, it waits too: the key is this device's to upload, as a re-encrypted record's is
      // when another device re-encrypted it first under an older move's key (moved-work-item-records.ts).
      const pending = !(
        merged.item.name === theirs.name &&
        sameBytes(merged.item.body, theirs.body) &&
        sameTime(trashedAt, revision.trashedAt) &&
        contentKeyId === revision.contentKeyId
      );
      // The later of both changes (UC-38); nothing left to upload, the revision's own, as every other device has it.
      const theirTime = revisedAtOf(theirs);
      await items.put(
        revised(
          {
            ...unmarked(local),
            kind: merged.item.kind,
            contentKeyId,
            name: merged.item.name,
            body: merged.item.body,
            trashedAt,
            ...onTheirs,
            pending,
            ...marked(pending),
            rejection: null,
          },
          pending ? laterOf(local.revisedAt, theirTime) : theirTime,
        ),
      );
      return overruled;
    }
    work.conflictCopies += 1;
    await items.put({
      ...unmarked(local),
      name: merged.name,
      trashedAt,
      ...onTheirs,
      pending: true,
      ...marked(true),
      rejection: null,
    });
    const ring = await this.options.keys();
    const copy = await this.conflictCopy(items, ring?.personalKeyId ?? null, {
      of: merged.name,
      kind: theirs.kind,
      body: theirs.body,
      by: signer,
      contentKeyId: revision.contentKeyId,
      trashedAt,
    });
    // The copy keeps the other side's change time (UC-38), unknown when its revision carried none.
    const kept = revised(copy, revisedAtOf(theirs));
    await this.locked(kept.itemId, () => items.put(kept));
    return overruled;
  }

  /**
   * Takes another device's `revision` of an item removed at once (REMOVED_AT_ONCE_KINDS, UC-44), removed here or there:
   * the removal wins. Removed here (`local` in the Trash, its deletion waiting), it stays so on the new revision, its
   * Trash change sent first when the revision is out of the Trash, then its deletion; removed there (the revision in the
   * Trash), the revision is taken as it is, any change waiting here dropped, until the deletion comes.
   */
  private async keepRemoved(local: LocalItem, revision: ItemRevision, theirs: ItemPlaintext): Promise<void> {
    const items = await this.options.items();
    await this.apply(revision, theirs, local.trashedAt ?? revision.trashedAt);
    if (local.deleting === true) {
      const applied = await items.get(revision.itemId);
      if (applied !== null) {
        await items.put({ ...applied, deleting: true, pending: true });
      }
    }
  }

  // Pushing ---------------------------------------------------------------------------------------------------------

  /** Uploads every queued change, those queued meanwhile too (a merge's conflict copy), each tried once. */
  private async pushWith(ring: ContentKeyRing, device: SigningDevice, work: Work): Promise<void> {
    // The projects' keys made here first (UC-28): the remote refuses an item under a key it does not hold.
    await this.options.contentKeys?.push(this.options.remote());
    await this.followReplacedKeys();
    await this.followMovedWorkItems(ring);
    await this.pruneHistory(ring);
    const items = await this.options.items();
    const tried = new Set<string>();
    for (;;) {
      const queued = (await items.pending()).filter((item) => !tried.has(item.itemId));
      if (queued.length === 0) {
        return;
      }
      // A project's records after the projects: their deletions wait for the project's, and a restoring that lost to the
      // project's deletion is not sent for them (UC-31). A work item moved to another project goes first, so a deleted
      // project's tasks reach the Inbox before it leaves (UC-32).
      // Issues are numbered as they upload (UC-61): the one created first takes the lower number.
      queued.sort((a, b) => uploadRank(a) - uploadRank(b) || draftOrder(a, b));
      for (const item of queued) {
        tried.add(item.itemId);
        if ((await this.upload(ring, device, item, work)) === 'stop') {
          return;
        }
      }
    }
  }

  /**
   * The ring, read again from the remote first when it said its keys changed (UC-59 `KeysChanged`), and on an agent
   * device at every sync (UC-60): a project given to it is read from the start of the feed, and the items of a project
   * taken from it are dropped, before anything goes up.
   */
  private async withNewKeys(ring: ContentKeyRing): Promise<ContentKeyRing> {
    const agent = ring.personalKeyId === null;
    if ((!this.keysChanged && !agent) || this.options.contentKeys === undefined) {
      return ring;
    }
    this.keysChanged = false;
    this.keysPulled = true;
    const now = (await this.options.contentKeys.pull(this.options.remote())) ?? ring;
    if (now.lost !== undefined && now.lost.length > 0) {
      await this.dropLost(now.lost);
    }
    if (now.catchingUp === true) {
      // The project's items older than the cursor are read too (UC-60 step 2): the feed again from its start, the items
      // held at the same revision skipped. The mark goes once its last page is read (pullWith).
      this.catchingUp = true;
      await (await this.options.items()).clearCursor();
    }
    return now;
  }

  /**
   * Drops the items under `lost`, the keys of projects taken from this agent device (UC-60 step 5): the projects' records,
   * their work items and their changes never uploaded, said once through `onProjectsTakenAway`. Then the keys are no
   * longer named; a sync stopped before that drops them again.
   */
  private async dropLost(lost: readonly string[]): Promise<void> {
    const items = await this.options.items();
    const keys = new Set(lost);
    const projects: TakenAwayProject[] = [];
    let unsentChanges = 0;
    for (const item of await items.all()) {
      if (!keys.has(item.contentKeyId)) {
        continue;
      }
      await this.locked(item.itemId, async () => {
        const now = await items.get(item.itemId);
        if (now === null || !keys.has(now.contentKeyId)) {
          return;
        }
        if (now.pending) {
          unsentChanges += 1;
        }
        const record = now.kind === PROJECT_KIND ? readProjectRecord(now.body) : null;
        if (record !== null) {
          projects.push({ id: now.itemId, key: record.key, name: record.name });
        }
        await items.remove(now.itemId);
      });
      this.failureDetails.delete(item.itemId);
    }
    if (projects.length > 0 || unsentChanges > 0) {
      const taken = { projects, unsentChanges };
      await this.options.onProjectsTakenAway?.(taken);
      this.takenAway =
        this.takenAway === null
          ? taken
          : {
              projects: [...this.takenAway.projects, ...projects],
              unsentChanges: this.takenAway.unsentChanges + unsentChanges,
            };
      await this.publish({ pending: await items.countPending() });
    }
    await this.options.contentKeys?.forgetLost?.(lost);
  }

  /**
   * Puts each change waiting under a key a key replacement replaced (UC-59, AF-02) under its successor, before it goes
   * up: the remote refuses the replaced key, and the removed device holds it. Its content and its change time stay as
   * they were.
   */
  private async followReplacedKeys(): Promise<void> {
    const ring = await this.options.keys();
    const successors = ring?.successors;
    if (successors === undefined || successors.size === 0) {
      return;
    }
    const items = await this.options.items();
    for (const state of await items.pending()) {
      if (latestKeyOf(state.contentKeyId, successors) !== state.contentKeyId) {
        await this.rekey(state.itemId, successors, ring?.personalKeyId != null);
      }
    }
  }

  /**
   * Puts `itemId` under the latest successor of its key, as `followReplacedKeys` does; answers whether it did. With
   * `records`, a full device's, a project's record naming a replaced key as the project's is changed to name its
   * successor, that field alone, so the project's new records go under it on every device.
   */
  private async rekey(itemId: string, successors: ReadonlyMap<string, string>, records = false): Promise<boolean> {
    const items = await this.options.items();
    let done = false;
    await this.locked(itemId, async () => {
      const now = await items.get(itemId);
      if (now === null || now.deleting === true) {
        return;
      }
      const latest = latestKeyOf(now.contentKeyId, successors);
      const named = records && now.kind === PROJECT_KIND ? readProjectRecord(now.body)?.contentKeyId : undefined;
      const project = named === undefined ? named : latestKeyOf(named, successors);
      if (latest === now.contentKeyId && project === named) {
        return;
      }
      const body =
        project === named || project === undefined
          ? now.body
          : changeRecord(now.body, { contentKeyId: project }, this.clock.now().getTime());
      await items.put({ ...now, body, contentKeyId: latest, pending: true, failure: null });
      done = true;
    });
    return done;
  }

  /**
   * How many items this device holds under one of `keyIds` (UC-59 step 4): what a key replacement re-encrypts, the Trash
   * included; one waiting for its permanent deletion, or whose last download was rejected, is not counted.
   */
  async countUnderKeys(keyIds: ReadonlySet<string>): Promise<number> {
    const items = await this.options.items();
    return (await items.all()).filter((item) => keyIds.has(item.contentKeyId) && rekeyable(item)).length;
  }

  /**
   * Re-encrypts, for a key replacement (UC-59 step 4), up to `limit` items held under a key `successors` replaced: each
   * is queued under the latest successor, its content and its change times as they were, and goes up with the next push,
   * signed by this device. Answers how many it queued.
   */
  async rekeyReplaced(successors: ReadonlyMap<string, string>, limit: number): Promise<number> {
    const items = await this.options.items();
    let queued = 0;
    for (const item of await items.all()) {
      if (queued >= limit) {
        break;
      }
      if (successors.has(item.contentKeyId) && rekeyable(item) && (await this.rekey(item.itemId, successors, true))) {
        queued += 1;
      }
    }
    return queued;
  }

  /**
   * Supersedes, for a key replacement (UC-59 step 5), what the remote still keeps under a key `successors` replaced
   * because this device rejected it (AF-08): no re-encryption of the items it holds reaches it, and the remote would
   * refuse to retire the key for good. Of an item held here, the version this device kept takes the rejected revision's
   * place, re-encrypted under the successor and signed here; one of which it never accepted any version goes from the
   * remote, an empty item put in the Trash and deleted permanently (UC-52). Nothing of a rejected revision is ever
   * re-signed. Only a full device does it; answers how many items it queued.
   */
  async supersedeRejected(successors: ReadonlyMap<string, string>): Promise<number> {
    const ring = await this.options.keys();
    if (ring?.personalKeyId == null || successors.size === 0) {
      return 0;
    }
    const items = await this.options.items();
    const remote = this.options.remote();
    let queued = 0;
    let cursor: string | null = null;
    for (;;) {
      const feed = await remote.listChanges(cursor);
      for (const change of feed.changes) {
        if (change.deleted === true) {
          continue;
        }
        const local = await items.get(change.itemId);
        if (
          local !== null &&
          (local.revision === change.revision || local.rejection === null || local.deleting === true)
        ) {
          continue;
        }
        const current = await remote.getItem(change.itemId);
        if (
          current !== null &&
          successors.has(current.contentKeyId) &&
          (await this.supersede(ring, current, successors))
        ) {
          queued += 1;
        }
      }
      cursor = feed.cursor;
      if (feed.more !== true || feed.changes.length === 0) {
        return queued;
      }
    }
  }

  /** Supersedes the rejected revision `current`, as `supersedeRejected` says; answers whether it queued anything. */
  private async supersede(
    ring: ContentKeyRing,
    current: ItemRevision,
    successors: ReadonlyMap<string, string>,
  ): Promise<boolean> {
    const items = await this.options.items();
    const { itemId } = current;
    if ((await items.get(itemId)) === null) {
      // Checked once more first: accepted now, it is this device's to re-encrypt as any other item.
      await this.receive(ring, current, null, nothing(), false);
      if ((await items.get(itemId)) !== null) {
        return this.rekey(itemId, successors, true);
      }
      const now = this.clock.now();
      return this.locked(itemId, async () => {
        if ((await items.get(itemId)) !== null) {
          return false;
        }
        await items.put({
          itemId,
          kind: SUPERSEDED_KIND,
          contentKeyId: latestKeyOf(current.contentKeyId, successors),
          name: SUPERSEDED_KIND,
          body: new Uint8Array(0),
          trashedAt: now,
          revision: current.revision,
          base: null,
          pending: true,
          deleting: true,
          changedAt: now,
          rejection: null,
          failure: null,
        });
        return true;
      });
    }
    const based = await this.locked(itemId, async () => {
      const now = await items.get(itemId);
      if (now === null || now.deleting === true || now.rejection === null) {
        return false;
      }
      // AF-08: the version this device kept goes up on the rejected revision, which it replaces on the remote.
      await items.put({ ...now, revision: current.revision, pending: true, failure: null });
      return true;
    });
    if (based) {
      await this.rekey(itemId, successors, true);
    }
    return based;
  }

  /**
   * Re-encrypts, on a full device, the comments and history entries held under another key than their work item's, a
   * task or an issue moved since to another project (moved-work-item-records.ts, the owner's decision of 2026-12-12):
   * each is queued under its work item's key, its content and change time as they were, and goes up with this push,
   * signed by this device; nothing of it is recorded in the history. An agent device, which holds no personal key, never
   * does. One under a key this device cannot find is left for a later sync.
   */
  private async followMovedWorkItems(ring: ContentKeyRing): Promise<void> {
    if (ring.personalKeyId === null) {
      return;
    }
    const items = await this.options.items();
    const [workItems, milestones, comments, entries] = await Promise.all([
      items.ofKind(WORK_ITEM_KIND),
      items.ofKind(MILESTONE_KIND),
      items.ofKind(COMMENT_KIND),
      items.ofKind(HISTORY_ENTRY_KIND),
    ]);
    // A milestone's history entries follow it as a work item's do (UC-65).
    for (const { itemId, contentKeyId } of movedWorkItemRecords(
      [...workItems, ...milestones],
      [...comments, ...entries],
    )) {
      if ((await this.keyOf(ring, contentKeyId, 'read')) === undefined) {
        continue;
      }
      await this.locked(itemId, async () => {
        // Read again: a change saved meanwhile keeps its content, under the issue's key.
        const now = await items.get(itemId);
        if (now !== null && now.contentKeyId !== contentKeyId && now.deleting !== true && now.trashedAt === null) {
          await items.put({ ...now, contentKeyId, pending: true, changedAt: this.clock.now(), failure: null });
        }
      });
    }
  }

  /**
   * Removes, on a full device, the history entries older than 1 year (UC-69 AF-03, FR-HI-05): each goes through the Trash
   * to its permanent deletion, as a draft's entries do (ItemHistory.forget), sent with this push. Another full device
   * doing the same meanwhile finds it gone, which is what it wanted; another device still holding it takes the removal
   * (REMOVED_AT_ONCE_KINDS). An agent device never deletes (FR-SY-22): it only stops listing them (HistoryReview).
   */
  private async pruneHistory(ring: ContentKeyRing): Promise<void> {
    if (ring.personalKeyId === null) {
      return;
    }
    const items = await this.options.items();
    const cutoff = historyCutoff(this.clock.now());
    for (const item of await items.ofKind(HISTORY_ENTRY_KIND)) {
      const entry = item.deleting === true ? null : readHistoryEntry(item.itemId, item.body);
      if (entry !== null && entry.at < cutoff) {
        await this.removeRecord(item.itemId);
      }
    }
  }

  /**
   * Removes, on a full device, what an item deleted permanently leaves (FR-HI-05, FR-TR-04): its history entries and, for
   * an issue, its comments and theirs (UC-64), each deleted from the remote as `pruneHistory` deletes an old entry. Run
   * when this device's deletion went through and when another device's, or the purge's, reaches it (UC-52, UC-53), so
   * the first full device to learn of it removes them, and the others find them gone.
   */
  private async forgetHistoryOf(deleted: Pick<LocalItem, 'itemId' | 'kind'>): Promise<void> {
    if (deleted.kind === HISTORY_ENTRY_KIND || deleted.kind === COMMENT_KIND) {
      return;
    }
    const ring = await this.options.keys();
    if (ring?.personalKeyId == null) {
      return;
    }
    const items = await this.options.items();
    const wanted = deleted.itemId.toLowerCase();
    for (const item of await items.ofKind(HISTORY_ENTRY_KIND)) {
      const entry = item.deleting === true ? null : readHistoryEntry(item.itemId, item.body);
      if (entry !== null && (entry.item.toLowerCase() === wanted || entry.workItem?.toLowerCase() === wanted)) {
        await this.removeRecord(item.itemId);
      }
    }
    for (const item of await items.ofKind(COMMENT_KIND)) {
      const record = item.deleting === true ? null : readCommentRecord(item.body);
      if (record?.workItem.toLowerCase() === wanted) {
        await this.removeRecord(item.itemId);
      }
    }
  }

  /**
   * Puts the record `itemId` on its way to its permanent deletion: in the Trash, its deletion waiting to be sent after its
   * Trash change; one never uploaded goes at once.
   */
  private async removeRecord(itemId: string): Promise<void> {
    const items = await this.options.items();
    await this.locked(itemId, async () => {
      const now = await items.get(itemId);
      if (now === null || now.deleting === true) {
        return;
      }
      if (now.revision === null && this.uploading !== itemId) {
        await items.remove(itemId);
        return;
      }
      await items.put({
        ...now,
        trashedAt: now.trashedAt ?? this.clock.now(),
        deleting: true,
        pending: true,
        changedAt: this.clock.now(),
        failure: null,
      });
    });
  }

  /** Uploads one queued item; 'stop' when no other upload can succeed now (the account's quota or subscription). */
  private async upload(ring: ContentKeyRing, device: SigningDevice, queued: LocalItem, work: Work) {
    let local: LocalItem | null = queued;
    const holder = heldBy(queued);
    if (holder !== null) {
      // A project's column, view, counter or work item goes with its project, never without it (UC-31, UC-52 AF-04).
      const project = await (await this.options.items()).get(holder);
      if (
        queued.deleting === true &&
        project !== null &&
        deletedWithProject(queued.kind, queued.body, queued.trashedAt)
      ) {
        // Its permanent deletion is sent once the project's went through: while that waits, so does this one; when it
        // was refused, as another device restored the project first, this one is dropped and the record kept.
        if (project.deleting !== true) {
          await this.dropDeletion(queued);
        }
        return 'next';
      }
      if (queued.deleting !== true && project === null) {
        // The project was deleted permanently: no change of its records is sent, and they go when the deletion of
        // each comes, or the purge's.
        return 'next';
      }
    }
    if (ring.personalKeyId === null && othersEntry(queued, device)) {
      // An agent device uploads only its own history entries (§7): another device's, which it never re-encrypts, waits
      // refused, as other devices would reject it (revision-check.ts, 'agent-history').
      await this.fail(queued, 'agent-refused');
      return 'next';
    }
    if (local.deleting === true && local.base?.trashedAt != null) {
      // The remote holds the item in the Trash, as this device last had it: the deletion is sent (UC-52 step 2).
      return this.sendDeletion(local, work);
    }
    for (let attempt = 0; local !== null && local.pending && attempt <= this.conflictRetries; attempt++) {
      if (isDraftIssue(local)) {
        // An issue is uploaded with its number, never without (UC-61 step 3): one that cannot be numbered now waits. A
        // merge with another device's revision can make one a draft again, another project's number with its project
        // (UC-62, work-item-records.ts `numberedIn`): it is numbered again before it goes up.
        const numbered = await this.numbered(ring, device, local, work);
        if (numbered === null) {
          return 'next';
        }
        local = numbered;
      }
      const key = await this.keyOf(ring, local.contentKeyId, 'write');
      if (key === undefined) {
        await this.fail(local, 'key-unknown');
        return 'next';
      }
      if (this.itemLimit !== null && encryptedItemSize(plaintextOf(local)) > this.itemLimit.bytes) {
        // Refused already at this size: it waits, failing, without being sent again.
        this.failureDetails.set(local.itemId, {
          itemBytes: this.itemLimit.bytes,
          paymentsEnabled: this.itemLimit.paymentsEnabled,
        });
        await this.fail(local, 'item-too-large');
        return 'next';
      }
      const sealed = await sealUpload(key, device, local, local.revision);
      // Marked as uploading under the item's lock: a permanent deletion asked for since the push read the item either
      // removed it already, and nothing is sent, or finds it uploading and waits for it (UC-52).
      const sending = local.itemId;
      const still = await this.locked(sending, async () => {
        const now = await (await this.options.items()).get(sending);
        if (now !== null) {
          this.uploading = sending;
        }
        return now !== null;
      });
      if (!still) {
        return 'next';
      }
      let revision: string;
      try {
        revision = await this.options.remote().putItem(sealed);
      } catch (error) {
        this.uploading = null;
        if (error instanceof RemoteConflictError) {
          local = await this.refresh(ring, local, work);
          continue;
        }
        if (error instanceof RemoteItemDeletedError) {
          // Deleted permanently on another device or by the purge (UC-52, UC-53): the deletion wins over this change.
          await this.removeDeleted(local.itemId);
          return 'next';
        }
        return this.refused(local, error);
      }
      await this.uploaded(local, revision);
      this.uploading = null;
      this.failureDetails.delete(local.itemId);
      work.pushed += 1;
      if (local.deleting === true) {
        // Its Trash change is on the remote now: the deletion follows.
        const now = await (await this.options.items()).get(local.itemId);
        return now?.deleting === true ? this.sendDeletion(now, work) : 'next';
      }
      return 'next';
    }
    return 'next';
  }

  /**
   * Gives the draft issue `draft` its number (UC-61 step 3, FR-SY-23, issue-numbers.ts): reads its project's issue counter
   * from the remote, takes its next number and uploads the counter with the one after it, on condition that it is still
   * the revision read (FR-SY-01); refused because another device took the number first, reads it again and takes the
   * next (AF-03). The counter is uploaded first when it was made here and never was. Then the number is written in the
   * issue, which uploads as any change: answers it so. Null when it cannot be numbered now (no counter here or on the
   * remote, or one this device rejects), and the issue waits for the next sync; offline, the sync stops as offline (AF-04).
   */
  private async numbered(
    ring: ContentKeyRing,
    device: SigningDevice,
    draft: LocalItem,
    work: Work,
  ): Promise<LocalItem | null> {
    const items = await this.options.items();
    const projectId = readRecordProject(draft.body);
    const counters: LocalItem[] = [];
    for (const state of await items.states()) {
      const held = state.kind === ISSUE_COUNTER_KIND ? await items.get(state.itemId) : null;
      if (held !== null) {
        counters.push(held);
      }
    }
    let counter = projectId === null ? null : issueCounterOf(counters, projectId);
    if (counter?.revision === null) {
      // Made here with its project, and not uploaded yet: it goes first.
      if ((await this.upload(ring, device, counter, work)) === 'stop') {
        return null;
      }
      counter = await items.get(counter.itemId);
    }
    if (counter?.revision == null) {
      return null;
    }
    const counterId = counter.itemId;
    const remote = this.options.remote();
    for (let tries = 0; tries < NUMBERING_TRIES; tries++) {
      const current = await remote.getItem(counterId);
      if (current === null) {
        return null;
      }
      const local = await items.get(counterId);
      let read: ItemPlaintext;
      if (local?.revision === current.revision && local.base !== null) {
        // The revision this device holds already, checked when it came: its copy says what it holds.
        read = { kind: local.kind, name: local.base.name, body: local.base.body };
      } else {
        const opened = await this.open(ring, current, local, false);
        if (opened === null || opened === 'deferred') {
          work.rejected += 1;
          return null;
        }
        read = opened.plaintext;
      }
      const now = this.clock.now();
      const taken = takeIssueNumber(read.body, now.getTime());
      const key = await this.keyOf(ring, current.contentKeyId, 'write');
      if (taken === null || key === undefined) {
        return null;
      }
      const plaintext: ItemPlaintext = { kind: read.kind, name: read.name, body: taken.body, changedAt: now.getTime() };
      const signed = {
        itemId: counterId,
        baseRevision: current.revision,
        contentKeyId: current.contentKeyId,
        trashedAt: current.trashedAt,
        content: await encryptItem(key, counterId, current.contentKeyId, plaintext),
      };
      const signature = await signRevision(device.signingPrivateKey, signed);
      let revision: string;
      try {
        revision = await remote.putItem({ ...signed, deviceId: device.id, signature });
      } catch (error) {
        if (error instanceof RemoteConflictError) {
          // Another device took this number first (AF-03): the counter is read again.
          continue;
        }
        if (isFolderFailure(error)) {
          throw error;
        }
        if (isOffline(error)) {
          throw new Offline();
        }
        await this.refused(local ?? counter, error);
        return null;
      }
      work.pushed += 1;
      await this.counterTaken(counterId, current, plaintext, taken.field, revision);
      return this.giveNumber(draft.itemId, taken.number);
    }
    return null;
  }

  /**
   * Keeps the counter this device uploaded, numbered `revision`: its copy and its merge base. A change of the counter
   * waiting here (its project's deletion, UC-31) stays waiting on the new revision, with the next number taken.
   */
  private async counterTaken(
    counterId: string,
    read: ItemRevision,
    uploaded: ItemPlaintext,
    next: { v: unknown; t: number },
    revision: string,
  ): Promise<void> {
    const items = await this.options.items();
    await this.locked(counterId, async () => {
      const now = await items.get(counterId);
      const base = { name: uploaded.name, body: uploaded.body, trashedAt: read.trashedAt };
      if (now?.pending === true) {
        await items.put({ ...now, body: withNextNumber(now.body, next), revision, base });
        return;
      }
      await items.put({
        itemId: counterId,
        kind: uploaded.kind,
        contentKeyId: read.contentKeyId,
        name: uploaded.name,
        body: uploaded.body,
        trashedAt: read.trashedAt,
        revision,
        base,
        pending: false,
        changedAt: this.clock.now(),
        revisedAt: this.clock.now(),
        rejection: null,
        failure: null,
      });
    });
  }

  /**
   * Writes the number `number` in the issue `issueId`, with the project it is its number in (`numberedIn`), at this
   * device's time, to upload: the issue as saved.
   */
  private async giveNumber(issueId: string, number: number): Promise<LocalItem | null> {
    const items = await this.options.items();
    return this.locked(issueId, async () => {
      const now = await items.get(issueId);
      if (now === null) {
        return null;
      }
      const at = this.clock.now();
      const item: LocalItem = {
        ...now,
        body: changeRecord(now.body, { number, numberedIn: readRecordProject(now.body) }, at.getTime()),
        pending: true,
        changedAt: at,
        revisedAt: at,
        failure: null,
      };
      await items.put(item);
      return item;
    });
  }

  /**
   * Drops the permanent deletion waiting for `local`, whose project's deletion was refused (UC-31, UC-52 AF-04): it stays
   * as it is, in the Trash, out of it once the restoring of it comes; a move to the Trash not sent yet still is.
   */
  private async dropDeletion(local: LocalItem): Promise<void> {
    const items = await this.options.items();
    await this.locked(local.itemId, async () => {
      const now = await items.get(local.itemId);
      if (now?.deleting !== true) {
        return;
      }
      const kept: LocalItem = { ...now, pending: now.base?.trashedAt == null, failure: null };
      delete kept.deleting;
      await items.put(kept);
    });
  }

  /**
   * Sends the permanent deletion of `local` (UC-52 step 2): once done, or when the remote no longer has the item (AF-02),
   * the item goes here too. When another device restored it first, the remote refuses, nothing is deleted, the deletion
   * is dropped and the restoring pulled, and the listeners hear it.
   */
  private async sendDeletion(local: LocalItem, work: Work): Promise<'next' | 'stop'> {
    const items = await this.options.items();
    try {
      await this.options.remote().deleteItem(local.itemId);
    } catch (error) {
      if (error instanceof RemoteItemNotTrashedError) {
        await this.locked(local.itemId, async () => {
          const now = (await items.get(local.itemId)) ?? local;
          const kept: LocalItem = { ...now, pending: false, failure: null };
          delete kept.deleting;
          await items.put(kept);
        });
        this.restoredMeanwhile = true;
        this.refusedDeletion({ itemId: local.itemId, kind: local.kind, name: local.name });
        return 'next';
      }
      return this.refused(local, error);
    }
    await this.locked(local.itemId, () => items.remove(local.itemId));
    this.failureDetails.delete(local.itemId);
    work.pushed += 1;
    await this.forgetHistoryOf(local);
    return 'next';
  }

  /**
   * The content key of an item this device removed as deleted permanently on another device since the engine started
   * (UC-52): what a change still waiting in an editor, kept as a new item (FR-SY-27), is encrypted with, as the item
   * was. Null when no such item was removed.
   */
  contentKeyOfDeleted(itemId: string): string | null {
    return this.deletedKeys.get(itemId) ?? null;
  }

  /**
   * Removes an item another device deleted permanently, or the purge did (UC-52, UC-53): from the Trash here, or from
   * the vault folder when it is out of the Trash here. A note, drawing or file held here out of the Trash with a change
   * to its body or name not uploaded yet is kept instead, as a new item (FR-SY-27): a new id, the same kind, content key
   * and path, numbered when another item has taken that path since, waiting to upload like any new file; the deleted
   * item stays deleted. Without such a change, the item goes, and any other change of it waiting is dropped. The
   * listeners hear either, so an editor holding it closes, or follows the kept item.
   */
  /**
   * Removes, as deleted permanently, every item this device synced that `listed`, a remote's whole listing, does not
   * name; an item never uploaded stays, and one changed here since comes back as a new item (FR-SY-28).
   */
  private async removeUnlisted(listed: ReadonlySet<string>): Promise<void> {
    const items = await this.options.items();
    for (const state of await items.states()) {
      if (state.revision !== null && !listed.has(state.itemId)) {
        await this.removeDeleted(state.itemId);
      }
    }
  }

  private async removeDeleted(itemId: string): Promise<void> {
    const items = await this.options.items();
    const { removed, kept } = await this.locked(itemId, async () => {
      const local = await items.get(itemId);
      if (local === null) {
        return { removed: null, kept: null };
      }
      const keep =
        (await changedHere(local)) && (await projectHeld(items, local)) ? await this.keptItem(items, local) : null;
      await items.remove(itemId);
      if (keep !== null) {
        await items.put(keep);
      }
      return { removed: local, kept: keep };
    });
    this.failureDetails.delete(itemId);
    if (removed !== null) {
      this.deletedKeys.set(itemId, removed.contentKeyId);
      await this.forgetHistoryOf(removed);
    }
    if (kept !== null) {
      await this.publish({ pending: await items.countPending() });
      this.schedulePush();
      this.heard({
        itemId: kept.itemId,
        kind: kept.kind,
        name: kept.name,
        by: ANOTHER_DEVICE,
        trashed: false,
        cameBack: true,
        keptFrom: itemId,
      });
      return;
    }
    if (removed !== null && removed.deleting !== true) {
      this.heard({
        itemId,
        kind: removed.kind,
        name: removed.name,
        by: ANOTHER_DEVICE,
        trashed: true,
        cameBack: false,
        deleted: true,
      });
    }
  }

  /**
   * The new item a change deleted permanently elsewhere is kept as (FR-SY-27, `removeDeleted`): its path, or the first
   * numbered name free there when another item holds that path now.
   */
  private async keptItem(items: SyncItems, local: LocalItem): Promise<LocalItem> {
    let name = local.name;
    // A record (a work item, UC-33) is named by its kind, never by a path: its new item keeps the name.
    if (VAULT_FILE_KINDS.has(local.kind)) {
      const folder = local.name.slice(0, local.name.lastIndexOf('/') + 1);
      // Only the items out of the Trash hold a path: one in the Trash under the same name does not take it.
      const siblings = (await items.all())
        .filter((item) => item.itemId !== local.itemId && item.trashedAt === null)
        .map((item) => item.name)
        .filter((each) => each.startsWith(folder) && !each.slice(folder.length).includes('/'))
        .map((each) => each.slice(folder.length));
      name = folder + freeEntryName(local.name.slice(folder.length), siblings);
    }
    return {
      itemId: this.newId(),
      kind: local.kind,
      contentKeyId: local.contentKeyId,
      name,
      body: local.body.slice(),
      trashedAt: null,
      revision: null,
      base: null,
      pending: true,
      changedAt: this.clock.now(),
      ...(local.revisedAt === undefined ? {} : { revisedAt: local.revisedAt }),
      rejection: null,
      failure: null,
    };
  }

  /** After a stale upload: the current revision, merged into the waiting change; null when it cannot be. */
  private async refresh(ring: ContentKeyRing, local: LocalItem, work: Work): Promise<LocalItem | null> {
    const items = await this.options.items();
    const current = await this.options.remote().getItem(local.itemId);
    if (current === null) {
      // The item is gone from the remote: this change makes it again.
      return this.locked(local.itemId, async () => {
        const again = { ...((await items.get(local.itemId)) ?? local), revision: null };
        await items.put(again);
        return again;
      });
    }
    // Not deferred: merging a change made here, its project, if any, is here.
    const theirs = await this.open(ring, current, local, false);
    if (theirs === null || theirs === 'deferred') {
      work.rejected += 1;
      return null;
    }
    const { before, merged, lost } = await this.locked(local.itemId, async () => {
      const now = (await items.get(local.itemId)) ?? local;
      const overruled = await this.merge(now, current, theirs.plaintext, theirs.signer, work);
      return { before: now, merged: await items.get(local.itemId), lost: overruled === 'ours' };
    });
    if (merged !== null) {
      const back = cameBack(before, merged, lost || theirs.plaintext.overruledDeletion === true);
      this.heard({
        itemId: merged.itemId,
        kind: merged.kind,
        name: merged.name,
        by: theirs.signer,
        trashed: merged.trashedAt !== null,
        cameBack: back,
        ...(back ? comesWithProject(before, merged) : {}),
      });
    }
    return merged;
  }

  /** Records that `uploaded` is stored as `revision`; a change saved meanwhile stays queued on that base. */
  private async uploaded(uploaded: LocalItem, revision: string): Promise<void> {
    const items = await this.options.items();
    await this.locked(uploaded.itemId, async () => {
      const now = (await items.get(uploaded.itemId)) ?? uploaded;
      const changedMeanwhile = now.changedAt.getTime() !== uploaded.changedAt.getTime() || !sameContent(now, uploaded);
      // Uploaded: what this device changes next is made from it, not from before a deletion.
      await items.put({
        ...unmarked(now),
        revision,
        base: { name: uploaded.name, body: uploaded.body, trashedAt: uploaded.trashedAt },
        pending: changedMeanwhile || now.deleting === true,
        failure: null,
        rejection: null,
      });
    });
  }

  private async refused(local: LocalItem, error: unknown): Promise<'next' | 'stop'> {
    if (isFolderFailure(error)) {
      throw error;
    }
    if (isOffline(error)) {
      throw new Offline();
    }
    if (isSignedOut(error)) {
      throw new SignedOut();
    }
    if (error instanceof QuotaExceededError) {
      this.failureDetails.set(local.itemId, {
        storedBytes: error.storedBytes,
        quotaBytes: error.quotaBytes,
        paymentsEnabled: error.paymentsEnabled,
      });
      await this.fail(local, 'quota-exceeded');
      return 'stop';
    }
    if (error instanceof SubscriptionRequiredError) {
      this.failureDetails.set(local.itemId, { paymentsEnabled: error.paymentsEnabled });
      await this.fail(local, 'subscription-required');
      return 'stop';
    }
    if (error instanceof PaymentOverdueError) {
      // Sync pauses (FR-BL-15): no other upload is tried until the subscription is paid.
      this.failureDetails.set(local.itemId, { paymentsEnabled: true });
      await this.fail(local, 'payment-overdue');
      return 'stop';
    }
    if (error instanceof ItemTooLargeError) {
      if (error.itemBytes !== null) {
        this.itemLimit = { bytes: error.itemBytes, paymentsEnabled: error.paymentsEnabled };
      }
      this.failureDetails.set(local.itemId, { itemBytes: error.itemBytes, paymentsEnabled: error.paymentsEnabled });
      await this.fail(local, 'item-too-large');
      return 'next';
    }
    if (error instanceof AgentDeviceRefusedError) {
      await this.fail(local, 'agent-refused');
      return 'next';
    }
    if (error instanceof RemoteContentKeyUnknownError) {
      // Its key was replaced meanwhile (UC-59 AF-02): the successor is read, and the change goes up under it next.
      const ring = await this.options.contentKeys?.pull(this.options.remote());
      this.keysPulled = true;
      if (
        ring?.successors !== undefined &&
        (await this.rekey(local.itemId, ring.successors, ring.personalKeyId !== null))
      ) {
        this.schedulePush();
        return 'next';
      }
      await this.fail(local, 'key-unknown');
      return 'next';
    }
    throw error;
  }

  private async fail(local: LocalItem, failure: UploadFailure): Promise<void> {
    const items = await this.options.items();
    await this.locked(local.itemId, async () => {
      await items.put({ ...((await items.get(local.itemId)) ?? local), failure });
    });
  }
}

/**
 * The content key a merged record is saved under: this device's, unless the other side moved it to another project
 * (FR-TK-08, UC-31) and that move won the merge, when the record follows its project's key, as the other side saved it
 * (FR-VK-15).
 */
function keyOfMerged(local: LocalItem, theirKey: string, theirs: ItemPlaintext, merged: ItemPlaintext): string {
  const project = readRecordProject(merged.body);
  return project !== null && project === readRecordProject(theirs.body) && project !== readRecordProject(local.body)
    ? theirKey
    : local.contentKeyId;
}

/**
 * Where a queued change goes in a push: a project's record moved to another project first (0), then the projects and the
 * items of no project (1), then the other records of a project (2).
 */
function uploadRank(item: LocalItem): number {
  const holder = heldBy(item);
  if (holder === null) {
    return 1;
  }
  const before = item.base === null ? null : holdingProject(item.kind, item.base.body);
  return before !== null && before !== holder ? 0 : 2;
}

/** Two drafts of issues by when they were created, then by id; any other two as they are (UC-61). */
function draftOrder(a: LocalItem, b: LocalItem): number {
  if (!isDraftIssue(a) || !isDraftIssue(b)) {
    return 0;
  }
  const created = (item: LocalItem) => readWorkItemRecord(item.body)?.createdAt ?? 0;
  return created(a) - created(b) || (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
}

/** Whether `item` is a history entry another device than `device` made. */
function othersEntry(item: LocalItem, device: SigningDevice): boolean {
  const entry = item.kind === HISTORY_ENTRY_KIND ? readHistoryEntry(item.itemId, item.body) : null;
  return entry !== null && entry.device.toLowerCase() !== device.id.toLowerCase();
}

/** The project holding `item`, whose deletion and changes go with that project's (holdingProject); null for others. */
function heldBy(item: LocalItem): string | null {
  return holdingProject(item.kind, item.body);
}

/**
 * Whether `local`, of a kind removed at once (REMOVED_AT_ONCE_KINDS, UC-44), was removed here (in the Trash here, on its
 * way to its deletion) or there (`revision` in the Trash): then the removal wins over any change (`keepRemoved`).
 */
function removedHereOrThere(local: LocalItem, revision: ItemRevision): boolean {
  return REMOVED_AT_ONCE_KINDS.has(local.kind) && (local.trashedAt !== null || revision.trashedAt !== null);
}

/**
 * Whether the project holding `item` is here, out of a permanent deletion, for an item that is a project's record; true
 * for any other: what a change kept from a permanent deletion needs to be sent (FR-SY-28).
 */
async function projectHeld(items: SyncItems, item: LocalItem): Promise<boolean> {
  const holder = heldBy(item);
  if (holder === null) {
    return true;
  }
  const project = await items.get(holder);
  return project !== null && project.deleting !== true;
}

/**
 * Whether `local`, a note, drawing, file or work item, is held here out of the Trash with a change to its body or name
 * not uploaded yet: what a permanent deletion made elsewhere does not take away (FR-SY-27, FR-SY-28). A restoring alone,
 * or a change waiting for the Trash, is not. A drawing's or a file's merge base keeps only its name and the hash of its
 * body, which its body now is compared with; one kept before that hash was is taken, restored here, for the restoring
 * alone.
 */
async function changedHere(local: LocalItem): Promise<boolean> {
  if (!local.pending || local.deleting === true || local.trashedAt !== null) {
    return false;
  }
  const { base } = local;
  if (local.kind === WORK_ITEM_KIND || local.kind === MILESTONE_KIND) {
    // A task or a milestone changed here (UC-33, UC-65): its body differs from the one it was last synced with.
    return base !== null && !sameBytes(base.body, local.body);
  }
  if (!VAULT_FILE_KINDS.has(local.kind)) {
    return false;
  }
  if (base?.name !== local.name) {
    return true;
  }
  if (base.bodyHash === undefined) {
    return !sameBytes(base.body, local.body);
  }
  return base.bodyHash === null ? base.trashedAt == null : (await contentHash(local.body)) !== base.bodyHash;
}
