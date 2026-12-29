import type { Milestone, MilestoneProgress } from '@mosaic/core';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { renderMarkdown } from '../editor/render-markdown';
import type { MilestoneProblem, MilestonesLoadProblem, MilestonesState } from '../stores/milestones-store';
import type { HistoryState } from '../stores/history-store';
import { HistoryButton } from './HistoryPanel';
import { TaskInput } from './TaskForm';

/** What the confirmation of a deletion says (UC-65 AF-02): it goes to the Trash, and leaves its issues for good. */
export const DELETE_MILESTONE_NOTICE =
  'It goes to the Trash for 30 days, and every issue that has it has none. Restored, it goes back on none of them.';

/** A milestone's progress in words (FR-IS-10): "2 of 5 issues closed", or "No issues" (AF-04). */
export function progressText({ closed, total }: MilestoneProgress): string {
  return total === 0 ? 'No issues' : `${String(closed)} of ${String(total)} issue${total === 1 ? '' : 's'} closed`;
}

const LOAD_PROBLEMS: Readonly<Record<MilestonesLoadProblem, string>> = {
  'not-found': 'No project has this key now: it was renamed or deleted.',
  'not-issue': 'This project holds tasks: milestones belong to issue projects.',
  locked: "The vault's keys are not on this device: unlock the vault to see the milestones.",
  unavailable: 'The milestones cannot be read right now. They show after the next sync.',
};

/** Closes a dialog on Escape. */
function onEscape(close: () => void) {
  return (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  };
}

/** The form's fields as typed. */
interface MilestoneFields {
  title: string;
  description: string;
  dueDate: string;
}

function fieldsOf(milestone: Milestone | null): MilestoneFields {
  return {
    title: milestone?.title ?? '',
    description: milestone?.description ?? '',
    dueDate: milestone?.dueDate ?? '',
  };
}

/** A refusal said under the form's field `field`, or of the form. */
function errorOf(problem: MilestoneProblem | null, field: MilestoneProblem['of']): string | undefined {
  return problem !== null && problem.of === field ? problem.message : undefined;
}

/**
 * A milestone's form (step 2): its title, description in Markdown, and due date; a new one's, or one's to edit, only
 * what was typed in saved. Each refusal is said under its field (AF-01). `onDone` closes it.
 */
function MilestoneForm({
  store,
  milestone,
  onDone,
}: {
  store: StoreApi<MilestonesState>;
  milestone: Milestone | null;
  onDone: () => void;
}) {
  const saving = useStore(store, (state) => state.saving);
  const problem = useStore(store, (state) => state.problem);
  const create = useStore(store, (state) => state.create);
  const edit = useStore(store, (state) => state.edit);
  const clearProblem = useStore(store, (state) => state.clearProblem);
  const [base] = useState(() => fieldsOf(milestone));
  const [now, setNow] = useState(base);
  const change = (field: keyof MilestoneFields) => (value: string) => {
    setNow((current) => ({ ...current, [field]: value }));
  };

  async function submit() {
    const date = (value: string) => (value === '' ? null : value);
    const done =
      milestone === null
        ? await create({ title: now.title, description: now.description, dueDate: date(now.dueDate) })
        : await edit(milestone.id, {
            ...(now.title === base.title ? {} : { title: now.title }),
            ...(now.description === base.description ? {} : { description: now.description }),
            ...(now.dueDate === base.dueDate ? {} : { dueDate: date(now.dueDate) }),
          });
    if (done) {
      onDone();
    }
  }

  return (
    <form
      aria-label={milestone === null ? 'New milestone' : `Edit milestone ${milestone.title}`}
      className={milestone === null ? 'task-form card' : 'task-form'}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {problem?.of === 'form' ? <p role="alert">{problem.message}</p> : null}
      <TaskInput label="Title" value={now.title} error={errorOf(problem, 'title')} onChange={change('title')} />
      <TaskInput
        label="Description"
        type="textarea"
        hint="Markdown."
        value={now.description}
        error={errorOf(problem, 'description')}
        onChange={change('description')}
      />
      <TaskInput
        label="Due date"
        type="date"
        value={now.dueDate}
        error={errorOf(problem, 'dueDate')}
        onChange={change('dueDate')}
      />
      <div className="project-form-actions">
        <button
          type="button"
          onClick={() => {
            clearProblem();
            onDone();
          }}
        >
          Cancel
        </button>
        <button type="submit" disabled={saving}>
          {milestone === null ? 'Create milestone' : 'Save'}
        </button>
      </div>
    </form>
  );
}

