import { MosaicError, type Keeping, type ServerCheck } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { PlatformKind } from '../platform/detect';

/**
 * The ways to keep the data the first-open question lists (UC-54 step 1, FR-RM-01): a folder on this computer only in
 * the Windows and Linux apps (FR-RM-02, UC-56), Dropbox where the build names its app key (UC-57). OneDrive is listed,
 * not yet chosen: UC-58 brings it.
 */
export type KeepingOption = 'device' | 'folder' | 'dropbox' | 'onedrive' | 'server';

/** The use case that makes each option of later chosen. */
export const LATER: Readonly<Partial<Record<KeepingOption, string>>> = {
  onedrive: 'UC-58',
};

/** Connecting Dropbox from the first-open question (UC-57 step 1), where the build names its app key. */
export interface FirstOpenDropbox {
  /** Connects it: once the tokens are kept on an installed app; the web version leaves for Dropbox's page. */
  connect: () => Promise<void>;
  /** What Mosaic's app folder holds: a vault, joined, or none yet, created (UC-54 step 5). */
  contents: () => Promise<'empty' | 'vault'>;
}

/** What choosing the vault folder answered (UC-54 step 2, AF-02). */
export type VaultFolderChoice =
  | { kind: 'chosen'; folder: string }
  | { kind: 'cancelled' }
  /** The folder cannot be read or written (AF-02); null when the system did not say which it was. */
  | { kind: 'unusable'; folder: string | null };

/** Choosing the vault folder of an installed app (UC-54 step 2, FR-VK-06): the platform's picker. */
export interface VaultFolderPicker {
  /** The folder offered by default, as the User reads it: Documents/Mosaic, or the app's own storage on Android. */
  readonly defaultFolder: () => Promise<string>;
  /** Keeps the vault in the default folder, made when missing, once it can be read and written. */
  readonly useDefault: () => Promise<VaultFolderChoice>;
  /** Asks for another folder with the system's picker, and keeps it once it can be read and written. */
  readonly choose: () => Promise<VaultFolderChoice>;
  /** The vault folder now, as the User reads it: what the settings show (AF-04). */
  readonly current: () => Promise<string>;
}

/**
 * What choosing the folder to sync through answered (UC-56 step 1): chosen, holding nothing yet (a new vault) or a
 * vault (joined); or refused: the vault folder, inside it or holding it, a folder holding other files, or one that
 * cannot be read or written (null when the system did not say which).
 */
export type RemoteFolderChoice =
  | { kind: 'chosen'; folder: string; contents: 'empty' | 'vault' }
  | { kind: 'cancelled' }
  | { kind: 'overlaps'; folder: string }
  | { kind: 'not-empty'; folder: string }
  | { kind: 'unusable'; folder: string | null };

/** Choosing the folder to sync through on Windows and Linux (UC-56 step 1): the system's picker, through the shell. */
export interface RemoteFolderPicker {
  readonly choose: () => Promise<RemoteFolderChoice>;
}

/** Why the folder to sync through was refused. */
export type RemoteFolderProblem = 'overlaps' | 'not-empty' | 'unusable';

/** Why a folder to sync through was refused, in the User's words (UC-56 step 1). */
export function remoteFolderProblemText(problem: RemoteFolderProblem, folder: string | null): string {
  const named = folder ?? 'That folder';
  switch (problem) {
    case 'overlaps':
      return `${named} is the vault folder, inside it or holds it. Choose a folder apart from the vault folder.`;
    case 'not-empty':
      return `${named} holds other files. Choose an empty folder, or the folder where Mosaic already keeps the vault.`;
    case 'unusable':
      return folder === null
        ? 'Mosaic cannot read and write that folder. Choose another folder.'
        : `Mosaic cannot read and write ${folder}. Choose another folder.`;
  }
}

/** Why the question cannot be answered yet. */
export type KeepingProblem = 'choose-one' | 'invalid-address' | 'no-answer' | 'not-mosaic';

