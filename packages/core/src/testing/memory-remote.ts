import {
  formerSigner,
  type AccountDevice,
  type DeviceList,
  type KeysDue,
  type RemovedDevice,
  type RemovedSigner,
  type TakenProject,
} from '../devices/devices';
import { AgentDeviceRefusedError } from '../accounts/errors';
import { SERVER_MESSAGES } from '../accounts/server-messages';
import {
  AgentLastProjectError,
  CurrentDeviceRemovalError,
  DeviceNotFoundError,
  FullDeviceHasNoProjectsError,
  ProjectKeyReplacedError,
} from '../devices/errors';
import { sameBytes } from '../encoding';
import { systemClock, type Clock } from '../platform/clock';
import {
  ContentKeyInUseError,
  ContentKeyNotDueError,
  ContentKeysChangedError,
  KeyReplacementHeldError,
  KeyReplacementNotClaimedError,
  VaultKeyVersionChangedError,
  RemoteConflictError,
  RemoteContentKeyUnknownError,
  RemoteEnvelopeChangedError,
  RemoteItemDeletedError,
  RemoteItemNotTrashedError,
  RemoteVaultExistsError,
  VaultMovedElsewhereError,
  VaultDeletedError,
  VaultMovedError,
} from '../remotes/errors';
import {
  KEY_REPLACEMENT_CLAIM_MS,
  type ChangeFeed,
  type ItemRevision,
  type ItemUpload,
  type KeyReplacementClaim,
  type KeySeal,
  type NewVault,
  type ProjectSeal,
  type Remote,
  type SealedToDevice,
  type VaultKeyReplacement,
  type RemoteKind,
  type RemoteStorage,
  type VaultEnvelope,
  type VaultEnvelopes,
  type VaultMove,
  type VaultMoveTarget,
  type WrappedContentKey,
} from '../remotes/remote';
import { VaultNotFoundError } from '../vault/errors';

type RemoteMethod = Exclude<keyof Remote, 'kind'>;

/** What a server that deleted the vault (UC-76 step 3) answers 410: the feed, the envelopes and the keys. */
const DELETED_REFUSES: readonly RemoteMethod[] = ['listChanges', 'getEnvelopes', 'listContentKeys', 'sealedKeys'];

/** What a moved vault's remote answers with the move (UC-55 step 5): the feed and every write. */
const MOVED_REFUSES: readonly RemoteMethod[] = [
  'listChanges',
  'putItem',
  'deleteItem',
  'putContentKey',
  'replacePassphraseEnvelope',
  'claimKeyReplacement',
  'replaceVaultKey',
  'sealKeys',
  'retireContentKey',
];

export interface RecordedCall {
  method: RemoteMethod;
  args: unknown[];
}

function copyKey(key: WrappedContentKey): WrappedContentKey {
  return {
    keyId: key.keyId,
    kind: key.kind,
    wrappedKey: key.wrappedKey.slice(),
    ...(key.replaces === undefined ? {} : { replaces: key.replaces }),
  };
}

