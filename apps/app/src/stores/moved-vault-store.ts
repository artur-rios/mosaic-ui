import { MosaicError, type DeviceKeys, type DeviceSession, type Keeping, type VaultMove } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { DeviceIdentity } from '../platform/device';
import type { FollowOutcome, MovedVaultService } from '../platform/vault-move';
import { remoteFolderProblemText } from './keeping-store';
import { createSignInStore, type SignInState } from './sign-in-store';
import type { SyncStoreState } from './sync-store';

/** Where following the move is (UC-55 step 5, AF-05). */
export type MovedVaultStatus =
  | { state: 'idle' }
  /** AF-05: removing asks first. */
  | { state: 'confirm-remove' }
  | { state: 'busy' }
  | { state: 'failed'; problem: string };

export interface MovedVaultState {
  /** The move found; null when the vault was not moved. */
  moved: VaultMove | null;
  /**
   * Why this app cannot reach the new server: a web version its CORS does not allow, or no answer; null when it can,
   * or while it is checked.
   */
  unreachable: string | null;
  /** Whether this device is an agent device, which pairs again from a full device. */
  agent: boolean;
  status: MovedVaultStatus;
  /** Signing in to the new server (step 5). */
  signIn: StoreApi<SignInState> | null;
  /** Whether this app follows a move to a folder on this computer, by choosing it (UC-56): Windows and Linux. */
  canFollowToFolder: boolean;
  /** Picks the folder the vault was moved to, and follows it there (UC-56). */
  followToFolder: () => Promise<void>;
  /** Whether this app follows a move to Dropbox: the build names its app key (UC-57). */
  canFollowToDropbox: boolean;
  /**
   * Follows the vault to Dropbox (UC-57): connects it first when this device holds no tokens (the web version leaves for
   * Dropbox's page, and follows on its return), then joins it there.
   */
  followToDropbox: () => Promise<void>;
  load: () => Promise<void>;
  /** Takes the move the sync found (step 5). */
  found: (move: VaultMove) => void;
  keepCopy: () => Promise<void>;
  askRemove: () => void;
  remove: () => Promise<void>;
  dismiss: () => void;
}

export interface MovedVaultStoreOptions {
  moved: MovedVaultService | null;
  sync: StoreApi<SyncStoreState>;
  deviceKeys: () => Promise<Pick<DeviceKeys, 'encryptionPublicKey' | 'signingPublicKey'>>;
  device: DeviceIdentity;
  /** Whether this device is an agent device. */
  agent: () => Promise<boolean>;
  /**
   * The move is followed: the app opens again kept the new way (`keeping`), or with no vault, asking where to keep the
   * data (UC-54), after a removal (null).
   */
  onFollowed: (keeping: Keeping | null, outcome: FollowOutcome) => void;
}

function problemOf(error: unknown): string {
  return error instanceof MosaicError ? error.message : 'That did not work: try again.';
}

/** Following a move of the vault made on another device (UC-55 step 5, AF-05). */
export function createMovedVaultStore({
  moved: follow,
  sync,
  deviceKeys,
  device,
  agent,
  onFollowed,
}: MovedVaultStoreOptions): StoreApi<MovedVaultState> {
  const store = createStore<MovedVaultState>()((set, get) => {
    function found(move: VaultMove) {
      if (follow === null) {
        set({ moved: move });
        return;
      }
      const address = move.kind === 'Server' ? move.address : null;
      let signIn: StoreApi<SignInState> | null = null;
      if (address !== null) {
        signIn = createSignInStore({
          accounts: () => follow.accountsAt(address),
          deviceKeys,
          // The session there is this device's once the sign-in answered it: joining takes it (step 5).
          saveSession: async (session: DeviceSession) => {
            set({ status: { state: 'busy' } });
            try {
              const outcome = await follow.join(address, session);
              onFollowed({ kind: 'server', url: address }, outcome);
            } catch (error) {
              set({ status: { state: 'failed', problem: problemOf(error) } });
            }
          },
          device,
        });
      }
      set({ moved: move, unreachable: null, signIn });
      if (address !== null) {
        // The web version reaches the new server only when its CORS allows this origin: it says so when it does not.
        void follow.problemReaching(address).then(
          (problem) => {
            set({ unreachable: problem });
          },
          () => undefined,
        );
      }
    }

    return {
      moved: null,
      unreachable: null,
      agent: false,
      status: { state: 'idle' },
      signIn: null,
      canFollowToFolder: follow?.canFollowToFolder ?? false,
      canFollowToDropbox: follow?.canFollowToDropbox ?? false,
      found,

      async followToDropbox() {
        if (follow === null || !follow.canFollowToDropbox || get().status.state === 'busy') {
          return;
        }
        set({ status: { state: 'busy' } });
        try {
          if (!(await follow.dropboxConnected())) {
            await follow.connectDropbox();
          }
          const outcome = await follow.joinDropbox();
          onFollowed({ kind: 'dropbox' }, outcome);
        } catch (error) {
          set({ status: { state: 'failed', problem: problemOf(error) } });
        }
      },

      async followToFolder() {
        const move = get().moved;
        if (follow === null || move?.kind !== 'Folder' || move.address === null || get().status.state === 'busy') {
          return;
        }
        const path = move.address;
        set({ status: { state: 'busy' } });
        try {
          const choice = await follow.chooseFolder();
          if (choice.kind === 'cancelled') {
            set({ status: { state: 'idle' } });
            return;
          }
          if (choice.kind !== 'chosen') {
            set({ status: { state: 'failed', problem: remoteFolderProblemText(choice.kind, choice.folder) } });
            return;
          }
          if (choice.folder !== path || choice.contents !== 'vault') {
            set({
              status: { state: 'failed', problem: `That is not the folder the vault was moved to: choose ${path}.` },
            });
            return;
          }
          const outcome = await follow.joinFolder(path);
          onFollowed({ kind: 'folder', path }, outcome);
        } catch (error) {
          set({ status: { state: 'failed', problem: problemOf(error) } });
        }
      },

      async load() {
        if (follow === null) {
          return;
        }
        const move = await follow.moved().catch(() => null);
        set({ agent: await agent().catch(() => false) });
        if (move !== null && get().moved === null) {
          found(move);
        }
      },

      async keepCopy() {
        if (follow === null || get().status.state === 'busy') {
          return;
        }
        set({ status: { state: 'busy' } });
        try {
          await follow.keepCopy();
          onFollowed({ kind: 'device' }, 'kept-copy');
        } catch (error) {
          set({ status: { state: 'failed', problem: problemOf(error) } });
        }
      },

      askRemove() {
        set({ status: { state: 'confirm-remove' } });
      },

      async remove() {
        if (follow === null || get().status.state !== 'confirm-remove') {
          return;
        }
        set({ status: { state: 'busy' } });
        try {
          await follow.remove();
          onFollowed(null, 'removed');
        } catch (error) {
          set({ status: { state: 'failed', problem: problemOf(error) } });
        }
      },

      dismiss() {
        set({ status: { state: 'idle' } });
      },
    };
  });
  // The sync finds the move (step 5): from then on it says where the vault went.
  sync.subscribe((state) => {
    const move = state.state.moved;
    if (state.state.status === 'moved' && move !== undefined && store.getState().moved === null) {
      store.getState().found(move);
    }
  });
  return store;
}
