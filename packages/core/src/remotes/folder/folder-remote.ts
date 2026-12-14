import type { DeviceClient, DevicePlatform } from '../../accounts/accounts-client';
import { AgentDeviceRefusedError, SessionEndedError } from '../../accounts/errors';
import { SERVER_MESSAGES } from '../../accounts/server-messages';
import {
  formerSigner,
  type AccountDevice,
  type DeviceKind,
  type DeviceList,
  type KeysDue,
  type RemovedDevice,
  type RemovedSigner,
} from '../../devices/devices';
import { CurrentDeviceRemovalError, DeviceNotFoundError } from '../../devices/errors';
import { MosaicError } from '../../errors';
import { PairingFinishedError } from '../../pairing/errors';
import { sameBytes, sha256Hex, toHex } from '../../encoding';
import { systemClock, type Clock } from '../../platform/clock';
import { VaultFileNotFoundError } from '../../storage/errors';
import type { RemoteFiles } from '../remote-files';
import { purgeDue } from '../../trash/trash';
import { VaultNotFoundError } from '../../vault/errors';
import {
  FolderUnreachableError,
  RemoteBadResponseError,
  RemoteConflictError,
  RemoteEnvelopeChangedError,
  RemoteItemNotTrashedError,
  RemoteVaultExistsError,
  VaultMovedElsewhereError,
  VaultMovedError,
} from '../errors';
import type {
  ChangeFeed,
  FormerDevice,
  ItemRevision,
  ItemUpload,
  NewVault,
  Remote,
  RemoteStorage,
  VaultEnvelope,
  VaultEnvelopes,
  VaultMove,
  VaultMoveTarget,
  WrappedContentKey,
} from '../remote';
import { revisionNumber } from '../remote';
import {
  DeviceListUntrustedError,
  openDeviceList,
  signDeviceList,
  type FolderDevice,
  type FolderDeviceList,
} from './folder-devices';
import {
  decodeContentKeyFile,
  decodeEnvelopes,
  decodeItemFile,
  decodeItemHeader,
  decodeMove,
  encodeContentKeyFile,
  encodeEnvelopes,
  encodeItemFile,
  encodeMove,
  itemHeaderLength,
  type ItemHeader,
} from './folder-files';
import { FolderLock } from './folder-lock';

// A folder remote (UC-56, FR-RM-02, FR-RM-04): the vault's encrypted items, envelopes, content keys and signed device
// list as files in a folder the user picked, which the desktop app and the CLI on one computer share. Its file I/O is
// RemoteFiles: a VaultStore rooted at that folder, whose writes are atomic (a temporary file, then a rename), so a reader
// never sees half a file; or Mosaic's app folder on Dropbox (UC-57, dropbox/dropbox-files.ts), whose uploads are whole.
// The same logic keeps both, layout 1, every JSON file carrying `"format": 1`:
//
//   items/<n>-<random> one file per item revision: its number, one above its base's, and 128 random bits (folder-files.ts)
//   keys/<key id>     each content key: its kind and the key wrapped by the vault key
//   vault/envelopes   the passphrase and recovery envelopes: the folder holds a vault while it is there
//   vault/devices     the signed device list (folder-devices.ts)
//   vault/purged      the day, by UTC, of the last purge of the Trash (FR-TR-07), as YYYY-MM-DD
//   vault/moved       where the vault was moved (UC-55), once it was
//   vault/lock        the short lock every write takes (folder-lock.ts)
//   pairing/<id>/…    a pairing carried as files (folder-pairing.ts)
//
// Nothing else is written: no name, title or path of the vault, no key unwrapped. An upload takes the lock, checks that
// the item's current revision is the one the change was based on (FR-SY-24), writes the new revision and removes the
// item's older files. A folder keeps no tombstone: its feed is every current revision (`complete`), and a device removes
// what it synced that is no longer listed. Before anything, the folder is checked: one that is gone, unreadable, no
// longer permitted, or no longer holding the vault (a drive's empty mount point) fails as unreachable (AF-03), so it is
// never read as every item deleted.

