import {
  formerSigner,
  type AccountDevice,
  type DeviceList,
  type KeysDue,
  type RemovedDevice,
  type RemovedSigner,
} from '../devices/devices';
import { CurrentDeviceRemovalError, DeviceNotFoundError } from '../devices/errors';
import { sameBytes } from '../encoding';
import {
  RemoteConflictError,
  RemoteEnvelopeChangedError,
  RemoteItemDeletedError,
  RemoteItemNotTrashedError,
  RemoteVaultExistsError,
  VaultMovedElsewhereError,
  VaultMovedError,
} from '../remotes/errors';
import type {
  ChangeFeed,
  ItemRevision,
  ItemUpload,
  NewVault,
  Remote,
  RemoteKind,
  RemoteStorage,
  VaultEnvelope,
  VaultEnvelopes,
  VaultMove,
  VaultMoveTarget,
  WrappedContentKey,
} from '../remotes/remote';
import { VaultNotFoundError } from '../vault/errors';

type RemoteMethod = Exclude<keyof Remote, 'kind'>;

/** What a moved vault's remote answers with the move (UC-55 step 5): the feed and every write. */
const MOVED_REFUSES: readonly RemoteMethod[] = [
  'listChanges',
  'putItem',
  'deleteItem',
  'putContentKey',
  'replacePassphraseEnvelope',
];

export interface RecordedCall {
  method: RemoteMethod;
  args: unknown[];
}

function copyKey(key: WrappedContentKey): WrappedContentKey {
  return { keyId: key.keyId, kind: key.kind, wrappedKey: key.wrappedKey.slice() };
}

function copyEnvelopes(envelopes: VaultEnvelopes): VaultEnvelopes {
  const copy = (envelope: VaultEnvelope): VaultEnvelope => ({
    ...envelope,
    wrappedKey: envelope.wrappedKey.slice(),
    salt: envelope.salt.slice(),
  });
  return { passphrase: copy(envelopes.passphrase), recovery: copy(envelopes.recovery) };
}

function copyItem(item: ItemRevision): ItemRevision {
  return {
    ...item,
    trashedAt: item.trashedAt === null ? null : new Date(item.trashedAt),
    signature: item.signature.slice(),
    content: item.content.slice(),
  };
}

/**
 * A Remote in memory, for the sync engine's tests (the Testing Specification, §6.2): it records every call,
 * fails a call on request, and refuses stale uploads as every real remote does. Revisions are numbered from one
 * sequence, like the server's, so the cursor is the last revision number seen.
 */
export class MemoryRemote implements Remote {
  readonly calls: RecordedCall[] = [];
  private readonly items = new Map<string, { item: ItemRevision; sequence: number }>();
  /** The items deleted permanently (UC-52), each at the revision of its deletion: what the feed names, as a tombstone. */
  private readonly deleted = new Map<string, number>();
  private readonly keys = new Map<string, WrappedContentKey>();
  private readonly failures = new Map<RemoteMethod, Error[]>();
  private envelopes: VaultEnvelopes | null = null;
  private readonly devices: AccountDevice[] = [];
  private keysDue: KeysDue = { vaultKey: false, contentKeyIds: [] };
  private readonly removedSigners: RemovedSigner[] = [];
  private formerDevices: RemovedSigner[] = [];
  private move: VaultMove | null = null;
  private sequence = 0;
  /** What the account stores here and its limits (UC-55 AF-03): set it to hold the account to a quota. */
  quota: Omit<RemoteStorage, 'storedBytes'> = { quotaBytes: null, itemBytes: null };
  /** The device that records a move (UC-55): its identifier and name, as the server knows them from its session. */
  mover = { id: 'mover', name: 'This device' };

  constructor(readonly kind: RemoteKind = 'server') {}

  /** The next call of `method` fails with `error` (several queue up, one per call). */
  failNext(method: RemoteMethod, error: Error): void {
    this.failures.set(method, [...(this.failures.get(method) ?? []), error]);
  }

