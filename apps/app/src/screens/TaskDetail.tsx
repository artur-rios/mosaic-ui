import type { EditTask, Task, TaskField } from '@mosaic/core';
import { useId, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { TaskEditState } from '../stores/task-edit-store';
import { estimateOf, linkText, ProjectPicker, TaskInput } from './TaskForm';

/** The task's fields as the form holds them: text, as typed. */
interface Fields {
  title: string;
  project: string;
  description: string;
  startDate: string;
  dueDate: string;
  dueTime: string;
  tags: string;
  estimate: string;
}

function fieldsOf(task: Task): Fields {
  return {
    title: task.title,
    project: task.projectId,
    description: task.description ?? '',
    startDate: task.startDate ?? '',
    dueDate: task.dueDate ?? '',
    dueTime: task.dueTime ?? '',
    tags: task.tags.join(', '),
    estimate: task.estimate === null ? '' : String(task.estimate),
  };
}

function sameFields(one: Fields, other: Fields): boolean {
  return (Object.keys(one) as (keyof Fields)[]).every((field) => one[field] === other[field]);
}

/** The tags typed, each trimmed, the empty ones left out. */
function tagsOf(text: string): string[] {
  return text
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag !== '');
}

const fold = (tag: string) => tag.toLowerCase();

/**
 * What the form changes of the task as it was when the form took it (`base`): only the fields typed in, so a field
 * another device changed meanwhile, untouched here, is not written back (AF-02).
 */
function changesOf(base: Fields, now: Fields): EditTask {
  const date = (value: string) => (value === '' ? null : value);
  const before = tagsOf(base.tags);
  const after = tagsOf(now.tags);
  const addTags = after.filter((tag) => !before.some((old) => fold(old) === fold(tag)));
  const removeTags = before.filter((old) => !after.some((tag) => fold(tag) === fold(old)));
  return {
    ...(now.title === base.title ? {} : { title: now.title }),
    ...(now.description === base.description ? {} : { description: now.description }),
    ...(now.startDate === base.startDate ? {} : { startDate: date(now.startDate) }),
    ...(now.dueDate === base.dueDate ? {} : { dueDate: date(now.dueDate) }),
    ...(now.dueTime === base.dueTime ? {} : { dueTime: date(now.dueTime) }),
    ...(addTags.length === 0 ? {} : { addTags }),
    ...(removeTags.length === 0 ? {} : { removeTags }),
    ...(now.estimate === base.estimate ? {} : { estimate: estimateOf(now.estimate) }),
    ...(now.project === base.project ? {} : { project: now.project }),
  };
}

/** A field's refusal, said under it; a field of the details only, the others saying their own. */
function useErrors(store: StoreApi<TaskEditState>) {
  const problem = useStore(store, (state) => state.problem);
  return (field: TaskField) => (problem?.field === field ? problem.message : undefined);
}

/** The task's details (step 2): its fields and project, saved together, only what was typed in written. */
function DetailsForm({ store, task }: { store: StoreApi<TaskEditState>; task: Task }) {
  const saving = useStore(store, (state) => state.saving);
  const choices = useStore(store, (state) => state.choices);
  const save = useStore(store, (state) => state.save);
  const clearProblem = useStore(store, (state) => state.clearProblem);
  const errorOf = useErrors(store);
  const [form, setForm] = useState(() => ({ base: fieldsOf(task), now: fieldsOf(task) }));
  const [saved, setSaved] = useState(false);

  // The task read again (a sync brought another device's change, AF-02): an untouched form shows it.
  const [seen, setSeen] = useState(task);
  if (seen !== task) {
    setSeen(task);
    if (sameFields(form.base, form.now)) {
      setForm({ base: fieldsOf(task), now: fieldsOf(task) });
    }
  }

  const change = (field: keyof Fields) => (value: string) => {
    setSaved(false);
    setForm((current) => ({ ...current, now: { ...current.now, [field]: value } }));
  };

  async function submit() {
    const changes = changesOf(form.base, form.now);
    if (Object.keys(changes).length === 0) {
      setSaved(true);
      return;
    }
    const done = await save(changes);
    if (done !== null) {
      setForm({ base: fieldsOf(done), now: fieldsOf(done) });
      setSaved(true);
    }
  }

  return (
    <form
      aria-label="Task details"
      className="task-form"
      onSubmit={(event) => {
        event.preventDefault();
        clearProblem();
        void submit();
      }}
    >
      <TaskInput label="Title" value={form.now.title} error={errorOf('title')} onChange={change('title')} />
      <ProjectPicker
        choices={choices}
        value={form.now.project}
        error={errorOf('project')}
        onChange={change('project')}
      />
      <TaskInput
        label="Description"
        type="textarea"
        hint="Markdown."
        value={form.now.description}
        error={errorOf('description')}
        onChange={change('description')}
      />
      <TaskInput
        label="Start date"
        type="date"
        value={form.now.startDate}
        error={errorOf('startDate')}
        onChange={change('startDate')}
      />
      <TaskInput
        label="Due date"
        type="date"
        value={form.now.dueDate}
        error={errorOf('dueDate')}
        onChange={change('dueDate')}
      />
      <TaskInput
        label="Due time"
        type="time"
        value={form.now.dueTime}
        error={errorOf('dueTime')}
        onChange={change('dueTime')}
      />
      <TaskInput
        label="Tags"
        hint="Separated by commas."
        value={form.now.tags}
        error={errorOf('tags')}
        onChange={change('tags')}
      />
      <TaskInput
        label="Estimate"
        hint="Pomodoro sessions."
        value={form.now.estimate}
        error={errorOf('estimate')}
        onChange={change('estimate')}
      />
      <div className="project-form-actions">
        <button type="submit" disabled={saving}>
          Save
        </button>
        {saved ? <p role="status">Saved.</p> : null}
      </div>
    </form>
  );
}

