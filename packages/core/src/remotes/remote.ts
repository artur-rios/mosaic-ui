// The remote: where a vault's encrypted items, its key envelopes and its content keys live, and the feed of what
// changed (System Requirements Document §3.17, §4.15, §5.3, §5.5). It sees only ciphertext and the metadata NFR-07
// allows; encryption, signatures and merging happen before and after, in the vault and sync code.
//
// Pairing and the issue counters join this interface with their use cases (UC-11, UC-61). Each
// remote keeps the vault's keys its own way: the server in its tables (System Requirements Document §5.3), a folder or
// a drive as files (§4.15); the vault code above never knows which.

import type { DeviceKind, DeviceList, RemovedDevice, TakenProject } from '../devices/devices';

export type RemoteKind = 'server' | 'folder' | 'dropbox' | 'onedrive';

/** An item's current revision, as the remote holds it. */
export interface ItemRevision {
  /** The item's UUID, made on the device that created it. */
  itemId: string;
  /** The remote's own name for this revision: the server's revision number, a file's name or version tag. */
  revision: string;
  /** The revision this one was based on, which its signature covers; null for an item's first revision. */
  baseRevision: string | null;
  contentKeyId: string;
  /** The device that signed it. */
  deviceId: string;
  trashedAt: Date | null;
  /** The device's Ed25519 signature (FR-SY-20). */
  signature: Uint8Array;
  /** The encrypted content. */
  content: Uint8Array;
}

/** A new revision of an item, stored only if `baseRevision` is still the item's current revision. */
export interface ItemUpload {
  itemId: string;
  /** The revision the change was based on, or null for a new item. */
  baseRevision: string | null;
  contentKeyId: string;
  deviceId: string;
  trashedAt: Date | null;
  signature: Uint8Array;
  content: Uint8Array;
}

export interface ItemChange {
  itemId: string;
  revision: string;
  /**
   * True when the item was deleted permanently at this revision (UC-52, UC-53): the remote holds nothing of it any
   * more, and each device removes its copy. Absent otherwise.
   */
  deleted?: true;
}

export interface ChangeFeed {
  changes: ItemChange[];
  /** Opaque; passed to the next listChanges to get what changed after this one. */
  cursor: string;
  /** Whether more changes follow this page: the next listChanges from `cursor` answers them. Absent: none. */
  more?: boolean;
  /**
   * True when `changes` is every item the remote holds, read whole from a remote that was checked to hold the vault
   * (UC-56: a folder keeps no tombstone): an item a device synced that is not among them was deleted permanently. Absent
   * otherwise, and on a page that lists only what changed, which says nothing of the items it does not name.
   */
  complete?: true;
}

/**
 * The vault key wrapped by a key Argon2id derived from the passphrase or the recovery key, with the derivation's salt and
 * limits, so any device derives the same key again (System Requirements Document §4.3, FR-VK-02, NFR-06). The remote
 * stores these as they are: it can read none of them.
 */
export interface VaultEnvelope {
  /** The vault key, encrypted on the device (vault/vault-crypto.ts says how). */
  wrappedKey: Uint8Array;
  /** The Argon2id salt, fresh for every envelope. */
  salt: Uint8Array;
  /** The Argon2id operations limit. */
  opsLimit: number;
  /** The Argon2id memory limit, in bytes. */
  memLimit: number;
}

/** The vault key wrapped by the passphrase and by the recovery key (FR-VK-02, FR-VK-03). */
export interface VaultEnvelopes {
  passphrase: VaultEnvelope;
  recovery: VaultEnvelope;
}

/**
 * What a content key encrypts: the account's personal items, or one project's. A vault has exactly one personal key,
 * which a device joining it keeps as its own (UC-10), and which a project's agents never receive.
 */
export type ContentKeyKind = 'Personal' | 'Project';

export const CONTENT_KEY_KINDS: readonly ContentKeyKind[] = ['Personal', 'Project'];

export function isContentKeyKind(value: unknown): value is ContentKeyKind {
  return CONTENT_KEY_KINDS.includes(value as ContentKeyKind);
}

/** A content key wrapped by the vault key (FR-VK-15), with its kind. */
export interface WrappedContentKey {
  keyId: string;
  kind: ContentKeyKind;
  wrappedKey: Uint8Array;
  /**
   * The key this one replaces (UC-59 step 3): a key a removed device held, kept until nothing uses it. Absent for a key
   * made otherwise.
   */
  replaces?: string;
}

