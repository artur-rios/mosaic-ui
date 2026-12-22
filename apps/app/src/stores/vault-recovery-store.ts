import {
  AgentDeviceRefusedError,
  NotSignedInError,
  PassphraseEmptyError,
  PassphraseMismatchError,
  PersonalKeyUnknownError,
  RecoveredKeysNotKeptError,
  RecoveryKeyEmptyError,
  RecoveryKeyInvalidError,
  RemoteEnvelopeChangedError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  SessionEndedError,
  TooManyAttemptsError,
  VaultDeletedError,
  VaultNotFoundError,
  VaultSecretWrongError,
  WrappedKeyUnreadableError,
  type VaultRecovery,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** Why the vault was not recovered, in the terms the screen speaks. */
export type VaultRecoveryProblem =
  | { kind: 'recovery-key-empty' }
  /** AF-01: the text typed cannot be a recovery key: not 32 of its characters, or characters it never holds. */
  | { kind: 'recovery-key-invalid' }
  /** AF-01: a well-formed recovery key that does not open the vault's recovery envelope. Nothing changed. */
  | { kind: 'recovery-key-wrong' }
  /** AF-02: the new passphrase is empty, or its two entries differ. */
  | { kind: 'passphrase-empty' }
  | { kind: 'passphrase-mismatch' }
  /** AF-03: the device cannot reach the server; recovery needs it. */
  | { kind: 'offline' }
  /** Another device changed the passphrase between this device's read and its write: nothing changed, try again. */
  | { kind: 'changed-elsewhere' }
  /** The new passphrase is set on the server, but this device could not keep the keys: it unlocks with it (UC-10). */
  | { kind: 'not-kept' }
  | { kind: 'no-vault' }
  /** The server deleted the vault after its subscription ended (UC-76): a device that holds it uploads it again. */
  | { kind: 'vault-deleted' }
  | { kind: 'agent-device' }
  /** The device's session has ended, or it holds none. */
  | { kind: 'not-signed-in' }
  /** An envelope or a content key is not one this version can open: changed on the server, or made by a newer one. */
  | { kind: 'unreadable' }
  /** The vault's keys cannot be told apart: pairing (UC-11) is the way in. */
  | { kind: 'personal-key-unknown' }
  | { kind: 'too-many-attempts'; retryAfterSeconds: number }
  /** The server refused or failed for another reason; trying again later may work. */
  | { kind: 'unavailable' }
  | { kind: 'no-server' };

export type VaultRecoveryStatus =
  /** Steps 1 and 3: the recovery key and the new passphrase twice; `problem` says why the last attempt did not recover. */
  | { state: 'entering'; problem: VaultRecoveryProblem | null }
  /** Steps 2-3: the recovery envelope opened and the new key derived (Argon2id takes a moment on purpose). */
  | { state: 'recovering' }
  /** Step 4: the new passphrase envelope is stored and the device holds the vault's keys. */
  | { state: 'recovered' };

export interface VaultRecoveryState {
  status: VaultRecoveryStatus;
  /** The recovery key and the new passphrase typed twice. They are handed to the core and never kept here. */
  recover: (recoveryKey: string, next: string, repeated: string) => Promise<void>;
  /** Back to entering, when the screen opens again or the device holds no session any more. */
  reset: () => void;
}

export interface VaultRecoveryStoreOptions {
  /** Recovering the vault (UC-13) through the core, on the configured server; null without a server. */
  recover: (() => VaultRecovery) | null;
  /** Lets the screen show "recovering" before Argon2id holds the thread: a timer by default. */
  yieldToRenderer?: () => Promise<void>;
}

function problemOf(error: unknown): VaultRecoveryProblem {
  if (error instanceof RecoveryKeyEmptyError) {
    return { kind: 'recovery-key-empty' };
  }
  if (error instanceof RecoveryKeyInvalidError) {
    return { kind: 'recovery-key-invalid' };
  }
  if (error instanceof VaultSecretWrongError) {
    return { kind: 'recovery-key-wrong' };
  }
  if (error instanceof PassphraseEmptyError) {
    return { kind: 'passphrase-empty' };
  }
  if (error instanceof PassphraseMismatchError) {
    return { kind: 'passphrase-mismatch' };
  }
  // The server client says an unreachable server with the network's error as the cause; a 5xx has none.
  if (error instanceof RemoteTimeoutError || (error instanceof RemoteUnavailableError && error.cause !== undefined)) {
    return { kind: 'offline' };
  }
  if (error instanceof RemoteEnvelopeChangedError) {
    return { kind: 'changed-elsewhere' };
  }
  if (error instanceof RecoveredKeysNotKeptError) {
    return { kind: 'not-kept' };
  }
  if (error instanceof VaultNotFoundError) {
    return { kind: 'no-vault' };
  }
  if (error instanceof VaultDeletedError) {
    return { kind: 'vault-deleted' };
  }
  if (error instanceof AgentDeviceRefusedError) {
    return { kind: 'agent-device' };
  }
  if (
    error instanceof SessionEndedError ||
    error instanceof RemoteUnauthorizedError ||
    error instanceof NotSignedInError
  ) {
    return { kind: 'not-signed-in' };
  }
  if (error instanceof WrappedKeyUnreadableError) {
    return { kind: 'unreadable' };
  }
  if (error instanceof PersonalKeyUnknownError) {
    return { kind: 'personal-key-unknown' };
  }
  if (error instanceof TooManyAttemptsError) {
    return { kind: 'too-many-attempts', retryAfterSeconds: error.retryAfterSeconds };
  }
  return { kind: 'unavailable' };
}

const nextTask = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

const ENTERING: VaultRecoveryStatus = { state: 'entering', problem: null };

/**
 * Recovering the vault with the recovery key (UC-13) on screen: the recovery key and the new passphrase twice, the
 * progress while Argon2id runs, the result, and why the vault was not recovered. The recovery key and the passphrase
 * are handed to the core and never kept here.
 */
export function createVaultRecoveryStore({
  recover,
  yieldToRenderer = nextTask,
}: VaultRecoveryStoreOptions): StoreApi<VaultRecoveryState> {
  return createStore<VaultRecoveryState>()((set) => {
    let busy = false;

    return {
      status: ENTERING,

      async recover(recoveryKey, next, repeated) {
        if (busy) {
          return;
        }
        if (recover === null) {
          set({ status: { state: 'entering', problem: { kind: 'no-server' } } });
          return;
        }
        busy = true;
        set({ status: { state: 'recovering' } });
        try {
          await yieldToRenderer();
          await recover().recover(recoveryKey, next, repeated);
          set({ status: { state: 'recovered' } });
        } catch (error) {
          set({ status: { state: 'entering', problem: problemOf(error) } });
        } finally {
          busy = false;
        }
      },

      reset() {
        if (!busy) {
          set({ status: ENTERING });
        }
      },
    };
  });
}