const ITEMS = 'items';
const ENVELOPES = 'vault/envelopes';
const PURGED = 'vault/purged';
const DEVICES = 'vault/devices';
const MOVED = 'vault/moved';
const KEYS = 'keys';
const IDENTIFIER = /^[A-Za-z0-9-]{1,64}$/u;
const REVISION = /^[1-9][0-9]{0,14}-[0-9a-f]{32}$/u;

/** How many times a listing is read again when a file went while it was read (another program's upload). */
const LISTING_ATTEMPTS = 5;

export class InvalidIdentifierError extends MosaicError {
  constructor() {
    super('invalid-identifier', 'The identifier is not one Mosaic makes.');
  }
}

/** This device as a folder vault knows it: what it writes into the device list, and what it signs and checks with. */
export interface FolderSelf {
  id: string;
  name: string;
  platform: DevicePlatform;
  client: DeviceClient;
  kind: DeviceKind;
  /** An agent device's projects' content key identifiers; null for a full device. */
  projects: string[] | null;
  encryptionPublicKey: Uint8Array;
  signingPublicKey: Uint8Array;
  signingPrivateKey: Uint8Array;
  /** The vault key a full device holds, which the device list's MAC is made and checked with; null otherwise. */
  vaultKey: Uint8Array | null;
}

export interface FolderRemoteOptions {
  /**
   * Which remote the files are: a folder on the computer (UC-56), or Mosaic's app folder on Dropbox (UC-57), whose files
   * the same logic keeps in the same layout.
   */
  kind?: 'folder' | 'dropbox';
  clock?: Clock;
  /** Waits while another program holds the lock; tests pass one that moves a fake clock. */
  wait?: (ms: number) => Promise<void>;
  /** The program the lock names to the others: "the Mosaic app", "the Mosaic CLI". */
  program?: string;
  /** This device in the vault; null before it has an identifier (a device that has not joined yet). */
  self?: () => Promise<FolderSelf | null>;
  /**
   * Whether the folder must hold the vault to be synced with (AF-03): the remote of a device that joined it. A folder
   * then found without its envelopes is unreachable, never empty.
   */
  expectsVault?: boolean;
}

/**
 * A new revision's name: its number, one above its base's (1 for a new item), so that a device refuses an older one as
 * a rollback as it does from a server (FR-SY-24), then 128 random bits, so that two uploads never share a name.
 */
function newRevision(base: string | null): string {
  const number = base === null ? 1 : revisionNumber(base) + 1;
  return `${number}-${toHex(globalThis.crypto.getRandomValues(new Uint8Array(16)))}`;
}

function keyPath(keyId: string): string {
  if (!IDENTIFIER.test(keyId)) {
    throw new InvalidIdentifierError();
  }
  return `${KEYS}/${keyId}`;
}

/** An item revision as a listing holds it: its header, its file's name and when the file was written. */
interface ListedRevision extends ItemHeader {
  revision: string;
  modifiedAt: number;
}

interface Listing {
  /** Each item's current revision. */
  current: Map<string, ListedRevision>;
  /** Every revision file each item has, the current one among them. */
  files: Map<string, string[]>;
}

/** What the storage layer throws on its own: anything else that is not Mosaic's means the folder cannot be reached. */
const STORAGE_CODES = new Set(['vault-file-not-found', 'vault-path-taken', 'vault-folder-gone', 'unsafe-path']);

/** A remote's own errors pass; anything else (the folder is gone, unreadable, full) means it cannot be reached. */
async function guard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof MosaicError && !STORAGE_CODES.has(error.code)) {
      throw error;
    }
    throw new FolderUnreachableError('unreadable', { cause: error });
  }
}

