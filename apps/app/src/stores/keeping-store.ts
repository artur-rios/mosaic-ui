import type { Keeping, ServerCheck } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { PlatformKind } from '../platform/detect';

/**
 * The ways to keep the data the first-open question lists (UC-54 step 1, FR-RM-01): a folder on this computer only in
 * the Windows and Linux apps (FR-RM-02). The folder, Dropbox and OneDrive are listed, not yet chosen: UC-56 to UC-58
 * bring them.
 */
export type KeepingOption = 'device' | 'folder' | 'dropbox' | 'onedrive' | 'server';

/** The use case that makes each option of later chosen. */
export const LATER: Readonly<Partial<Record<KeepingOption, string>>> = {
  folder: 'UC-56',
  dropbox: 'UC-57',
  onedrive: 'UC-58',
};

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

/** Why the question cannot be answered yet. */
export type KeepingProblem = 'choose-one' | 'invalid-address' | 'no-answer' | 'not-mosaic';

export interface KeepingState {
  /** The question (step 1), then the vault folder on an installed app (step 2), then done. */
  step: 'question' | 'folder' | 'kept';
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
  /** The answer, once given. */
  kept: Keeping | null;
  select: (option: KeepingOption) => void;
  setAddress: (address: string) => void;
  /** Answers the question: checks the server's address (step 4, AF-03), then goes on to the folder or ends. */
  submit: () => Promise<void>;
  keepDefaultFolder: () => Promise<void>;
  chooseFolder: () => Promise<void>;
}

export interface KeepingStoreOptions {
  platform: PlatformKind;
  /** The build's server address, offered by default; null when the build names none. */
  serverUrl: string | null;
  /** Whether `address` answers as a Mosaic server. */
  checkServer: (address: string) => Promise<ServerCheck>;
  /** The installed apps' vault folder picker; none on the web, where the vault is in the browser's storage. */
  folders: VaultFolderPicker | null;
  /** Told the answer once it is complete: the app keeps it and opens. */
  onKept: (keeping: Keeping) => void;
}

/** The first-open question (UC-54): how to keep the data, then, on an installed app, the vault folder. */
export function createKeepingStore({
  platform,
  serverUrl,
  checkServer,
  folders,
  onKept,
}: KeepingStoreOptions): StoreApi<KeepingState> {
  const options: KeepingOption[] =
    platform === 'desktop'
      ? ['device', 'folder', 'dropbox', 'onedrive', 'server']
      : ['device', 'dropbox', 'onedrive', 'server'];
  let answer: Keeping | null = null;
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
      } else if (answer !== null) {
        finish(answer);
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
      step: 'question',
      options,
      option: null,
      address: serverUrl ?? '',
      addressEditable: platform !== 'web',
      inBrowser: platform === 'web',
      checking: false,
      problem: null,
      problemAddress: null,
      defaultFolder: null,
      pickingFolder: false,
      unusableFolder: null,
      kept: null,
      select(option) {
        if (LATER[option] === undefined && options.includes(option)) {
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
    };
  });
  return store;
}
