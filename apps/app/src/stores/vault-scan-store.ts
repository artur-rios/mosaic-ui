import type { RemoteChange, ScanReport, UnreadableFile, VaultFolderState } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { VaultFolderPicker } from './keeping-store';

/** The part of the vault scan (UC-17) the app's state follows. */
export interface VaultScanSource {
  scan(): Promise<ScanReport>;
  rebuild(onProgress?: (done: number, total: number) => void): Promise<ScanReport>;
  onScanned(listener: (changes: readonly RemoteChange[], report: ScanReport) => void): () => void;
}

/** Rebuilding the index on request (UC-17 AF-01, FR-NO-19), as Settings shows it. */
export type IndexRebuild =
  | { status: 'idle' }
  | { status: 'running'; done: number; total: number }
  | { status: 'done'; files: number | null; unreadable: number }
  | { status: 'failed' };

export interface VaultScanState {
  /** Whether the vault folder is compared with the index at all: on the installed apps, not in the browser. */
  available: boolean;
  /** Whether a scan is running. */
  scanning: boolean;
  /**
   * The vault folder as the last scan found it (AF-03): `ready`, or gone, unreadable, or its permission taken back, which
   * the app asks the User to choose it again for.
   */
  folder: VaultFolderState;
  /** The files the last scan could not read, with why, until a scan reads them (AF-02). */
  unreadable: UnreadableFile[];
  /** Whether the vault folder can be chosen again here (UC-54's chooser): on the installed apps. */
  canChoose: boolean;
  /** A folder chosen again that cannot be used, or that the chooser failed: why, as the User reads it. */
  chooseProblem: string | null;
  rebuild: IndexRebuild;
  /**
   * Asks for a scan: it runs once the requests stop for a moment (debounced), never two at a time, and once more after
   * one that runs when asked.
   */
  request: () => void;
  /** Reads every file again and rebuilds the index, the progress in `rebuild`. */
  rebuildIndex: () => Promise<void>;
  /** Asks for the vault folder again with the system's chooser, then starts the app again on it (AF-03). */
  chooseFolder: () => Promise<void>;
}

export interface VaultScanStoreOptions {
  /** Null in the browser, whose vault no other app reaches: no scan. */
  scan: VaultScanSource | null;
  /** The browser's rebuild: the note index from the files it holds. Null on the installed apps, which scan. */
  rebuildNoteIndex?: (() => Promise<void>) | null;
  /** UC-54's chooser of the vault folder; null where there is none to choose. */
  folders?: Pick<VaultFolderPicker, 'choose'> | null;
  /** Starts the app again, on the vault folder chosen: its stores open it anew. */
  reload?: () => void;
  /** How long requests must stop before a scan starts. */
  delayMs?: number;
}

/** How long requests must stop before a scan: the window's focus and its visibility come together. */
export const SCAN_DELAY_MS = 500;

/**
 * Picking up other apps' changes to the vault folder (UC-17): when the app starts or comes back to the foreground, and on
 * request in Settings; the folder's state and the files that could not be read, as the sync region shows them.
 */
export function createVaultScanStore({
  scan,
  rebuildNoteIndex = null,
  folders = null,
  reload = () => {
    window.location.reload();
  },
  delayMs = SCAN_DELAY_MS,
}: VaultScanStoreOptions): StoreApi<VaultScanState> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;

  const store = createStore<VaultScanState>()((set, get) => {
    async function run(): Promise<void> {
      if (scan === null) {
        return;
      }
      if (running) {
        again = true;
        return;
      }
      running = true;
      set({ scanning: true });
      try {
        await scan.scan();
      } catch {
        // A scan that failed changed nothing it did not finish: the next one compares again.
      } finally {
        running = false;
        set({ scanning: false });
        if (again) {
          again = false;
          get().request();
        }
      }
    }

    return {
      available: scan !== null,
      scanning: false,
      folder: 'ready',
      unreadable: [],
      canChoose: scan !== null && folders !== null,
      chooseProblem: null,
      rebuild: { status: 'idle' },

      request() {
        if (scan === null) {
          return;
        }
        clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          void run();
        }, delayMs);
      },

      async rebuildIndex() {
        if (get().rebuild.status === 'running') {
          return;
        }
        set({ rebuild: { status: 'running', done: 0, total: 0 } });
        try {
          if (scan !== null) {
            const report = await scan.rebuild((done, total) => {
              set({ rebuild: { status: 'running', done, total } });
            });
            set({
              rebuild:
                report.status === 'done'
                  ? { status: 'done', files: report.files, unreadable: report.unreadable.length }
                  : { status: 'failed' },
            });
          } else if (rebuildNoteIndex !== null) {
            await rebuildNoteIndex();
            set({ rebuild: { status: 'done', files: null, unreadable: 0 } });
          } else {
            set({ rebuild: { status: 'failed' } });
          }
        } catch {
          set({ rebuild: { status: 'failed' } });
        }
      },

      async chooseFolder() {
        if (folders === null) {
          return;
        }
        set({ chooseProblem: null });
        try {
          const choice = await folders.choose();
          if (choice.kind === 'chosen') {
            reload();
          } else if (choice.kind === 'unusable') {
            set({
              chooseProblem:
                choice.folder === null
                  ? 'Mosaic cannot read and write that folder: choose another.'
                  : `Mosaic cannot read and write “${choice.folder}”: choose another.`,
            });
          }
        } catch {
          set({ chooseProblem: 'The folder could not be chosen: try again.' });
        }
      },
    };
  });

  scan?.onScanned((_changes, report) => {
    if (report.status === 'locked') {
      return;
    }
    store.setState({
      folder: report.status === 'unavailable' ? report.folder : 'ready',
      unreadable: report.unreadable,
    });
  });
  return store;
}
