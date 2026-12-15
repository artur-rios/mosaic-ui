import { DeviceSessionStore } from '../accounts/device-session-store';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { keyReplacementPending, type DeviceKind } from '../devices/devices';
import { LocalDeviceStore } from '../keeping/device-vault';
import type { Keeping } from '../keeping/keeping';
import type { SecureStorage } from '../platform/secure-storage';
import {
  RemoteConflictError,
  RemoteVaultExistsError,
  SubscriptionRequiredError,
  VaultDeletedError,
} from '../remotes/errors';
import type { FormerDevice, NewVault, Remote, VaultEnvelopes, WrappedContentKey } from '../remotes/remote';
import { keepingOfHome, moveKindOf, type RemoteHome } from '../remotes/remote-home';
import type { RecordStore } from '../storage/record-store';
import { encryptedItemSize } from '../sync/item-envelope';
import { plaintextOf, sealUpload, type UploadingDevice } from '../sync/item-seal';
import type { ContentKeySync, SyncEngine } from '../sync/sync-engine';
import { contentHash, type LocalItem, type SyncItems } from '../sync/sync-items';
import { checkNewPassphrase } from '../vault/create-vault';
import { KeyReplacementStore } from '../vault/key-replacement-state';
import { formatRecoveryKey, generateRecoveryKey } from '../vault/recovery-key';
import {
  DEFAULT_ARGON2ID_LIMITS,
  passphraseBytes,
  wipe,
  wrapContentKey,
  wrapVaultKey,
  type Argon2idLimits,
} from '../vault/vault-crypto';
import { VaultKeyStore, type VaultKeys } from '../vault/vault-keys';
import {
  MoveItemTooLargeError,
  MoveNotPossibleError,
  MoveOverQuotaError,
  MoveSubscriptionRequiredError,
  MovePassphraseRequiredError,
  NoMoveError,
  UploadAgainSubscriptionRequiredError,
  VaultExistsThereError,
  VaultNotDeletedError,
  VaultUploadedElsewhereError,
} from './errors';
import { envelopeMark, MoveRecords, sameMark, type MoveUnderWay } from './move-records';

// Moving the vault to another remote (UC-55, FR-RM-05): the keys there (step 2), every item there (step 3), the move
// recorded on the remote it leaves (step 4), and this device switched over. Nothing is decrypted anywhere but here, and
// nothing is encrypted again: the same vault key and content keys go to the new remote, wrapped as they were.

/**
 * Where the vault is now: this device alone (UC-54), a Mosaic server this device is signed in to, or a folder on the
 * computer (UC-56), at its path.
 */
export type MoveSource =
  | {
      kind: 'device';
      /** This device's own identifier (LocalDeviceStore), which the history it signed names. */
      deviceId: string;
      /** This device's name, which the new remote's devices show its history by. */
      deviceName: string;
    }
  | (RemoteHome & {
      remote: Remote;
      /**
       * Ends this device's session there once the vault left it (step 4), best effort: the session alone, never the keys
       * or the data, which the vault keeps. Nothing for a folder or Dropbox.
       */
      end: () => Promise<void>;
    });

/**
 * Where the vault goes: a Mosaic server this device signed in to for the move (step 1), a folder on the computer (UC-56),
 * or this device alone (AF-05).
 */
export type MoveTarget =
  | (RemoteHome & {
      remote: Remote;
      /**
       * This device as the new remote knows it, with the same signing key: its identifier on a new server; in a folder,
       * the one it goes on with (the one its history names), which the folder's device list names it by.
       */
      device: UploadingDevice;
      /** Makes the session there this device's session, or keeps a folder's identifier (the move is done). */
      adopt: () => Promise<void>;
      /** Forgets the session there (the move is cancelled); nothing for a folder. */
      forget: () => Promise<void>;
    })
  | { kind: 'device' };

function placeOf(where: MoveSource | Exclude<MoveTarget, { kind: 'device' }>): MoveUnderWay['source'] {
  return where.kind === 'device' ? { kind: 'device' } : homeOf(where);
}

/** The home of a source or a target, as the records keep it. */
function homeOf(where: RemoteHome): RemoteHome {
  return where.kind === 'dropbox' ? { kind: 'dropbox', address: null } : { kind: where.kind, address: where.address };
}

export interface MoveProgress {
  /** Items on the new remote so far. */
  done: number;
  total: number;
}

