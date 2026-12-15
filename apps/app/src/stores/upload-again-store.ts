import {
  formatBytes,
  MoveItemTooLargeError,
  MoveOverQuotaError,
  MosaicError,
  PassphraseEmptyError,
  PassphraseMismatchError,
  RemoteTimeoutError,
  RemoteUnavailableError,
  UploadAgainSubscriptionRequiredError,
  VaultNotDeletedError,
  VaultUploadedElsewhereError,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { UploadAgainService } from '../platform/vault-move';

/** Why the vault was not uploaded again, in the terms the screen speaks. */
export type UploadAgainProblem =
  | { kind: 'passphrase-empty' }
  | { kind: 'passphrase-mismatch' }
  /** A subscription that accepts uploads comes first (UC-72): the screen links to the plans. */
  | { kind: 'subscription-required' }
  /** The server holds the vault: it was not deleted, or another device uploaded it already. */
  | { kind: 'not-deleted' }
  /** Another device uploaded it first: this device syncs with that one. */
  | { kind: 'uploaded-elsewhere' }
  | { kind: 'offline' }
  /** An unlocked full device uploads it: an agent device never does, and a locked one unlocks first. */
  | { kind: 'blocked'; reason: 'agent' | 'locked' }
  /** It does not fit the plan, or an item is over its limit, or another refusal: the message says which. */
  | { kind: 'refused'; message: string };

export type UploadAgainStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  /** What goes up, the warnings, and the passphrase, twice; `problem` says why the last attempt did not go on. */
  | { state: 'ready'; items: number; bytes: number; problem: UploadAgainProblem | null }
  /** The upload cannot start: why. */
  | { state: 'unable'; problem: UploadAgainProblem }
  /** The keys are wrapped (Argon2id takes a moment on purpose). */
  | { state: 'preparing'; items: number; bytes: number }
  /** The new recovery key, shown once, until the User confirms they saved it. */
  | { state: 'confirming'; items: number; recoveryKey: string }
  /** The items going up, "n of m". */
  | { state: 'uploading'; done: number; total: number }
  | { state: 'done'; items: number }
  /** The upload stopped: why. What went up stays, and the sync sends the rest. */
  | { state: 'failed'; problem: UploadAgainProblem };

export interface UploadAgainState {
  status: UploadAgainStatus;
  /** Checks that the vault can go up again now, and what goes. */
  check: () => Promise<void>;
  /** The passphrase typed twice: the keys are wrapped, and the new recovery key shown. Neither entry is kept. */
  choose: (passphrase: string, repeated: string) => Promise<void>;
  /** The User saved the recovery key: the vault goes up. */
  confirm: () => Promise<void>;
}

export function uploadAgainProblemOf(error: unknown): UploadAgainProblem {
  if (error instanceof PassphraseEmptyError) {
    return { kind: 'passphrase-empty' };
  }
  if (error instanceof PassphraseMismatchError) {
    return { kind: 'passphrase-mismatch' };
  }
  if (error instanceof UploadAgainSubscriptionRequiredError) {
    return { kind: 'subscription-required' };
  }
  if (error instanceof VaultNotDeletedError) {
    return { kind: 'not-deleted' };
  }
  if (error instanceof VaultUploadedElsewhereError) {
    return { kind: 'uploaded-elsewhere' };
  }
  if (error instanceof RemoteTimeoutError || (error instanceof RemoteUnavailableError && error.cause !== undefined)) {
    return { kind: 'offline' };
  }
  if (error instanceof MoveOverQuotaError || error instanceof MoveItemTooLargeError) {
    return { kind: 'refused', message: error.message };
  }
  return {
    kind: 'refused',
    message: error instanceof MosaicError ? error.message : 'The vault cannot be uploaded now. Try again later.',
  };
}

/** What goes up, as the User reads it. */
export function uploadSize(items: number, bytes: number): string {
  return `${items === 1 ? '1 item' : `${String(items)} items`}, ${formatBytes(bytes)}`;
}

/**
 * Uploading the vault again after the server deleted it (UC-76), on screen: what goes up and the warnings, the
 * passphrase twice, the new recovery key shown once, then every item, "n of m". The passphrase is handed to the core and
 * never kept here; the recovery key is in the state only while it is shown.
 */
export function createUploadAgainStore({
  upload,
  onDone,
}: {
  upload: UploadAgainService | null;
  /** The vault is on the server again: the app syncs it. */
  onDone?: () => void;
}): StoreApi<UploadAgainState> {
  return createStore<UploadAgainState>()((set, get) => {
    let busy = false;
    return {
      status: { state: 'idle' },

      async check() {
        if (busy) {
          return;
        }
        if (upload === null) {
          set({
            status: {
              state: 'unable',
              problem: { kind: 'refused', message: 'This vault is not kept on a Mosaic server.' },
            },
          });
          return;
        }
        busy = true;
        set({ status: { state: 'checking' } });
        try {
          const blocked = await upload.blocked();
          if (blocked !== null) {
            set({ status: { state: 'unable', problem: { kind: 'blocked', reason: blocked } } });
            return;
          }
          const { items, bytes } = await upload.checkUploadAgain();
          set({ status: { state: 'ready', items, bytes, problem: null } });
        } catch (error) {
          set({ status: { state: 'unable', problem: uploadAgainProblemOf(error) } });
        } finally {
          busy = false;
        }
      },

      async choose(passphrase, repeated) {
        const { status } = get();
        if (busy || upload === null || status.state !== 'ready') {
          return;
        }
        busy = true;
        const { items, bytes } = status;
        set({ status: { state: 'preparing', items, bytes } });
        try {
          const recoveryKey = await upload.prepareUploadAgain(passphrase, repeated);
          set({ status: { state: 'confirming', items, recoveryKey } });
        } catch (error) {
          set({ status: { state: 'ready', items, bytes, problem: uploadAgainProblemOf(error) } });
        } finally {
          busy = false;
        }
      },

      async confirm() {
        const { status } = get();
        if (busy || upload === null || status.state !== 'confirming') {
          return;
        }
        busy = true;
        set({ status: { state: 'uploading', done: 0, total: status.items } });
        try {
          const { items } = await upload.uploadAgain(({ done, total }) => {
            set({ status: { state: 'uploading', done, total } });
          });
          set({ status: { state: 'done', items } });
          onDone?.();
        } catch (error) {
          set({ status: { state: 'failed', problem: uploadAgainProblemOf(error) } });
        } finally {
          busy = false;
        }
      },
    };
  });
}
