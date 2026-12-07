import { trashTimeLeft, type SyncEngine } from '@mosaic/core';

import type { Services } from '../services';
import { notesOver, requireVault, uploaded } from './note';
import { openSync } from './sync';

type Warn = (code: string, message: string) => void;

/** What the Trash is to an agent device: none of its business (the System Requirements Document's §7). */
const ACTION = 'use the Trash';

/**
 * `mosaic trash list --json`'s shape (UC-51 step 1, FR-TR-02): kept within a major version (NFR-24). Paths only, never a
 * file's content.
 */
export interface TrashReport {
  /** The latest deleted first, then by path. */
  entries: TrashReportEntry[];
}

export interface TrashReportEntry {
  /** What `mosaic trash restore` takes: the item's, a folder's for a folder deleted with its contents. */
  id: string;
  /** `note`, `drawing`, `attachment` or `folder`. */
  kind: string;
  /** Where it was in the vault folder, `/`-separated. */
  path: string;
  /** When it was deleted, ISO 8601. */
  trashedAt: string;
  /** When it is due to be purged, 30 days later (FR-TR-06), ISO 8601. */
  purgeAt: string;
  /** The days left until the purge day by this computer's calendar: 0 on that day, and once it is due. */
  daysLeft: number;
  /** Whether its 30 days have passed: the next purge removes it. */
  expired: boolean;
  /** The files restored with it, itself included for a file, by their paths when deleted, sorted. */
  files: string[];
  /** The folders restored with it, a folder's own among them, sorted. */
  folders: string[];
}

/** `mosaic trash restore --json`'s shape (UC-51 steps 2 and 3): kept within a major version (NFR-24). */
export interface TrashRestoredReport {
  id: string;
  kind: string;
  /** Where it was deleted from, and where it is now: a numbered name when its own was taken since (AF-01). */
  from: string;
  path: string;
  /** Every file and folder that came back with it, by its path now, sorted. */
  files: string[];
  folders: string[];
  /** The files that came back with a numbered name because theirs was taken (AF-01). */
  renamed: { from: string; to: string }[];
  /** Whether the sync after it uploaded the restoring; else it waits on this device for the next one. */
  synced: boolean;
}

export interface ListTrashOptions {
  /** Now, for the days left; the computer's clock by default. */
  now?: () => Date;
  /** The time zone the days are counted in; this computer's by default. */
  timeZone?: string;
}

/** Syncs once before the Trash is read, so it holds what other devices deleted and restored; warns when it could not. */
async function pulled(engine: SyncEngine, warn: Warn): Promise<void> {
  const stale = 'the Trash is as this device last synced it.';
  const done = await engine.sync();
  if (done.state.status === 'offline') {
    warn('trash-out-of-date', `The server cannot be reached: ${stale}`);
  } else if (done.state.status !== 'synced') {
    warn('trash-out-of-date', `The sync did not finish: ${stale}`);
  }
}

/**
 * `mosaic trash list` (UC-51 step 1, FR-TR-02, FR-CL-02): after one sync, every note, drawing, attachment and folder in
 * the Trash, a folder with what was deleted with it as one entry, with when it was deleted and the days left before the
 * purge. An agent device is refused.
 */
export async function listTrash(services: Services, warn: Warn, options: ListTrashOptions = {}): Promise<TrashReport> {
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync the Trash');
  try {
    await requireVault(storage, ACTION);
    await pulled(engine, warn);
    const now = (options.now ?? (() => new Date()))();
    const entries = await notesOver(folder, engine, items).trashEntries();
    return {
      entries: entries.map((entry) => {
        const left = trashTimeLeft(entry.trashedAt, now, options.timeZone);
        return {
          id: entry.id,
          kind: entry.kind,
          path: entry.path,
          trashedAt: entry.trashedAt.toISOString(),
          purgeAt: left.purgeAt.toISOString(),
          daysLeft: left.daysLeft,
          expired: left.expired,
          files: entry.files,
          folders: entry.folders,
        };
      }),
    };
  } finally {
    close();
  }
}

/**
 * `mosaic trash restore` (UC-51 steps 2 and 3, FR-TR-03, FR-CL-02): the entry `entry` names, by its identifier or where
 * it was, back in the vault folder, its folders made again, a folder with everything deleted with it, a file whose name
 * is taken with a numbered one (AF-01); then one sync uploads it, and every device moves it back. An agent device is
 * refused.
 */
export async function restoreFromTrash(
  services: Services,
  warn: Warn,
  options: { entry: string },
): Promise<TrashRestoredReport> {
  const { engine, items, storage, folder, close } = await openSync(services, warn, 'sync the Trash');
  try {
    await requireVault(storage, ACTION);
    const restored = await notesOver(folder, engine, items).restore(options.entry);
    return {
      id: restored.id,
      kind: restored.kind,
      from: restored.from,
      path: restored.path,
      files: restored.files,
      folders: restored.folders,
      renamed: restored.renamed,
      synced: await uploaded(engine, warn, 'restored', restored.kind === 'folder' ? 'folder' : 'note'),
    };
  } finally {
    close();
  }
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

/** What a folder entry holds besides itself: its files and the folders in it, as words; empty when nothing. */
function inside(files: readonly string[], folders: readonly string[]): string {
  return [
    ...(files.length > 0 ? [plural(files.length, 'file')] : []),
    ...(folders.length > 1 ? [plural(folders.length - 1, 'folder')] : []),
  ].join(' and ');
}

/** The day `at` falls on in `timeZone`, `YYYY-MM-DD`. */
function dayOf(at: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

function timeLeft(entry: TrashReportEntry): string {
  if (entry.expired) {
    return 'purged soon';
  }
  return entry.daysLeft === 0 ? 'purged today' : `${plural(entry.daysLeft, 'day')} left`;
}

export function formatTrash(report: TrashReport, timeZone?: string): string {
  if (report.entries.length === 0) {
    return 'The Trash is empty.';
  }
  const lines = report.entries.map((entry) => {
    const holds = entry.kind === 'folder' ? inside(entry.files, entry.folders) : '';
    const what = holds === '' ? entry.kind : `${entry.kind}, with ${holds}`;
    return `${entry.path} (${what}), deleted ${dayOf(new Date(entry.trashedAt), timeZone)}, ${timeLeft(entry)}. Id ${entry.id}`;
  });
  return [...lines, '', 'Restore one with `mosaic trash restore <path or id>`.'].join('\n');
}

export function formatTrashRestored(report: TrashRestoredReport): string {
  const uploadedIt = report.synced ? ' and uploaded the change' : '';
  if (report.kind !== 'folder') {
    return report.path === report.from
      ? `Restored ${report.path}${uploadedIt}.`
      : `Restored ${report.from} as ${report.path}${uploadedIt}: a file named ${report.from} is there now.`;
  }
  const holds = inside(report.files, report.folders);
  const done =
    holds === ''
      ? `Restored the folder ${report.path}${uploadedIt}.`
      : `Restored the folder ${report.path} with ${holds} in it${report.synced ? ', and uploaded the change' : ''}.`;
  return [
    done,
    ...report.renamed.map((each) => `${each.from} came back as ${each.to}: a file of that name is there now.`),
  ].join(' ');
}