/** What a move would send (step 1, AF-01, AF-03): checked before anything is sent. */
export interface MoveCheck {
  items: number;
  bytes: number;
  /** Whether a move to there stopped earlier and goes on from where it was (AF-02). */
  resuming: boolean;
}

/** A move done: how this device keeps the vault now, which the app and the CLI keep as UC-54's answer. */
export interface MoveDone {
  keeping: Keeping;
  items: number;
}

/** A move cancelled (AF-02): what stays on the new remote, and whether moving there again goes on from it. */
export interface MoveCancelled {
  address: string | null;
  /** The items uploaded there, which stay with the vault's keys. */
  items: number;
  /** Whether a move there again is taken as this one going on: true from a server, whose envelopes are copied as they are. */
  resumable: boolean;
}

export interface VaultMoverOptions {
  engine: SyncEngine;
  items: () => Promise<SyncItems>;
  store: () => Promise<RecordStore>;
  storage: () => Promise<SecureStorage>;
  /** The projects' content keys waiting to upload, forgotten once the new remote holds every key. */
  contentKeys?: ContentKeySync;
  /** The Argon2id limits of a device-only vault's new envelopes; libsodium's moderate ones by default. */
  limits?: Argon2idLimits;
}

const encoder = new TextEncoder();

/** The hash of what an upload of `item` carries: what a change since it would differ in. */
async function uploadHash(item: LocalItem): Promise<string> {
  const header = encoder.encode(
    JSON.stringify([
      item.kind,
      item.name,
      item.contentKeyId,
      item.trashedAt?.getTime() ?? null,
      item.revisedAt?.getTime() ?? null,
      item.overruledDeletion === true,
    ]),
  );
  const bytes = new Uint8Array(header.length + 1 + item.body.length);
  bytes.set(header);
  bytes.set(item.body, header.length + 1);
  return contentHash(bytes);
}

function sameEnvelopes(a: VaultEnvelopes, b: VaultEnvelopes): boolean {
  const same = (x: Uint8Array, y: Uint8Array) => x.length === y.length && x.every((byte, at) => byte === y[at]);
  return same(a.passphrase.wrappedKey, b.passphrase.wrappedKey) && same(a.recovery.wrappedKey, b.recovery.wrappedKey);
}

/** The items a move sends: all but those waiting to be deleted permanently, which the new remote never holds. */
async function movable(items: SyncItems): Promise<LocalItem[]> {
  return (await items.all()).filter((item) => item.deleting !== true);
}

/** What uploading a deleted vault again (UC-76) sends: checked before anything is. */
export interface UploadAgainCheck {
  items: number;
  bytes: number;
}

/** The server the vault is uploaded again to (UC-76): its remote, and this device there. */
export interface UploadAgainTarget {
  remote: Remote;
  device: UploadingDevice;
}

/** Notes, in memory, which items an upload sent and as what: `uploadAll` keeps them in a move's records. */
class UploadNotes {
  private readonly kept = new Map<string, { revision: string; hash: string }>();

  uploads(): Promise<Map<string, { revision: string; hash: string }>> {
    return Promise.resolve(new Map(this.kept));
  }

  uploaded(itemId: string, revision: string, hash: string): Promise<void> {
    this.kept.set(itemId, { revision, hash });
    return Promise.resolve();
  }
}

/**
 * Moves the vault from where it is to another remote (UC-55). One move at a time, on an unlocked full device; the
 * vault stays where it was, and syncs there, until the move ends (AF-02). It also uploads the vault again to the server
 * that deleted it after its subscription ended (UC-76), as a move to that same server.
 */
export class VaultMover {
  private prepared: { vault: NewVault; recoveryKey: string } | null = null;

  constructor(private readonly options: VaultMoverOptions) {}

  /** The move under way on this device, stopped or cancelled midway; null when none is. */
  async underWay(): Promise<MoveUnderWay | null> {
    return new MoveRecords(await this.options.store()).load();
  }

