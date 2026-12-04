// The remote: where a vault's encrypted items, its key envelopes and its content keys live, and the feed of what
// changed (System Requirements Document §3.17, §4.15, §5.3, §5.5). It sees only ciphertext and the metadata NFR-07
// allows; encryption, signatures and merging happen before and after, in the vault and sync code.
//
// Devices, pairing and the issue counters join this interface with their use cases (UC-11, UC-14, UC-61).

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
}

export interface ChangeFeed {
  changes: ItemChange[];
  /** Opaque; passed to the next listChanges to get what changed after this one. */
  cursor: string;
}

/** The vault key wrapped by the passphrase and by the recovery key (FR-VK-02, FR-VK-03). */
export interface VaultEnvelopes {
  passphrase: Uint8Array;
  recovery: Uint8Array;
}

/** A content key wrapped by the vault key (FR-VK-15). */
export interface WrappedContentKey {
  keyId: string;
  wrappedKey: Uint8Array;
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
   * `baseRevision` is not the item's current revision (or not null for an item the remote does not have).
   */
  putItem(upload: ItemUpload): Promise<string>;
  /** Deletes an item permanently; answers whether there was one. */
  deleteItem(itemId: string): Promise<boolean>;

  /** The vault's envelopes, or null when the remote holds no vault yet. */
  getEnvelopes(): Promise<VaultEnvelopes | null>;
  putEnvelopes(envelopes: VaultEnvelopes): Promise<void>;

  /** Every content key, sorted by identifier. */
  listContentKeys(): Promise<WrappedContentKey[]>;
  /** Stores a content key, replacing one with the same identifier. */
  putContentKey(key: WrappedContentKey): Promise<void>;
  /** Removes a content key; answers whether there was one. */
  deleteContentKey(keyId: string): Promise<boolean>;
}
