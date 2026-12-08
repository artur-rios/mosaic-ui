import type { CreateTask, Project, Task, TaskField } from '@mosaic/core';
import { useEffect, useId, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { TaskState } from '../stores/task-store';

/** An input of the task form, labelled, saying its own refusal, which assistive technology reads with it. */
export function TaskInput({
  label,
  type = 'text',
  hint,
  value,
  error,
  onChange,
}: {
  label: string;
  type?: 'text' | 'date' | 'time' | 'textarea';
  hint?: string;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const described = [...(error === undefined ? [] : [`${id}-error`]), ...(hint === undefined ? [] : [`${id}-hint`])];
  const shared = {
    id,
    value,
    'aria-invalid': error === undefined ? undefined : true,
    'aria-describedby': described.length === 0 ? undefined : described.join(' '),
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {type === 'textarea' ? (
        <textarea
          {...shared}
          rows={3}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      ) : (
        <input
          {...shared}
          type={type}
          autoComplete="off"
          inputMode={label === 'Estimate' ? 'numeric' : undefined}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      )}
      {error === undefined ? null : (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/**
 * The project the task goes to (step 2, FR-TK-01): the normal projects out of the Trash, the Inbox first, as `choices`
 * lists them; until they are read, the one picked alone.
 */
export function ProjectPicker({
  choices,
  value,
  error,
  onChange,
}: {
  choices: readonly Project[] | null;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>Project</label>
      <select
        id={id}
        value={value}
        disabled={choices === null}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : `${id}-error`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {choices === null ? (
          <option value={value}>Reading the projects…</option>
        ) : (
          choices.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name} ({project.key})
            </option>
          ))
        )}
      </select>
      {error === undefined ? null : (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}

/** The lines of a text area, each trimmed, the empty ones left out. */
export function linesOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** The estimate as typed: none when empty, a whole number, or NaN, which the task refuses saying why (AF-03). */
export function estimateOf(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') {
    return null;
  }
  return /^-?\d+$/u.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/**
 * The task form (UC-32 step 2): a title and any details, and the project it goes to, picked among the normal projects
 * out of the Trash: `project`, an identifier, at first, or the Inbox when it names none, as the dashboard's will be
 * (UC-41). Each refusal is said under its field (AF-01 to
 * AF-03, AF-05); a linked note that does not exist is offered for creation (AF-04). `onDone` closes it: with the task
 * once created, with null when cancelled.
 */
export function TaskForm({
  store,
  project,
  onDone,
}: {
  store: StoreApi<TaskState>;
  project?: string;
  onDone: (task: Task | null) => void;
}) {
  const creating = useStore(store, (state) => state.creating);
  const problem = useStore(store, (state) => state.problem);
  const missingNote = useStore(store, (state) => state.missingNote);
  const create = useStore(store, (state) => state.create);
  const createMissingNote = useStore(store, (state) => state.createMissingNote);
  const clear = useStore(store, (state) => state.clear);
  const choices = useStore(store, (state) => state.choices);
  const loadChoices = useStore(store, (state) => state.loadChoices);
  const [picked, setPicked] = useState(project ?? '');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [startDate, setStartDate] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [dueTime, setDueTime] = useState('');
  const [tags, setTags] = useState('');
  const [estimate, setEstimate] = useState('');
  const [links, setLinks] = useState('');
  const [subtasks, setSubtasks] = useState('');

  useEffect(() => {
    void loadChoices();
  }, [loadChoices]);
  // For no project, the Inbox, once the projects are read; one picked that is no longer a choice gives way to it too.
  const inbox = choices?.find((choice) => choice.inbox)?.id ?? '';
  const shown = choices === null || choices.some((choice) => choice.id === picked) ? picked : inbox;

  const input = (): CreateTask => ({
    ...(shown === '' ? {} : { project: shown }),
    title,
    description,
    startDate: startDate === '' ? null : startDate,
    dueDate: dueDate === '' ? null : dueDate,
    dueTime: dueTime === '' ? null : dueTime,
    tags: tags.split(','),
    estimate: estimateOf(estimate),
    links: linesOf(links),
    subtasks: linesOf(subtasks),
  });
  const errorOf = (field: TaskField) => (problem?.field === field ? problem.message : undefined);

  async function finish(created: Promise<Task | null>) {
    const task = await created;
    if (task !== null) {
      onDone(task);
    }
  }

  return (
    <form
      aria-label="New task"
      className="task-form"
      onSubmit={(event) => {
        event.preventDefault();
        void finish(create(input()));
      }}
    >
      {problem?.field === null ? <p role="alert">{problem.message}</p> : null}
      <TaskInput label="Title" value={title} error={errorOf('title')} onChange={setTitle} />
      <ProjectPicker choices={choices} value={shown} error={errorOf('project')} onChange={setPicked} />
      <TaskInput
        label="Description"
        type="textarea"
        hint="Markdown."
        value={description}
        error={errorOf('description')}
        onChange={setDescription}
      />
      <TaskInput
        label="Start date"
        type="date"
        value={startDate}
        error={errorOf('startDate')}
        onChange={setStartDate}
      />
      <TaskInput label="Due date" type="date" value={dueDate} error={errorOf('dueDate')} onChange={setDueDate} />
      <TaskInput label="Due time" type="time" value={dueTime} error={errorOf('dueTime')} onChange={setDueTime} />
      <TaskInput label="Tags" hint="Separated by commas." value={tags} error={errorOf('tags')} onChange={setTags} />
      <TaskInput
        label="Estimate"
        hint="Pomodoro sessions."
        value={estimate}
        error={errorOf('estimate')}
        onChange={setEstimate}
      />
      <TaskInput
        label="Linked notes"
        type="textarea"
        hint="A note's path in the vault on each line, such as House/Plumbers."
        value={links}
        error={errorOf('links')}
        onChange={(value) => {
          clear();
          setLinks(value);
        }}
      />
      {missingNote === null ? null : (
        <button type="button" disabled={creating} onClick={() => void finish(createMissingNote(input()))}>
          Create the note {missingNote}
        </button>
      )}
      <TaskInput
        label="Subtasks"
        type="textarea"
        hint="One on each line."
        value={subtasks}
        error={errorOf('subtasks')}
        onChange={setSubtasks}
      />
      <div className="project-form-actions">
        <button
          type="button"
          onClick={() => {
            clear();
            onDone(null);
          }}
        >
          Cancel
        </button>
        <button type="submit" disabled={creating}>
          Create task
        </button>
      </div>
    </form>
  );
}

/** A task's link as its card shows it: the note's path without `.md`, or that it is not in the vault now. */
export function linkText(path: string | null): string {
  return path === null ? 'A note not in the vault' : path.replace(/\.md$/u, '');
}

/**
 * A task's card on its board (UC-32): its title, and what it has of its due date and time, tags, estimate, subtasks
 * done, and linked notes, each opened by `onOpenNote` when given (FR-TK-06). Its title opens the task with `onOpen`,
 * when given (UC-33 step 1).
 */
export function TaskCard({
  task,
  onOpenNote,
  onOpen,
}: {
  task: Task;
  onOpenNote?: (path: string) => void;
  onOpen?: (task: Task) => void;
}) {
  const due = task.dueDate === null ? null : [task.dueDate, task.dueTime].filter((part) => part !== null).join(' ');
  const done = task.subtasks.filter((subtask) => subtask.done).length;
  return (
    <article aria-label={task.title} className="task-card">
      <h3 className="task-card-title">
        {onOpen === undefined ? (
          task.title
        ) : (
          <button
            type="button"
            className="task-card-open"
            onClick={() => {
              onOpen(task);
            }}
          >
            {task.title}
          </button>
        )}
      </h3>
      {due === null ? null : <p className="task-card-detail">Due {due}</p>}
      {task.tags.length === 0 ? null : (
        <ul aria-label="Tags" className="task-card-tags">
          {task.tags.map((tag) => (
            <li key={tag}>{tag}</li>
          ))}
        </ul>
      )}
      {task.estimate === null ? null : (
        <p className="task-card-detail">{`${String(task.estimate)} session${task.estimate === 1 ? '' : 's'}`}</p>
      )}
      {task.subtasks.length === 0 ? null : (
        <p className="task-card-detail">{`${String(done)}/${String(task.subtasks.length)} subtasks`}</p>
      )}
      {task.links.length === 0 ? null : (
        <ul aria-label="Linked notes" className="task-card-links">
          {task.links.map((link) => (
            <li key={link.noteId}>
              {link.path === null || onOpenNote === undefined ? (
                linkText(link.path)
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
                  {linkText(link.path)}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