  /**
   * Step 1, AF-01 and AF-03, before anything is sent: the account there holds no vault, or the one this device started
   * moving there; it has a plan, on a server that takes payments (UC-72); and the vault fits its quota and its item
   * limit. Answers what the move sends.
   */
  async check(source: MoveSource, target: MoveTarget): Promise<MoveCheck> {
    await this.keys();
    await this.noKeysDue(source);
    if (target.kind === 'device') {
      return { items: (await movable(await this.options.items())).length, bytes: 0, resuming: false };
    }
    const records = new MoveRecords(await this.options.store());
    const there = await target.remote.getEnvelopes();
    const resuming = there !== null && (await this.isOurs(there, source, await records.load()));
    if (there !== null && !resuming) {
      throw new VaultExistsThereError();
    }
    const storage = await target.remote.storage();
    if (storage.subscriptionRequired === true) {
      throw new MoveSubscriptionRequiredError();
    }
    const items = await movable(await this.options.items());
    const uploads = await records.uploads();
    let bytes = 0;
    for (const item of items) {
      const size = encryptedItemSize(plaintextOf(item));
      if (storage.itemBytes !== null && size > storage.itemBytes) {
        throw new MoveItemTooLargeError(item.name, size, storage.itemBytes);
      }
      if (uploads.get(item.itemId)?.hash !== (await uploadHash(item))) {
        bytes += size;
      }
    }
    if (storage.quotaBytes !== null && bytes > storage.quotaBytes - storage.storedBytes) {
      throw new MoveOverQuotaError(bytes, Math.max(0, storage.quotaBytes - storage.storedBytes));
    }
    return { items: items.length, bytes, resuming };
  }

  /**
   * Step 2 for a vault kept on this device (UC-09 around its keys): the passphrase, chosen twice, and a new recovery key
   * wrap the vault key it has; its content keys are wrapped as they are. Answers the recovery key, shown once.
   */
  async prepareKeys(source: MoveSource, passphrase: string, repeated: string): Promise<string> {
    if (source.kind !== 'device') {
      throw new MoveNotPossibleError("A server's vault moves with the keys it has there.");
    }
    checkNewPassphrase(passphrase, repeated);
    const keys = await this.keys();
    const limits = this.options.limits ?? DEFAULT_ARGON2ID_LIMITS;
    const secret = passphraseBytes(passphrase);
    const recovery = await generateRecoveryKey();
    try {
      const own = await loadOrCreateDeviceKeys(await this.options.storage());
      const vault: NewVault = {
        envelopes: {
          passphrase: await wrapVaultKey(keys.vaultKey, secret, 'passphrase', limits),
          recovery: await wrapVaultKey(keys.vaultKey, recovery, 'recovery', limits),
        },
        contentKeys: await this.wrapped(keys, []),
        // This device, under the identifier its history names (step 2, the "former devices" design).
        formerDevices: [
          { id: source.deviceId, kind: 'Full', name: source.deviceName, signingPublicKey: own.signingPublicKey },
        ],
      };
      this.prepared = { vault, recoveryKey: formatRecoveryKey(recovery) };
      return this.prepared.recoveryKey;
    } finally {
      wipe(secret, recovery, keys.vaultKey, ...keys.contentKeys.values());
    }
  }

  /**
   * Before uploading the vault again (UC-76): the server deleted it, and a subscription there accepts uploads again;
   * the vault fits the plan. Answers what goes up.
   */
  async checkUploadAgain(target: UploadAgainTarget): Promise<UploadAgainCheck> {
    await this.keys().then((keys) => {
      wipe(keys.vaultKey, ...keys.contentKeys.values());
    });
    try {
      await target.remote.getEnvelopes();
      throw new VaultNotDeletedError();
    } catch (error) {
      if (!(error instanceof VaultDeletedError)) {
        throw error;
      }
    }
    const storage = await target.remote.storage();
    if (storage.subscriptionRequired === true) {
      throw new UploadAgainSubscriptionRequiredError();
    }
    const items = await movable(await this.options.items());
    let bytes = 0;
    for (const item of items) {
      const size = encryptedItemSize(plaintextOf(item));
      if (storage.itemBytes !== null && size > storage.itemBytes) {
        throw new MoveItemTooLargeError(item.name, size, storage.itemBytes);
      }
      bytes += size;
    }
    if (storage.quotaBytes !== null && bytes > storage.quotaBytes - storage.storedBytes) {
      throw new MoveOverQuotaError(bytes, Math.max(0, storage.quotaBytes - storage.storedBytes));
    }
    return { items: items.length, bytes };
  }