function copyDue(due: KeysDue): KeysDue {
  return {
    vaultKey: due.vaultKey,
    contentKeyIds: [...due.contentKeyIds],
    retiringKeyIds: [...(due.retiringKeyIds ?? [])],
  };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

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
  private keysDue: KeysDue = { vaultKey: false, contentKeyIds: [], retiringKeyIds: [] };
  /** The keys sealed to each device by key replacements (UC-59), by device. */
  private readonly seals = new Map<string, KeySeal[]>();
  private claim: { deviceId: string; expiresAt: Date } | null = null;
  private version = 0;
  /** The last vault key replacement stored, which the same one again answers (UC-59). */
  private replaced: VaultEnvelopes | null = null;
  /**
   * The device calling, as its session says to the server (UC-59): set by `as`; otherwise the device marked current.
   */
  private caller: string | null = null;
  /** The remote's clock, which claims expire by (UC-59). */
  clock: Clock = systemClock;
  private readonly removedSigners: RemovedSigner[] = [];
  private formerDevices: RemovedSigner[] = [];
  private move: VaultMove | null = null;
  /** When the server deleted the vault after its subscription ended (UC-76); null while it holds it. */
  private deletedAt: Date | null = null;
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
        .filter((stored) => stored.sequence > since && this.mayReceive(stored.change.itemId))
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
      if (this.successorOf(upload.contentKeyId) !== undefined) {
        // As the server: a key a key replacement replaced takes no more items (UC-59).
        throw new RemoteContentKeyUnknownError();
      }
      const agent = this.callerDevice();
      if (
        agent?.kind === 'Agent' &&
        agent.projects !== null &&
        !agent.projects.some((id) => same(id, upload.contentKeyId))
      ) {
        // As the server: an agent device changes only its projects' items (FR-SY-22), a project taken from it included.
        throw new AgentDeviceRefusedError();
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
      // A vault uploaded again after its deletion (UC-76) keeps the key version its devices hold.
      this.version = vault.vaultKeyVersion ?? 1;
      this.deletedAt = null;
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

  vaultKeyVersion(): Promise<number> {
    return this.call('vaultKeyVersion', [], () => (this.envelopes === null ? 0 : this.version));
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
      if (key.replaces === undefined) {
        this.keys.set(key.keyId, copyKey(key));
        return;
      }
      // A successor (UC-59 step 3), as the server stores one: by the claim's holder, for a project key due without one.
      this.requireClaim();
      const replaced = key.replaces;
      const existing = this.keys.get(key.keyId);
      if (existing?.replaces === replaced) {
        return;
      }
      if (
        existing !== undefined ||
        key.kind !== 'Project' ||
        !this.keysDue.contentKeyIds.some((id) => same(id, replaced)) ||
        this.successorOf(replaced) !== undefined
      ) {
        throw new ContentKeyNotDueError();
      }
      this.keys.set(key.keyId, copyKey(key));
      this.keysDue = {
        ...this.keysDue,
        contentKeyIds: this.keysDue.contentKeyIds.filter((id) => !same(id, replaced)),
        retiringKeyIds: [...(this.keysDue.retiringKeyIds ?? []), replaced].sort(),
      };
    });
  }

  claimKeyReplacement(): Promise<KeyReplacementClaim> {
    return this.call('claimKeyReplacement', [], () => {
      const caller = this.callerDevice();
      if (caller?.kind === 'Agent') {
        throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotReplaceKeys);
      }
      const id = caller?.id ?? this.callerId();
      const now = this.clock.now();
      if (this.claim !== null && !same(this.claim.deviceId, id) && this.claim.expiresAt > now) {
        throw new KeyReplacementHeldError(this.claimOutput(this.claim));
      }
      this.claim = { deviceId: id, expiresAt: new Date(now.getTime() + KEY_REPLACEMENT_CLAIM_MS) };
      return this.claimOutput(this.claim);
    });
  }

  releaseKeyReplacement(): Promise<void> {
    return this.call('releaseKeyReplacement', [], () => {
      if (this.claim !== null && same(this.claim.deviceId, this.callerId())) {
        this.claim = null;
      }
    });
  }

  /** Stores a vault key's replacement as the server does (UC-59 steps 2–3): checked whole, then at once. */
  replaceVaultKey(replacement: VaultKeyReplacement): Promise<number> {
    return this.call('replaceVaultKey', [replacement], () => {
      if (this.callerDevice()?.kind === 'Agent') {
        throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotReplaceKeys);
      }
      if (this.envelopes === null) {
        throw new VaultNotFoundError();
      }
      if (replacement.vaultKeyVersion !== this.version) {
        const again =
          replacement.vaultKeyVersion + 1 === this.version &&
          this.replaced !== null &&
          sameBytes(this.replaced.passphrase.wrappedKey, replacement.envelopes.passphrase.wrappedKey);
        if (again) {
          return this.version;
        }
        throw new VaultKeyVersionChangedError();
      }
      this.requireClaim();
      if (!this.keysDue.vaultKey) {
        throw new ContentKeyNotDueError();
      }
      this.checkReplacement(replacement);
      for (const key of replacement.contentKeys) {
        // A key wrapped again keeps the key it replaced, if any: only a successor names one in the replacement.
        const kept = this.keys.get(key.keyId)?.replaces;
        this.keys.set(
          key.keyId,
          copyKey(key.replaces === undefined && kept !== undefined ? { ...key, replaces: kept } : key),
        );
      }
      const replaced = replacement.contentKeys.flatMap((key) => (key.replaces === undefined ? [] : [key.replaces]));
      for (const seal of replacement.seals) {
        this.seal(seal);
        // As the server's grants do: an agent device holds the successors sealed to it.
        const agent = this.devices.find((device) => same(device.id, seal.deviceId) && device.kind === 'Agent');
        if (agent !== undefined && seal.contentKeyId !== null) {
          agent.projects = [...new Set([...(agent.projects ?? []), seal.contentKeyId])].sort();
        }
      }
      this.envelopes = copyEnvelopes(replacement.envelopes);
      this.replaced = copyEnvelopes(replacement.envelopes);
      this.version += 1;
      this.keysDue = {
        vaultKey: false,
        contentKeyIds: [],
        retiringKeyIds: [...new Set([...(this.keysDue.retiringKeyIds ?? []), ...replaced])].sort(),
      };
      return this.version;
    });
  }

  sealKeys(deviceId: string, seals: readonly Omit<KeySeal, 'deviceId'>[]): Promise<void> {
    return this.call('sealKeys', [deviceId, seals], () => {
      this.requireClaim();
      const device = this.devices.find((each) => same(each.id, deviceId));
      if (device === undefined) {
        throw new DeviceNotFoundError();
      }
      for (const seal of seals) {
        this.seal({ ...seal, deviceId: device.id });
      }
      if (device.kind === 'Agent') {
        // As the server's grants do: the agent device holds the successors sealed to it, beside the keys they replace.
        const sealed = seals.flatMap((seal) => (seal.contentKeyId === null ? [] : [seal.contentKeyId]));
        device.projects = [...new Set([...(device.projects ?? []), ...sealed])].sort();
      }
    });
  }

  retireContentKey(keyId: string): Promise<boolean> {
    return this.call('retireContentKey', [keyId], () => {
      this.requireClaim();
      if (!this.keys.has(keyId)) {
        return false;
      }
      if (this.successorOf(keyId) === undefined) {
        throw new ContentKeyNotDueError();
      }
      if ([...this.items.values()].some(({ item }) => same(item.contentKeyId, keyId))) {
        throw new ContentKeyInUseError();
      }
      this.keys.delete(keyId);
      for (const [device, seals] of this.seals) {
        this.seals.set(
          device,
          seals.filter((seal) => seal.contentKeyId === null || !same(seal.contentKeyId, keyId)),
        );
      }
      for (const device of this.devices) {
        if (device.projects !== null) {
          device.projects = device.projects.filter((id) => !same(id, keyId));
        }
      }
      this.keysDue = {
        ...this.keysDue,
        retiringKeyIds: (this.keysDue.retiringKeyIds ?? []).filter((id) => !same(id, keyId)),
      };
      return true;
    });
  }

  sealedKeys(): Promise<SealedToDevice> {
    return this.call('sealedKeys', [], () => {
      const seals = this.seals.get(this.callerId().toLowerCase()) ?? [];
      const vaultKey = seals.find((seal) => seal.contentKeyId === null);
      const caller = this.callerDevice();
      return {
        vaultKeyVersion: this.version,
        vaultKey: vaultKey?.sealedKey.slice() ?? null,
        // As the server's grants say (UC-60): an agent device's projects now.
        ...(caller?.kind === 'Agent' ? { projects: [...(caller.projects ?? [])] } : {}),
        contentKeys: seals.flatMap((seal) => {
          const key = seal.contentKeyId === null ? undefined : this.keys.get(seal.contentKeyId);
          return key === undefined
            ? []
            : [{ keyId: key.keyId, kind: key.kind, sealedKey: seal.sealedKey.slice(), replaces: key.replaces ?? null }];
        }),
      };
    });
  }

  /** The same remote as the device `deviceId` calls it (UC-59): its claim, its seals, and it marked current. */
  as(deviceId: string): Remote {
    return new Proxy(this, {
      get: (target, property, receiver) => {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== 'function' || property === 'as') {
          return value;
        }
        return (...args: unknown[]) => {
          target.caller = deviceId;
          try {
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          } finally {
            target.caller = null;
          }
        };
      },
    });
  }

  /** Puts `envelopes` in place of the vault's, as no device would: a test's tampering. Recorded as no call. */
  setEnvelopes(envelopes: VaultEnvelopes): void {
    this.envelopes = copyEnvelopes(envelopes);
  }

  /** Removes the content key `keyId`, as no device would: a test's remote losing it. Recorded as no call. */
  forgetContentKey(keyId: string): boolean {
    return this.keys.delete(keyId);
  }

  /** The keys sealed to `deviceId`, as stored (UC-59). */
  sealedTo(deviceId: string): KeySeal[] {
    return (this.seals.get(deviceId.toLowerCase()) ?? []).map((seal) => ({ ...seal }));
  }

  /** Whether `keyId` was given a successor and not retired yet (UC-59). */
  isReplaced(keyId: string): boolean {
    return this.successorOf(keyId) !== undefined;
  }

  private successorOf(keyId: string): WrappedContentKey | undefined {
    return [...this.keys.values()].find((key) => key.replaces !== undefined && same(key.replaces, keyId));
  }

  /**
   * Whether the device calling receives `itemId` (FR-SY-22): an agent device only its projects' items, as the server sends
   * them, so none of a project taken from it (UC-60); any other device every item.
   */
  private mayReceive(itemId: string): boolean {
    const agent = this.callerDevice();
    const keyId = this.items.get(itemId)?.item.contentKeyId;
    return (
      agent?.kind !== 'Agent' ||
      agent.projects === null ||
      keyId === undefined ||
      agent.projects.some((id) => same(id, keyId))
    );
  }

  private callerId(): string {
    return this.caller ?? this.devices.find((device) => device.current)?.id ?? 'device';
  }

  private callerDevice(): AccountDevice | undefined {
    const id = this.callerId();
    return this.devices.find((device) => same(device.id, id));
  }

  private claimOutput(claim: { deviceId: string; expiresAt: Date }): KeyReplacementClaim {
    const name = this.devices.find((device) => same(device.id, claim.deviceId))?.name ?? null;
    return { deviceId: claim.deviceId, deviceName: name, expiresAt: new Date(claim.expiresAt) };
  }

  private requireClaim(): void {
    const claim = this.claim;
    if (claim === null || !same(claim.deviceId, this.callerId()) || claim.expiresAt <= this.clock.now()) {
      throw new KeyReplacementNotClaimedError();
    }
  }

  private seal(seal: KeySeal): void {
    const id = seal.deviceId.toLowerCase();
    const others = (this.seals.get(id) ?? []).filter((each) =>
      seal.contentKeyId === null
        ? each.contentKeyId !== null
        : each.contentKeyId === null || !same(each.contentKeyId, seal.contentKeyId),
    );
    this.seals.set(id, [...others, { ...seal, sealedKey: seal.sealedKey.slice() }]);
  }

  /** As the server's VaultKeyReplacement.Check: every key wrapped again, each key due given one successor, every device sealed to. */
  private checkReplacement(replacement: VaultKeyReplacement): void {
    const live = [...this.keys.keys()];
    const rewrapped = replacement.contentKeys.filter((key) => key.replaces === undefined);
    const successors = replacement.contentKeys.filter((key) => key.replaces !== undefined);
    const covered = (id: string) => rewrapped.some((key) => same(key.keyId, id));
    if (rewrapped.length !== live.length || !live.every(covered)) {
      throw new ContentKeysChangedError();
    }
    const due = this.keysDue.contentKeyIds.filter((id) => this.successorOf(id) === undefined);
    for (const successor of successors) {
      const replaced = successor.replaces ?? '';
      const old = this.keys.get(replaced);
      if (this.keys.has(successor.keyId) || old?.kind !== successor.kind) {
        throw new ContentKeysChangedError();
      }
    }
    if (!due.every((id) => successors.some((key) => same(key.replaces ?? '', id)))) {
      throw new ContentKeysChangedError();
    }
    for (const device of this.devices) {
      const sealed = replacement.seals.filter((seal) => same(seal.deviceId, device.id));
      if (device.kind === 'Full' && !sealed.some((seal) => seal.contentKeyId === null)) {
        throw new ContentKeysChangedError();
      }
      if (device.kind === 'Agent') {
        const owed = successors.filter((key) => (device.projects ?? []).some((id) => same(id, key.replaces ?? '')));
        if (
          !owed.every((key) => sealed.some((seal) => seal.contentKeyId !== null && same(seal.contentKeyId, key.keyId)))
        ) {
          throw new ContentKeysChangedError();
        }
      }
    }
  }

  /** Gives the account `device`, as signing it in would; mark one `current`, the device asking. */
  addDevice(device: AccountDevice): void {
    this.devices.push({ ...device, projects: device.projects === null ? null : [...device.projects] });
  }

  listDevices(): Promise<DeviceList> {
    return this.call('listDevices', [], () => {
      const live = this.claim !== null && this.claim.expiresAt > this.clock.now() ? this.claim : null;
      return {
        devices: this.devices.map((device) => ({
          ...device,
          projects: device.projects === null ? null : [...device.projects],
          current: this.caller === null ? device.current : same(device.id, this.caller),
        })),
        keysDue: { ...copyDue(this.keysDue), claim: live === null ? null : this.claimOutput(live) },
        removedSigners: [...this.removedSigners, ...this.formerDevices].map((signer) => ({ ...signer })),
      };
    });
  }

  /** Removes another device as the server does: the current one and unknown ones are refused. */
  removeDevice(deviceId: string): Promise<RemovedDevice> {
    return this.call('removeDevice', [deviceId], () => {
      const device = this.devices.find((each) => each.id === deviceId);
      if (device === undefined) {
        throw new DeviceNotFoundError();
      }
      if (this.caller === null ? device.current : same(device.id, this.caller)) {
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
      this.seals.delete(device.id.toLowerCase());
      // As the server does (UC-59): a full device held the vault key and every key the vault keeps; an agent device its
      // projects'. A key given a successor already is not due again.
      const current = (ids: readonly string[]) => ids.filter((id) => this.successorOf(id) === undefined);
      const held = device.kind === 'Full' ? [...this.keys.keys()] : (device.projects ?? []);
      this.keysDue = {
        ...this.keysDue,
        vaultKey: this.keysDue.vaultKey || device.kind === 'Full',
        contentKeyIds: [...new Set([...this.keysDue.contentKeyIds, ...current(held)])].sort(),
      };
      return { deviceId, keysDue: copyDue(this.keysDue) };
    });
  }

  /** Gives an agent device projects as the server does (UC-60 step 2): no claim needed, none taken from another. */
  addAgentProjects(deviceId: string, seals: readonly ProjectSeal[]): Promise<void> {
    return this.call('addAgentProjects', [deviceId, seals], () => {
      const device = this.projectsOf(deviceId);
      for (const seal of seals) {
        const key = this.keys.get(seal.contentKeyId);
        if (key?.kind !== 'Project' || this.successorOf(key.keyId) !== undefined) {
          throw new ProjectKeyReplacedError();
        }
      }
      for (const seal of seals) {
        this.seal({ deviceId: device.id, contentKeyId: seal.contentKeyId, sealedKey: seal.sealedKey });
      }
      device.projects = [...new Set([...(device.projects ?? []), ...seals.map((seal) => seal.contentKeyId)])].sort();
    });
  }

  /** Takes a project from an agent device as the server does (UC-60 step 3): its key becomes due. */
  takeAgentProject(deviceId: string, keyId: string): Promise<TakenProject> {
    return this.call('takeAgentProject', [deviceId, keyId], () => {
      const device = this.projectsOf(deviceId);
      const held = device.projects ?? [];
      if (!held.some((id) => same(id, keyId))) {
        return { deviceId: device.id, keyId, removed: false, keysDue: copyDue(this.keysDue) };
      }
      if (!this.keys.has(keyId) || this.successorOf(keyId) !== undefined) {
        throw new ProjectKeyReplacedError();
      }
      const lineage = new Set([keyId]);
      for (let key = this.keys.get(keyId)?.replaces; key !== undefined; key = this.keys.get(key)?.replaces) {
        lineage.add(key);
      }
      const others = held.filter((id) => !lineage.has(id) && this.keys.has(id) && this.successorOf(id) === undefined);
      if (others.length === 0) {
        throw new AgentLastProjectError();
      }
      device.projects = held.filter((id) => !lineage.has(id));
      const sealed = this.seals.get(device.id.toLowerCase()) ?? [];
      this.seals.set(
        device.id.toLowerCase(),
        sealed.filter((seal) => seal.contentKeyId === null || !lineage.has(seal.contentKeyId)),
      );
      this.keysDue = {
        ...this.keysDue,
        contentKeyIds: [...new Set([...this.keysDue.contentKeyIds, keyId])].sort(),
      };
      return { deviceId: device.id, keyId, removed: true, keysDue: copyDue(this.keysDue) };
    });
  }

  /** The agent device `deviceId`, once the caller may change its projects (UC-60): a full device, with no claim elsewhere. */
  private projectsOf(deviceId: string): AccountDevice {
    if (this.callerDevice()?.kind === 'Agent') {
      throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotChangeProjects);
    }
    const claim = this.claim;
    if (claim !== null && !same(claim.deviceId, this.callerId()) && claim.expiresAt > this.clock.now()) {
      throw new KeyReplacementHeldError(this.claimOutput(claim));
    }
    const device = this.devices.find((each) => same(each.id, deviceId));
    if (device === undefined) {
      throw new DeviceNotFoundError();
    }
    if (device.kind !== 'Agent') {
      throw new FullDeviceHasNoProjectsError();
    }
    return device;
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

  /**
   * Deletes the vault as the server's job does 30 days after its subscription ended (UC-76 step 3): its items, keys and
   * envelopes go, the devices stay, and the feed, the envelopes and the keys answer the deletion until a device uploads
   * the vault again (`createVault`). The sequence goes on, as the account's revision counter does.
   */
  deleteVault(deletedAt: Date): void {
    this.items.clear();
    this.deleted.clear();
    this.keys.clear();
    this.seals.clear();
    // The keys sealed to agent devices went with the content keys: they hold no project.
    for (const device of this.devices) {
      if (device.kind === 'Agent') {
        device.projects = [];
      }
    }
    this.envelopes = null;
    this.version = 0;
    this.deletedAt = deletedAt;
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
    if (this.deletedAt !== null && DELETED_REFUSES.includes(method)) {
      return Promise.reject(new VaultDeletedError(new Date(this.deletedAt)));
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
