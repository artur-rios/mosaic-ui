import {
  DriveRateLimitedError,
  formatBytes,
  MoveItemTooLargeError,
  MoveOverQuotaError,
  MoveSubscriptionRequiredError,
  MovePassphraseRequiredError,
  MosaicError,
  RemoteUnavailableError,
  VaultExistsThereError,
  VaultMovedElsewhereError,
  type DeviceKeys,
  type DeviceSession,
  type Keeping,
  type MoveCancelled,
  type MoveUnderWay,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { DeviceIdentity } from '../platform/device';
import { DROPBOX_ADDRESS, type MoveBlock, type VaultMoveService } from '../platform/vault-move';
import { remoteFolderProblemText, type RemoteFolderChoice } from './keeping-store';
import { createRegistrationStore, type RegistrationState } from './registration-store';
import { createSignInStore, type SignInState } from './sign-in-store';

/**
 * The ways of keeping the data a vault may move to: a folder on this computer only in the Windows and Linux apps
 * (UC-56), Dropbox where the build names its app key (UC-57); OneDrive comes later (UC-58).
 */
export type MoveTargetChoice = 'server' | 'device' | 'dropbox' | 'onedrive' | 'folder';

/** Where the move is, step by step (UC-55). */
export type MoveStep =
  | { step: 'closed' }
  /** The target choice. */
  | { step: 'choose'; later: MoveTargetChoice | null }
  /** Step 1 for a folder on this computer (UC-56): the folder, picked with the system's dialog. */
  | { step: 'folder'; picking: boolean; problem: string | null }
  /** Step 1 for Dropbox (UC-57): connecting it, in the browser, when this device holds no tokens yet. */
  | { step: 'dropbox'; connecting: boolean; problem: string | null }
  /** Step 1: the server's address, checked. */
  | { step: 'address'; checking: boolean; problem: string | null }
  /** Step 1: signing in, or registering with an invitation, on that server. */
  | { step: 'account'; address: string }
  /** Step 2 for a vault kept on this device: the passphrase, chosen twice. */
  | { step: 'passphrase'; address: string; busy: boolean; problem: string | null }
  /** Step 2: the recovery key, shown once. */
  | { step: 'recovery-key'; address: string; recoveryKey: string }
  /** Before anything is sent: what the move sends, and where. */
  | { step: 'confirm'; address: string | null; items: number; bytes: number; resuming: boolean; busy: boolean }
  /** Step 3: the items going up, "n of m". */
  | { step: 'moving'; address: string | null; done: number; total: number }
  /** Step 4: the move is done; the app opens again kept the new way. */
  | { step: 'done'; keeping: Keeping }
  /** AF-02: cancelled, and what stays there. */
  | { step: 'cancelled'; message: string }
  /** A move that could not go on: why, and whether it goes on later from where it stopped (AF-02). */
  | { step: 'failed'; address: string | null; problem: string; resumable: boolean };

export interface MoveState {
  status: MoveStep;
  /** Why this device does not move the vault now: an agent device, or a locked vault; null when it does. */
  blocked: MoveBlock;
  /** Whether a folder on this computer is offered as a target (the Windows and Linux apps). */
  folderOffered: boolean;
  /** Whether Dropbox is offered as a target: the build names its app key, and the platform can connect it (UC-57). */
  dropboxOffered: boolean;
  /** A move stopped midway, which goes on from where it was (AF-02): its server; null when none is under way. */
  underWay: string | null;
  /** The sign-in on the server the vault moves to (step 1). */
  signIn: StoreApi<SignInState> | null;
  /** Registering there with an invitation instead (step 1, UC-01). */
  registration: StoreApi<RegistrationState> | null;
  /** Reads whether this device moves the vault, and a move under way. */
  load: () => Promise<void>;
  open: () => void;
  choose: (target: MoveTargetChoice) => void;
  checkAddress: (address: string) => Promise<void>;
  /** Picks the folder to move the vault to (UC-56). */
  chooseFolder: () => Promise<void>;
  /** Connects Dropbox to move the vault there (UC-57): the web version leaves for Dropbox's page. */
  connectDropbox: () => Promise<void>;
  /** Back from Dropbox's page with Dropbox connected (the web version): the move goes on to Dropbox. */
  dropboxConnected: () => Promise<void>;
  choosePassphrase: (passphrase: string, repeated: string) => Promise<void>;
  recoveryKeyNoted: () => Promise<void>;
  start: () => Promise<void>;
  /** Goes on with the move under way (AF-02). */
  resume: () => Promise<void>;
  cancel: () => Promise<void>;
  close: () => void;
}

export interface MoveStoreOptions {
  move: VaultMoveService | null;
  deviceKeys: () => Promise<Pick<DeviceKeys, 'encryptionPublicKey' | 'signingPublicKey'>>;
  device: DeviceIdentity;
  /** The move is done: the answer to where the data is kept is the new one, and the app opens again with it. */
  onDone: (keeping: Keeping) => void;
}

const LATER: Readonly<Record<string, string>> = { onedrive: 'OneDrive', folder: 'A folder' };

/** Where a move goes, as the User reads it: Dropbox, or a server's address or a folder's path. */
export function placeName(address: string): string {
  return address === DROPBOX_ADDRESS ? 'Dropbox' : address;
}

/** Why connecting Dropbox did not work, in the User's words. */
export function dropboxProblem(error: unknown): string {
  return error instanceof MosaicError ? error.message : 'Dropbox could not be connected: try again.';
}

/** Why a move stopped, in the User's words. */
export function moveProblem(error: unknown): string {
  if (
    error instanceof VaultExistsThereError ||
    error instanceof MoveOverQuotaError ||
    error instanceof MoveSubscriptionRequiredError ||
    error instanceof MoveItemTooLargeError ||
    error instanceof MovePassphraseRequiredError
  ) {
    return error.message;
  }
  if (error instanceof VaultMovedElsewhereError) {
    return 'The vault was moved from this server already, by another device: this device follows it instead.';
  }
  if (error instanceof DriveRateLimitedError) {
    return 'Dropbox asked Mosaic to slow down. The vault stays where it is; the move goes on from where it stopped when you try again in a few minutes.';
  }
  if (error instanceof RemoteUnavailableError) {
    return 'The server cannot be reached. The vault stays where it is; the move goes on from where it stopped when you try again.';
  }
  if (error instanceof MosaicError) {
    return error.message;
  }
  return 'The move stopped. The vault stays where it is; the move goes on from where it stopped when you try again.';
}

/** The cancel message (AF-02): what stays there, and what moving there again does. */
export function cancelledMessage(cancelled: MoveCancelled): string {
  const where = cancelled.address ?? 'the new server';
  const items = cancelled.items === 1 ? '1 item stays' : `${String(cancelled.items)} items stay`;
  const stay = `The move was cancelled. The vault's keys and ${items} in that account on ${where}.`;
  return cancelled.resumable
    ? `${stay} Moving there again goes on from them.`
    : `${stay} To move there again, close that account on that server first.`;
}

export function createMoveStore({ move, deviceKeys, device, onDone }: MoveStoreOptions): StoreApi<MoveState> {
  return createStore<MoveState>()((set, get) => {
    /** On to step 2 once signed in there: the passphrase from this device, else what the move sends. */
    async function signedIn(address: string): Promise<void> {
      if (move === null) {
        return;
      }
      if (move.from === 'device' && (await move.underWay()) === null) {
        set({ status: { step: 'passphrase', address, busy: false, problem: null } });
        return;
      }
      await confirm(address);
    }

    async function confirm(address: string): Promise<void> {
      if (move === null) {
        return;
      }
      try {
        const check = await move.check(address);
        set({ status: { step: 'confirm', address, ...check, busy: false } });
      } catch (error) {
        set({ status: { step: 'failed', address, problem: moveProblem(error), resumable: false } });
      }
    }

    function accountStores(address: string) {
      if (move === null) {
        return;
      }
      const saveSession = async (session: DeviceSession) => {
        await move.keepTargetSession(session);
      };
      const signIn = createSignInStore({
        accounts: () => move.server(address).accounts,
        deviceKeys,
        saveSession,
        device,
      });
      const registration = createRegistrationStore({
        accounts: () => move.server(address).accounts,
        deviceKeys,
        saveSession,
        device,
      });
      signIn.subscribe((state) => {
        if (state.status.state === 'signed-in' && get().status.step === 'account') {
          void signedIn(address);
        }
      });
      registration.subscribe((state) => {
        if (state.status.state === 'registered' && get().status.step === 'account') {
          void signedIn(address);
        }
      });
      set({ signIn, registration, status: { step: 'account', address } });
    }

    async function run(address: string | null): Promise<void> {
      if (move === null) {
        return;
      }
      set({ status: { step: 'moving', address, done: 0, total: 0 } });
      try {
        const done =
          address === null
            ? await move.moveToDevice()
            : await move.move(address, ({ done: sent, total }) => {
                set({ status: { step: 'moving', address, done: sent, total } });
              });
        set({ status: { step: 'done', keeping: done.keeping }, underWay: null });
        onDone(done.keeping);
      } catch (error) {
        const under = await move.underWay().catch(() => null);
        set({
          status: { step: 'failed', address, problem: moveProblem(error), resumable: under !== null },
          underWay: underWayAddress(under),
        });
      }
    }

    async function toDropbox(): Promise<void> {
      if (move === null) {
        return;
      }
      if (await move.dropboxConnected()) {
        await signedIn(DROPBOX_ADDRESS);
        return;
      }
      set({ status: { step: 'dropbox', connecting: false, problem: null } });
    }

    return {
      status: { step: 'closed' },
      blocked: move === null ? 'locked' : null,
      folderOffered: move?.canMoveToFolder ?? false,
      dropboxOffered: move?.canMoveToDropbox ?? false,
      underWay: null,
      signIn: null,
      registration: null,

      async load() {
        if (move === null) {
          return;
        }
        const blocked = await move.blocked().catch((): MoveBlock => 'locked');
        const under = await move.underWay().catch(() => null);
        set({ blocked, underWay: underWayAddress(under) });
      },

      open() {
        set({ status: { step: 'choose', later: null } });
      },

      choose(target) {
        if (move === null) {
          return;
        }
        if (
          target === 'onedrive' ||
          (target === 'folder' && !move.canMoveToFolder) ||
          (target === 'dropbox' && !move.canMoveToDropbox)
        ) {
          set({ status: { step: 'choose', later: target } });
          return;
        }
        if (target === 'dropbox') {
          if (move.from === 'dropbox') {
            set({ status: { step: 'choose', later: null } });
            return;
          }
          void toDropbox();
          return;
        }
        if (target === 'folder') {
          set({ status: { step: 'folder', picking: false, problem: null } });
          return;
        }
        if (target === 'device') {
          if (move.from === 'device') {
            set({ status: { step: 'choose', later: null } });
            return;
          }
          set({ status: { step: 'confirm', address: null, items: 0, bytes: 0, resuming: false, busy: false } });
          return;
        }
        set({ status: { step: 'address', checking: false, problem: null } });
      },

      async checkAddress(typed) {
        if (move === null) {
          return;
        }
        set({ status: { step: 'address', checking: true, problem: null } });
        const check = await move.checkServer(typed).catch(() => ({ outcome: 'no-answer' as const, url: typed.trim() }));
        switch (check.outcome) {
          case 'invalid-address':
            set({
              status: { step: 'address', checking: false, problem: 'The server address must be an https:// URL.' },
            });
            return;
          case 'no-answer':
            set({ status: { step: 'address', checking: false, problem: move.noAnswer(check.url) } });
            return;
          case 'not-mosaic':
            set({
              status: {
                step: 'address',
                checking: false,
                problem: `${check.url} answers, but not as a Mosaic server: check the address.`,
              },
            });
            return;
          case 'mosaic':
            break;
        }
        const address = check.url;
        if (await move.signedInThere()) {
          await signedIn(address);
          return;
        }
        accountStores(address);
      },

      async chooseFolder() {
        const { status } = get();
        if (move === null || status.step !== 'folder' || status.picking) {
          return;
        }
        set({ status: { step: 'folder', picking: true, problem: null } });
        const choice = await move.chooseFolder().catch((): RemoteFolderChoice => ({ kind: 'unusable', folder: null }));
        switch (choice.kind) {
          case 'cancelled':
            set({ status: { step: 'folder', picking: false, problem: null } });
            return;
          case 'chosen':
            // On to step 2, as once signed in to a server: the passphrase from this device, else what the move sends.
            await signedIn(choice.folder);
            return;
          default:
            set({
              status: { step: 'folder', picking: false, problem: remoteFolderProblemText(choice.kind, choice.folder) },
            });
        }
      },

      async connectDropbox() {
        const { status } = get();
        if (move === null || status.step !== 'dropbox' || status.connecting) {
          return;
        }
        set({ status: { step: 'dropbox', connecting: true, problem: null } });
        try {
          await move.connectDropbox('move');
        } catch (error) {
          set({ status: { step: 'dropbox', connecting: false, problem: dropboxProblem(error) } });
          return;
        }
        await signedIn(DROPBOX_ADDRESS);
      },

      async dropboxConnected() {
        if (move === null) {
          return;
        }
        await signedIn(DROPBOX_ADDRESS);
      },

      async choosePassphrase(passphrase, repeated) {
        const { status } = get();
        if (move === null || status.step !== 'passphrase' || status.busy) {
          return;
        }
        set({ status: { ...status, busy: true, problem: null } });
        try {
          const recoveryKey = await move.prepareKeys(passphrase, repeated);
          set({ status: { step: 'recovery-key', address: status.address, recoveryKey } });
        } catch (error) {
          set({
            status: {
              ...status,
              busy: false,
              problem: error instanceof MosaicError ? error.message : 'The passphrase could not be used.',
            },
          });
        }
      },

      async recoveryKeyNoted() {
        const { status } = get();
        if (status.step !== 'recovery-key') {
          return;
        }
        await confirm(status.address);
      },

      async start() {
        const { status } = get();
        if (status.step !== 'confirm' || status.busy) {
          return;
        }
        set({ status: { ...status, busy: true } });
        await run(status.address);
      },

      async resume() {
        const address = get().underWay;
        if (move === null || address === null) {
          return;
        }
        if (address === DROPBOX_ADDRESS) {
          if (await move.dropboxConnected()) {
            await confirm(address);
          } else {
            set({ status: { step: 'dropbox', connecting: false, problem: null } });
          }
          return;
        }
        if (!(await move.signedInThere())) {
          accountStores(address);
          return;
        }
        await confirm(address);
      },

      async cancel() {
        if (move === null) {
          return;
        }
        if ((await move.underWay()) === null) {
          await move.forgetTarget();
          set({ status: { step: 'closed' }, signIn: null, registration: null });
          return;
        }
        try {
          const cancelled = await move.cancel();
          set({ status: { step: 'cancelled', message: cancelledMessage(cancelled) }, underWay: null, signIn: null });
        } catch (error) {
          set({
            status: {
              step: 'failed',
              address: null,
              problem: error instanceof MosaicError ? error.message : 'The move could not be cancelled.',
              resumable: true,
            },
          });
        }
      },

      close() {
        set({ status: { step: 'closed' }, signIn: null, registration: null });
      },
    };
  });
}

/** What the confirmation says the move sends. */
export function moveSummary(items: number, bytes: number): string {
  return `${items === 1 ? '1 item' : `${String(items)} items`}, ${formatBytes(bytes)}`;
}

/** What a way of keeping the data this app cannot offer says (UC-56 to UC-58). */
export function laterText(target: MoveTargetChoice): string {
  if (target === 'dropbox') {
    return DROPBOX_NOT_CONFIGURED;
  }
  return `${LATER[target] ?? 'That'} to keep the data in comes later.`;
}

/** What a build without Dropbox's app key says of Dropbox (UC-57). */
export const DROPBOX_NOT_CONFIGURED = 'Dropbox is not configured in this build of Mosaic.';

/** The address of a move under way that this app goes on with: a server's, or Dropbox's. */
function underWayAddress(under: MoveUnderWay | null): string | null {
  if (under?.destination.kind === 'dropbox') {
    return DROPBOX_ADDRESS;
  }
  return under?.destination.kind === 'server' ? under.destination.address : null;
}
