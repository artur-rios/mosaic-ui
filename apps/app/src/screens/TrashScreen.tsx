import { trashTimeLeft, type TrashEntry } from '@mosaic/core';
import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type {
  TrashDeleted,
  TrashEmptied,
  TrashPicking,
  TrashProblem,
  TrashRestored,
  TrashState,
} from '../stores/trash-store';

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

const PROJECT_KINDS = { Normal: 'Project', Issue: 'Issue project' } as const;

/**
 * What an entry is: a note, a drawing, a file, a folder with what was deleted with it, a project with its board, or a
 * task deleted on its own, with the project it was in and, when that is gone, that it goes back to the Inbox (UC-33).
 */
function describeKind(entry: TrashEntry): string {
  if (entry.event !== undefined) {
    const { date, time, repeats } = entry.event;
    if (repeats) {
      return time === null ? `Repeating event from ${date}, all day` : `Repeating event from ${date} at ${time}`;
    }
    return time === null ? `Event on ${date}, all day` : `Event on ${date} at ${time}`;
  }
  if (entry.milestone !== undefined) {
    const { project, withProject, needsProject } = entry.milestone;
    const milestone = project === null ? 'Milestone' : `Milestone of ${project.name} (${project.key})`;
    if (needsProject) {
      return `${milestone}, its issue project gone: restored into an issue project you pick`;
    }
    return withProject ? `${milestone}, restored with its project` : milestone;
  }
  if (entry.task !== undefined) {
    const { project, inbox, issue, withProject, needsProject } = entry.task;
    const noun = issue ? 'Issue' : 'Task';
    const task = project === null ? noun : `${noun} in ${project.name} (${project.key})`;
    if (needsProject) {
      return `${task}, its issue project gone: restored into an issue project you pick`;
    }
    if (withProject) {
      return `${task}, restored with its project`;
    }
    return inbox ? `${task}, restored to the Inbox` : task;
  }
  if (entry.project !== undefined) {
    const { kind, key, workItems } = entry.project;
    const holds = workItems === 0 ? 'its board' : `its board and ${plural(workItems, 'work item')}`;
    return `${PROJECT_KINDS[kind]} ${key}, with ${holds}`;
  }
  if (entry.kind !== 'folder') {
    return KINDS[entry.kind] ?? 'Item';
  }
  const holds = inside(entry.files.length, entry.folders.length);
  return holds === '' ? 'Empty folder' : `Folder with ${holds}`;
}

/** How long the entry stays (FR-TR-02): the days left by the User's calendar, its last day, or past it. */
function describeTimeLeft(entry: TrashEntry, now: Date, timeZone: string | undefined): string {
  const left = trashTimeLeft(entry.trashedAt, now, timeZone);
  if (left.expired) {
    return 'Purged soon';
  }
  // The purge runs once a day (UC-53), so an entry whose 30 days end today may go only tomorrow: its last day.
  return left.daysLeft === 0 ? 'Last day' : `${plural(left.daysLeft, 'day')} left`;
}

