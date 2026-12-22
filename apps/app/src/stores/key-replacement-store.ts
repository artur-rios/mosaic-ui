import {
  AgentDeviceRefusedError,
  KeyReplacementHeldError,
  KeyReplacementPausedError,
  NotSignedInError,
  PassphraseEmptyError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  SessionEndedError,
  VaultLockedError,
  VaultSecretWrongError,
  type KeyReplacementClaim,
  type KeyReplacementProgress,
  type KeyReplacementResult,
  type KeyReplacer,
  type PreparedKeyReplacement,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** What the store needs of the core's KeyReplacer. */
export type KeyReplacementService = Pick<KeyReplacer, 'status' | 'prepare' | 'run'>;

/** Why the keys are not replaced yet, in the terms the screen speaks. */
export type KeyReplacementProblem =
  /** Step 2: the passphrase does not open the vault's passphrase envelope; nothing was made. */
  | { kind: 'passphrase-wrong' }
  | { kind: 'passphrase-empty' }
  /** AF-04: the remote cannot be reached; what was done is kept, and it resumes. */
  | { kind: 'paused' }
  /** FR-VK-21: another full device is replacing them now. */
  | { kind: 'held'; name: string | null }
  /** AF-02: another device's change still uses an old key; the next run retires it. */
  | { kind: 'retiring' }
  | { kind: 'agent-device' }
  | { kind: 'locked' }
  | { kind: 'not-signed-in' }
  | { kind: 'unavailable' };

export type KeyReplacementStatus =
  /** Not checked yet. */
  | { state: 'idle' }
  | { state: 'checking' }
  /** No key is due. */
  | { state: 'none' }
  /**
   * Keys are due (step 1): the vault key's replacement asks for the passphrase first; an agent device's keys, or a
   * replacement under way here, only for the User to start it again. `claim` is another device replacing them.
   */
  | {
      state: 'due';
      needsPassphrase: boolean;
      vaultKey: boolean;
      claim: KeyReplacementClaim | null;
      problem: KeyReplacementProblem | null;
    }
  /** Step 2: the passphrase checked and the new vault key wrapped (Argon2id takes a moment on purpose). */
  | { state: 'preparing' }
  /** Step 2: the new recovery key, shown once; nothing is kept or sent until the User says they saved it. */
  | { state: 'saving-recovery-key'; recoveryKey: string }
  /** Steps 3–5: the keys stored, the items re-encrypted ("n of m") and the old keys retired. */
  | { state: 'replacing'; progress: KeyReplacementProgress | null }
  /** Done: by this device, or by another that replaced the vault key first (`elsewhere`). */
  | { state: 'replaced'; vaultKey: boolean; elsewhere: boolean };

export interface KeyReplacementState {
  status: KeyReplacementStatus;
  /** Reads whether keys are due; those that need no passphrase are replaced at once (step 2). */
  check: () => Promise<void>;
  /** Step 2: the passphrase, handed to the core and never kept here. */
  start: (passphrase: string) => Promise<void>;
  /** The User saved the recovery key: the replacement runs. */
  confirmSaved: () => Promise<void>;
  /** AF-03: the User did not save it: nothing is kept or sent, and the passphrase is asked again. */
  discard: () => Promise<void>;
  /** Runs again a replacement paused, held or still retiring keys. */
  resume: () => Promise<void>;
  /** The device signed out or its session ended. */
  forget: () => void;
}

export interface KeyReplacementStoreOptions {
  /** The core's key replacement; null for a vault kept on the device, or without sync. */
  replacement: (() => KeyReplacementService) | null;
  /** Lets the screen show "preparing" before Argon2id holds the thread: a timer by default. */
  yieldToRenderer?: () => Promise<void>;
}

function problemOf(error: unknown): KeyReplacementProblem {
  if (error instanceof VaultSecretWrongError) {
    return { kind: 'passphrase-wrong' };
  }
  if (error instanceof PassphraseEmptyError) {
    return { kind: 'passphrase-empty' };
  }
  if (
    error instanceof KeyReplacementPausedError ||
    error instanceof RemoteTimeoutError ||
    (error instanceof RemoteUnavailableError && error.cause !== undefined)
  ) {
    return { kind: 'paused' };
  }
  if (error instanceof KeyReplacementHeldError) {
    return { kind: 'held', name: error.claim.deviceName };
  }
  if (error instanceof AgentDeviceRefusedError) {
    return { kind: 'agent-device' };
  }
  if (error instanceof VaultLockedError) {
    return { kind: 'locked' };
  }
  if (
    error instanceof SessionEndedError ||
    error instanceof RemoteUnauthorizedError ||
    error instanceof NotSignedInError
  ) {
    return { kind: 'not-signed-in' };
  }
  return { kind: 'unavailable' };
}

const nextTask = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

/**
 * Replacing the keys a removed device held, on screen (UC-59): whether any are due, the passphrase, the new recovery
 * key shown once, the progress, and why they are not replaced yet.
 */
export function createKeyReplacementStore({
  replacement,
  yieldToRenderer = nextTask,
}: KeyReplacementStoreOptions): StoreApi<KeyReplacementState> {
  return createStore<KeyReplacementState>()((set, get) => {
    let busy = false;
    let prepared: PreparedKeyReplacement | null = null;
    let vaultKeyDue = false;

    const due = (change: Partial<Extract<KeyReplacementStatus, { state: 'due' }>> = {}) => {
      set({
        status: {
          state: 'due',
          needsPassphrase: false,
          vaultKey: vaultKeyDue,
          claim: null,
          problem: null,
          ...change,
        },
      });
    };

    const settle = (result: KeyReplacementResult) => {
      switch (result.state) {
        case 'none':
          set({ status: { state: 'none' } });
          return;
        case 'replaced':
          set({ status: { state: 'replaced', vaultKey: result.vaultKey, elsewhere: false } });
          return;
        case 'replaced-elsewhere':
          set({ status: { state: 'replaced', vaultKey: true, elsewhere: true } });
          return;
        case 'passphrase-needed':
          vaultKeyDue = true;
          due({ needsPassphrase: true });
          return;
        case 'held':
          due({ claim: result.claim, problem: { kind: 'held', name: result.claim.deviceName } });
          return;
        case 'retiring':
          due({ problem: { kind: 'retiring' } });
          return;
      }
    };

    /** Runs `work` once at a time, showing its progress, and says what became of it. */
    const replacing = async (
      work: (onProgress: (progress: KeyReplacementProgress) => void) => Promise<KeyReplacementResult>,
    ) => {
      set({ status: { state: 'replacing', progress: null } });
      try {
        settle(
          await work((progress) => {
            set({ status: { state: 'replacing', progress } });
          }),
        );
      } catch (error) {
        // What was kept on this device resumes from where it stopped (AF-01, AF-04): no passphrase again.
        due({ problem: problemOf(error) });
      }
    };

    return {
      status: { state: 'idle' },

      async check() {
        if (replacement === null) {
          set({ status: { state: 'none' } });
          return;
        }
        if (busy) {
          return;
        }
        busy = true;
        try {
          if (get().status.state === 'idle') {
            set({ status: { state: 'checking' } });
          }
          const found = await replacement().status();
          vaultKeyDue = found.keysDue?.vaultKey === true;
          if (!found.pending) {
            set({ status: { state: 'none' } });
            return;
          }
          if (found.claim !== null) {
            due({ claim: found.claim, problem: { kind: 'held', name: found.claim.deviceName } });
            return;
          }
          if (found.needsPassphrase) {
            due({ needsPassphrase: true });
            return;
          }
          // An agent device's keys, or a replacement this device started: without asking (step 2, AF-01).
          await replacing(() => replacement().run());
        } catch (error) {
          due({ needsPassphrase: vaultKeyDue, problem: problemOf(error) });
        } finally {
          busy = false;
        }
      },

      async start(passphrase) {
        if (replacement === null || busy) {
          return;
        }
        busy = true;
        set({ status: { state: 'preparing' } });
        try {
          await yieldToRenderer();
          prepared = await replacement().prepare(passphrase);
          set({ status: { state: 'saving-recovery-key', recoveryKey: prepared.recoveryKey } });
        } catch (error) {
          due({ needsPassphrase: true, problem: problemOf(error) });
        } finally {
          busy = false;
        }
      },

      async confirmSaved() {
        const made = prepared;
        if (made === null || busy) {
          return;
        }
        busy = true;
        prepared = null;
        try {
          await replacing((onProgress) => made.confirm(onProgress));
        } finally {
          busy = false;
        }
      },

      async discard() {
        const made = prepared;
        prepared = null;
        if (made !== null) {
          await made.discard();
        }
        due({ needsPassphrase: true });
      },

      async resume() {
        if (replacement === null || busy) {
          return;
        }
        busy = true;
        try {
          await replacing(() => replacement().run());
        } finally {
          busy = false;
        }
      },

      forget() {
        const made = prepared;
        prepared = null;
        void made?.discard();
        set({ status: { state: 'idle' } });
      },
    };
  });
}
