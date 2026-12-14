import { AgentDeviceRefusedError } from '../accounts/errors';
import { SERVER_MESSAGES } from '../accounts/server-messages';
import { currentDevice, type DeviceList, type KeysDue } from '../devices/devices';
import type { KeyReplacement, KeyReplacementOutcome } from '../devices/key-replacement';
import { sameBytes } from '../encoding';
import { MosaicError } from '../errors';
import { VaultLockedError } from '../pairing/errors';
import { systemClock, type Clock } from '../platform/clock';
import type { SecureStorage } from '../platform/secure-storage';
import {
  ContentKeyInUseError,
  ContentKeysChangedError,
  KeyReplacementHeldError,
  RemoteUnavailableError,
  VaultKeyVersionChangedError,
} from '../remotes/errors';
import type { KeyReplacementClaim, KeySeal, Remote, WrappedContentKey } from '../remotes/remote';
import type { SyncReport } from '../sync/sync-engine';
import { checkNewPassphrase } from './create-vault';
import { VaultNotFoundError } from './errors';
import { KeyReplacementStore, type KeyReplacementState, type SuccessorKey } from './key-replacement-state';
import { formatRecoveryKey, generateRecoveryKey } from './recovery-key';
import { sealKey } from './sealed-keys';
import { openContentKey } from './unlock-vault';
import {
  DEFAULT_ARGON2ID_LIMITS,
  passphraseBytes,
  randomKey,
  unwrapVaultKey,
  wipe,
  wrapContentKey,
  wrapVaultKey,
  type Argon2idLimits,
} from './vault-crypto';
import { AgentKeyStore } from './agent-keys';
import { randomUuid } from './content-keys';
import { latestKeyOf, VaultKeyStore, type VaultKeys } from './vault-keys';

// Replacing the keys a removed device held (UC-59, FR-VK-19 to FR-VK-21), the same in the app and in the CLI:
//
//   1. The keys due are the remote's: the vault key and every key the vault kept when a full device was removed, a
//      removed agent device's projects' keys otherwise, those of earlier removals included.
//   2. For the vault key, the User's passphrase wraps a new vault key with a fresh salt, and a new recovery key is shown
//      once (`prepare`). Nothing is kept or sent before the User confirms they saved it (AF-03).
//   3. Once confirmed, the new keys are kept on this device (KeyReplacementStore, AF-01) before anything is sent, then
//      stored on the remote at once: every key wrapped again by the new vault key, a successor for each key due, and the
//      new keys sealed to the remaining devices that held the old ones; for an agent device's keys alone, each successor,
//      then its seal. One full device does it at a time, holding the remote's claim, renewed while it works.
//   4. Every item under a replaced key is re-encrypted with its successor, its content and its change time as they
//      were, and uploaded, signed by this device, a batch at a time, showing "n of m".
//   5. Each old key is retired once nothing the vault keeps uses it; the remote deletes it. A change another device made
//      meanwhile under an old key is merged as usual and re-encrypted, then the key is retired (AF-02).
//
// Interrupted anywhere (AF-01) or offline (AF-04), it resumes at the next start with the keys it kept: the remote
// answers a step done already the same again, so nothing is sent twice, and a new key reaches the remote before any item
// uses it.

/** How long the claim is renewed after, well inside its two minutes. */
export const CLAIM_RENEWAL_MS = 30_000;

/** How many items are re-encrypted, then uploaded, at a time. */
const BATCH = 25;

/** How many times a key still in use is re-encrypted again before the replacement waits for its next run. */
const RETIRE_ROUNDS = 3;

/** How many times the replacement reads the vault's keys and devices again when they changed meanwhile. */
const STORE_ATTEMPTS = 3;

/** What a key replacement is doing, for its progress (step 4's "n of m"). */
export type KeyReplacementStep = 'storing' | 're-encrypting' | 'retiring';

export interface KeyReplacementProgress {
  step: KeyReplacementStep;
  done: number;
  total: number;
}