/** Asks whether to delete a milestone (AF-02); Cancel, or Escape, answers no, and has the focus first. */
function DeleteQuestion({
  title,
  onConfirm,
  onCancel,
}: {
  title: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
  }, []);
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      className="shell-dialog"
      onKeyDown={onEscape(onCancel)}
    >
      <h2 id={`${id}-title`}>{`Delete the milestone ${title}?`}</h2>
      <p id={`${id}-description`}>{DELETE_MILESTONE_NOTICE}</p>
      <div className="shell-dialog-actions">
        <button ref={cancel} type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="button-danger" onClick={onConfirm}>
          Delete the milestone
        </button>
      </div>
    </div>
  );
}

/** One milestone of the list: its title, state, due date and progress, its description, and what changes it. */
function MilestoneItem({
  store,
  milestone,
  historyStore,
}: {
  store: StoreApi<MilestonesState>;
  milestone: Milestone;
  historyStore: StoreApi<HistoryState> | undefined;
}) {
  const saving = useStore(store, (state) => state.saving);
  const problem = useStore(store, (state) => state.problem);
  const setClosed = useStore(store, (state) => state.setClosed);
  const remove = useStore(store, (state) => state.remove);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const headingId = useId();
  const description = useMemo(
    () => (milestone.description === null ? null : renderMarkdown(milestone.description)),
    [milestone.description],
  );
  const error =
    problem !== null && typeof problem.of === 'object' && problem.of.milestone === milestone.id
      ? problem.message
      : undefined;
  const { progress } = milestone;

  return (
    <li className="milestone" aria-labelledby={headingId}>
      <h2 id={headingId} className="milestone-title">
        {milestone.title}
      </h2>
      <p className="milestone-facts">
        <span>{milestone.closed ? 'Closed' : 'Open'}</span>
        {' · '}
        <span>{milestone.dueDate === null ? 'No due date' : `Due ${milestone.dueDate}`}</span>
        {' · '}
        <span>{progressText(progress)}</span>
      </p>
      {progress.total === 0 ? null : (
        <progress
          className="milestone-progress"
          max={progress.total}
          value={progress.closed}
          aria-label={`${milestone.title}: ${progressText(progress)}`}
        />
      )}
      {description === null ? null : <div className="note-read milestone-description">{description}</div>}
      {editing ? (
        <MilestoneForm
          store={store}
          milestone={milestone}
          onDone={() => {
            setEditing(false);
          }}
        />
      ) : (
        <div className="task-detail-actions">
          <button
            type="button"
            className="button-quiet"
            disabled={saving}
            aria-label={`Edit ${milestone.title}`}
            onClick={() => {
              store.getState().clearProblem();
              setEditing(true);
            }}
          >
            Edit
          </button>
          <button
            type="button"
            className="button-quiet"
            disabled={saving}
            aria-label={milestone.closed ? `Reopen ${milestone.title}` : `Close ${milestone.title}`}
            onClick={() => void setClosed(milestone.id, !milestone.closed)}
          >
            {milestone.closed ? 'Reopen' : 'Close'}
          </button>
          <button
            ref={deleteButton}
            type="button"
            className="button-quiet"
            disabled={saving}
            aria-label={`Delete ${milestone.title}`}
            onClick={() => {
              setConfirming(true);
            }}
          >
            Delete
          </button>
          <HistoryButton
            className="button-quiet"
            store={historyStore}
            subject={{ kind: 'item', id: milestone.id, title: milestone.title }}
            label={`History of ${milestone.title}`}
          />
        </div>
      )}
      {error === undefined ? null : (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {!confirming ? null : (
        <DeleteQuestion
          title={milestone.title}
          onConfirm={() => {
            setConfirming(false);
            void remove(milestone.id);
          }}
          onCancel={() => {
            setConfirming(false);
            deleteButton.current?.focus();
          }}
        />
      )}
    </li>
  );
}

/**
 * An issue project's milestones (UC-65, FR-IS-07 to FR-IS-11), reached from its board: each with its state, due date and
 * progress, the closed issues of all of its issues, "No issues" without any (AF-04); a new one created, one edited,
 * closed whether or not it has open issues and reopened, and deleted to the Trash once confirmed (AF-02). Each refusal
 * is said where it was made (AF-01). What other devices changed shows after each sync, and so does an issue's closing.
 */
export function MilestonesScreen({
  store,
  projectKey,
  onOpenBoard,
  historyStore,
}: {
  store: StoreApi<MilestonesState>;
  projectKey: string;
  /** The history panel (UC-69): without it, a milestone offers no History. */
  historyStore?: StoreApi<HistoryState>;
  /** Goes back to the project's board. */
  onOpenBoard?: () => void;
}) {
  const available = useStore(store, (state) => state.available);
  const project = useStore(store, (state) => state.project);
  const milestones = useStore(store, (state) => state.milestones);
  const loadProblem = useStore(store, (state) => state.loadProblem);
  const deleted = useStore(store, (state) => state.deleted);
  const open = useStore(store, (state) => state.open);
  const clearProblem = useStore(store, (state) => state.clearProblem);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    void open(projectKey);
  }, [open, projectKey]);

  const heading = project === null ? 'Milestones' : `Milestones of ${project.name}`;
  const back =
    onOpenBoard === undefined ? null : (
      <button type="button" onClick={onOpenBoard}>
        Back to the board
      </button>
    );
  if (!available) {
    return (
      <section aria-labelledby="milestones-heading">
        <h1 id="milestones-heading">Milestones</h1>
        <p>Milestones need a vault: sign in to a server and create or unlock it.</p>
      </section>
    );
  }
  if (loadProblem !== null && milestones === null) {
    return (
      <section aria-labelledby="milestones-heading">
        <h1 id="milestones-heading">Milestones</h1>
        <p role="alert">{LOAD_PROBLEMS[loadProblem]}</p>
        {back}
      </section>
    );
  }
  if (milestones === null) {
    return (
      <p role="status" className="state-note">
        Reading the milestones…
      </p>
    );
  }
  return (
    <section aria-labelledby="milestones-heading" className="milestones">
      <h1 id="milestones-heading">{heading}</h1>
      {back}
      {creating ? (
        <MilestoneForm
          store={store}
          milestone={null}
          onDone={() => {
            setCreating(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="button-primary"
          onClick={() => {
            clearProblem();
            setCreating(true);
          }}
        >
          New milestone
        </button>
      )}
      {deleted === null ? null : (
        <p role="status">
          {deleted.issues === 0
            ? `The milestone ${deleted.title} is in the Trash.`
            : `The milestone ${deleted.title} is in the Trash, and no longer on its ${String(deleted.issues)} issue${deleted.issues === 1 ? '' : 's'}.`}
        </p>
      )}
      {milestones.length === 0 ? (
        <p className="state-note">No milestones yet.</p>
      ) : (
        <ul aria-label="Milestones" className="milestone-list">
          {milestones.map((milestone) => (
            <MilestoneItem key={milestone.id} store={store} milestone={milestone} historyStore={historyStore} />
          ))}
        </ul>
      )}
    </section>
  );
}