/** What the last restoring brought back (step 3), and the files numbered because their names were taken (AF-01). */
export function describeRestored(restored: TrashRestored): string {
  if (restored.event !== undefined) {
    return `Restored the event “${restored.from}”: it is back on the calendar, with its reminders.`;
  }
  if (restored.milestone !== undefined) {
    const { project, projectRestored, moved } = restored.milestone;
    const named =
      restored.path === restored.from ? '' : ` as “${restored.path}”, another milestone having its title now`;
    const why = moved ? ', as its issue project is gone' : projectRestored ? ', with its project from the Trash' : '';
    return `Restored the milestone “${restored.from}” to ${project.name}${named}${why}. It is on none of the issues it was cleared from.`;
  }
  if (restored.task?.issue === true) {
    const { project, column, projectRestored, moved } = restored.task;
    const done = `Restored the issue “${restored.from}” to ${project.name}, column ${column}`;
    if (moved) {
      return `${done}: its issue project is gone, so it is a draft there until the next sync numbers it.`;
    }
    return projectRestored ? `${done}, with its project from the Trash.` : `${done}.`;
  }
  if (restored.task !== undefined) {
    const { project, column, inbox } = restored.task;
    return inbox
      ? `Restored the task “${restored.from}” to the Inbox, column ${column}: its project is gone.`
      : `Restored the task “${restored.from}” to ${project.name}, column ${column}.`;
  }
  if (restored.project !== undefined) {
    const done = `Restored the project “${restored.from}” with its board`;
    return restored.path === restored.from && restored.project.key === restored.project.fromKey
      ? `${done}.`
      : `${done} as “${restored.path}” (key ${restored.project.key}): another project has its name or key now.`;
  }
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

/** What the last permanent deletion took (UC-52 step 2). */
export function describeDeleted(deleted: TrashDeleted): string {
  if (deleted.kind === 'project') {
    return `Deleted the project “${deleted.path}” permanently.`;
  }
  if (deleted.kind === 'work-item') {
    return `Deleted the task “${deleted.path}” permanently.`;
  }
  if (deleted.kind === 'event') {
    return `Deleted the event “${deleted.path}” permanently.`;
  }
  if (deleted.kind === 'milestone') {
    return `Deleted the milestone “${deleted.path}” permanently.`;
  }
  if (deleted.kind !== 'folder') {
    return `Deleted “${deleted.path}” permanently.`;
  }
  const holds = inside(deleted.files, deleted.folders);
  return holds === ''
    ? `Deleted the folder “${deleted.path}” permanently.`
    : `Deleted the folder “${deleted.path}” with ${holds} in it permanently.`;
}

/** What the last emptying took (UC-52). */
export function describeEmptied(emptied: TrashEmptied): string {
  return `Emptied the Trash: ${plural(emptied.entries, 'item')} deleted permanently.`;
}

/** The items another device restored before their deletion here reached the server (UC-52): they are back. */
export function describeRestoredElsewhere(names: readonly string[]): string {
  return names.length === 1
    ? `“${names[0] ?? ''}” was restored on another device before it was deleted: it is back.`
    : `${String(names.length)} items were restored on another device before they were deleted: they are back.`;
}

const PROBLEMS: Readonly<Record<TrashProblem['kind'], string>> = {
  'not-found': 'That item is no longer in the Trash: it was restored or deleted for good meanwhile.',
  locked: "The vault's keys are not on this device: unlock the vault to restore.",
  'no-issue-project':
    'Its issue project is gone for good, and there is no issue project to restore it into: create one first.',
  'project-not-found': 'That issue project is no longer there: pick another.',
  unavailable: 'The Trash cannot be used right now.',
};

const DELETE_PROBLEMS: Readonly<Record<TrashProblem['kind'], string>> = {
  ...PROBLEMS,
  locked: "The vault's keys are not on this device: unlock the vault to delete.",
};

/** What is about to be deleted permanently, once the User confirms: an entry, or the whole Trash. */
type Confirming = { entry: TrashEntry } | { all: number };

/**
 * The question asked before deleting permanently (UC-52 step 1): nothing comes back from it, on any device, so it is
 * never done without it.
 */
function DeleteDialog({
  confirming,
  onConfirm,
  onCancel,
}: {
  confirming: Confirming;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  let title: string;
  let description: string;
  let confirm = 'Delete permanently';
  if ('all' in confirming) {
    title = 'Empty the Trash?';
    description = `The ${plural(confirming.all, 'item')} in it ${confirming.all === 1 ? 'is' : 'are'} deleted from every device, and cannot be restored.`;
    confirm = 'Empty the Trash';
  } else if (confirming.entry.project !== undefined) {
    title = `Delete the project “${confirming.entry.path}” permanently?`;
    description = 'Its board goes with it. It is deleted from every device, and cannot be restored.';
  } else if (confirming.entry.task !== undefined) {
    title = `Delete the task “${confirming.entry.path}” permanently?`;
    description = 'It is deleted from every device, and cannot be restored.';
  } else if (confirming.entry.milestone !== undefined) {
    title = `Delete the milestone “${confirming.entry.path}” permanently?`;
    description = 'It is deleted from every device, and cannot be restored.';
  } else if (confirming.entry.event !== undefined) {
    title = `Delete the event “${confirming.entry.path}” permanently?`;
    description = 'It is deleted from every device, its occurrences with it, and cannot be restored.';
  } else if (confirming.entry.kind === 'folder') {
    const { entry } = confirming;
    const holds = inside(entry.files.length, entry.folders.length);
    const count = entry.files.length + Math.max(0, entry.folders.length - 1);
    title = `Delete the folder “${entry.path}” permanently?`;
    description = `${holds === '' ? '' : `The ${holds} in it ${count === 1 ? 'goes' : 'go'} with it. `}It is deleted from every device, and cannot be restored.`;
  } else {
    title = `Delete “${confirming.entry.path}” permanently?`;
    description = 'It is deleted from every device, and cannot be restored.';
  }
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="trash-delete-title"
      aria-describedby="trash-delete-description"
      className="shell-dialog"
    >
      <h2 id="trash-delete-title">{title}</h2>
      <p id="trash-delete-description">{description}</p>
      <div className="shell-dialog-actions">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="button-danger" onClick={onConfirm}>
          {confirm}
        </button>
      </div>
    </div>
  );
}

/**
 * The question asked before restoring an issue whose issue project is gone for good (UC-51 AF-05): the issue project it
 * goes into, among those there are; it goes to the end of its first column, numbered there at the next sync.
 */
function PickDialog({
  picking,
  onRestore,
  onCancel,
}: {
  picking: TrashPicking;
  onRestore: (project: string) => void;
  onCancel: () => void;
}) {
  const [project, setProject] = useState(picking.choices[0]?.key ?? '');
  return (
    <form
      role="dialog"
      aria-modal="true"
      aria-label={`Restore “${picking.path}” into an issue project`}
      aria-describedby="trash-pick-description"
      className="shell-dialog"
      onSubmit={(event) => {
        event.preventDefault();
        onRestore(project);
      }}
    >
      <h2>Restore “{picking.path}” into an issue project</h2>
      <p id="trash-pick-description">
        {picking.milestone === true
          ? 'Its issue project is gone for good: pick the issue project it goes into, among that project’s milestones.'
          : 'Its issue project is gone for good: pick the issue project it goes into. It goes to the end of that board’s first column, and is numbered there at the next sync.'}
      </p>
      <label className="field">
        Issue project
        <select
          value={project}
          onChange={(event) => {
            setProject(event.target.value);
          }}
        >
          {picking.choices.map((choice) => (
            <option key={choice.id} value={choice.key}>
              {choice.name} ({choice.key})
            </option>
          ))}
        </select>
      </label>
      <div className="shell-dialog-actions">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit">Restore</button>
      </div>
    </form>
  );
}

function TrashItem({
  entry,
  now,
  timeZone,
  disabled,
  onRestore,
  onDelete,
}: {
  entry: TrashEntry;
  now: Date;
  timeZone: string | undefined;
  disabled: boolean;
  onRestore: () => void;
  onDelete: () => void;
}) {
  const date = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone });
  return (
    <li aria-label={entry.path} className="trash-item">
      <span className="trash-name">{entry.path}</span>
      <span className="trash-kind">{describeKind(entry)}</span>
      <span className="trash-when">
        Deleted {date.format(entry.trashedAt)} · {describeTimeLeft(entry, now, timeZone)}
      </span>
      <span className="trash-actions">
        <button
          type="button"
          className="button-quiet"
          aria-label={`Restore ${entry.path}`}
          disabled={disabled}
          onClick={onRestore}
        >
          Restore
        </button>
        <button
          type="button"
          className="button-quiet"
          aria-label={`Delete ${entry.path} permanently`}
          disabled={disabled}
          onClick={onDelete}
        >
          Delete permanently
        </button>
      </span>
    </li>
  );
}

