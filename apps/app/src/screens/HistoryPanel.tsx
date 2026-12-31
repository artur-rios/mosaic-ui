import {
  heldInWords,
  type HistoryDevice,
  type HistoryItem,
  type HistoryLine,
  type ProjectDeletion,
} from '@mosaic/core';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import {
  summaryOf,
  timeOf,
  type HistoryQuestion,
  type HistoryState,
  type HistorySubject,
} from '../stores/history-store';
import { milestonesPathOf, projectPathOf, taskPathOf } from './paths';

// The history panel (UC-69, FR-HI-02 to FR-HI-04): an item's history, or a device's changes, newest first, 50 at a
// time; each entry's device, time and fields in words, and a button undoing it, named for it; AF-01's question, a
// deletion's confirmation and an issue project's choice asked in a dialog of their own; each undo and each refusal
// announced.

function deviceInWords(device: HistoryDevice): string {
  if (device.removed) {
    return 'a removed device';
  }
  const name = device.agent ? `${device.name} (agent device)` : device.name;
  return device.current ? `${name} (this device)` : name;
}

const ACTION_WORDS: Readonly<Record<HistoryLine['action'], string>> = {
  created: 'Created',
  changed: 'Changed',
  deleted: 'Deleted',
  restored: 'Restored',
};

const KIND_WORDS: Readonly<Record<HistoryItem['kind'], string>> = {
  task: 'Task',
  issue: 'Issue',
  milestone: 'Milestone',
  project: 'Project',
  view: 'View',
  comment: 'Comment',
  unknown: 'Item',
};

/** Where the item an entry names opens, when it is here and out of the Trash. */
function pathOf(item: HistoryItem): string | null {
  if (!item.exists || item.inTrash) {
    return null;
  }
  switch (item.kind) {
    case 'task':
    case 'issue':
      return taskPathOf(item.id);
    case 'comment':
      return item.issueId === null ? null : taskPathOf(item.issueId);
    case 'milestone':
      return item.projectKey === null ? null : milestonesPathOf(item.projectKey);
    case 'project':
    case 'view':
      return item.projectKey === null ? null : projectPathOf(item.projectKey);
    default:
      return null;
  }
}

function ItemName({ item, onOpen }: { item: HistoryItem; onOpen: () => void }) {
  const path = pathOf(item);
  const reference =
    item.number !== null && item.projectKey !== null ? `${item.projectKey}#${String(item.number)} ` : '';
  const name = `${KIND_WORDS[item.kind]} ${reference}“${item.name}”`;
  const state = !item.exists ? ' (no longer here)' : item.inTrash ? ' (in the Trash)' : '';
  return path === null ? (
    <span>
      {name}
      {state}
    </span>
  ) : (
    <Link to={path} onClick={onOpen}>
      {name}
    </Link>
  );
}

function Entry({ store, entry }: { store: StoreApi<HistoryState>; entry: HistoryLine }) {
  const subject = useStore(store, (state) => state.subject);
  const undoing = useStore(store, (state) => state.undoing);
  const open = useStore(store, (state) => state.open);
  const undo = useStore(store, (state) => state.undo);
  const close = useStore(store, (state) => state.close);
  const entries = useStore(store, (state) => state.entries);
  const undone = entries?.find((each) => each.id === entry.undoes);

  return (
    <li className="history-entry">
      <p>
        <strong>{ACTION_WORDS[entry.action]}</strong>
        {subject?.kind === 'device' ? (
          <>
            {' '}
            <ItemName item={entry.item} onOpen={close} />
          </>
        ) : entry.comment === null ? null : (
          <> the comment “{entry.comment.excerpt}”</>
        )}{' '}
        by{' '}
        {subject?.kind === 'device' || entry.device.removed ? (
          deviceInWords(entry.device)
        ) : (
          <button
            type="button"
            aria-label={`${deviceInWords(entry.device)}: changes by this device`}
            onClick={() => void open({ kind: 'device', id: entry.device.id, name: entry.device.name })}
          >
            {deviceInWords(entry.device)}
          </button>
        )}
        , <time dateTime={entry.at.toISOString()}>{timeOf(entry.at)}</time>{' '}
        <span className="history-entry-id">({entry.id.slice(0, 8)})</span>
      </p>
      {entry.undoes === null ? null : (
        <p>Undoes {undone === undefined ? `change ${entry.undoes.slice(0, 8)}` : `“${summaryOf(undone)}”`}.</p>
      )}
      {entry.changes.length === 0 ? null : (
        <ul aria-label="Fields changed">
          {entry.changes.map((change) => (
            <li key={change.field}>
              {change.label}: {change.old} → {change.new}
            </li>
          ))}
        </ul>
      )}
      {entry.undoneBy === null ? null : (
        <p>
          Undone by {deviceInWords(entry.undoneBy.device)}, {timeOf(entry.undoneBy.at)}.
        </p>
      )}
      <button
        type="button"
        aria-label={`Undo ${summaryOf(entry)} (${entry.id.slice(0, 8)})`}
        disabled={undoing !== null}
        onClick={() => void undo(entry.id)}
      >
        {undoing === entry.id ? 'Undoing…' : 'Undo'}
      </button>
    </li>
  );
}