export interface KeepingState {
  /**
   * The question (step 1), then the vault folder on an installed app (step 2), then, for a folder on this computer, the
   * folder to sync through (UC-56), then done.
   */
  step: 'question' | 'dropbox' | 'folder' | 'remote' | 'kept';
  /** The options listed, in order: the folder only on Windows and Linux. */
  options: readonly KeepingOption[];
  /** The option picked; none at first. */
  option: KeepingOption | null;
  /** The server's address: the build's by default. */
  address: string;
  /** Whether the address can be changed: not in the web version, which reaches only the server it is served from. */
  addressEditable: boolean;
  /** Whether the vault would be kept in the browser (AF-01): the web version warns that clearing its data deletes it. */
  inBrowser: boolean;
  /** Whether the server's address is being checked (step 4). */
  checking: boolean;
  problem: KeepingProblem | null;
  /** The address the problem is about, as it was checked. */
  problemAddress: string | null;
  /** The default vault folder, as the User reads it; null until read, or where there is no folder to pick (the web). */
  defaultFolder: string | null;
  /** Whether a folder is being picked or checked. */
  pickingFolder: boolean;
  /** The folder that cannot be read or written (AF-02): '' when the system did not say which. */
  unusableFolder: string | null;
  /** Why the folder to sync through was refused; null when it was not. */
  remoteProblem: RemoteFolderProblem | null;
  /** The folder refused, as the User reads it; null when the system did not say which. */
  remoteProblemFolder: string | null;
  /** What the folder to sync through held when chosen: nothing yet (the vault is created next) or a vault (joined). */
  remoteContents: 'empty' | 'vault' | null;
  /** Whether Dropbox can be chosen: the build names its app key (UC-57). */
  dropboxConfigured: boolean;
  /** Whether Dropbox is being connected. */
  connectingDropbox: boolean;
  /** Why connecting Dropbox did not work; null when it did not fail. */
  dropboxProblem: string | null;
  /** The answer, once given. */
  kept: Keeping | null;
  select: (option: KeepingOption) => void;
  setAddress: (address: string) => void;
  /** Answers the question: checks the server's address (step 4, AF-03), then goes on to the folder or ends. */
  submit: () => Promise<void>;
  keepDefaultFolder: () => Promise<void>;
  chooseFolder: () => Promise<void>;
  /** Asks for the folder to sync through with the system's picker (UC-56 step 1). */
  chooseRemoteFolder: () => Promise<void>;
  /** Connects Dropbox (UC-57 step 1), then goes on to the vault folder or ends. */
  connectDropbox: () => Promise<void>;
}

export interface KeepingStoreOptions {
  platform: PlatformKind;
  /** The build's server address, offered by default; null when the build names none. */
  serverUrl: string | null;
  /** Whether `address` answers as a Mosaic server. */
  checkServer: (address: string) => Promise<ServerCheck>;
  /** The installed apps' vault folder picker; none on the web, where the vault is in the browser's storage. */
  folders: VaultFolderPicker | null;
  /** The Windows and Linux apps' picker of the folder to sync through (UC-56); none elsewhere, which offer no folder. */
  remoteFolders?: RemoteFolderPicker | null;
  /** Connecting Dropbox (UC-57); none in a build without its app key, which lists Dropbox as not configured. */
  dropbox?: FirstOpenDropbox | null;
  /** Why connecting Dropbox did not work, when the web version came back from Dropbox's page without it. */
  dropboxProblem?: string | null;
  /** Told the answer once it is complete: the app keeps it and opens. */
  onKept: (keeping: Keeping) => void;
}