/** What became of a key replacement run. */
export type KeyReplacementResult =
  /** Nothing was due. */
  | { state: 'none' }
  /** The keys due are replaced and the old ones retired. */
  | { state: 'replaced'; vaultKey: boolean; reEncrypted: number }
  /** The vault key is due: the User's passphrase is needed first (`prepare`). */
  | { state: 'passphrase-needed'; keysDue: KeysDue }
  /** Another device holds the claim and is replacing the keys (FR-VK-21). */
  | { state: 'held'; claim: KeyReplacementClaim }
  /** Another device replaced the vault key first: nothing of this one was stored; its keys are taken instead. */
  | { state: 'replaced-elsewhere' }
  /** Re-encrypted, but another device's change still uses an old key: the next run retires it. */
  | { state: 'retiring'; keyIds: string[] };

/** The key replacement paused (AF-04): the remote cannot be reached, or a sync failed. It resumes at the next run. */
export class KeyReplacementPausedError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super(
      'key-replacement-paused',
      'The key replacement paused: the remote cannot be reached now. It resumes when the connection returns.',
      options,
    );
  }
}

/** The new vault key, made and wrapped, waiting for the User to confirm they saved the recovery key (step 2). */
export interface PreparedKeyReplacement {
  /** The new recovery key, as it is shown once; empty once confirmed or discarded. */
  readonly recoveryKey: string;
  /** The User saved it (steps 3–5): the replacement is kept on this device, then runs. */
  confirm(onProgress?: (progress: KeyReplacementProgress) => void): Promise<KeyReplacementResult>;
  /** The User did not confirm (AF-03): nothing of it is kept or sent, and the next start asks again. */
  discard(): Promise<void>;
}

/** What a key replacement needs of sync: to run one, and to re-encrypt the items under the replaced keys. */
export interface KeyReplacementSync {
  sync(): Promise<SyncReport>;
  countUnderKeys(keyIds: ReadonlySet<string>): Promise<number>;
  rekeyReplaced(successors: ReadonlyMap<string, string>, limit: number): Promise<number>;
  /** Supersedes what the remote keeps under a replaced key that this device rejected (AF-08); answers how many. */
  supersedeRejected(successors: ReadonlyMap<string, string>): Promise<number>;
}

/** The vault's keys this device holds, changed in their one queue (ProjectContentKeys.updateVaultKeys). */
export interface KeyReplacementKeys {
  updateVaultKeys(change: (vault: VaultKeys) => VaultKeys | Promise<VaultKeys>): Promise<VaultKeys>;
  pull(remote: Remote): Promise<unknown>;
}

export interface KeyReplacerOptions {
  remote: () => Remote;
  storage: () => Promise<SecureStorage>;
  keys: KeyReplacementKeys;
  sync: KeyReplacementSync;
  /** The Argon2id limits of the new envelopes: libsodium's moderate ones, or lighter ones in tests. */
  limits?: Argon2idLimits;
  /** How often the claim is renewed while it runs; tests pass a short one, or 0 for none. */
  renewalMs?: number;
  /** The clock another device's claim is seen as lasting by. */
  clock?: Clock;
}