  /**
   * The keys of the vault uploaded again (UC-76): the passphrase, chosen twice, and a new recovery key wrap the vault key
   * this device holds, at the version it holds, which every device of the vault holds; its content keys are wrapped as
   * they are. The recovery key from before no longer opens the vault there. Answers the new one, shown once.
   */
  async prepareUploadAgain(passphrase: string, repeated: string): Promise<string> {
    checkNewPassphrase(passphrase, repeated);
    const keys = await this.keys();
    const limits = this.options.limits ?? DEFAULT_ARGON2ID_LIMITS;
    const secret = passphraseBytes(passphrase);
    const recovery = await generateRecoveryKey();
    try {
      const vault: NewVault = {
        envelopes: {
          passphrase: await wrapVaultKey(keys.vaultKey, secret, 'passphrase', limits),
          recovery: await wrapVaultKey(keys.vaultKey, recovery, 'recovery', limits),
        },
        contentKeys: await this.wrapped(keys, []),
        vaultKeyVersion: keys.vaultKeyVersion ?? 1,
      };
      this.prepared = { vault, recoveryKey: formatRecoveryKey(recovery) };
      return this.prepared.recoveryKey;
    } finally {
      wipe(secret, recovery, keys.vaultKey, ...keys.contentKeys.values());
    }
  }

  /**
   * Uploads the vault the server deleted again (UC-76), with the keys `prepareUploadAgain` made: the vault, then every
   * item with `onProgress` told of each, then, with no sync beside it, what changed meanwhile, and this device syncs with
   * it. The other devices find it at their next sync and catch up by themselves. Another device that uploaded it first
   * is VaultUploadedElsewhereError, and nothing is sent. Interrupted after the vault went up, the sync sends what is left.
   */
  async uploadAgain(
    target: UploadAgainTarget,
    onProgress?: (progress: MoveProgress) => void,
  ): Promise<{ items: number }> {
    await this.checkUploadAgain(target);
    if (this.prepared === null) {
      throw new MovePassphraseRequiredError();
    }
    try {
      await target.remote.createVault(this.prepared.vault);
    } catch (error) {
      if (error instanceof RemoteVaultExistsError) {
        throw new VaultUploadedElsewhereError();
      }
      throw error instanceof SubscriptionRequiredError ? new UploadAgainSubscriptionRequiredError() : error;
    }
    this.prepared = null;
    const keys = await this.keys();
    try {
      const notes = new UploadNotes();
      const sent = new Map<string, { revision: string; uploaded: LocalItem }>();
      await this.uploadAll(notes, keys, target, sent, onProgress);
      const done = await this.options.engine.exclusive(async () => {
        await this.uploadAll(notes, keys, target, sent, onProgress);
        await this.options.engine.uploadedAgain(sent);
        return sent.size;
      });
      return { items: done };
    } finally {
      wipe(keys.vaultKey, ...keys.contentKeys.values());
    }
  }

  /**
   * Moves the vault (steps 2 to 4): the keys there, every item there with `onProgress` told of each, then, with no sync
   * beside it, what changed meanwhile, the move recorded on the remote it leaves, and this device switched over. A
   * failure leaves the move under way, to go on from where it stopped (AF-02), and the vault where it was.
   */
  async move(source: MoveSource, target: MoveTarget, onProgress?: (progress: MoveProgress) => void): Promise<MoveDone> {
    if (target.kind === 'device') {
      return this.moveToDevice(source);
    }
    const store = await this.options.store();
    const records = new MoveRecords(store);
    const check = await this.check(source, target);
    let under = await records.load();
    if (!check.resuming) {
      const vault = await this.newVault(source, target);
      try {
        await target.remote.createVault(vault);
      } catch (error) {
        throw error instanceof RemoteVaultExistsError ? new VaultExistsThereError() : error;
      }
      under = {
        destination: homeOf(target),
        source: placeOf(source),
        ...(source.kind === 'device' ? { madeEnvelope: envelopeMark(vault.envelopes.passphrase) } : {}),
        startedAt: Date.now(),
      };
      await records.save(under);
      this.prepared = null;
    } else if (under === null) {
      await records.save({
        destination: homeOf(target),
        source: placeOf(source),
        startedAt: Date.now(),
      });
    }

    const keys = await this.keys();
    try {
      const sent = new Map<string, { revision: string; uploaded: LocalItem }>();
      await this.uploadAll(records, keys, target, sent, onProgress);
      const items = await this.options.items();
      const done = await this.options.engine.exclusive(async () => {
        // What changed while the items went up goes too, with no sync beside it (step 3).
        await this.uploadAll(records, keys, target, sent, onProgress);
        if (source.kind !== 'device') {
          // Step 4: the remote left keeps the record; recording it again answers the same (idempotent).
          await source.remote.recordMove({ kind: moveKindOf(target), address: target.address });
        }
        const uploads = await records.uploads();
        const map = new Map<string, { revision: string; uploaded: LocalItem }>();
        for (const item of await movable(items)) {
          const known = sent.get(item.itemId);
          const kept = uploads.get(item.itemId);
          if (known !== undefined) {
            map.set(item.itemId, known);
            continue;
          }
          const hash = await uploadHash(item);
          if (kept?.hash === hash) {
            map.set(item.itemId, { revision: kept.revision, uploaded: item });
          }
        }
        await this.options.engine.rebase(map);
        return map.size;
      });
      await this.options.contentKeys?.clear();
      const storage = await this.options.storage();
      // The session on the server left ends before the new one takes its place, so ending it never reaches the new one. A
      // new server names this device anew; a folder goes on with the identifier it has (adopt keeps it).
      if (source.kind === 'server') {
        await source.end().catch(() => undefined);
      } else if (target.kind === 'server') {
        await new LocalDeviceStore(storage).forget();
      }
      await target.adopt();
      await records.clear();
      return { keeping: keepingOfHome(target), items: done };
    } finally {
      wipe(keys.vaultKey, ...keys.contentKeys.values());
    }
  }

