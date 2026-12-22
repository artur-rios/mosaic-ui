import {
  AgentDeviceRefusedError,
  CurrentPassphraseEmptyError,
  NotSignedInError,
  PassphraseEmptyError,
  PassphraseMismatchError,
  RemoteEnvelopeChangedError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  SessionEndedError,
  TooManyAttemptsError,
  VaultLockedError,
  VaultNotFoundError,
  VaultSecretWrongError,
  WrappedKeyUnreadableError,
  type VaultPassphraseChange,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** Why the passphrase did not change, in the terms the screen speaks. Nothing changed in any of them. */
export type ChangePassphraseProblem =
  | { kind: 'current-empty' }
  /** AF-01: the current passphrase does not open the vault's passphrase envelope. */
  | { kind: 'passphrase-wrong' }
  /** AF-02: the new passphrase is empty, or its two entries differ. */
  | { kind: 'passphrase-empty' }
  | { kind: 'passphrase-mismatch' }
  /** AF-03: the device cannot reach the server; changing the passphrase needs it. */
  | { kind: 'offline' }
  /** Another device changed the passphrase between this device's read and its write: the current one is asked again. */
  | { kind: 'changed-elsewhere' }
  /** This device holds no vault key: it unlocks the vault first (UC-10). */
  | { kind: 'locked' }
  | { kind: 'no-vault' }
  | { kind: 'agent-device' }
  /** The device's session has ended, or it holds none. */
  | { kind: 'not-signed-in' }
  /** The passphrase envelope is not one this version can open: changed on the server, or made by a newer one. */
  | { kind: 'unreadable' }
  | { kind: 'too-many-attempts'; retryAfterSeconds: number }
  /** The server refused or failed for another reason; trying again later may work. */
  | { kind: 'unavailable' }
  | { kind: 'no-server' };

export type ChangePassphraseStatus =
  /** Step 1: the current passphrase and the new one twice; `problem` says why the last attempt changed nothing. */
  | { state: 'entering'; problem: ChangePassphraseProblem | null }
  /** Steps 2-4: the current passphrase checked and the new key derived (Argon2id takes a moment on purpose). */
  | { state: 'changing' }
  /** Step 5: the new passphrase envelope is stored; every device keeps its keys. */
  | { state: 'changed' };

export interface ChangePassphraseState {
  status: ChangePassphraseStatus;
  /** The current passphrase and the new one typed twice. They are handed to the core and never kept here. */
  change: (current: string, next: string, repeated: string) => Promise<void>;
  /** Back to entering, when the screen opens again. */
  reset: () => void;
}

export interface ChangePassphraseStoreOptions {
  /** Changing the vault passphrase (UC-12) through the core, on the configured server; null without a server. */
  change: (() => VaultPassphraseChange) | null;
  /** Lets the screen show "changing" before Argon2id holds the thread: a timer by default. */
  yieldToRenderer?: () => Promise<void>;
}

function problemOf(error: unknown): ChangePassphraseProblem {
  if (error instanceof CurrentPassphraseEmptyError) {
    return { kind: 'current-empty' };
  }
  if (error instanceof VaultSecretWrongError) {
    return { kind: 'passphrase-wrong' };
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
  if (error instanceof VaultLockedError) {
    return { kind: 'locked' };
  }
  if (error instanceof VaultNotFoundError) {
    return { kind: 'no-vault' };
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
  if (error instanceof TooManyAttemptsError) {
    return { kind: 'too-many-attempts', retryAfterSeconds: error.retryAfterSeconds };
  }
  return { kind: 'unavailable' };
}

const nextTask = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

const ENTERING: ChangePassphraseStatus = { state: 'entering', problem: null };

/**
 * Changing the vault passphrase (UC-12) on screen: the three entries, the progress while Argon2id runs, the result,
 * and why nothing changed. The passphrases are handed to the core and never kept here.
 */
export function createChangePassphraseStore({
  change,
  yieldToRenderer = nextTask,
}: ChangePassphraseStoreOptions): StoreApi<ChangePassphraseState> {
  return createStore<ChangePassphraseState>()((set) => {
    let busy = false;

    return {
      status: ENTERING,

      async change(current, next, repeated) {
        if (busy) {
          return;
        }
        if (change === null) {
          set({ status: { state: 'entering', problem: { kind: 'no-server' } } });
          return;
        }
        busy = true;
        set({ status: { state: 'changing' } });
        try {
          await yieldToRenderer();
          await change().change(current, next, repeated);
          set({ status: { state: 'changed' } });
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
