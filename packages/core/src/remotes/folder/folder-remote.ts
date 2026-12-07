import type { DeviceList, RemovedDevice } from '../../devices/devices';
import { MosaicError, NotAvailableYetError } from '../../errors';
import { sameBytes, sha256Hex, toHex } from '../../encoding';
import type { VaultStore } from '../../storage/vault-store';
import { VaultNotFoundError } from '../../vault/errors';
import {
  RemoteConflictError,
  RemoteEnvelopeChangedError,
  RemoteItemNotTrashedError,
  RemoteUnavailableError,
  RemoteVaultExistsError,
} from '../errors';
import type {
  ChangeFeed,
  ItemRevision,
  ItemUpload,
  NewVault,
  Remote,
  VaultEnvelope,
  VaultEnvelopes,
  WrappedContentKey,
} from '../remote';
import {
  decodeContentKeyFile,
  decodeEnvelopes,
  decodeItemFile,
  encodeContentKeyFile,
  encodeEnvelopes,
  encodeItemFile,
} from './folder-files';

// A folder remote (FR-RM-02, FR-RM-04): the vault's encrypted items, envelopes and content keys as files in a
// folder the user picked, which the desktop app and the CLI on one computer share, or which another program
// carries elsewhere. Its file I/O is a VaultStore rooted at that folder, whose writes are atomic.
//
//   items/<random>   one file per item revision, named by 128 random bits: the revision's name
//   vault/envelopes  the passphrase and recovery envelopes
//   keys/<key id>    each content key: its kind and the key wrapped by the vault key
//
// A vault's creation writes its content keys first and its envelopes last, so the envelopes file says the vault exists
// only once everything it needs is there.
//
// Not here yet (UC-56): the short lock that makes a vault's creation, a conditional upload and a passphrase change safe against another
// device or program writing at the same moment, watching the folder for the other program's changes, and an index instead of reading every
// item file to find an item's current revision.

const ITEMS = 'items';
const FOLDER_DEVICES = "Managing a folder vault's devices";
const ENVELOPES = 'vault/envelopes';
const KEYS = 'keys';
const IDENTIFIER = /^[A-Za-z0-9-]{1,64}$/u;

export class InvalidIdentifierError extends MosaicError {
  constructor() {
    super('invalid-identifier', 'The identifier is not one Mosaic makes.');
  }
}

function randomRevision(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

function keyPath(keyId: string): string {
  if (!IDENTIFIER.test(keyId)) {
    throw new InvalidIdentifierError();
  }
  return `${KEYS}/${keyId}`;
}

interface StoredRevision {
  revision: ItemRevision;
  modifiedAt: number;
}

/** A remote's own errors pass; anything else (the folder is gone, unreadable, full) means it cannot be reached. */
async function guard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof MosaicError && (error.code.startsWith('remote-') || error instanceof InvalidIdentifierError)) {
      throw error;
    }
    throw new RemoteUnavailableError({ cause: error });
  }
}

export class FolderRemote implements Remote {
  readonly kind = 'folder';

  constructor(private readonly files: VaultStore) {}

  listChanges(cursor: string | null): Promise<ChangeFeed> {
    return guard(async () => {
      // A folder keeps no history, so the feed is every item's current revision; the cursor is a fingerprint of
      // that listing, which says when nothing changed since.
      const changes = [...(await this.currentRevisions()).values()]
        .map(({ revision }) => ({ itemId: revision.itemId, revision: revision.revision }))
        .sort((a, b) => (a.itemId < b.itemId ? -1 : 1));
      const fingerprint = await sha256Hex(changes.map((change) => `${change.itemId}:${change.revision}`).join('\n'));
      return { changes: fingerprint === cursor ? [] : changes, cursor: fingerprint };
    });
  }

  getItem(itemId: string): Promise<ItemRevision | null> {
    return guard(async () => (await this.currentRevisions()).get(itemId)?.revision ?? null);
  }

  putItem(upload: ItemUpload): Promise<string> {
    return guard(async () => {
      const current = (await this.currentRevisions()).get(upload.itemId)?.revision.revision ?? null;
      if (upload.baseRevision !== current) {
        throw new RemoteConflictError(current);
      }
      const revision = randomRevision();
      await this.files.write(`${ITEMS}/${revision}`, encodeItemFile(upload));
      if (current !== null) {
        await this.files.delete(`${ITEMS}/${current}`);
      }
      return revision;
    });
  }