/**
 * The Trash (UC-51): every note, drawing, file, folder and project deleted, a folder with what went with it as one entry,
 * a project with its board (UC-31), the
 * latest first, each with when it was deleted and the days left before it is purged, by the User's calendar (step 1,
 * FR-TR-02); restoring one puts it back where it was, with no confirmation (steps 2 and 3, FR-TR-03), and says what came
 * back, a file numbered when its name was taken since (AF-01); an issue with its issue project when that is in the Trash
 * (AF-04), or into one the User picks when it is gone for good (AF-05). Deleting one permanently, a folder with its whole group,
 * or emptying the Trash, asks first (UC-52, FR-TR-04); offline, the entry leaves the list at once and the deletion waits
 * among the changes the sync status counts (AF-01). A deletion another device's restoring won over says the item is back.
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
  const picking = useStore(store, (state) => state.picking);
  const cancelPicking = useStore(store, (state) => state.cancelPicking);
  const deleting = useStore(store, (state) => state.deleting);
  const deleted = useStore(store, (state) => state.deleted);
  const emptied = useStore(store, (state) => state.emptied);
  const deleteProblem = useStore(store, (state) => state.deleteProblem);
  const restoredElsewhere = useStore(store, (state) => state.restoredElsewhere);
  const load = useStore(store, (state) => state.load);
  const restore = useStore(store, (state) => state.restore);
  const deletePermanently = useStore(store, (state) => state.deletePermanently);
  const emptyTrash = useStore(store, (state) => state.emptyTrash);
  const [confirming, setConfirming] = useState<Confirming | null>(null);

  useEffect(() => {
    void load();
  }, [load]);

  if (!available) {
    return (
      <section aria-labelledby="trash-heading" className="trash">
        <h1 id="trash-heading">Trash</h1>
        <p className="state-note">The Trash needs a vault: sign in to a server and create or unlock it.</p>
      </section>
    );
  }

  const today = now();
  const busy = restoring !== null || deleting !== null;
  return (
    <section aria-labelledby="trash-heading" className="trash">
      <h1 id="trash-heading">Trash</h1>
      <p>
        Deleted notes, drawings, files, folders, projects, tasks, events and milestones stay here for 30 days, then are
        deleted for good.
      </p>
      {restored === null ? null : <p role="status">{describeRestored(restored)}</p>}
      {restoreProblem === null ? null : <p role="alert">{PROBLEMS[restoreProblem.kind]}</p>}
      {deleting === null ? null : <p role="status">Deleting…</p>}
      {deleted === null ? null : <p role="status">{describeDeleted(deleted)}</p>}
      {emptied === null ? null : <p role="status">{describeEmptied(emptied)}</p>}
      {restoredElsewhere.length === 0 ? null : <p role="status">{describeRestoredElsewhere(restoredElsewhere)}</p>}
      {deleteProblem === null ? null : <p role="alert">{DELETE_PROBLEMS[deleteProblem.kind]}</p>}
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
      {entries === null && loadProblem === null ? (
        <p role="status" className="state-note">
          Reading the Trash…
        </p>
      ) : null}
      {entries?.length === 0 ? <p className="state-note">The Trash is empty.</p> : null}
      {entries === null || entries.length === 0 ? null : (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setConfirming({ all: entries.length });
          }}
        >
          Empty the Trash
        </button>
      )}
      {entries === null || entries.length === 0 ? null : (
        <ul aria-label="Trash" className="trash-list">
          {entries.map((entry) => (
            <TrashItem
              key={entry.id}
              entry={entry}
              now={today}
              timeZone={timeZone}
              disabled={busy}
              onRestore={() => void restore(entry.id)}
              onDelete={() => {
                setConfirming({ entry });
              }}
            />
          ))}
        </ul>
      )}
      {picking === null ? null : (
        <PickDialog
          key={picking.id}
          picking={picking}
          onCancel={cancelPicking}
          onRestore={(project) => void restore(picking.id, project)}
        />
      )}
      {confirming === null ? null : (
        <DeleteDialog
          confirming={confirming}
          onCancel={() => {
            setConfirming(null);
          }}
          onConfirm={() => {
            setConfirming(null);
            void ('all' in confirming ? emptyTrash() : deletePermanently(confirming.entry.id));
          }}
        />
      )}
    </section>
  );
}