function emptyList(): FolderDeviceList {
  return { version: 0, devices: [], removed: [], former: [], keysDue: { vaultKey: false, contentKeyIds: [] } };
}

export class FolderRemote implements Remote {
  readonly kind: 'folder' | 'dropbox';

  private readonly clock: Clock;
  private readonly lock: FolderLock;
  /** Each revision file's header, read once: a revision file never changes once written. */
  private readonly headers = new Map<string, ItemHeader>();
  /** The newest device list version this remote has accepted, which a device never goes back from. */
  private listVersion = 0;
  /** The devices of the remote the vault came from, kept from its creation until the device list is first written. */
  private pendingFormer: FormerDevice[] = [];

  constructor(
    private readonly files: RemoteFiles,
    private readonly options: FolderRemoteOptions = {},
  ) {
    this.kind = options.kind ?? 'folder';
    this.clock = options.clock ?? systemClock;
    this.lock = new FolderLock(files, {
      clock: this.clock,
      wait: options.wait,
      holder: async () => ({
        deviceId: (await this.self())?.id ?? null,
        program: options.program ?? 'a Mosaic program',
      }),
    });
  }

  listChanges(cursor: string | null): Promise<ChangeFeed> {
    return guard(async () => {
      const vault = await this.checked();
      await this.refuseMoved();
      if (vault) {
        await this.enrol();
      }
      const { current } = await this.listing();
      // The folder is checked again once read: a drive unmounted while it was read lists nothing, which is not every item
      // deleted. Only a listing read whole between two checks that found the vault says what the folder holds.
      const whole = vault && (await this.holdsVault());
      const changes = [...current.values()]
        .map(({ itemId, revision }) => ({ itemId, revision }))
        .sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
      const fingerprint = await sha256Hex(changes.map((change) => `${change.itemId}:${change.revision}`).join('\n'));
      if (fingerprint === cursor) {
        return { changes: [], cursor: fingerprint };
      }
      return { changes, cursor: fingerprint, ...(whole ? { complete: true as const } : {}) };
    });
  }

  getItem(itemId: string): Promise<ItemRevision | null> {
    return guard(async () => {
      await this.checked();
      for (let attempt = 1; ; attempt += 1) {
        const listed = (await this.listing()).current.get(itemId);
        if (listed === undefined) {
          return null;
        }
        try {
          return { ...decodeItemFile(await this.files.read(`${ITEMS}/${listed.revision}`)), revision: listed.revision };
        } catch (error) {
          // Replaced by another program's upload since it was listed: read again.
          if (!(error instanceof VaultFileNotFoundError) || attempt >= LISTING_ATTEMPTS) {
            throw error;
          }
        }
      }
    });
  }

  putItem(upload: ItemUpload): Promise<string> {
    return guard(async () => {
      await this.checked();
      return this.lock.hold(async () => {
        await this.refuseMoved();
        const { current, files } = await this.listing();
        const now = current.get(upload.itemId)?.revision ?? null;
        if (upload.baseRevision !== now) {
          throw new RemoteConflictError(now);
        }
        const revision = newRevision(upload.baseRevision);
        // Made only where no file is (Dropbox's `add`), so an upload never replaces another's revision: one already there
        // under the same name is a conflict.
        const path = `${ITEMS}/${revision}`;
        const bytes = encodeItemFile(upload);
        if (this.files.create === undefined) {
          await this.files.write(path, bytes);
        } else if (!(await this.files.create(path, bytes))) {
          throw new RemoteConflictError(now);
        }
        for (const older of files.get(upload.itemId) ?? []) {
          await this.files.delete(`${ITEMS}/${older}`);
        }
        return revision;
      });
    });
  }

