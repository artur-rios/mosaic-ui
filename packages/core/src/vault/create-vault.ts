import { RemoteVaultExistsError } from '../remotes/errors';
import type { NewVault, Remote } from '../remotes/remote';
import { createContentKey, type NewContentKey } from './content-keys';
import {
  PassphraseEmptyError,
  PassphraseMismatchError,
  VaultKeysNotKeptError,
  VaultPreparationSpentError,
} from './errors';
import { formatRecoveryKey, generateRecoveryKey } from './recovery-key';
import {
  DEFAULT_ARGON2ID_LIMITS,
  passphraseBytes,
  randomKey,
  wipe,
  wrapVaultKey,
  type Argon2idLimits,
} from './vault-crypto';
import type { VaultKeys, VaultKeyStore } from './vault-keys';

/**
 * What comes after this device holds the vault's keys: sync (UC-15). It is told once, and reports its own progress and
 * errors; neither the creation nor the unlocking waits for it.
 */
export interface VaultSyncHandOff {
  /**
   * The keys were created and stored on the remote and on the device (UC-09 step 6): sync encrypts each item with its
   * content key, naming the key, and uploads the vault, the quota's errors included (AF-04).
   */
  vaultCreated(): void;
  /**
   * The device unlocked a vault that exists (UC-10 step 6): sync downloads the vault, and merges the files the vault
   * folder already held into it, as new items or conflict copies (UC-10 AF-03).
   */
  vaultUnlocked(): void;
}

/** Until sync exists (UC-15), nothing is uploaded or downloaded: the keys exist and the data stays where it is. */
export const noVaultSync: VaultSyncHandOff = { vaultCreated: () => undefined, vaultUnlocked: () => undefined };

/**
 * A passphrase being set, typed twice (UC-09 step 1, UC-12 step 1, UC-13 step 3): PassphraseEmptyError when it is empty
 * or only spaces, PassphraseMismatchError when the two entries differ (UC-09 AF-01, UC-12 AF-02, UC-13 AF-02). It is
 * otherwise taken as typed: normalized to NFC when derived, never trimmed.
 */
export function checkNewPassphrase(passphrase: string, repeated: string): void {
  if (passphrase.trim() === '') {
    throw new PassphraseEmptyError();
  }
  if (passphrase !== repeated) {
    throw new PassphraseMismatchError();
  }
}

/** The projects on the device when the vault is created, each of which gets its own content key. */
export interface DeviceProjects {
  /** The projects' identifiers. */
  list(): Promise<readonly string[]>;
}

/** Until projects exist (M-04, UC-54's Inbox), a vault is created with the personal key alone. */
export const noProjects: DeviceProjects = { list: () => Promise.resolve([]) };

export interface VaultCreationOptions {
  /** Where the vault's keys go: the server, a folder or a drive. Asked for when they are stored (step 4). */
  remote: () => Remote;
  /** Where this device keeps the vault's keys (step 5). */
  keys: () => Promise<VaultKeyStore>;
  projects?: DeviceProjects;
  sync?: VaultSyncHandOff;
  /** The Argon2id limits of new envelopes: libsodium's moderate ones, or lighter ones in tests. */
  limits?: Argon2idLimits;
}

/**
 * A vault's keys made and wrapped, waiting for the User to confirm they saved the recovery key (UC-09 step 3). Nothing
 * has left the device yet. `recoveryKey` is shown once: it is forgotten when the vault is stored or discarded.
 */
export interface PreparedVault {
  /** The recovery key, as it is shown; empty once stored or discarded. */
  readonly recoveryKey: string;
  /**
   * The User saved the recovery key (steps 4-6): the envelopes and the content keys go to the remote, then the keys
   * into secure storage, and sync is told. RemoteVaultExistsError when the remote already holds a vault (AF-03): this
   * one is discarded, and the device unlocks the other (UC-10). A remote that cannot be reached (AF-05) leaves it
   * prepared, to try again. VaultKeysNotKeptError when the remote stored the keys but secure storage refused them.
   */
  store(): Promise<void>;
  /** The User did not confirm (AF-02): the keys and the recovery key are forgotten, and nothing is sent. */
  discard(): Promise<void>;
}