/** What is left to do on the remote: keys due, or keys replaced and not retired yet. */
function pendingOn(keysDue: KeysDue | null): boolean {
  return (
    keysDue !== null &&
    (keysDue.vaultKey || keysDue.contentKeyIds.length > 0 || (keysDue.retiringKeyIds?.length ?? 0) > 0)
  );
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The key replacement (UC-59) of an unlocked full device. An agent device never replaces keys (step 2's actor is a full
 * device): it is refused before the remote is reached, and the remote refuses it again.
 */
export class KeyReplacer implements KeyReplacement {
  private readonly limits: Argon2idLimits;
  private readonly renewalMs: number;

  constructor(private readonly options: KeyReplacerOptions) {
    this.limits = options.limits ?? DEFAULT_ARGON2ID_LIMITS;
    this.renewalMs = options.renewalMs ?? CLAIM_RENEWAL_MS;
  }

  /**
   * Whether a key replacement waits for this device: one under way here (AF-01), or keys due or retiring on the remote,
   * with whether it needs the passphrase and who else may be replacing them. Nothing for an agent or locked device.
   */
  async status(): Promise<{
    pending: boolean;
    resumable: boolean;
    needsPassphrase: boolean;
    keysDue: KeysDue | null;
    claim: KeyReplacementClaim | null;
  }> {
    const storage = await this.options.storage();
    if ((await this.vault(storage).catch(() => null)) === null) {
      return { pending: false, resumable: false, needsPassphrase: false, keysDue: null, claim: null };
    }
    const resumable = (await new KeyReplacementStore(storage).load()) !== null;
    const list = await this.options.remote().listDevices();
    const me = currentDevice(list)?.id ?? '';
    const claim = list.keysDue?.claim ?? null;
    return {
      pending: resumable || pendingOn(list.keysDue),
      resumable,
      needsPassphrase: !resumable && list.keysDue?.vaultKey === true,
      keysDue: list.keysDue,
      claim:
        claim !== null && !same(claim.deviceId, me) && claim.expiresAt > (this.options.clock ?? systemClock).now()
          ? claim
          : null,
    };
  }

  /**
   * After a removal (UC-14 step 4): an agent device's keys are replaced at once, without asking; the vault key waits for
   * the User's passphrase. A replacement that cannot run now (offline, another device at it) stays due for later.
   */
  async afterRemoval(keysDue: KeysDue): Promise<KeyReplacementOutcome> {
    if (!pendingOn(keysDue)) {
      return { state: 'none' };
    }
    if (keysDue.vaultKey) {
      return { state: 'passphrase-needed', keysDue };
    }
    try {
      const result = await this.run();
      return result.state === 'replaced' ? { state: 'replaced' } : { state: 'deferred', keysDue };
    } catch (error) {
      if (error instanceof KeyReplacementPausedError || error instanceof RemoteUnavailableError) {
        return { state: 'deferred', keysDue };
      }
      throw error;
    }
  }

  /**
   * Step 2: checks `passphrase` opens the vault's passphrase envelope (VaultSecretWrongError otherwise), makes the new
   * vault key, wraps it with the passphrase and a fresh salt and with a new recovery key. Argon2id runs three times,
   * which takes a moment on purpose. Nothing is kept or sent until `confirm`.
   */
  async prepare(passphrase: string): Promise<PreparedKeyReplacement> {
    checkNewPassphrase(passphrase, passphrase);
    const remote = this.options.remote();
    const storage = await this.options.storage();
    await this.vault(storage);
    const [envelopes, fromVersion] = await Promise.all([remote.getEnvelopes(), remote.vaultKeyVersion()]);
    if (envelopes === null) {
      throw new VaultNotFoundError();
    }
    const secret = passphraseBytes(passphrase);
    const recovery = await generateRecoveryKey();
    const vaultKey = await randomKey();
    try {
      wipe(await unwrapVaultKey(envelopes.passphrase, secret, 'passphrase'));
      const state: KeyReplacementState = {
        phase: 'storing',
        vault: {
          fromVersion,
          vaultKey,
          envelopes: {
            passphrase: await wrapVaultKey(vaultKey, secret, 'passphrase', this.limits),
            recovery: await wrapVaultKey(vaultKey, recovery, 'recovery', this.limits),
          },
        },
        successors: [],
      };
      return this.prepared(state, formatRecoveryKey(recovery));
    } catch (error) {
      wipe(vaultKey);
      throw error;
    } finally {
      wipe(secret, recovery);
    }
  }

  /**
   * Runs, or resumes (AF-01, AF-04), the replacement: the one kept on this device, else an agent device's keys due, else
   * the keys another device replaced and did not retire. 'passphrase-needed' when the vault key is due and nothing was
   * prepared. The remote's errors, offline ones included, pass through, the replacement kept to resume.
   */
  async run(onProgress?: (progress: KeyReplacementProgress) => void): Promise<KeyReplacementResult> {
    const storage = await this.options.storage();
    await this.vault(storage);
    const store = new KeyReplacementStore(storage);
    let state = await store.load();
    if (state === null) {
      const list = await this.options.remote().listDevices();
      const due = list.keysDue;
      if (due === null || !pendingOn(due)) {
        return { state: 'none' };
      }
      if (due.vaultKey) {
        return { state: 'passphrase-needed', keysDue: due };
      }
      state =
        due.contentKeyIds.length > 0
          ? await this.contentKeysState(storage, due.contentKeyIds)
          : await this.retiringState(due.retiringKeyIds ?? []);
      if (state === null) {
        return { state: 'none' };
      }
      await store.save(state);
    }
    return this.carryOut(state, onProgress);
  }

  /**
   * Replaces the project keys `keyIds` (UC-60, taking a device off a project): each one due on the remote gets a
   * successor sealed to the agent devices that keep it, its items are re-encrypted, and it is retired.
   */
  async replaceContentKeys(
    keyIds: readonly string[],
    onProgress?: (progress: KeyReplacementProgress) => void,
  ): Promise<KeyReplacementResult> {
    const storage = await this.options.storage();
    await this.vault(storage);
    const store = new KeyReplacementStore(storage);
    const state = (await store.load()) ?? (await this.contentKeysState(storage, keyIds));
    if (state === null) {
      return { state: 'none' };
    }
    await store.save(state);
    return this.carryOut(state, onProgress);
  }

  // The steps ----------------------------------------------------------------------------------------------------------

  private prepared(state: KeyReplacementState, recoveryKey: string): PreparedKeyReplacement {
    let shown = recoveryKey;
    let spent = false;
    const forget = () => {
      spent = true;
      shown = '';
    };
    return {
      get recoveryKey() {
        return shown;
      },
      confirm: async (onProgress) => {
        if (spent) {
          throw new KeyReplacementPausedError();
        }
        forget();
        const storage = await this.options.storage();
        const list = await this.options.remote().listDevices();
        const prepared = await this.withSuccessors(storage, state, list.keysDue?.contentKeyIds ?? []);
        // Kept before anything is sent (AF-01): from here, an interruption resumes with these keys.
        await new KeyReplacementStore(storage).save(prepared);
        return this.carryOut(prepared, onProgress);
      },
      discard: () => {
        if (state.vault !== null) {
          wipe(state.vault.vaultKey);
        }
        forget();
        return Promise.resolve();
      },
    };
  }

  private async carryOut(
    state: KeyReplacementState,
    onProgress: ((progress: KeyReplacementProgress) => void) | undefined,
  ): Promise<KeyReplacementResult> {
    const remote = this.options.remote();
    const storage = await this.options.storage();
    const store = new KeyReplacementStore(storage);
    try {
      await remote.claimKeyReplacement();
    } catch (error) {
      if (error instanceof KeyReplacementHeldError) {
        return { state: 'held', claim: error.claim };
      }
      throw error;
    }
    const renewal =
      this.renewalMs > 0
        ? setInterval(() => {
            void remote.claimKeyReplacement().catch(() => undefined);
          }, this.renewalMs)
        : undefined;
    let finished = false;
    try {
      let current = state;
      if (current.phase === 'storing') {
        onProgress?.({ step: 'storing', done: 0, total: 1 });
        const stored = await this.store(storage, current);
        if (stored === 'replaced-elsewhere') {
          await store.clear();
          finished = true;
          await this.options.keys.pull(remote);
          return { state: 'replaced-elsewhere' };
        }
        current = stored;
        await store.save(current);
        onProgress?.({ step: 'storing', done: 1, total: 1 });
      }
      const reEncrypted = await this.reEncrypt(current, onProgress);
      const left = await this.retire(current, onProgress);
      if (left.length > 0) {
        return { state: 'retiring', keyIds: left };
      }
      await store.clear();
      finished = true;
      return { state: 'replaced', vaultKey: current.vault !== null, reEncrypted };
    } finally {
      if (renewal !== undefined) {
        clearInterval(renewal);
      }
      // The claim goes once the replacement is done, or cannot go on now; another device may take it over.
      await remote.releaseKeyReplacement().catch(() => undefined);
      if (finished && state.vault !== null) {
        wipe(state.vault.vaultKey);
      }
    }
  }

  /**
   * Step 3: stores the new keys on the remote, then keeps them here as the keys of the vault, the old ones beside them
   * until they are retired. Answers the state re-encrypting, or 'replaced-elsewhere' when another device replaced the
   * vault key first.
   */
  private async store(
    storage: SecureStorage,
    state: KeyReplacementState,
  ): Promise<KeyReplacementState | 'replaced-elsewhere'> {
    const remote = this.options.remote();
    let current = state;
    for (let attempt = 1; ; attempt += 1) {
      if (current.vault !== null && !(await this.stillOurs(current.vault))) {
        return 'replaced-elsewhere';
      }
      const list = await remote.listDevices();
      current = await this.withSuccessors(storage, current, list.keysDue?.contentKeyIds ?? []);
      try {
        if (current.vault === null) {
          await this.storeSuccessors(storage, current, list);
        } else {
          await this.storeVaultKey(storage, current, list);
        }
        break;
      } catch (error) {
        if (error instanceof VaultKeyVersionChangedError) {
          return 'replaced-elsewhere';
        }
        if (!(error instanceof ContentKeysChangedError) || attempt >= STORE_ATTEMPTS) {
          throw error;
        }
        // A key made or a device paired meanwhile: read them again, and wrap and seal those too.
        await new KeyReplacementStore(storage).save(current);
      }
    }
    const kept = current;
    await this.options.keys.updateVaultKeys((vault) => {
      const contentKeys = new Map(vault.contentKeys);
      const successors = new Map(vault.successors ?? []);
      for (const key of kept.successors) {
        contentKeys.set(key.keyId, key.key.slice());
        successors.set(key.replaces, key.keyId);
      }
      return {
        ...vault,
        ...(kept.vault === null
          ? {}
          : { vaultKey: kept.vault.vaultKey.slice(), vaultKeyVersion: kept.vault.fromVersion + 1 }),
        personalKeyId: latestKeyOf(vault.personalKeyId, successors),
        contentKeys,
        projectKeys: new Map(
          [...vault.projectKeys].map(([project, keyId]) => [project, latestKeyOf(keyId, successors)]),
        ),
        successors,
      };
    });
    return { ...kept, phase: 're-encrypting' };
  }

  /** Steps 2–3 for the vault key: every key wrapped again, the successors, and the seals, in one request. */
  private async storeVaultKey(storage: SecureStorage, state: KeyReplacementState, list: DeviceList): Promise<void> {
    const remote = this.options.remote();
    const newVault = state.vault;
    if (newVault === null) {
      return;
    }
    const vault = await this.vault(storage);
    const listed = await remote.listContentKeys();
    const rewrapped: WrappedContentKey[] = [];
    for (const wrapped of listed) {
      const key = vault.contentKeys.get(wrapped.keyId) ?? (await this.openListed(vault, newVault.vaultKey, wrapped));
      rewrapped.push({
        keyId: wrapped.keyId,
        kind: wrapped.kind,
        // Wrapped again as it is: a key the vault keeps goes without `replaces`, which names a successor only (the
        // remote keeps the lineage it has).
        wrappedKey: await wrapContentKey(newVault.vaultKey, wrapped.keyId, wrapped.kind, key),
      });
    }
    const successors = state.successors.filter((key) => !listed.some((each) => same(each.keyId, key.keyId)));
    const seals: KeySeal[] = [];
    for (const device of list.devices) {
      if (device.kind === 'Full') {
        seals.push({
          deviceId: device.id,
          contentKeyId: null,
          sealedKey: await sealKey(newVault.vaultKey, { kind: 'VaultKey' }, device.encryptionPublicKey),
        });
      } else {
        seals.push(...(await this.sealsFor(device, state.successors)));
      }
    }
    await remote.replaceVaultKey({
      vaultKeyVersion: newVault.fromVersion,
      envelopes: newVault.envelopes,
      contentKeys: [
        ...rewrapped,
        ...(await Promise.all(
          successors.map(async (key) => ({
            keyId: key.keyId,
            kind: key.kind,
            wrappedKey: await wrapContentKey(newVault.vaultKey, key.keyId, key.kind, key.key),
            replaces: key.replaces,
          })),
        )),
      ],
      seals,
    });
  }

  /** Step 3 for an agent device's keys alone: each successor, then its seals to the agent devices keeping its project. */
  private async storeSuccessors(storage: SecureStorage, state: KeyReplacementState, list: DeviceList): Promise<void> {
    const remote = this.options.remote();
    const vault = await this.vault(storage);
    const listed = await remote.listContentKeys();
    for (const key of state.successors) {
      if (listed.some((each) => same(each.keyId, key.keyId))) {
        continue;
      }
      await remote.putContentKey({
        keyId: key.keyId,
        kind: key.kind,
        wrappedKey: await wrapContentKey(vault.vaultKey, key.keyId, key.kind, key.key),
        replaces: key.replaces,
      });
    }
    for (const device of list.devices.filter((each) => each.kind === 'Agent')) {
      const seals = await this.sealsFor(device, state.successors);
      if (seals.length > 0) {
        await remote.sealKeys(
          device.id,
          seals.map(({ contentKeyId, sealedKey }) => ({ contentKeyId, sealedKey })),
        );
      }
    }
  }

  /** Each successor of a key the agent device `device` keeps, sealed to it. */
  private async sealsFor(
    device: DeviceList['devices'][number],
    successors: readonly SuccessorKey[],
  ): Promise<KeySeal[]> {
    const seals: KeySeal[] = [];
    for (const key of successors) {
      if ((device.projects ?? []).some((id) => same(id, key.replaces))) {
        seals.push({
          deviceId: device.id,
          contentKeyId: key.keyId,
          sealedKey: await sealKey(
            key.key,
            { kind: 'ContentKey', keyId: key.keyId, contentKeyKind: key.kind },
            device.encryptionPublicKey,
          ),
        });
      }
    }
    return seals;
  }

  /**
   * Step 4: re-encrypts every item under a replaced key with its successor, a batch at a time, each batch uploaded before
   * the next; answers how many. A sync that does not end synced pauses the replacement (AF-04).
   */
  private async reEncrypt(
    state: KeyReplacementState,
    onProgress: ((progress: KeyReplacementProgress) => void) | undefined,
  ): Promise<number> {
    const successors = new Map(state.successors.map((key) => [key.replaces, key.keyId]));
    const replaced = new Set(successors.keys());
    // Up to date first: what another device changed under an old key is merged before it is re-encrypted (AF-02).
    await this.synced();
    const total = await this.options.sync.countUnderKeys(replaced);
    let done = 0;
    onProgress?.({ step: 're-encrypting', done, total });
    for (;;) {
      const queued = await this.options.sync.rekeyReplaced(successors, BATCH);
      if (queued === 0) {
        break;
      }
      await this.synced();
      done = Math.min(total, done + queued);
      onProgress?.({ step: 're-encrypting', done, total });
    }
    return done;
  }

  /**
   * Step 5: retires each replaced key. One still in use, another device's change made meanwhile under it (AF-02), is
   * merged, re-encrypted and tried again, and a revision this device rejected under it (AF-08) superseded; answers the
   * keys left in use after that, for the next run.
   */
  private async retire(
    state: KeyReplacementState,
    onProgress: ((progress: KeyReplacementProgress) => void) | undefined,
  ): Promise<string[]> {
    const remote = this.options.remote();
    const successors = new Map(state.successors.map((key) => [key.replaces, key.keyId]));
    let left = [...successors.keys()];
    const total = left.length;
    let retired = 0;
    for (let round = 1; left.length > 0 && round <= RETIRE_ROUNDS; round += 1) {
      const inUse: string[] = [];
      for (const keyId of left) {
        try {
          await remote.retireContentKey(keyId);
          retired += 1;
        } catch (error) {
          if (!(error instanceof ContentKeyInUseError)) {
            throw error;
          }
          inUse.push(keyId);
        }
        onProgress?.({ step: 'retiring', done: retired, total });
      }
      left = inUse;
      if (left.length > 0) {
        await this.synced();
        while ((await this.options.sync.rekeyReplaced(successors, BATCH)) > 0) {
          await this.synced();
        }
        // What still uses it is a revision this device rejected (AF-08), which none of its own items is: superseded.
        if ((await this.options.sync.supersedeRejected(successors)) > 0) {
          await this.synced();
        }
      }
    }
    if (left.length === 0) {
      // The old keys are gone from the remote: forgotten here too, the successors remembered for changes still waiting.
      const retired = new Set(successors.keys());
      await this.options.keys.updateVaultKeys((vault) => {
        const contentKeys = new Map([...vault.contentKeys].filter(([id]) => !retired.has(id)));
        return { ...vault, contentKeys };
      });
    }
    return left;
  }

  // Helpers ------------------------------------------------------------------------------------------------------------

  /** A sync run to its end; KeyReplacementPausedError when it does not end synced (AF-04). */
  private async synced(): Promise<void> {
    const report = await this.options.sync.sync();
    if (report.state.status !== 'synced') {
      throw new KeyReplacementPausedError();
    }
  }

  /** `state` with a successor made for each key in `due` that has none yet. */
  private async withSuccessors(
    storage: SecureStorage,
    state: KeyReplacementState,
    due: readonly string[],
  ): Promise<KeyReplacementState> {
    await this.vault(storage);
    const listed = await this.options.remote().listContentKeys();
    const successors = [...state.successors];
    for (const keyId of due) {
      if (successors.some((key) => same(key.replaces, keyId))) {
        continue;
      }
      const old = listed.find((key) => same(key.keyId, keyId));
      if (old === undefined || listed.some((key) => key.replaces !== undefined && same(key.replaces, keyId))) {
        continue;
      }
      successors.push({ replaces: old.keyId, keyId: randomUuid(), kind: old.kind, key: await randomKey() });
    }
    return { ...state, successors };
  }

  /** The state of a replacement of the project keys `keyIds` alone: a successor for each, nothing stored yet. */
  private async contentKeysState(
    storage: SecureStorage,
    keyIds: readonly string[],
  ): Promise<KeyReplacementState | null> {
    const state = await this.withSuccessors(storage, { phase: 'storing', vault: null, successors: [] }, keyIds);
    return state.successors.length === 0 ? null : state;
  }

  /**
   * The state of a replacement another device stored and did not finish (`retiringKeyIds`): the successors the remote
   * names, held here once their keys were read, re-encrypting.
   */
  private async retiringState(keyIds: readonly string[]): Promise<KeyReplacementState | null> {
    const remote = this.options.remote();
    await this.options.keys.pull(remote);
    const vault = await this.vault(await this.options.storage());
    const listed = await remote.listContentKeys();
    const successors: SuccessorKey[] = [];
    for (const keyId of keyIds) {
      const next = listed.find((key) => key.replaces !== undefined && same(key.replaces, keyId));
      const key = next === undefined ? undefined : vault.contentKeys.get(next.keyId);
      if (next !== undefined && key !== undefined) {
        successors.push({ replaces: keyId, keyId: next.keyId, kind: next.kind, key: key.slice() });
      }
    }
    return successors.length === 0 ? null : { phase: 're-encrypting', vault: null, successors };
  }

  /**
   * Whether the vault key the remote holds is still the one this replacement replaces, or the one it made: another
   * device's replacement stored meanwhile makes this one moot (FR-VK-21).
   */
  private async stillOurs(vault: NonNullable<KeyReplacementState['vault']>): Promise<boolean> {
    const remote = this.options.remote();
    const version = await remote.vaultKeyVersion();
    if (version === vault.fromVersion) {
      return true;
    }
    const envelopes = version === vault.fromVersion + 1 ? await remote.getEnvelopes() : null;
    return envelopes !== null && sameBytes(envelopes.passphrase.wrappedKey, vault.envelopes.passphrase.wrappedKey);
  }

  /** A listed key this device does not hold yet, opened with the vault key it holds, or the new one. */
  private async openListed(vault: VaultKeys, newKey: Uint8Array, wrapped: WrappedContentKey): Promise<Uint8Array> {
    const opened =
      (await openContentKey(vault.vaultKey, wrapped).catch(() => null)) ??
      (await openContentKey(newKey, wrapped).catch(() => null));
    if (opened === null) {
      throw new ContentKeysChangedError();
    }
    return opened;
  }

  /** The vault's keys this full device holds; AgentDeviceRefusedError on an agent device, VaultLockedError if none. */
  private async vault(storage: SecureStorage): Promise<VaultKeys> {
    const vault = await new VaultKeyStore(storage).load();
    if (vault !== null) {
      return vault;
    }
    if ((await new AgentKeyStore(storage).load()) !== null) {
      throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotReplaceKeys);
    }
    throw new VaultLockedError();
  }
}
