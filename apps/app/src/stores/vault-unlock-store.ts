import {
  FolderUnreachableError,
  AgentDeviceRefusedError,
  NotSignedInError,
  PassphraseEmptyError,
  PersonalKeyUnknownError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  SessionEndedError,
  VaultDeletedError,
  VaultNotFoundError,
  VaultSecretWrongError,
  WrappedKeyUnreadableError,
  type VaultUnlock,
  type FolderUnreachableReason,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** Why the vault was not unlocked, in the terms the screen speaks. */
export type VaultUnlockProblem =
  | { kind: 'passphrase-empty' }
  /** AF-01: the passphrase does not open the vault; the recovery key (UC-13) is offered. */
  | { kind: 'passphrase-wrong' }
  /** AF-04: the device cannot reach the server; unlocking needs a connection the first time. */
  | { kind: 'offline' }
  /** The folder the vault syncs through cannot be reached (UC-56 AF-03), and why. */
  | { kind: 'folder-unreachable'; reason: FolderUnreachableReason }
  /** The account has no vault yet: it is created instead (UC-09). */
  | { kind: 'no-vault' }
  /** The server deleted the vault after its subscription ended (UC-76): a device that holds it uploads it again. */
  | { kind: 'vault-deleted' }
  | { kind: 'agent-device' }
  /** The device's session has ended, or it holds none. */
  | { kind: 'not-signed-in' }
  /** An envelope or a content key is not one this version can open: changed on the server, or made by a newer one. */
  | { kind: 'unreadable' }
  /** The vault's keys cannot be told apart yet: pairing (UC-11) is the way in. */
  | { kind: 'personal-key-unknown' }
  /** The server refused or failed for another reason; trying again later may work. */
  | { kind: 'unavailable' }
  | { kind: 'no-server' };

export type VaultUnlockStatus =
  /** Whether this device already holds the vault's keys (FR-VK-08): then the passphrase is not asked again. */
  | { state: 'checking' }
  /** Step 2: the passphrase; `problem` says why the last attempt did not unlock the vault. */
  | { state: 'entering'; problem: VaultUnlockProblem | null }
  /** Step 3: the key is derived and the keys unwrapped (Argon2id takes a moment on purpose). */
  | { state: 'unlocking' }
  /** The device holds the vault's keys: it goes on to the vault, and sync takes it from here (step 6). */
  | { state: 'unlocked' };

export interface VaultUnlockState {
  status: VaultUnlockStatus;
  /** Whether the device already holds the keys: unlocked, or asking for the passphrase. */
  check: () => Promise<void>;
  /** Steps 2-4: the passphrase typed once. It is handed to the core and never kept here. */
  unlock: (passphrase: string) => Promise<void>;
  /** Back to checking, once the device holds no session: its keys went with it. */
  reset: () => void;
}

export interface VaultUnlockStoreOptions {
  /** Unlocking the vault (UC-10) through the core, on the configured server; null without a server. */
  unlock: (() => VaultUnlock) | null;
  /** Lets the screen show "unlocking" before Argon2id holds the thread: a timer by default. */
  yieldToRenderer?: () => Promise<void>;
}

function problemOf(error: unknown): VaultUnlockProblem {
  if (error instanceof PassphraseEmptyError) {
    return { kind: 'passphrase-empty' };
  }
  if (error instanceof VaultSecretWrongError) {
    return { kind: 'passphrase-wrong' };
  }
  // The server client says an unreachable server with the network's error as the cause; a 5xx has none.
  if (error instanceof FolderUnreachableError) {
    return { kind: 'folder-unreachable', reason: error.reason };
  }
  if (error instanceof RemoteTimeoutError || (error instanceof RemoteUnavailableError && error.cause !== undefined)) {
    return { kind: 'offline' };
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
  return { kind: 'unavailable' };
}

const nextTask = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

const ENTERING: VaultUnlockStatus = { state: 'entering', problem: null };

/**
 * Unlocking the vault on this device (UC-10) on screen: whether it already holds the keys, the passphrase, the progress
 * while Argon2id runs, and why it did not unlock. The passphrase is handed to the core and never kept here.
 */
export function createVaultUnlockStore({
  unlock,
  yieldToRenderer = nextTask,
}: VaultUnlockStoreOptions): StoreApi<VaultUnlockState> {
  return createStore<VaultUnlockState>()((set, get) => {
    let busy = false;

    return {
      status: { state: 'checking' },

      async check() {
        if (busy) {
          return;
        }
        let holds = false;
        try {
          holds = unlock !== null && (await unlock().holdsKeys());
        } catch {
          // Secure storage that cannot be read holds nothing usable: the passphrase is asked, and keeping the keys says
          // why if it fails again.
        }
        // An unlock begun meanwhile says how it went itself.
        if (get().status.state !== 'unlocking') {
          set({ status: holds ? { state: 'unlocked' } : ENTERING });
        }
      },

      async unlock(passphrase) {
        if (busy || get().status.state !== 'entering') {
          return;
        }
        if (unlock === null) {
          set({ status: { state: 'entering', problem: { kind: 'no-server' } } });
          return;
        }
        busy = true;
        set({ status: { state: 'unlocking' } });
        try {
          await yieldToRenderer();
          await unlock().unlock(passphrase);
          set({ status: { state: 'unlocked' } });
        } catch (error) {
          set({ status: { state: 'entering', problem: problemOf(error) } });
        } finally {
          busy = false;
        }
      },

      reset() {
        if (!busy) {
          set({ status: { state: 'checking' } });
        }
      },
    };
  });
}