  /**
   * Cancels the move under way (AF-02): the vault stays where it is, and the session on the new server is forgotten.
   * Answers what stays there.
   */
  async cancel(target?: Exclude<MoveTarget, { kind: 'device' }>): Promise<MoveCancelled> {
    const records = new MoveRecords(await this.options.store());
    const under = await records.load();
    if (under === null) {
      throw new NoMoveError();
    }
    const items = (await records.uploads()).size;
    await records.clear();
    await target?.forget().catch(() => undefined);
    this.prepared = null;
    return {
      address: under.destination.kind === 'device' ? null : under.destination.address,
      items,
      resumable: under.source.kind !== 'device',
    };
  }

  /** AF-05: the vault stays on this device alone; the server it leaves keeps the record, and this device stops syncing. */
  private async moveToDevice(source: MoveSource): Promise<MoveDone> {
    if (source.kind === 'device') {
      throw new MoveNotPossibleError('This vault is kept on this device already.');
    }
    await this.keys().then((keys) => {
      wipe(keys.vaultKey, ...keys.contentKeys.values());
    });
    const storage = await this.options.storage();
    const signing = (await new DeviceSessionStore(storage).load())?.deviceId ?? null;
    await this.options.engine.exclusive(async () => {
      await source.remote.recordMove({ kind: 'Device', address: null });
      await this.options.engine.rebase(null);
    });
    // The device goes on under the identifier the server gave it, which its history names.
    if (signing !== null) {
      await new LocalDeviceStore(storage).keep(signing);
    }
    await this.options.contentKeys?.clear();
    await source.end().catch(() => undefined);
    return { keeping: { kind: 'device' }, items: (await movable(await this.options.items())).length };
  }

  private async keys(): Promise<VaultKeys> {
    const keys = await new VaultKeyStore(await this.options.storage()).load();
    if (keys === null) {
      throw new MoveNotPossibleError('Unlock the vault on this device first: only a full device moves it.');
    }
    return keys;
  }

  /**
   * UC-59: keys a removed device held are replaced before the vault moves, so that the new remote never holds what that
   * device could still open. A replacement this device has under way counts as well.
   */
  private async noKeysDue(source: MoveSource): Promise<void> {
    const replacing = (await new KeyReplacementStore(await this.options.storage()).load()) !== null;
    const keysDue = source.kind === 'device' ? null : (await source.remote.listDevices()).keysDue;
    const due = keysDue !== null && keyReplacementPending(keysDue);
    if (replacing || due) {
      throw new MoveNotPossibleError(
        'Replace the keys first: a device was removed, and the keys it held are replaced before the vault moves.',
      );
    }
  }

  /** Whether the vault `there` is the one this device started moving there (AF-02). */
  private async isOurs(there: VaultEnvelopes, source: MoveSource, under: MoveUnderWay | null): Promise<boolean> {
    if (source.kind !== 'device') {
      const here = await source.remote.getEnvelopes();
      return here !== null && sameEnvelopes(here, there);
    }
    return under?.madeEnvelope !== undefined && sameMark(under.madeEnvelope, there.passphrase);
  }