/** The first-open question (UC-54): how to keep the data, then, on an installed app, the vault folder. */
export function createKeepingStore({
  platform,
  serverUrl,
  checkServer,
  folders,
  remoteFolders = null,
  dropbox = null,
  dropboxProblem = null,
  onKept,
}: KeepingStoreOptions): StoreApi<KeepingState> {
  const options: KeepingOption[] =
    platform === 'desktop'
      ? ['device', 'folder', 'dropbox', 'onedrive', 'server']
      : ['device', 'dropbox', 'onedrive', 'server'];
  // Back from Dropbox's page without it (the web version): Dropbox stays chosen, to connect again.
  const retryingDropbox = dropboxProblem !== null && dropbox !== null;
  let answer: Keeping | null = retryingDropbox ? { kind: 'dropbox' } : null;
  const store = createStore<KeepingState>()((set, get) => {
    const finish = (keeping: Keeping) => {
      set({ step: 'kept', kept: keeping, pickingFolder: false, unusableFolder: null });
      onKept(keeping);
    };
    const folderAnswered = (choice: VaultFolderChoice) => {
      if (choice.kind === 'cancelled') {
        set({ pickingFolder: false });
      } else if (choice.kind === 'unusable') {
        set({ pickingFolder: false, unusableFolder: choice.folder ?? '' });
      } else if (answer?.kind === 'folder') {
        // The vault folder is known: the folder to sync through is chosen apart from it (UC-56 step 1).
        set({ step: 'remote', pickingFolder: false });
      } else if (answer !== null) {
        finish(answer);
      }
    };
    const remoteAnswered = (choice: RemoteFolderChoice) => {
      switch (choice.kind) {
        case 'cancelled':
          set({ pickingFolder: false });
          return;
        case 'chosen':
          set({ remoteContents: choice.contents });
          finish({ kind: 'folder', path: choice.folder });
          return;
        default:
          set({ pickingFolder: false, remoteProblem: choice.kind, remoteProblemFolder: choice.folder });
      }
    };
    const pickWith = async (pick: () => Promise<VaultFolderChoice>) => {
      if (get().pickingFolder) {
        return;
      }
      set({ pickingFolder: true, unusableFolder: null });
      folderAnswered(await pick().catch((): VaultFolderChoice => ({ kind: 'unusable', folder: null })));
    };
    return {
      step: retryingDropbox ? 'dropbox' : 'question',
      options,
      option: retryingDropbox ? 'dropbox' : null,
      address: serverUrl ?? '',
      addressEditable: platform !== 'web',
      inBrowser: platform === 'web',
      checking: false,
      problem: null,
      problemAddress: null,
      defaultFolder: null,
      pickingFolder: false,
      unusableFolder: null,
      remoteProblem: null,
      remoteProblemFolder: null,
      remoteContents: null,
      dropboxConfigured: dropbox !== null,
      connectingDropbox: false,
      dropboxProblem,
      kept: null,
      select(option) {
        // A folder to sync through is offered where the shell can pick it and admit it (the Windows and Linux apps), and
        // Dropbox where the build names its app key.
        const offered =
          (option !== 'folder' || (remoteFolders !== null && folders !== null)) &&
          (option !== 'dropbox' || dropbox !== null);
        if (LATER[option] === undefined && options.includes(option) && offered) {
          set({ option, problem: null, problemAddress: null });
        }
      },
      setAddress(address) {
        if (get().addressEditable) {
          set({ address, problem: null, problemAddress: null });
        }
      },
      async submit() {
        const { option, address, checking } = get();
        if (checking) {
          return;
        }
        if (option === null) {
          set({ problem: 'choose-one', problemAddress: null });
          return;
        }
        let keeping: Keeping;
        if (option === 'server') {
          set({ checking: true, problem: null, problemAddress: null });
          const check = await checkServer(address);
          if (check.outcome !== 'mosaic') {
            // The choice stays open (AF-03): the User checks the address, or picks another way.
            set({ checking: false, problem: check.outcome, problemAddress: check.url });
            return;
          }
          set({ checking: false });
          keeping = { kind: 'server', url: check.url };
        } else if (option === 'folder') {
          // The folder's path comes with step 'remote'; this marks the answer as one.
          keeping = { kind: 'folder', path: '' };
        } else if (option === 'dropbox') {
          // Dropbox is connected first (UC-57 step 1); the vault folder follows on an installed app.
          answer = { kind: 'dropbox' };
          set({ step: 'dropbox', dropboxProblem: null });
          return;
        } else {
          keeping = { kind: 'device' };
        }
        answer = keeping;
        if (folders === null) {
          finish(keeping);
          return;
        }
        set({ step: 'folder' });
        const defaultFolder = await folders.defaultFolder().catch(() => null);
        set({ defaultFolder });
      },
      keepDefaultFolder: () => (folders === null ? Promise.resolve() : pickWith(folders.useDefault)),
      chooseFolder: () => (folders === null ? Promise.resolve() : pickWith(folders.choose)),
      async connectDropbox() {
        if (dropbox === null || get().connectingDropbox || get().step !== 'dropbox') {
          return;
        }
        set({ connectingDropbox: true, dropboxProblem: null });
        let contents: 'empty' | 'vault';
        try {
          await dropbox.connect();
          contents = await dropbox.contents();
        } catch (error) {
          set({
            connectingDropbox: false,
            dropboxProblem: error instanceof MosaicError ? error.message : 'Dropbox could not be connected: try again.',
          });
          return;
        }
        set({ connectingDropbox: false, remoteContents: contents });
        if (folders === null) {
          finish({ kind: 'dropbox' });
          return;
        }
        set({ step: 'folder' });
        const defaultFolder = await folders.defaultFolder().catch(() => null);
        set({ defaultFolder });
      },
      async chooseRemoteFolder() {
        if (remoteFolders === null || get().pickingFolder || get().step !== 'remote') {
          return;
        }
        set({ pickingFolder: true, remoteProblem: null, remoteProblemFolder: null });
        remoteAnswered(
          await remoteFolders.choose().catch((): RemoteFolderChoice => ({ kind: 'unusable', folder: null })),
        );
      },
    };
  });
  return store;
}