/** AF-01: the fields changed since, each with its value now and the one restored; *Restore anyway* or *Cancel*. */
function ChangedSince({
  store,
  question,
}: {
  store: StoreApi<HistoryState>;
  question: Extract<HistoryQuestion, { kind: 'changed-since' }>;
}) {
  const restoreAnyway = useStore(store, (state) => state.restoreAnyway);
  const cancel = useStore(store, (state) => state.cancel);
  const id = useId();
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    keep.current?.focus();
  }, []);
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-text`}
      className="shell-dialog"
    >
      <h3 id={`${id}-title`}>Changed since this change</h3>
      <p id={`${id}-text`}>
        {question.fields.length === 1 ? 'This field was' : 'These fields were'} changed after “
        {summaryOf(question.entry)}”. Undoing it restores {question.fields.length === 1 ? 'it' : 'them'} too.
      </p>
      <table>
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col">Now</th>
            <th scope="col">Restored</th>
          </tr>
        </thead>
        <tbody>
          {question.fields.map((field) => (
            <tr key={field.field}>
              <th scope="row">{field.label}</th>
              <td>{String(field.current)}</td>
              <td>{String(field.restored)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="shell-dialog-actions">
        <button type="button" ref={keep} onClick={cancel}>
          Cancel
        </button>
        <button type="button" onClick={() => void restoreAnyway()}>
          Restore anyway
        </button>
      </div>
    </div>
  );
}

/** The undo deletes the item: confirmed as its own deletion is, a project's with where its work items go. */
function ConfirmDelete({
  store,
  question,
}: {
  store: StoreApi<HistoryState>;
  question: Extract<HistoryQuestion, { kind: 'delete' }>;
}) {
  const confirmDelete = useStore(store, (state) => state.confirmDelete);
  const cancel = useStore(store, (state) => state.cancel);
  const { entry, deletion } = question;
  const id = useId();
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    keep.current?.focus();
  }, []);
  const [where, setWhere] = useState<'move' | 'trash'>(canMove(deletion) ? 'move' : 'trash');
  const [moveTo, setMoveTo] = useState(deletion?.moveTargets[0]?.id ?? '');
  const holds =
    deletion === null || deletion.held.workItems + deletion.held.milestones === 0
      ? null
      : heldInWords(deletion.project.kind, deletion.held);
  const what = entry.item.kind === 'comment' ? 'comment' : entry.item.kind;
  const outcome =
    entry.item.kind === 'comment'
      ? 'The comment leaves the thread on every device; its text stays in the history.'
      : entry.item.kind === 'view'
        ? 'The view is deleted from the project on every device.'
        : 'It goes to the Trash for 30 days, and can be restored from there.';
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-text`}
      className="shell-dialog"
    >
      <h3 id={`${id}-title`}>
        Undoing this change deletes the {what} “{entry.item.name}”
      </h3>
      <p id={`${id}-text`}>{outcome}</p>
      {holds === null || deletion === null ? null : (
        <fieldset>
          <legend>The project holds {holds}</legend>
          {canMove(deletion) ? (
            <label>
              <input
                type="radio"
                name={`${id}-where`}
                checked={where === 'move'}
                onChange={() => {
                  setWhere('move');
                }}
              />
              {deletion.project.kind === 'Normal' ? 'Move them to the Inbox' : 'Move them to another issue project'}
            </label>
          ) : null}
          {deletion.project.kind === 'Issue' && where === 'move' && canMove(deletion) ? (
            <label className="field">
              Issue project
              <select
                value={moveTo}
                onChange={(event) => {
                  setMoveTo(event.target.value);
                }}
              >
                {deletion.moveTargets.map((target) => (
                  <option key={target.id} value={target.id}>
                    {target.name} ({target.key})
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label>
            <input
              type="radio"
              name={`${id}-where`}
              checked={where === 'trash'}
              onChange={() => {
                setWhere('trash');
              }}
            />
            Delete them with it
          </label>
        </fieldset>
      )}
      <div className="shell-dialog-actions">
        <button type="button" ref={keep} onClick={cancel}>
          Cancel
        </button>
        <button
          type="button"
          className="button-danger"
          onClick={() =>
            void confirmDelete(
              holds === null || deletion === null
                ? {}
                : where === 'trash'
                  ? { workItems: 'trash' }
                  : deletion.project.kind === 'Normal'
                    ? { workItems: 'move' }
                    : { workItems: 'move', moveTo },
            )
          }
        >
          Delete
        </button>
      </div>
    </div>
  );
}

function canMove(deletion: ProjectDeletion | null): boolean {
  return deletion !== null && (deletion.project.kind === 'Normal' || deletion.moveTargets.length > 0);
}

/** UC-51 AF-05: the issue project an issue or a milestone whose own is gone for good is restored into. */
function PickProject({
  store,
  question,
}: {
  store: StoreApi<HistoryState>;
  question: Extract<HistoryQuestion, { kind: 'pick-project' }>;
}) {
  const pickProject = useStore(store, (state) => state.pickProject);
  const cancel = useStore(store, (state) => state.cancel);
  const [project, setProject] = useState(question.choices[0]?.key ?? '');
  const id = useId();
  return (
    <form
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      className="shell-dialog"
      onSubmit={(event) => {
        event.preventDefault();
        void pickProject(project);
      }}
    >
      <h3 id={`${id}-title`}>Restore “{question.entry.item.name}” into an issue project</h3>
      <p>Its issue project is gone for good: pick the issue project it goes into.</p>
      <label className="field">
        Issue project
        <select
          value={project}
          onChange={(event) => {
            setProject(event.target.value);
          }}
        >
          {question.choices.map((choice) => (
            <option key={choice.id} value={choice.key}>
              {choice.name} ({choice.key})
            </option>
          ))}
        </select>
      </label>
      <div className="shell-dialog-actions">
        <button type="button" onClick={cancel}>
          Cancel
        </button>
        <button type="submit">Restore</button>
      </div>
    </form>
  );
}

/** The history panel, while a subject is open. */
export function HistoryPanel({ store }: { store: StoreApi<HistoryState> }) {
  const subject = useStore(store, (state) => state.subject);
  const entries = useStore(store, (state) => state.entries);
  const more = useStore(store, (state) => state.more);
  const question = useStore(store, (state) => state.question);
  const notice = useStore(store, (state) => state.notice);
  const showMore = useStore(store, (state) => state.showMore);
  const close = useStore(store, (state) => state.close);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const key = subject === null ? null : `${subject.kind}:${subject.id}`;
  useEffect(() => {
    // A question asked as the panel opens takes the focus itself.
    if (key !== null && store.getState().question === null) {
      heading.current?.focus();
    }
  }, [key, store]);
  // A question answered or cancelled gives the focus back to the panel.
  const asking = question !== null;
  const wasAsking = useRef(asking);
  useEffect(() => {
    if (wasAsking.current && !asking) {
      heading.current?.focus();
    }
    wasAsking.current = asking;
  }, [asking]);

  if (subject === null) {
    return null;
  }
  const title = subject.kind === 'item' ? `History of “${subject.title}”` : `Changes by ${subject.name}`;
  return (
    <div role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} className="shell-dialog history-panel">
      <h2 id={`${id}-title`} ref={heading} tabIndex={-1}>
        {title}
      </h2>
      <p role="status">{notice?.kind === 'done' ? notice.message : ''}</p>
      {notice?.kind === 'problem' ? <p role="alert">{notice.message}</p> : null}
      {entries === null ? (
        <p>Reading the history…</p>
      ) : entries.length === 0 ? (
        <p>No changes are kept: changes older than a year are removed.</p>
      ) : (
        <ol aria-label="Changes, newest first" className="history-entries">
          {entries.map((entry) => (
            <Entry key={entry.id} store={store} entry={entry} />
          ))}
        </ol>
      )}
      {question?.kind === 'changed-since' ? <ChangedSince store={store} question={question} /> : null}
      {question?.kind === 'delete' ? <ConfirmDelete store={store} question={question} /> : null}
      {question?.kind === 'pick-project' ? <PickProject store={store} question={question} /> : null}
      <div className="shell-dialog-actions">
        {more ? (
          <button type="button" onClick={() => void showMore()}>
            Show more
          </button>
        ) : null}
        <button type="button" onClick={close}>
          Close
        </button>
      </div>
    </div>
  );
}

/** Opens the history panel on `subject`: an item's *History*, or a device's *Changes by this device*. */
export function HistoryButton({
  store,
  subject,
  label,
  className,
  children = 'History',
}: {
  store: StoreApi<HistoryState> | undefined;
  subject: HistorySubject;
  label: string;
  /** How it is drawn, where it is not a button like the others. */
  className?: string;
  children?: string;
}) {
  if (store?.getState().available !== true) {
    return null;
  }
  return (
    <button type="button" className={className} aria-label={label} onClick={() => void store.getState().open(subject)}>
      {children}
    </button>
  );
}