  /**
   * The vault as the new remote stores it (step 2). In a folder or Dropbox, this device is on the device list under the
   * identifier it goes on with, so it is no former device there.
   */
  private async newVault(source: MoveSource, target: Exclude<MoveTarget, { kind: 'device' }>): Promise<NewVault> {
    const vault = await this.vaultFrom(source);
    if (target.kind === 'server') {
      return vault;
    }
    const own = target.device.id.toLowerCase();
    return { ...vault, formerDevices: (vault.formerDevices ?? []).filter((device) => device.id.toLowerCase() !== own) };
  }

  private async vaultFrom(source: MoveSource): Promise<NewVault> {
    if (source.kind === 'device') {
      if (this.prepared === null) {
        throw new MovePassphraseRequiredError();
      }
      return this.prepared.vault;
    }
    const [envelopes, wrapped, list] = await Promise.all([
      source.remote.getEnvelopes(),
      source.remote.listContentKeys(),
      source.remote.listDevices(),
    ]);
    if (envelopes === null) {
      throw new MoveNotPossibleError(`The ${source.kind} holds no vault to move.`);
    }
    const keys = await this.keys();
    try {
      const former = new Map<string, FormerDevice>();
      const add = (id: string, kind: DeviceKind, name: string | null, signingPublicKey: Uint8Array) => {
        if (!former.has(id.toLowerCase())) {
          former.set(id.toLowerCase(), { id, kind, name, signingPublicKey });
        }
      };
      for (const device of list.devices) {
        add(device.id, device.kind, device.name, device.signingPublicKey);
      }
      for (const signer of list.removedSigners) {
        add(signer.id, signer.kind, signer.former === true ? (signer.name ?? null) : null, signer.signingPublicKey);
      }
      return { envelopes, contentKeys: await this.wrapped(keys, wrapped), formerDevices: [...former.values()] };
    } finally {
      wipe(keys.vaultKey, ...keys.contentKeys.values());
    }
  }

  /** Every content key this device holds, wrapped by the vault key: as `held` has it, or wrapped now when it has not. */
  private async wrapped(keys: VaultKeys, held: readonly WrappedContentKey[]): Promise<WrappedContentKey[]> {
    const byId = new Map(held.map((key) => [key.keyId, key]));
    const all: WrappedContentKey[] = [];
    for (const [keyId, key] of keys.contentKeys) {
      const kind = keyId === keys.personalKeyId ? 'Personal' : 'Project';
      all.push(byId.get(keyId) ?? { keyId, kind, wrappedKey: await wrapContentKey(keys.vaultKey, keyId, kind, key) });
    }
    return all;
  }

  /** Uploads every item not uploaded as it is now, noting each, `onProgress` told as they go. */
  private async uploadAll(
    records: Pick<MoveRecords, 'uploads' | 'uploaded'>,
    keys: VaultKeys,
    target: { remote: Remote; device: UploadingDevice },
    sent: Map<string, { revision: string; uploaded: LocalItem }>,
    onProgress?: (progress: MoveProgress) => void,
  ): Promise<void> {
    const items = await movable(await this.options.items());
    const uploads = await records.uploads();
    const total = items.length;
    let done = 0;
    const tell = () => onProgress?.({ done, total });
    for (const item of items) {
      const hash = await uploadHash(item);
      const kept = uploads.get(item.itemId);
      if (kept?.hash === hash) {
        done += 1;
        if (!sent.has(item.itemId)) {
          tell();
        }
        continue;
      }
      const key = keys.contentKeys.get(item.contentKeyId);
      if (key === undefined) {
        // An item of a key this device lacks stays to upload as new, where sync says why.
        continue;
      }
      let base = kept?.revision ?? null;
      for (let attempt = 0; ; attempt += 1) {
        try {
          const revision = await target.remote.putItem(await sealUpload(key, target.device, item, base));
          await records.uploaded(item.itemId, revision, hash);
          sent.set(item.itemId, { revision, uploaded: item });
          break;
        } catch (error) {
          // Sent before an interruption, its answer lost: it goes on from the revision there.
          if (error instanceof RemoteConflictError && attempt < 2) {
            base = error.currentRevision;
            continue;
          }
          throw error;
        }
      }
      done += 1;
      tell();
    }
    tell();
  }
}