  deleteItem(itemId: string): Promise<boolean> {
    return guard(async () => {
      await this.checked();
      return this.lock.hold(async () => {
        await this.refuseMoved();
        const { current, files } = await this.listing();
        const listed = current.get(itemId);
        if (listed === undefined) {
          return false;
        }
        if (listed.trashedAt === null) {
          throw new RemoteItemNotTrashedError(listed.revision);
        }
        // Every file of the item goes, a revision left by an interrupted upload included, so it never comes back.
        for (const revision of files.get(itemId) ?? []) {
          await this.files.delete(`${ITEMS}/${revision}`);
        }
        return true;
      });
    });
  }

  /**
   * Purges the Trash (UC-53 AF-03, FR-TR-07): deletes every item in it for more than 30 days, each with every file it
   * has, and records the day, by UTC, so that the other devices skip it that day. Answers the items purged, or null when
   * the day's purge already ran here. A full device's sync calls it; an agent device's never does.
   *
   * It runs under the lock, so a restore saved meanwhile either comes first, and the item is no longer expired, or after,
   * and is an upload of an item deleted (AF-01, FR-SY-28). A purge that fails midway (unreachable) records no day: the
   * next sync, here or on another device, runs it again whole and finds what is left.
   */
  purgeExpiredTrash(now: Date): Promise<string[] | null> {
    return guard(async () => {
      await this.checked();
      const day = now.toISOString().slice(0, 10);
      if (await this.purgedOn(day)) {
        return null;
      }
      return this.lock.hold(async () => {
        if (await this.purgedOn(day)) {
          return null;
        }
        const { current, files } = await this.listing();
        const purged = [...current.values()]
          .filter((listed) => listed.trashedAt !== null && purgeDue(listed.trashedAt, now))
          .map((listed) => listed.itemId)
          .sort();
        for (const itemId of purged) {
          for (const revision of files.get(itemId) ?? []) {
            await this.files.delete(`${ITEMS}/${revision}`);
          }
        }
        await this.files.write(PURGED, new TextEncoder().encode(day));
        return purged;
      });
    });
  }

  createVault(vault: NewVault): Promise<void> {
    return guard(async () => {
      await this.reachable();
      await this.lock.hold(async () => {
        if ((await this.files.stat(ENVELOPES)) !== null) {
          throw new RemoteVaultExistsError();
        }
        for (const key of vault.contentKeys) {
          await this.files.write(keyPath(key.keyId), encodeContentKeyFile(key));
        }
        this.pendingFormer = vault.formerDevices ?? [];
        // A device holding the vault key already (a move, UC-55) lists itself, with the former devices, before the
        // envelopes say the vault is there; one creating the vault (UC-09) does so once its keys are kept, at its first sync.
        await this.writeFirstList();
        // The envelopes last: they say the vault exists once everything it needs is there.
        await this.files.write(ENVELOPES, encodeEnvelopes(vault.envelopes));
      });
    });
  }

  getEnvelopes(): Promise<VaultEnvelopes | null> {
    return guard(async () => {
      await this.reachable();
      if ((await this.files.stat(ENVELOPES)) === null) {
        return null;
      }
      return decodeEnvelopes(await this.files.read(ENVELOPES));
    });
  }

  putEnvelopes(envelopes: VaultEnvelopes): Promise<void> {
    return guard(async () => {
      await this.reachable();
      await this.lock.hold(() => this.files.write(ENVELOPES, encodeEnvelopes(envelopes)));
    });
  }

  /**
   * Rewrites the envelopes file with `envelope` in place of the passphrase envelope, if the file still holds `replaced`,
   * keeping the recovery envelope as it is: under the lock, so another program's change in between is seen (UC-12 AF-04).
   */
  replacePassphraseEnvelope(envelope: VaultEnvelope, replaced: VaultEnvelope): Promise<void> {
    return guard(async () => {
      await this.reachable();
      await this.lock.hold(async () => {
        if ((await this.files.stat(ENVELOPES)) === null) {
          throw new VaultNotFoundError();
        }
        const current = decodeEnvelopes(await this.files.read(ENVELOPES));
        if (!sameBytes(current.passphrase.wrappedKey, replaced.wrappedKey)) {
          throw new RemoteEnvelopeChangedError();
        }
        await this.files.write(ENVELOPES, encodeEnvelopes({ passphrase: envelope, recovery: current.recovery }));
      });
    });
  }