/** The full device replacing the vault's keys (UC-59), until its claim expires unless it renews it. */
export interface KeyReplacementClaim {
  deviceId: string;
  /** Its name, as the device list shows it; null when the remote does not say. */
  deviceName: string | null;
  expiresAt: Date;
}

/** How long a claim on the key replacement holds; its holder renews it well before (UC-59). */
export const KEY_REPLACEMENT_CLAIM_MS = 2 * 60_000;

/**
 * A key sealed to a remaining device by a key replacement (UC-59 step 3, FR-VK-18): the new vault key to a full device
 * (`contentKeyId` null), a project key's successor to an agent device that held the key it replaces.
 */
export interface KeySeal {
  deviceId: string;
  contentKeyId: string | null;
  sealedKey: Uint8Array;
}

/**
 * The vault key's replacement (UC-59 steps 2–3), stored at once or not at all: both envelopes around the new vault key,
 * every content key the vault keeps wrapped again by it, a successor (`replaces`) for each key due, and the keys sealed
 * to the remaining devices, over the vault key version it replaces.
 */
export interface VaultKeyReplacement {
  /** The version of the vault key replaced, as the device read it. */
  vaultKeyVersion: number;
  envelopes: VaultEnvelopes;
  contentKeys: WrappedContentKey[];
  seals: KeySeal[];
}

/** A content key a key replacement sealed to this device (UC-59 step 6): an agent device's project's successor. */
export interface SealedContentKey {
  keyId: string;
  kind: ContentKeyKind;
  sealedKey: Uint8Array;
  /** The key it replaces; null for one sealed otherwise. */
  replaces: string | null;
}

/** What the remote holds sealed to this device (UC-59 step 6): the vault key, for a full device, and content keys. */
export interface SealedToDevice {
  /** The vault key version now, which a sealed vault key is of. */
  vaultKeyVersion: number;
  /** The vault key sealed to it; null when none is. */
  vaultKey: Uint8Array | null;
  contentKeys: SealedContentKey[];
  /**
   * The content keys the remote gives this agent device now, its projects' (UC-60): a key it holds that is neither one of
   * them nor replaced by one it holds was taken away. Absent where the remote does not say, when nothing is taken.
   */
  projects?: string[];
}

/** A project's content key sealed to an agent device that is given the project (UC-60 step 2). */
export interface ProjectSeal {
  contentKeyId: string;
  sealedKey: Uint8Array;
}

/**
 * A device of the remote a vault was moved from (UC-55 step 2): its identifier there, its kind, its name (null for one
 * that remote no longer listed) and its signing key, which still checks the history entries and comments it signed.
 */
export interface FormerDevice {
  id: string;
  kind: DeviceKind;
  name: string | null;
  signingPublicKey: Uint8Array;
}

/** A vault's keys as its creation stores them (UC-09 step 4): both envelopes and the first content keys. */
export interface NewVault {
  envelopes: VaultEnvelopes;
  /** The personal content key, the only one of kind Personal, and one per project, each wrapped by the vault key. */
  contentKeys: WrappedContentKey[];
  /** The devices of the remote the vault is moved from (UC-55 step 2); none for a vault made here. */
  formerDevices?: FormerDevice[];
  /**
   * The vault key's version the envelopes hold, when a device uploads a vault the server deleted (UC-76): the version
   * every device of the vault holds. Absent for a new vault, which starts at 1.
   */
  vaultKeyVersion?: number;
}

/** Where a vault was moved (UC-55): another Mosaic server, a device of its own, or a folder or drive (UC-56 to UC-58). */
export type VaultMoveKind = 'Server' | 'Device' | 'Folder' | 'Dropbox' | 'OneDrive';

export const VAULT_MOVE_KINDS: readonly VaultMoveKind[] = ['Server', 'Device', 'Folder', 'Dropbox', 'OneDrive'];

export interface VaultMoveTarget {
  kind: VaultMoveKind;
  /** A server's address; null for a device. */
  address: string | null;
}

