import {
  FolderUnreachableError,
  AgentDeviceRefusedError,
  NotSignedInError,
  PassphraseEmptyError,
  PassphraseMismatchError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  RemoteVaultExistsError,
  SessionEndedError,
  VaultDeletedError,
  VaultKeysNotKeptError,
  type PreparedVault,
  type VaultCreation,
  type FolderUnreachableReason,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** Why the vault was not created, in the terms the screen speaks. */
export type VaultSetupProblem =
  /** AF-01: no passphrase, or two that differ: the app asks again. */
  | { kind: 'passphrase-empty' }
  | { kind: 'passphrase-mismatch' }
  /** AF-05: the device cannot reach the server; turning on sync needs a connection. */
  | { kind: 'offline' }
  /** The folder the vault syncs through cannot be reached (UC-56 AF-03), and why. */
  | { kind: 'folder-unreachable'; reason: FolderUnreachableReason }
  | { kind: 'agent-device' }
  /** The server deleted the vault after its subscription ended (UC-76): a device that holds it uploads it again. */
  | { kind: 'vault-deleted' }
  /** The device's session has ended, or it holds none. */
  | { kind: 'not-signed-in' }
  /** The server refused or failed for another reason; trying again later may work. */
  | { kind: 'unavailable' }
  | { kind: 'no-server' };

export type VaultSetupStatus =
  /** Step 1: the passphrase, twice, with the warning; `problem` says why the last attempt did not go on. */
  | { state: 'choosing'; problem: VaultSetupProblem | null }
  /** Steps 2-3: the keys are made and wrapped (Argon2id takes a moment on purpose). */
  | { state: 'preparing' }
  /** Step 3: the recovery key, shown once with the warning, until the User confirms they saved it. */
  | { state: 'confirming'; recoveryKey: string; problem: VaultSetupProblem | null }
  /** Steps 4-5: the keys go to the remote, then into secure storage. */
  | { state: 'storing'; recoveryKey: string }
  /** The vault's keys exist on the remote and on this device; sync takes it from here (step 6). */
  | { state: 'created' }
  /**
   * The vault exists, and this device unlocks it with the passphrase (UC-10): another device created it meanwhile
   * (AF-03), or this device could not keep the keys it just created.
   */
  | { state: 'unlock'; reason: 'exists' | 'not-kept' };

export interface VaultSetupState {
  status: VaultSetupStatus;
  /** Step 1: the passphrase typed twice. Neither is kept: the store holds only the prepared, wrapped keys. */
  choose: (passphrase: string, repeated: string) => Promise<void>;
  /** Steps 4-6: the User confirms they saved the recovery key. */
  confirm: () => Promise<void>;
  /** AF-02: the User does not confirm; the keys and the recovery key are forgotten, nothing is sent. */
  cancel: () => Promise<void>;
}

export interface VaultSetupStoreOptions {
  /** Creating the vault's keys (UC-09) through the core, on the configured server; null without a server. */
  creation: (() => VaultCreation) | null;
  /** Lets the screen show "preparing" before Argon2id holds the thread: a timer by default. */
  yieldToRenderer?: () => Promise<void>;
}

const CHOOSING: VaultSetupStatus = { state: 'choosing', problem: null };

function problemOf(error: unknown): VaultSetupProblem {
  if (error instanceof PassphraseEmptyError) {
    return { kind: 'passphrase-empty' };
  }
  if (error instanceof PassphraseMismatchError) {
    return { kind: 'passphrase-mismatch' };
  }
  // The server client says an unreachable server with the network's error as the cause; a 5xx has none.
  if (error instanceof FolderUnreachableError) {
    return { kind: 'folder-unreachable', reason: error.reason };
  }
  if (error instanceof RemoteTimeoutError || (error instanceof RemoteUnavailableError && error.cause !== undefined)) {
    return { kind: 'offline' };
  }
  if (error instanceof AgentDeviceRefusedError) {
    return { kind: 'agent-device' };
  }
  if (error instanceof VaultDeletedError) {
    return { kind: 'vault-deleted' };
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
 * Creating the vault's keys (UC-09) on screen: the passphrase and its warning, the recovery key shown once and its
 * confirmation, and why it did not go on. The passphrase is handed to the core and never kept here; the recovery key
 * is in the state only while it is shown.
 */
export function createVaultSetupStore({
  creation,
  yieldToRenderer = nextTask,
}: VaultSetupStoreOptions): StoreApi<VaultSetupState> {
  return createStore<VaultSetupState>()((set, get) => {
    let prepared: PreparedVault | null = null;
    let busy = false;

    async function forget() {
      const spent = prepared;
      prepared = null;
      await spent?.discard();
    }

    return {
      status: CHOOSING,

      async choose(passphrase, repeated) {
        if (busy || get().status.state !== 'choosing') {
          return;
        }
        if (creation === null) {
          set({ status: { state: 'choosing', problem: { kind: 'no-server' } } });
          return;
        }
        busy = true;
        set({ status: { state: 'preparing' } });
        try {
          await yieldToRenderer();
          prepared = await creation().prepare(passphrase, repeated);
          set({ status: { state: 'confirming', recoveryKey: prepared.recoveryKey, problem: null } });
        } catch (error) {
          set({ status: { state: 'choosing', problem: problemOf(error) } });
        } finally {
          busy = false;
        }
      },

      async confirm() {
        const { status } = get();
        if (busy || prepared === null || status.state !== 'confirming') {
          return;
        }
        busy = true;
        const { recoveryKey } = status;
        set({ status: { state: 'storing', recoveryKey } });
        try {
          await prepared.store();
          prepared = null;
          set({ status: { state: 'created' } });
        } catch (error) {
          if (error instanceof RemoteVaultExistsError || error instanceof VaultKeysNotKeptError) {
            prepared = null;
            set({
              status: { state: 'unlock', reason: error instanceof RemoteVaultExistsError ? 'exists' : 'not-kept' },
            });
            return;
          }
          // Still prepared: the same recovery key, which the User saved, is stored once the server can be reached.
          set({ status: { state: 'confirming', recoveryKey, problem: problemOf(error) } });
        } finally {
          busy = false;
        }
      },

      async cancel() {
        if (busy) {
          return;
        }
        await forget();
        set({ status: CHOOSING });
      },
    };
  });
}