/** The task's checklist (FR-TK-07): each line ticked, renamed, moved up or down, or removed; and a line added. */
function Subtasks({ store, task }: { store: StoreApi<TaskEditState>; task: Task }) {
  const saving = useStore(store, (state) => state.saving);
  const { addSubtask, setSubtaskDone, renameSubtask, moveSubtask, removeSubtask } = useStore(store, (state) => state);
  const errorOf = useErrors(store);
  const [adding, setAdding] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const newId = useId();
  const error = errorOf('subtasks');
  const { subtasks } = task;

  return (
    <section aria-label="Checklist" className="task-detail-section">
      <h3>Subtasks</h3>
      {subtasks.length === 0 ? null : (
        <ul aria-label="Subtasks" className="task-subtasks">
          {subtasks.map((line, index) => (
            <li key={line.id}>
              {renaming?.id === line.id ? (
                <form
                  aria-label={`Rename ${line.text}`}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void renameSubtask(line.id, renaming.text).then((done) => {
                      if (done) {
                        setRenaming(null);
                      }
                    });
                  }}
                >
                  <input
                    aria-label={`Subtask ${line.text}`}
                    value={renaming.text}
                    onChange={(event) => {
                      setRenaming({ id: line.id, text: event.target.value });
                    }}
                  />
                  <button type="submit" disabled={saving}>
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRenaming(null);
                    }}
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <input
                    type="checkbox"
                    aria-label={line.text}
                    checked={line.done}
                    disabled={saving}
                    onChange={(event) => void setSubtaskDone(line.id, event.target.checked)}
                  />
                  <span className="task-subtask-text">{line.text}</span>
                  <button
                    type="button"
                    aria-label={`Rename ${line.text}`}
                    onClick={() => {
                      setRenaming({ id: line.id, text: line.text });
                    }}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${line.text} up`}
                    disabled={saving || index === 0}
                    onClick={() => void moveSubtask(line.id, index - 1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${line.text} down`}
                    disabled={saving || index === subtasks.length - 1}
                    onClick={() => void moveSubtask(line.id, index + 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${line.text}`}
                    disabled={saving}
                    onClick={() => void removeSubtask(line.id)}
                  >
                    Remove
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        aria-label="Add a subtask"
        onSubmit={(event) => {
          event.preventDefault();
          void addSubtask(adding).then((done) => {
            if (done) {
              setAdding('');
            }
          });
        }}
      >
        <label htmlFor={newId}>New subtask</label>
        <input
          id={newId}
          value={adding}
          autoComplete="off"
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={error === undefined ? undefined : `${newId}-error`}
          onChange={(event) => {
            setAdding(event.target.value);
          }}
        />
        <button type="submit" disabled={saving}>
          Add subtask
        </button>
        {error === undefined ? null : (
          <p id={`${newId}-error`} className="field-error">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

/** The task's linked notes (FR-TK-06): each opened or unlinked; and a note linked, a missing one offered for creation. */
function Links({
  store,
  task,
  onOpenNote,
}: {
  store: StoreApi<TaskEditState>;
  task: Task;
  onOpenNote?: (path: string) => void;
}) {
  const saving = useStore(store, (state) => state.saving);
  const missingNote = useStore(store, (state) => state.missingNote);
  const save = useStore(store, (state) => state.save);
  const createMissingNote = useStore(store, (state) => state.createMissingNote);
  const errorOf = useErrors(store);
  const [linking, setLinking] = useState('');
  const linkId = useId();
  const error = errorOf('links');

  return (
    <section aria-label="Links" className="task-detail-section">
      <h3>Linked notes</h3>
      {task.links.length === 0 ? null : (
        <ul aria-label="Linked notes" className="task-card-links">
          {task.links.map((link) => {
            const text = linkText(link.path);
            return (
              <li key={link.noteId}>
                {link.path === null || onOpenNote === undefined ? (
                  text
                ) : (
                  <button
                    type="button"
                    className="task-card-link"
                    onClick={() => {
                      if (link.path !== null) {
                        onOpenNote(link.path);
                      }
                    }}
                  >
                    {text}
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Remove the link to ${text}`}
                  disabled={saving}
                  onClick={() => void save({ removeLinks: [link.noteId] })}
                >
                  Unlink
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <form
        aria-label="Add a link"
        onSubmit={(event) => {
          event.preventDefault();
          void save({ addLinks: [linking] }).then((done) => {
            if (done !== null) {
              setLinking('');
            }
          });
        }}
      >
        <label htmlFor={linkId}>Link a note</label>
        <input
          id={linkId}
          value={linking}
          autoComplete="off"
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={[`${linkId}-hint`, ...(error === undefined ? [] : [`${linkId}-error`])].join(' ')}
          onChange={(event) => {
            setLinking(event.target.value);
          }}
        />
        <p id={`${linkId}-hint`} className="field-hint">
          A note&apos;s path in the vault, such as House/Plumbers.
        </p>
        <button type="submit" disabled={saving}>
          Link
        </button>
        {error === undefined ? null : (
          <p id={`${linkId}-error`} className="field-error">
            {error}
          </p>
        )}
        {missingNote === null ? null : (
          <button
            type="button"
            disabled={saving}
            onClick={() =>
              void createMissingNote({ addLinks: [linking] }).then((done) => {
                if (done !== null) {
                  setLinking('');
                }
              })
            }
          >
            Create the note {missingNote}
          </button>
        )}
      </form>
    </section>
  );
}

/**
 * A task open from its card (UC-33 step 1): where it is, its details, saved together (step 2), its project picked to
 * move it to the end of that board's first column (step 3), its checklist and its linked notes, each change saved at
 * once, and Delete, which puts it in the Trash on its own. Each refusal is said under its field (AF-01); what another
 * device changed shows once a sync brought it (AF-02), and so does the task's being deleted there.
 */
export function TaskDetail({
  store,
  onOpenNote,
}: {
  store: StoreApi<TaskEditState>;
  onOpenNote?: (path: string) => void;
}) {
  const task = useStore(store, (state) => state.task);
  const place = useStore(store, (state) => state.place);
  const gone = useStore(store, (state) => state.gone);
  const saving = useStore(store, (state) => state.saving);
  const problem = useStore(store, (state) => state.problem);
  const remove = useStore(store, (state) => state.remove);
  const close = useStore(store, (state) => state.close);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={task === null ? 'Task' : `Task ${task.title}`}
      className="shell-dialog task-detail"
    >
      <h2>{task === null ? 'Task' : 'Edit task'}</h2>
      {gone || task === null ? (
        <p>This task is no longer there: it was deleted, here or on another device.</p>
      ) : (
        <>
          {place === null ? null : (
            <p className="task-detail-place">{`In ${place.projectName}, column ${place.columnName}.`}</p>
          )}
          {problem?.field === null ? <p role="alert">{problem.message}</p> : null}
          <DetailsForm key={task.id} store={store} task={task} />
          <Subtasks store={store} task={task} />
          <Links store={store} task={task} {...(onOpenNote === undefined ? {} : { onOpenNote })} />
        </>
      )}
      <div className="shell-dialog-actions">
        {task === null ? null : (
          <button type="button" disabled={saving} onClick={() => void remove()}>
            Delete
          </button>
        )}
        <button type="button" onClick={close}>
          Close
        </button>
      </div>
    </div>
  );
}