/** A vault's move as the remote it left records it (UC-55 step 4): where, when, and by which device. */
export interface VaultMove extends VaultMoveTarget {
  movedAt: Date;
  deviceId: string;
  /** The name of the device that moved it, which a move to a device shows (AF-05). */
  deviceName: string;
}

/** What the account stores on the remote, its quota, and the largest item it takes (UC-55 AF-03); null: no limit. */
export interface RemoteStorage {
  storedBytes: number;
  quotaBytes: number | null;
  itemBytes: number | null;
  /**
   * Whether the remote stores no upload of the account until it subscribes: a server that takes payments, whose account
   * has no plan (UC-72, FR-BL-02). Absent for none.
   */
  subscriptionRequired?: boolean;
}

export interface Remote {
  readonly kind: RemoteKind;

  /**
   * What changed since `cursor` (null: from the start): every item whose current revision is newer, each with
   * that revision. A feed may repeat an item the device already has; the sync engine compares revisions.
   */
  listChanges(cursor: string | null): Promise<ChangeFeed>;
  /** The item's current revision, or null when the remote has no such item. */
  getItem(itemId: string): Promise<ItemRevision | null>;
  /**
   * Stores a new revision and answers its name. RemoteConflictError, naming the current revision, when
   * `baseRevision` is not the item's current revision (or not null for an item the remote does not have);
   * RemoteItemDeletedError for an item deleted permanently, whatever the base.
   */
  putItem(upload: ItemUpload): Promise<string>;
  /**
   * Deletes an item in the Trash permanently (UC-52): its revisions and content go, and the feed names the deletion
   * for the devices that hold it. Answers whether there was one: false for an item the remote does not have, or no
   * longer. RemoteItemNotTrashedError when the item is not in the Trash (restored meanwhile): nothing is deleted.
   */
  deleteItem(itemId: string): Promise<boolean>;

  /**
   * Stores a new vault's envelopes and first content keys (UC-09 step 4, FR-VK-03): all of them, or, when the remote
   * already holds a vault's envelopes, none, failing with RemoteVaultExistsError (AF-03), so that of two devices
   * creating the vault at once one succeeds and the other goes on to unlock it (UC-10).
   */
  createVault(vault: NewVault): Promise<void>;
  /** The vault's envelopes, or null when the remote holds no vault yet. */
  getEnvelopes(): Promise<VaultEnvelopes | null>;
  /** The version of the vault key the envelopes hold (UC-59): 1 until a key replacement; 0 when there is no vault. */
  vaultKeyVersion(): Promise<number>;
  /**
   * Replaces the passphrase envelope alone (UC-12 step 4, UC-13 step 3, FR-VK-11) with `envelope`, if the remote still
   * holds `replaced`, the one the device read and opened, compared by its wrapped key; the recovery envelope and the
   * content keys stay as they are. RemoteEnvelopeChangedError when it holds another one, which another device stored
   * meanwhile, and VaultNotFoundError when it holds no vault: nothing is replaced either way.
   */
  replacePassphraseEnvelope(envelope: VaultEnvelope, replaced: VaultEnvelope): Promise<void>;

  /** Every content key, sorted by identifier, each naming the key it `replaces`, if any. */
  listContentKeys(): Promise<WrappedContentKey[]>;
  /**
   * Stores a content key, replacing one with the same identifier; a Mosaic server stores only a project's (UC-28) and
   * refuses another key under an identifier it holds, with RemoteContentKeyTakenError. With `replaces`, the successor of a
   * project key due that a removed agent device held (UC-59 step 3): only the claim's holder stores one
   * (KeyReplacementNotClaimedError), for a key due without a successor (ContentKeyNotDueError).
   */
  putContentKey(key: WrappedContentKey): Promise<void>;

