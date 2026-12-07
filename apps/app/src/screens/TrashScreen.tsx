import { trashTimeLeft, type TrashEntry } from '@mosaic/core';
import { useEffect } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { TrashProblem, TrashRestored, TrashState } from '../stores/trash-store';

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

/** What a folder entry holds besides itself, in words; empty when nothing. */
function inside(files: number, folders: number): string {
  return [...(files > 0 ? [plural(files, 'file')] : []), ...(folders > 1 ? [plural(folders - 1, 'folder')] : [])].join(
    ' and ',
  );
}

const KINDS: Readonly<Record<string, string>> = { note: 'Note', drawing: 'Drawing', attachment: 'File' };

/** What an entry is: a note, a drawing, a file, or a folder with what was deleted with it. */
function describeKind(entry: TrashEntry): string {
  if (entry.kind !== 'folder') {
    return KINDS[entry.kind] ?? 'Item';
  }
  const holds = inside(entry.files.length, entry.folders.length);
  return holds === '' ? 'Empty folder' : `Folder with ${holds}`;
}

/** How long the entry stays (FR-TR-02): the days left by the User's calendar, the purge day itself, or past it. */
function describeTimeLeft(entry: TrashEntry, now: Date, timeZone: string | undefined): string {
  const left = trashTimeLeft(entry.trashedAt, now, timeZone);
  if (left.expired) {
    return 'Purged soon';
  }
  return left.daysLeft === 0 ? 'Purged today' : `${plural(left.daysLeft, 'day')} left`;
}

/** What the last restoring brought back (step 3), and the files numbered because their names were taken (AF-01). */
export function describeRestored(restored: TrashRestored): string {
  if (restored.kind !== 'folder') {
    return restored.path === restored.from
      ? `Restored “${restored.from}”.`
      : `Restored “${restored.from}” as “${restored.path}”: a file named “${restored.from}” is there now.`;
  }
  const holds = inside(restored.files, restored.folders);
  const done =
    holds === ''
      ? `Restored the folder “${restored.path}”.`
      : `Restored the folder “${restored.path}” with ${holds} in it.`;
  return [
    done,
    ...restored.renamed.map((each) => `“${each.from}” came back as “${each.to}”: a file of that name is there now.`),
  ].join(' ');
}

const PROBLEMS: Readonly<Record<TrashProblem['kind'], string>> = {
  'not-found': 'That item is no longer in the Trash: it was restored or deleted for good meanwhile.',
  locked: "The vault's keys are not on this device: unlock the vault to restore.",
  unavailable: 'The Trash cannot be used right now.',
};

function TrashItem({
  entry,
  now,
  timeZone,
  disabled,
  onRestore,
}: {
  entry: TrashEntry;
  now: Date;
  timeZone: string | undefined;
  disabled: boolean;
  onRestore: () => void;
}) {
  const date = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone });
  return (
    <li aria-label={entry.path} className="trash-item">
      <span className="trash-name">{entry.path}</span>
      <span className="trash-kind">{describeKind(entry)}</span>
      <span className="trash-when">
        Deleted {date.format(entry.trashedAt)} · {describeTimeLeft(entry, now, timeZone)}
      </span>
      <button type="button" aria-label={`Restore ${entry.path}`} disabled={disabled} onClick={onRestore}>
        Restore
      </button>
    </li>
  );
}

/**
 * The Trash (UC-51): every note, drawing, file and folder deleted, a folder with what went with it as one entry, the
 * latest first, each with when it was deleted and the days left before it is purged, by the User's calendar (step 1,
 * FR-TR-02); restoring one puts it back where it was, with no confirmation (steps 2 and 3, FR-TR-03), and says what came
 * back, a file numbered when its name was taken since (AF-01).
 */
export function TrashScreen({
  store,
  now = () => new Date(),
  timeZone,
}: {
  store: StoreApi<TrashState>;
  /** Now, for the days left; the device's clock by default. */
  now?: () => Date;
  /** The time zone the days count in; the device's by default. */
  timeZone?: string;
}) {
  const available = useStore(store, (state) => state.available);
  const entries = useStore(store, (state) => state.entries);
  const loadProblem = useStore(store, (state) => state.loadProblem);
  const restoring = useStore(store, (state) => state.restoring);
  const restored = useStore(store, (state) => state.restored);
  const restoreProblem = useStore(store, (state) => state.restoreProblem);
  const load = useStore(store, (state) => state.load);
  const restore = useStore(store, (state) => state.restore);

  useEffect(() => {
    void load();
  }, [load]);

  if (!available) {
    return (
      <section aria-labelledby="trash-heading">
        <h1 id="trash-heading">Trash</h1>
        <p>The Trash needs a vault: sign in to a server and create or unlock it.</p>
      </section>
    );
  }

  const today = now();
  return (
    <section aria-labelledby="trash-heading" className="trash">
      <h1 id="trash-heading">Trash</h1>
      <p>Deleted notes, drawings, files and folders stay here for 30 days, then are deleted for good.</p>
      {restored === null ? null : <p role="status">{describeRestored(restored)}</p>}
      {restoreProblem === null ? null : <p role="alert">{PROBLEMS[restoreProblem.kind]}</p>}
      {loadProblem === null ? null : (
        <>
          <p role="alert">{PROBLEMS[loadProblem.kind]}</p>
          <button
            type="button"
            onClick={() => {
              void load();
            }}
          >
            Try again
          </button>
        </>
      )}
      {entries === null && loadProblem === null ? <p role="status">Reading the Trash…</p> : null}
      {entries?.length === 0 ? <p>The Trash is empty.</p> : null}
      {entries === null || entries.length === 0 ? null : (
        <ul aria-label="Trash" className="trash-list">
          {entries.map((entry) => (
            <TrashItem
              key={entry.id}
              entry={entry}
              now={today}
              timeZone={timeZone}
              disabled={restoring !== null}
              onRestore={() => void restore(entry.id)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