/**
 * Creating the vault's keys (UC-09), the same in the app and anywhere else the core runs: the passphrase chosen twice
 * (step 1, AF-01), the vault key, the personal content key and one per project, both envelopes (steps 2-3), then the
 * remote and secure storage (steps 4-5), and the hand-off to sync (step 6).
 *
 * Only wrapped keys reach the remote (FR-VK-14): the passphrase, the recovery key and every unwrapped key stay in this
 * device's memory for as long as the creation needs them, are overwritten once it is done, and are never logged.
 */
export class VaultCreation {
  private readonly projects: DeviceProjects;
  private readonly sync: VaultSyncHandOff;
  private readonly limits: Argon2idLimits;

  constructor(private readonly options: VaultCreationOptions) {
    this.projects = options.projects ?? noProjects;
    this.sync = options.sync ?? noVaultSync;
    this.limits = options.limits ?? DEFAULT_ARGON2ID_LIMITS;
  }

  /** Whether this device already holds the vault's keys: then there is nothing to create here. */
  async holdsKeys(): Promise<boolean> {
    return (await (await this.options.keys()).load()) !== null;
  }

  /**
   * Steps 1-3: checks the passphrase typed twice (PassphraseEmptyError, PassphraseMismatchError: AF-01), makes the
   * vault key and the content keys, wraps the vault key with the passphrase and with a new recovery key, and wraps
   * each content key with the vault key. Argon2id runs twice here, which takes a moment on purpose.
   */
  async prepare(passphrase: string, repeated: string): Promise<PreparedVault> {
    checkNewPassphrase(passphrase, repeated);

    const projects = await this.projects.list();
    const vaultKey = await randomKey();
    const secret = passphraseBytes(passphrase);
    const recovery = await generateRecoveryKey();
    try {
      const personal = await createContentKey(vaultKey, 'Personal');
      const projectKeys: [string, NewContentKey][] = [];
      for (const project of projects) {
        projectKeys.push([project, await createContentKey(vaultKey, 'Project')]);
      }
      const vault: NewVault = {
        envelopes: {
          passphrase: await wrapVaultKey(vaultKey, secret, 'passphrase', this.limits),
          recovery: await wrapVaultKey(vaultKey, recovery, 'recovery', this.limits),
        },
        contentKeys: [personal.wrapped, ...projectKeys.map(([, key]) => key.wrapped)],
      };
      const keys: VaultKeys = {
        vaultKey,
        personalKeyId: personal.keyId,
        contentKeys: new Map([personal, ...projectKeys.map(([, key]) => key)].map((key) => [key.keyId, key.key])),
        projectKeys: new Map(projectKeys.map(([project, key]) => [project, key.keyId])),
      };
      return this.prepared(vault, keys, formatRecoveryKey(recovery));
    } catch (error) {
      wipe(vaultKey);
      throw error;
    } finally {
      wipe(secret, recovery);
    }
  }

  private prepared(vault: NewVault, keys: VaultKeys, recoveryKey: string): PreparedVault {
    let shown = recoveryKey;
    let spent = false;
    const forget = () => {
      spent = true;
      shown = '';
      wipe(keys.vaultKey, ...keys.contentKeys.values());
    };
    return {
      get recoveryKey() {
        return shown;
      },
      store: async () => {
        if (spent) {
          throw new VaultPreparationSpentError();
        }
        try {
          await this.options.remote().createVault(vault);
        } catch (error) {
          if (error instanceof RemoteVaultExistsError) {
            forget();
          }
          throw error;
        }
        try {
          await (await this.options.keys()).save(keys);
        } catch (error) {
          throw new VaultKeysNotKeptError({ cause: error });
        } finally {
          forget();
        }
        this.sync.vaultCreated();
      },
      discard: () => {
        forget();
        return Promise.resolve();
      },
    };
  }
}