  deleteItem(itemId: string): Promise<boolean> {
    return guard(async () => {
      const current = (await this.currentRevisions()).get(itemId);
      if (current === undefined) {
        return false;
      }
      if (current.revision.trashedAt === null) {
        throw new RemoteItemNotTrashedError(current.revision.revision);
      }
      // A folder keeps no tombstone: a device that held the item learns of its deletion when it is no longer listed
      // (UC-56).
      return this.files.delete(`${ITEMS}/${current.revision.revision}`);
    });
  }

  createVault(vault: NewVault): Promise<void> {
    return guard(async () => {
      if ((await this.files.stat(ENVELOPES)) !== null) {
        throw new RemoteVaultExistsError();
      }
      for (const key of vault.contentKeys) {
        await this.files.write(keyPath(key.keyId), encodeContentKeyFile(key));
      }
      await this.files.write(ENVELOPES, encodeEnvelopes(vault.envelopes));
    });
  }

  getEnvelopes(): Promise<VaultEnvelopes | null> {
    return guard(async () => {
      if ((await this.files.stat(ENVELOPES)) === null) {
        return null;
      }
      return decodeEnvelopes(await this.files.read(ENVELOPES));
    });
  }

  putEnvelopes(envelopes: VaultEnvelopes): Promise<void> {
    return guard(() => this.files.write(ENVELOPES, encodeEnvelopes(envelopes)));
  }

  /**
   * Rewrites the envelopes file with `envelope` in place of the passphrase envelope, if the file still holds `replaced`,
   * keeping the recovery envelope as it is. Until the folder's lock (UC-56), a program writing the file between the
   * read and the write here is not seen.
   */
  async replacePassphraseEnvelope(envelope: VaultEnvelope, replaced: VaultEnvelope): Promise<void> {
    const current = await this.getEnvelopes();
    if (current === null) {
      throw new VaultNotFoundError();
    }
    if (!sameBytes(current.passphrase.wrappedKey, replaced.wrappedKey)) {
      throw new RemoteEnvelopeChangedError();
    }
    await guard(() =>
      this.files.write(ENVELOPES, encodeEnvelopes({ passphrase: envelope, recovery: current.recovery })),
    );
  }

  listContentKeys(): Promise<WrappedContentKey[]> {
    return guard(async () => {
      const keys: WrappedContentKey[] = [];
      for (const entry of await this.files.list(KEYS)) {
        keys.push({
          keyId: entry.path.slice(KEYS.length + 1),
          ...decodeContentKeyFile(await this.files.read(entry.path)),
        });
      }
      return keys;
    });
  }

  putContentKey(key: WrappedContentKey): Promise<void> {
    return guard(() => this.files.write(keyPath(key.keyId), encodeContentKeyFile(key)));
  }

  deleteContentKey(keyId: string): Promise<boolean> {
    return guard(() => this.files.delete(keyPath(keyId)));
  }

  /** A folder vault's devices are a signed device list (FR-DV-08), which comes with UC-56. */
  listDevices(): Promise<DeviceList> {
    return Promise.reject(new NotAvailableYetError(FOLDER_DEVICES, 'UC-56'));
  }

  /** Removing a device from the signed device list, and replacing its keys, come with UC-56. */
  removeDevice(): Promise<RemovedDevice> {
    return Promise.reject(new NotAvailableYetError(FOLDER_DEVICES, 'UC-56'));
  }

  /**
   * Each item's current revision. An upload interrupted between writing its file and removing the one it replaced
   * leaves two files for one item: the one based on the other wins, or else the later one.
   */
  private async currentRevisions(): Promise<Map<string, StoredRevision>> {
    const current = new Map<string, StoredRevision>();
    for (const entry of await this.files.list(ITEMS)) {
      const revision = {
        ...decodeItemFile(await this.files.read(entry.path)),
        revision: entry.path.slice(ITEMS.length + 1),
      };
      const stored = { revision, modifiedAt: entry.modifiedAt.getTime() };
      const other = current.get(revision.itemId);
      const replaces =
        other === undefined ||
        revision.baseRevision === other.revision.revision ||
        (other.revision.baseRevision !== revision.revision && stored.modifiedAt > other.modifiedAt);
      if (replaces) {
        current.set(revision.itemId, stored);
      }
    }
    return current;
  }
}