  listChanges(cursor: string | null): Promise<ChangeFeed> {
    return this.call('listChanges', [cursor], () => {
      const since = cursor === null ? 0 : Number(cursor);
      const changes = [
        ...[...this.items.values()].map(({ item, sequence }) => ({
          sequence,
          change: { itemId: item.itemId, revision: item.revision },
        })),
        ...[...this.deleted].map(([itemId, sequence]) => ({
          sequence,
          change: { itemId, revision: String(sequence), deleted: true as const },
        })),
      ]
        .filter((stored) => stored.sequence > since)
        .sort((a, b) => a.sequence - b.sequence)
        .map(({ change }) => change);
      return { changes, cursor: String(this.sequence) };
    });
  }

  getItem(itemId: string): Promise<ItemRevision | null> {
    return this.call('getItem', [itemId], () => {
      const stored = this.items.get(itemId);
      return stored === undefined ? null : copyItem(stored.item);
    });
  }

  putItem(upload: ItemUpload): Promise<string> {
    return this.call('putItem', [upload], () => {
      if (this.deleted.has(upload.itemId)) {
        throw new RemoteItemDeletedError();
      }
      const current = this.items.get(upload.itemId)?.item.revision ?? null;
      if (upload.baseRevision !== current) {
        throw new RemoteConflictError(current);
      }
      this.sequence += 1;
      const revision = String(this.sequence);
      const { baseRevision, ...fields } = upload;
      this.items.set(upload.itemId, { item: copyItem({ ...fields, revision, baseRevision }), sequence: this.sequence });
      return revision;
    });
  }

  deleteItem(itemId: string): Promise<boolean> {
    return this.call('deleteItem', [itemId], () => {
      const stored = this.items.get(itemId);
      if (stored === undefined) {
        return false;
      }
      if (stored.item.trashedAt === null) {
        throw new RemoteItemNotTrashedError(stored.item.revision);
      }
      this.items.delete(itemId);
      this.sequence += 1;
      this.deleted.set(itemId, this.sequence);
      return true;
    });
  }

  /**
   * What the server's daily purge does (UC-53), asked by no device and so recorded as no call: every item put in the
   * Trash before `trashedBefore` is deleted permanently, each a tombstone at a revision of its own, as `deleteItem`
   * leaves. Answers the items purged.
   */
  purgeTrash(trashedBefore: Date): string[] {
    const purged = [...this.items.values()]
      .filter(({ item }) => item.trashedAt !== null && item.trashedAt.getTime() < trashedBefore.getTime())
      .map(({ item }) => item.itemId);
    for (const itemId of purged) {
      this.items.delete(itemId);
      this.sequence += 1;
      this.deleted.set(itemId, this.sequence);
    }
    return purged;
  }

  createVault(vault: NewVault): Promise<void> {
    return this.call('createVault', [vault], () => {
      if (this.envelopes !== null) {
        throw new RemoteVaultExistsError();
      }
      this.envelopes = copyEnvelopes(vault.envelopes);
      for (const key of vault.contentKeys) {
        this.keys.set(key.keyId, copyKey(key));
      }
      this.formerDevices = (vault.formerDevices ?? []).map((device) =>
        formerSigner({ ...device, signingPublicKey: device.signingPublicKey.slice() }),
      );
    });
  }

  getEnvelopes(): Promise<VaultEnvelopes | null> {
    return this.call('getEnvelopes', [], () => (this.envelopes === null ? null : copyEnvelopes(this.envelopes)));
  }

  putEnvelopes(envelopes: VaultEnvelopes): Promise<void> {
    return this.call('putEnvelopes', [envelopes], () => {
      this.envelopes = copyEnvelopes(envelopes);
    });
  }

  replacePassphraseEnvelope(envelope: VaultEnvelope, replaced: VaultEnvelope): Promise<void> {
    return this.call('replacePassphraseEnvelope', [envelope, replaced], () => {
      if (this.envelopes === null) {
        throw new VaultNotFoundError();
      }
      if (!sameBytes(this.envelopes.passphrase.wrappedKey, replaced.wrappedKey)) {
        throw new RemoteEnvelopeChangedError();
      }
      this.envelopes = copyEnvelopes({ passphrase: envelope, recovery: this.envelopes.recovery });
    });
  }