  listContentKeys(): Promise<WrappedContentKey[]> {
    return guard(async () => {
      await this.reachable();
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
    return guard(async () => {
      const path = keyPath(key.keyId);
      await this.reachable();
      await this.lock.hold(() => this.files.write(path, encodeContentKeyFile(key)));
    });
  }

  deleteContentKey(keyId: string): Promise<boolean> {
    return guard(async () => {
      const path = keyPath(keyId);
      await this.reachable();
      return this.lock.hold(() => this.files.delete(path));
    });
  }

  /**
   * The vault's devices from the signed device list (UC-14 step 1, FR-DV-07): each device on it, the earliest added
   * first, this one marked; the keys due, for a full device; and the removed and former devices, whose signatures still
   * hold on what they wrote before.
   */
  listDevices(): Promise<DeviceList> {
    return guard(async () => {
      await this.reachable();
      const self = await this.self();
      // Read only: a device adds itself when it syncs (enrol), once it holds a key that opens the vault.
      const list = (await this.readList(self)) ?? emptyList();
      const devices: AccountDevice[] = [...list.devices]
        .sort((a, b) => a.addedAt.getTime() - b.addedAt.getTime())
        .map((device) => ({
          id: device.id,
          name: device.name,
          platform: device.platform,
          client: device.client,
          kind: device.kind,
          projects:
            device.kind === 'Agent' && (self?.kind === 'Full' || self?.id === device.id) ? device.projects : null,
          signedInAt: device.addedAt,
          lastActiveAt: device.addedAt,
          current: device.id === self?.id,
          encryptionPublicKey: device.encryptionPublicKey,
          signingPublicKey: device.signingPublicKey,
        }));
      const removedSigners: RemovedSigner[] = [
        ...list.removed.map((device): RemovedSigner => ({
          id: device.id,
          kind: device.kind,
          signingPublicKey: device.signingPublicKey,
          // No revision of a folder is numbered: its signature holds on the revisions it left current, and no other.
          removedAtRevision: -1,
          revisions: device.revisions,
        })),
        ...list.former.map((device) => formerSigner(device)),
      ];
      return { devices, keysDue: self?.kind === 'Full' ? list.keysDue : null, removedSigners };
    });
  }

  /**
   * Removes another device from the signed device list (UC-14 steps 2–3, FR-DV-09): no key is sealed to it from then on,
   * its signature holds only on the revisions it left current, and the keys it held are due (UC-59). Removing it again
   * answers the same. CurrentDeviceRemovalError for this device (AF-01), DeviceNotFoundError for a device the vault never
   * had (AF-02), AgentDeviceRefusedError when this device is an agent device (AF-04).
   */
  removeDevice(deviceId: string): Promise<RemovedDevice> {
    return guard(async () => {
      await this.checked();
      const self = await this.self();
      if (self?.kind !== 'Full' || self.vaultKey === null) {
        throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotRemove);
      }
      if (deviceId === self.id) {
        throw new CurrentDeviceRemovalError();
      }
      return this.lock.hold(async () => {
        const list = (await this.readList(self)) ?? emptyList();
        if (list.removed.some((device) => device.id === deviceId)) {
          return { deviceId, keysDue: list.keysDue };
        }
        const device = list.devices.find((each) => each.id === deviceId);
        if (device === undefined) {
          throw new DeviceNotFoundError();
        }
        const { current } = await this.listing();
        const revisions = [...current.values()]
          .filter((listed) => listed.deviceId === deviceId)
          .map((listed) => listed.revision)
          .sort();
        const keysDue: KeysDue =
          device.kind === 'Full' || list.keysDue.vaultKey
            ? { vaultKey: true, contentKeyIds: [] }
            : {
                vaultKey: false,
                contentKeyIds: [...new Set([...list.keysDue.contentKeyIds, ...(device.projects ?? [])])].sort(),
              };
        await this.writeList(
          {
            ...list,
            devices: list.devices.filter((each) => each.id !== deviceId),
            removed: [
              ...list.removed,
              {
                id: device.id,
                kind: device.kind,
                name: device.name,
                signingPublicKey: device.signingPublicKey,
                removedAt: this.clock.now(),
                revisions,
              },
            ],
            keysDue,
          },
          self,
        );
        return { deviceId, keysDue };
      });
    });
  }

  /**
   * Adds a paired device to the signed device list (UC-11 step 5, FR-DV-08), before any key is sealed to it: signed by
   * this device, a full device holding the vault key. Adding it again changes nothing. PairingFinishedError for a device
   * the list names as removed, which never comes back (BR-49).
   */
  addPairedDevice(device: Omit<FolderDevice, 'addedAt'>): Promise<void> {
    return guard(async () => {
      await this.checked();
      const self = await this.self();
      if (self?.kind !== 'Full' || self.vaultKey === null) {
        throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotPair);
      }
      await this.lock.hold(async () => {
        const list = (await this.readList(self)) ?? this.withSelf({ ...emptyList(), former: this.pendingFormer }, self);
        if (list.removed.some((each) => each.id === device.id)) {
          throw new PairingFinishedError();
        }
        const listed = list.devices.find((each) => each.id === device.id);
        if (listed !== undefined) {
          if (!sameBytes(listed.signingPublicKey, device.signingPublicKey)) {
            throw new PairingFinishedError();
          }
          return;
        }
        await this.writeList({ ...list, devices: [...list.devices, { ...device, addedAt: this.clock.now() }] }, self);
        this.pendingFormer = [];
      });
    });
  }