  /**
   * Claims the key replacement for this full device, or renews its claim (UC-59, FR-VK-21): one device replaces the
   * vault's keys at a time. KeyReplacementHeldError, naming the holder, while another device's claim lasts.
   */
  claimKeyReplacement(): Promise<KeyReplacementClaim>;
  /** Lets this device's claim go; nothing when it holds none. */
  releaseKeyReplacement(): Promise<void>;
  /**
   * Stores the vault key's replacement (UC-59 steps 2–3) at once, and answers the new version. VaultKeyVersionChangedError
   * when another replaced it meanwhile, ContentKeysChangedError when a key was made or a device paired since the device
   * read them, KeyReplacementNotClaimedError without the claim: nothing is stored then. The same replacement again answers
   * the version it stored.
   */
  replaceVaultKey(replacement: VaultKeyReplacement): Promise<number>;
  /**
   * Seals keys to the remaining device `deviceId` (UC-59 step 3): the vault key to a full device, successors to an agent
   * device that held the keys they replace. DeviceNotFoundError for a device the vault does not list, a removed one
   * included.
   */
  sealKeys(deviceId: string, seals: readonly Omit<KeySeal, 'deviceId'>[]): Promise<void>;
  /**
   * Retires a replaced content key (UC-59 step 5) once nothing the vault keeps is encrypted with it: answers whether it
   * was there. ContentKeyInUseError while an item kept still names it; ContentKeyNotDueError for a key with no successor.
   */
  retireContentKey(keyId: string): Promise<boolean>;
  /** What is sealed to this device now (UC-59 step 6). */
  sealedKeys(): Promise<SealedToDevice>;

  /**
   * The account's devices (UC-14 step 1, FR-DV-01): each device still signed in, the earliest first, the one asking
   * marked, and the keys removed devices held that are due to be replaced (step 4).
   */
  listDevices(): Promise<DeviceList>;
  /**
   * Removes another device of the account (UC-14 steps 2–3, FR-DV-02, FR-DV-03): its session ends, the keys sealed to it
   * are revoked, it is told so live, and the keys it held become due. Removing a device already removed answers the
   * same. CurrentDeviceRemovalError for the device asking (AF-01), DeviceNotFoundError for a device the account does not
   * have (AF-02), AgentDeviceRefusedError when an agent device asks (AF-04), TooManyAttemptsError past the limit.
   */
  removeDevice(deviceId: string): Promise<RemovedDevice>;
  /**
   * Gives the agent device `deviceId` projects (UC-60 step 2, FR-DV-06): each project's current key, sealed to it alone,
   * which it holds from then on. No claim is needed, and none is left: KeyReplacementHeldError while another device
   * replaces the vault's keys, ProjectKeyReplacedError for a key replaced meanwhile, DeviceNotFoundError for a device the
   * vault does not list, AgentDeviceRefusedError when an agent device asks. Nothing is given then.
   */
  addAgentProjects(deviceId: string, seals: readonly ProjectSeal[]): Promise<void>;
  /**
   * Takes the project whose current key is `keyId` from the agent device `deviceId` (UC-60 step 3): the keys of it sealed
   * to the device go, the key is due to be replaced (UC-59), and the device no longer receives the project. A project it
   * no longer holds answers `removed` false. AgentLastProjectError for its last project (AF-01), ProjectKeyReplacedError
   * for a key replaced meanwhile, KeyReplacementHeldError while another device replaces the vault's keys,
   * DeviceNotFoundError, AgentDeviceRefusedError as `addAgentProjects`.
   */
  takeAgentProject(deviceId: string, keyId: string): Promise<TakenProject>;

  /**
   * Where the vault was moved (UC-55 step 5), or null while it was not. Once it was, every sync and write of the remote
   * fails with VaultMovedError.
   */
  getMove(): Promise<VaultMove | null>;
  /**
   * Records that this device moved the vault to `target` (UC-55 step 4): the same move again answers the record that
   * stands; another one fails with VaultMovedElsewhereError. The remote keeps what it holds.
   */
  recordMove(target: VaultMoveTarget): Promise<VaultMove>;
  /** What the account stores here and the limits it is held to (UC-55 AF-03). */
  storage(): Promise<RemoteStorage>;

  /**
   * Purges the Trash where no server does it (UC-53 AF-03, FR-TR-07): a folder or a drive deletes every item trashed more
   * than 30 days before `now`, at most once a day, as a full device syncs. Answers the items purged, or null when the
   * day's purge already ran. Absent on a server, which purges on its own.
   */
  purgeExpiredTrash?(now: Date): Promise<string[] | null>;
}

/**
 * A revision's number, which orders an item's revisions (FR-SY-24): a server's revision is its number; a folder's or a
 * drive's starts with it, before a dash and random hex (UC-56). NaN for any other.
 */
export function revisionNumber(revision: string): number {
  const dash = revision.indexOf('-');
  return Number(dash === -1 ? revision : revision.slice(0, dash));
}