  listContentKeys(): Promise<WrappedContentKey[]> {
    return this.call('listContentKeys', [], () =>
      [...this.keys.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, key]) => copyKey(key)),
    );
  }

  putContentKey(key: WrappedContentKey): Promise<void> {
    return this.call('putContentKey', [key], () => {
      this.keys.set(key.keyId, copyKey(key));
    });
  }

  deleteContentKey(keyId: string): Promise<boolean> {
    return this.call('deleteContentKey', [keyId], () => this.keys.delete(keyId));
  }

  /** Gives the account `device`, as signing it in would; mark one `current`, the device asking. */
  addDevice(device: AccountDevice): void {
    this.devices.push({ ...device, projects: device.projects === null ? null : [...device.projects] });
  }

  listDevices(): Promise<DeviceList> {
    return this.call('listDevices', [], () => ({
      devices: this.devices.map((device) => ({ ...device })),
      keysDue: { vaultKey: this.keysDue.vaultKey, contentKeyIds: [...this.keysDue.contentKeyIds] },
      removedSigners: [...this.removedSigners, ...this.formerDevices].map((signer) => ({ ...signer })),
    }));
  }

  /** Removes another device as the server does: the current one and unknown ones are refused. */
  removeDevice(deviceId: string): Promise<RemovedDevice> {
    return this.call('removeDevice', [deviceId], () => {
      const device = this.devices.find((each) => each.id === deviceId);
      if (device === undefined) {
        throw new DeviceNotFoundError();
      }
      if (device.current) {
        throw new CurrentDeviceRemovalError();
      }
      this.devices.splice(this.devices.indexOf(device), 1);
      // As the server does: the device's signature still holds for what was numbered before its removal.
      this.removedSigners.push({
        id: device.id,
        kind: device.kind,
        signingPublicKey: device.signingPublicKey,
        removedAtRevision: this.sequence,
      });
      if (device.kind === 'Full') {
        this.keysDue = { vaultKey: true, contentKeyIds: [] };
      } else if (!this.keysDue.vaultKey) {
        const ids = new Set([...this.keysDue.contentKeyIds, ...(device.projects ?? [])]);
        this.keysDue = { vaultKey: false, contentKeyIds: [...ids].sort() };
      }
      return { deviceId, keysDue: { ...this.keysDue, contentKeyIds: [...this.keysDue.contentKeyIds] } };
    });
  }

  getMove(): Promise<VaultMove | null> {
    return this.call('getMove', [], () => (this.move === null ? null : { ...this.move }));
  }

  /** Records the move as the server does (UC-55 step 4): once, the same again answering the record that stands. */
  recordMove(target: VaultMoveTarget): Promise<VaultMove> {
    return this.call('recordMove', [target], () => {
      if (this.move !== null) {
        if (this.move.kind !== target.kind || this.move.address !== target.address) {
          throw new VaultMovedElsewhereError({ ...this.move });
        }
        return { ...this.move };
      }
      if (this.envelopes === null) {
        throw new VaultNotFoundError();
      }
      this.move = { ...target, movedAt: new Date(0), deviceId: this.mover.id, deviceName: this.mover.name };
      return { ...this.move };
    });
  }

  storage(): Promise<RemoteStorage> {
    return this.call('storage', [], () => ({
      storedBytes: [...this.items.values()].reduce((sum, { item }) => sum + item.content.length, 0),
      ...this.quota,
    }));
  }

  /** The vault's move, as recorded (UC-55); null while it was not. */
  get moved(): VaultMove | null {
    return this.move;
  }

  /** Whether the vault holds envelopes: it was created here. */
  get hasVault(): boolean {
    return this.envelopes !== null;
  }

  /** How many items it holds now, out of the Trash or in it. */
  get itemCount(): number {
    return this.items.size;
  }

  private call<T>(method: RemoteMethod, args: unknown[], work: () => T): Promise<T> {
    this.calls.push({ method, args });
    // Moved (UC-55 step 5): as the server, every sync and write answers the move; reads stay served.
    if (this.move !== null && MOVED_REFUSES.includes(method)) {
      return Promise.reject(new VaultMovedError({ ...this.move }));
    }
    const failure = this.failures.get(method)?.shift();
    return new Promise((resolve) => {
      if (failure !== undefined) {
        throw failure;
      }
      resolve(work());
    });
  }
}