  /** Where the vault was moved (UC-55 step 5), as `vault/moved` records it; null while it was not. */
  getMove(): Promise<VaultMove | null> {
    return guard(async () => {
      await this.reachable();
      if ((await this.files.stat(MOVED)) === null) {
        return null;
      }
      return decodeMove(await this.files.read(MOVED));
    });
  }

  /**
   * Records that this device moved the vault to `target` (UC-55 step 4), under the lock: the same move again answers the
   * record that stands, another fails with VaultMovedElsewhereError. The folder keeps everything else it holds.
   */
  recordMove(target: VaultMoveTarget): Promise<VaultMove> {
    return guard(async () => {
      await this.reachable();
      const self = await this.self();
      return this.lock.hold(async () => {
        if ((await this.files.stat(MOVED)) !== null) {
          const standing = decodeMove(await this.files.read(MOVED));
          if (standing.kind === target.kind && standing.address === target.address) {
            return standing;
          }
          throw new VaultMovedElsewhereError(standing);
        }
        const move: VaultMove = {
          kind: target.kind,
          address: target.address,
          movedAt: this.clock.now(),
          deviceId: self?.id ?? 'unknown',
          deviceName: self?.name ?? 'another device',
        };
        await this.files.write(MOVED, encodeMove(move));
        return move;
      });
    });
  }

  /**
   * What the folder holds (UC-55 AF-03). A folder has no quota and no item limit of Mosaic's; a drive's quota is what the
   * vault holds there and the space its account has left.
   */
  storage(): Promise<RemoteStorage> {
    return guard(async () => {
      await this.reachable();
      const all = await this.files.list();
      const storedBytes = all.reduce((sum, entry) => sum + entry.size, 0);
      const space = await this.files.space?.();
      const quotaBytes =
        space === undefined || space.allocated === null
          ? null
          : Math.max(0, space.allocated - space.used) + storedBytes;
      return { storedBytes, quotaBytes, itemBytes: null };
    });
  }

