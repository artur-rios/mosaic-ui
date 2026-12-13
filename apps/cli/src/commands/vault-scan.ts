import {
  NoteIndex,
  Notes,
  VaultKeyStore,
  VaultScan,
  type RecordStoreSyncItems,
  type ScanReport,
  type SecureStorage,
  type SyncEngine,
  type UnreadableFile,
} from '@mosaic/core';

import type { DataFolder } from '../services';

type Warn = (code: string, message: string) => void;

/** What a scan of the CLI's vault folder works over: what `openSync` opened. */
export interface ScanTarget {
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  storage: SecureStorage;
  folder: DataFolder;
}

/** `mosaic index rebuild --json`'s shape: kept within a major version (NFR-24). No file's content is in it. */
export interface IndexRebuiltReport {
  /** How many files of the vault folder were read. */
  files: number;
  /** Files no item held, now items; changed ones, now new revisions; moved ones, the same items at their new paths. */
  added: string[];
  changed: string[];
  moved: { from: string; to: string }[];
  /** Files and folders gone from the vault folder, now in the Trash; files whose bytes exist nowhere, forgotten. */
  trashed: string[];
  forgotten: string[];
  /** New files left for a later scan, until this device has read the server once. */
  waiting: string[];
  /** Files that could not be read, with why (AF-02). */
  unreadable: { path: string; reason: UnreadableFile['reason'] }[];
}

/** The scan of the CLI's vault folder (UC-17): over its data folder, its records and the engine. */
export function vaultScanOver({ engine, items, storage, folder }: ScanTarget): VaultScan {
  const index = new NoteIndex({ vault: folder.vault, store: folder.store });
  const notes = new Notes({
    vault: () => Promise.resolve(folder.vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(folder.store),
    index: () => Promise.resolve(index),
  });
  return new VaultScan({
    vault: () => Promise.resolve(folder.vault),
    items: () => Promise.resolve(items),
    sync: engine,
    notes: () => notes,
    index: () => Promise.resolve(index),
    store: () => Promise.resolve(folder.store),
    // An agent device holds no notes (§7), and a locked one cannot save what it finds: neither scans.
    holdsNotes: async () => (await new VaultKeyStore(storage).load()) !== null,
  });
}

function files(count: number): string {
  return count === 1 ? '1 file' : `${String(count)} files`;
}

/** The warnings a scan leaves: a vault folder that cannot be read (AF-03), and files that could not be (AF-02). */
function warnAbout(report: ScanReport, warn: Warn): void {
  if (report.status === 'unavailable') {
    warn(
      'vault-folder-unavailable',
      report.folder === 'missing'
        ? 'The vault folder is gone or empty: nothing in it was compared, and nothing was deleted.'
        : 'The vault folder cannot be read: nothing in it was compared, and nothing was deleted.',
    );
  }
  if (report.unreadable.length > 0) {
    const listed = report.unreadable.map((file) => `${file.path} (${reasonText(file.reason)})`).join(', ');
    warn('unreadable-files', `${files(report.unreadable.length)} of the vault folder could not be read: ${listed}.`);
  }
}

export function reasonText(reason: UnreadableFile['reason']): string {
  return reason === 'permission' ? 'permission denied' : 'could not be read';
}

/**
 * Takes in what other apps changed in the vault folder (UC-17): at the start of every command that reads or writes notes
 * or files, and of `mosaic sync`. What could not be read is said on stderr.
 */
export async function scanVault(target: ScanTarget, warn: Warn): Promise<ScanReport> {
  const report = await vaultScanOver(target).scan();
  warnAbout(report, warn);
  return report;
}

/**
 * `mosaic index rebuild` (UC-17 AF-01, FR-NO-19): reads every file of the vault folder again, takes in what changed, and
 * builds the note index (links, tags, search) again from the files. No file becomes an item twice, and unchanged files
 * are not uploaded again.
 */
export async function rebuildIndex(target: ScanTarget, warn: Warn): Promise<IndexRebuiltReport> {
  const report = await vaultScanOver(target).rebuild();
  warnAbout(report, warn);
  return {
    files: report.files,
    added: report.added,
    changed: report.changed,
    moved: report.moved,
    trashed: report.trashed,
    forgotten: report.forgotten,
    waiting: report.waiting,
    unreadable: report.unreadable.map(({ path, reason }) => ({ path, reason })),
  };
}

export function formatIndexRebuilt(report: IndexRebuiltReport): string {
  const parts = [
    `${String(report.added.length)} added`,
    `${String(report.changed.length)} changed`,
    `${String(report.moved.length)} moved`,
    `${String(report.trashed.length)} to the Trash`,
  ];
  if (report.forgotten.length > 0) {
    parts.push(`${String(report.forgotten.length)} forgotten`);
  }
  const lines = [`Index rebuilt from ${files(report.files)}: ${parts.join(', ')}.`];
  if (report.waiting.length > 0) {
    lines.push(`${files(report.waiting.length)} wait for the first sync with the server.`);
  }
  for (const file of report.unreadable) {
    lines.push(`${file.path}: ${reasonText(file.reason)}.`);
  }
  return lines.join('\n');
}