  // Checks ----------------------------------------------------------------------------------------------------------

  /** Fails as unreachable when the folder itself is gone, unreadable or no longer permitted (AF-03). */
  private async reachable(): Promise<void> {
    const state = (await this.files.folderState?.()) ?? 'ready';
    if (state !== 'ready') {
      throw new FolderUnreachableError(state);
    }
  }

  private async holdsVault(): Promise<boolean> {
    return (await this.files.stat(ENVELOPES)) !== null;
  }

  /**
   * The folder is there and, when this device synced with it, holds the vault (AF-03): an empty mount point is a drive
   * not mounted, never a vault emptied. Answers whether it holds the vault.
   */
  private async checked(): Promise<boolean> {
    await this.reachable();
    const vault = await this.holdsVault();
    if (!vault && this.options.expectsVault === true) {
      throw new FolderUnreachableError('no-vault');
    }
    return vault;
  }

  /** Every sync and write of a vault moved away fails with VaultMovedError (UC-55 step 5). */
  private async refuseMoved(): Promise<void> {
    if ((await this.files.stat(MOVED)) !== null) {
      throw new VaultMovedError(decodeMove(await this.files.read(MOVED)));
    }
  }

  private async purgedOn(day: string): Promise<boolean> {
    if ((await this.files.stat(PURGED)) === null) {
      return false;
    }
    return new TextDecoder().decode(await this.files.read(PURGED)) === day;
  }

  /** This device as the vault knows it; null before it has an identifier. */
  async self(): Promise<FolderSelf | null> {
    return (await this.options.self?.()) ?? null;
  }

  // The listing ------------------------------------------------------------------------------------------------------

  /**
   * Every item's current revision, read whole: a file that goes while the listing is read (another program's upload
   * replacing it) makes it read again, so an item is never missing from it for being rewritten meanwhile. An upload
   * interrupted between writing its file and removing the one it replaced leaves two files for one item: the one
   * numbered higher wins, or else the later one.
   */
  private async listing(): Promise<Listing> {
    for (let attempt = 1; ; attempt += 1) {
      const entries = await this.files.list(ITEMS);
      const current = new Map<string, ListedRevision>();
      const files = new Map<string, string[]>();
      const seen = new Set<string>();
      let lost = false;
      for (const entry of entries) {
        const revision = entry.path.slice(ITEMS.length + 1);
        if (!REVISION.test(revision)) {
          continue;
        }
        seen.add(revision);
        const header = await this.header(entry.path, revision);
        if (header === null) {
          lost = true;
          break;
        }
        const listed: ListedRevision = { ...header, revision, modifiedAt: entry.modifiedAt.getTime() };
        files.set(listed.itemId, [...(files.get(listed.itemId) ?? []), revision]);
        const other = current.get(listed.itemId);
        const replaces =
          other === undefined ||
          revisionNumber(listed.revision) > revisionNumber(other.revision) ||
          (revisionNumber(listed.revision) === revisionNumber(other.revision) && listed.modifiedAt > other.modifiedAt);
        if (replaces) {
          current.set(listed.itemId, listed);
        }
      }
      if (!lost) {
        for (const revision of [...this.headers.keys()]) {
          if (!seen.has(revision)) {
            this.headers.delete(revision);
          }
        }
        return { current, files };
      }
      if (attempt >= LISTING_ATTEMPTS) {
        throw new FolderUnreachableError('unreadable');
      }
    }
  }

  /** A revision file's header, read from its first bytes once; null when the file went before it was read. */
  private async header(path: string, revision: string): Promise<ItemHeader | null> {
    const known = this.headers.get(revision);
    if (known !== undefined) {
      return known;
    }
    let prefix: Uint8Array;
    try {
      prefix = await this.firstBytes(path);
    } catch (error) {
      if (error instanceof VaultFileNotFoundError) {
        return null;
      }
      throw error;
    }
    const header = decodeItemHeader(prefix);
    this.headers.set(revision, header);
    return header;
  }

  /** The file's first bytes, enough to hold its header: read in pieces where the store can, so content is not read. */
  private async firstBytes(path: string): Promise<Uint8Array> {
    if (this.files.chunks === undefined) {
      return this.files.read(path);
    }
    let held = new Uint8Array();
    for await (const chunk of this.files.chunks(path)) {
      const joined = new Uint8Array(held.length + chunk.length);
      joined.set(held);
      joined.set(chunk, held.length);
      held = joined;
      const end = itemHeaderLength(held);
      if (end !== null && held.length >= end) {
        return held;
      }
    }
    if (held.length === 0) {
      throw new RemoteBadResponseError();
    }
    return held;
  }

  // The device list --------------------------------------------------------------------------------------------------

  /** The device list, checked as this device checks it; null when the folder holds none yet. */
  private async readList(self: FolderSelf | null): Promise<FolderDeviceList | null> {
    if ((await this.files.stat(DEVICES)) === null) {
      return null;
    }
    const { list } = await openDeviceList(await this.files.read(DEVICES), self?.vaultKey ?? null);
    if (list.version < this.listVersion) {
      throw new DeviceListUntrustedError();
    }
    this.listVersion = list.version;
    return list;
  }

  /** Writes `list` one version on, signed by `self`, a full device on it. */
  private async writeList(list: FolderDeviceList, self: FolderSelf): Promise<FolderDeviceList> {
    if (self.vaultKey === null) {
      throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotRemove);
    }
    const next = { ...list, version: list.version + 1 };
    await this.files.write(DEVICES, await signDeviceList(next, self, self.vaultKey));
    this.listVersion = next.version;
    return next;
  }

  /** The list with `self` added as a full device. */
  private withSelf(list: FolderDeviceList, self: FolderSelf): FolderDeviceList {
    return {
      ...list,
      devices: [
        ...list.devices,
        {
          id: self.id,
          name: self.name,
          platform: self.platform,
          client: self.client,
          kind: 'Full',
          projects: null,
          encryptionPublicKey: self.encryptionPublicKey,
          signingPublicKey: self.signingPublicKey,
          addedAt: this.clock.now(),
        },
      ],
    };
  }

  /** At a vault's creation, the first list, this device its first entry, when it holds the vault key already. */
  private async writeFirstList(): Promise<void> {
    const self = await this.self();
    if (self?.kind !== 'Full' || self.vaultKey === null) {
      return;
    }
    await this.writeList({ ...this.withSelf(emptyList(), self), former: this.pendingFormer }, self);
    this.pendingFormer = [];
  }

  /**
   * The device list, with this device on it (UC-10 step 5): a full device holding the vault key that the list does not
   * name yet adds itself, signing it; the device that created the vault is its first entry. A device the list names as
   * removed never adds itself back (BR-49): syncing, it finds its session ended (UC-14 AF-03).
   */
  private async enrol(): Promise<FolderDeviceList | null> {
    const self = await this.self();
    const found = await this.readList(self);
    if (self === null) {
      return found;
    }
    const removed = (list: FolderDeviceList | null) => list?.removed.some((device) => device.id === self.id) === true;
    const listed = (list: FolderDeviceList | null) => list?.devices.some((device) => device.id === self.id) === true;
    if (removed(found)) {
      throw new SessionEndedError();
    }
    if (listed(found) || self.kind !== 'Full' || self.vaultKey === null) {
      return found;
    }
    return this.lock.hold(async () => {
      const now = await this.readList(self);
      if (removed(now) || listed(now)) {
        return now;
      }
      const base = now ?? { ...emptyList(), former: this.pendingFormer };
      const written = await this.writeList(this.withSelf(base, self), self);
      this.pendingFormer = [];
      return written;
    });
  }
}
