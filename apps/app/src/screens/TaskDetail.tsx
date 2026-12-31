import {
  INTERVAL_UNITS,
  localDate,
  todayOffer,
  WEEKDAYS,
  type EditTask,
  type IntervalUnit,
  type Recurrence,
  type Task,
  type TaskField,
  type Weekday,
} from '@mosaic/core';
import { useId, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { CommentsState } from '../stores/comments-store';
import type { HistoryState } from '../stores/history-store';
import type { TaskEditState } from '../stores/task-edit-store';
import { HistoryButton } from './HistoryPanel';
import { IssueThread } from './IssueThread';
import {
  estimateOf,
  issueNumberText,
  issueStateText,
  linkText,
  MilestonePicker,
  plannedText,
  ProjectPicker,
  repeatText,
  TaskInput,
} from './TaskForm';

/** The task's fields as the form holds them: text, as typed; a table's cell holds one of them (UC-67). */
export interface Fields {
  title: string;
  project: string;
  description: string;
  startDate: string;
  dueDate: string;
  dueTime: string;
  tags: string;
  estimate: string;
  /** An issue's milestone, by its id; empty for none (UC-65). */
  milestone: string;
}

export function fieldsOf(task: Task): Fields {
  return {
    title: task.title,
    project: task.projectId,
    description: task.description ?? '',
    startDate: task.startDate ?? '',
    dueDate: task.dueDate ?? '',
    dueTime: task.dueTime ?? '',
    tags: task.tags.join(', '),
    estimate: task.estimate === null ? '' : String(task.estimate),
    milestone: task.milestone?.id ?? '',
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
 * another device changed meanwhile, untouched here, is not written back (AF-02). A table's cell saves its edit so too
 * (UC-67 step 3), the same edit as the detail's.
 */
export function changesOf(base: Fields, now: Fields): EditTask {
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
    // Moved to another project, an issue leaves its milestone behind (UC-62 AF-02): none of this one's is given there.
    ...(now.milestone === base.milestone || now.project !== base.project
      ? {}
      : { milestone: now.milestone === '' ? null : now.milestone }),
  };
}

/**
 * What the estimate is in, with the focus sessions completed for the task (UC-47 step 3, FR-PO-11): "Pomodoro sessions:
 * 3 of 4 done.", above the estimate once past it (AF-03); the count alone without an estimate.
 */
function estimateHint(estimate: number | null, done: number | null): string {
  if (done === null) {
    return 'Pomodoro sessions.';
  }
  return estimate === null
    ? `Pomodoro sessions: ${String(done)} done.`
    : `Pomodoro sessions: ${String(done)} of ${String(estimate)} done.`;
}

/** A field's refusal, said under it; a field of the details only, the others saying their own. */
function useErrors(store: StoreApi<TaskEditState>) {
  const problem = useStore(store, (state) => state.problem);
  return (field: TaskField) => (problem?.field === field ? problem.message : undefined);
}

/**
 * The task's details (step 2): its fields and project, saved together, only what was typed in written. A task moves to
 * a normal project, an issue to an issue project (UC-62 step 3, FR-IS-06), where it is a draft until a sync numbers it.
 */
function DetailsForm({ store, task }: { store: StoreApi<TaskEditState>; task: Task }) {
  const saving = useStore(store, (state) => state.saving);
  const projects = useStore(store, (state) => state.choices);
  const kind = task.kind === 'Issue' ? 'Issue' : 'Normal';
  const choices = projects === null ? null : projects.filter((project) => project.kind === kind);
  const focusCount = useStore(store, (state) => state.focusCount);
  const milestoneChoices = useStore(store, (state) => state.milestoneChoices);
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
        label={task.kind === 'Issue' ? 'Labels' : 'Tags'}
        hint="Separated by commas."
        value={form.now.tags}
        error={errorOf('tags')}
        onChange={change('tags')}
      />
      {task.kind === 'Issue' ? (
        <MilestonePicker
          choices={milestoneChoices}
          value={form.now.project === form.base.project ? form.now.milestone : ''}
          error={errorOf('milestone')}
          disabled={form.now.project !== form.base.project}
          {...(form.now.project === form.base.project
            ? {}
            : { hint: 'Moved to another project, the issue leaves its milestone behind.' })}
          onChange={change('milestone')}
        />
      ) : null}
      <TaskInput
        label="Estimate"
        hint={estimateHint(task.estimate, focusCount)}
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
                  className="task-subtask-form"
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
                    className="button-quiet"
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
                    className="button-quiet button-small"
                    aria-label={`Rename ${line.text}`}
                    onClick={() => {
                      setRenaming({ id: line.id, text: line.text });
                    }}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    className="button-quiet button-small"
                    aria-label={`Move ${line.text} up`}
                    disabled={saving || index === 0}
                    onClick={() => void moveSubtask(line.id, index - 1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="button-quiet button-small"
                    aria-label={`Move ${line.text} down`}
                    disabled={saving || index === subtasks.length - 1}
                    onClick={() => void moveSubtask(line.id, index + 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="button-quiet button-small"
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
        className="task-detail-add"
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

/** How the Repeat setting is filled: never, on one of the schedules, or after completion, each kept as typed. */
interface RepeatFields {
  mode: 'never' | 'schedule' | 'after';
  schedule: 'weekdays' | 'dayOfMonth' | 'interval';
  weekdays: Weekday[];
  dayOfMonth: string;
  interval: string;
  unit: IntervalUnit;
  days: string;
}

const WEEKDAY_LABELS: Readonly<Record<Weekday, string>> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

const SCHEDULES: readonly { value: RepeatFields['schedule']; label: string }[] = [
  { value: 'weekdays', label: 'On days of the week' },
  { value: 'dayOfMonth', label: 'On a day of the month' },
  { value: 'interval', label: 'Every few days, weeks or months' },
];

function repeatFieldsOf(rule: Recurrence | null): RepeatFields {
  const fields: RepeatFields = {
    mode: 'never',
    schedule: 'weekdays',
    weekdays: [],
    dayOfMonth: '',
    interval: '1',
    unit: 'weeks',
    days: '1',
  };
  if (rule === null) {
    return fields;
  }
  if ('daysAfterCompletion' in rule) {
    return { ...fields, mode: 'after', days: String(rule.daysAfterCompletion) };
  }
  if ('weekdays' in rule) {
    return { ...fields, mode: 'schedule', weekdays: rule.weekdays };
  }
  if ('dayOfMonth' in rule) {
    return { ...fields, mode: 'schedule', schedule: 'dayOfMonth', dayOfMonth: String(rule.dayOfMonth) };
  }
  return {
    ...fields,
    mode: 'schedule',
    schedule: 'interval',
    interval: String(rule.interval),
    unit: rule.intervalUnit,
  };
}

/** A whole number as typed, or NaN, which the rule refuses saying why (AF-01). */
function wholeOf(text: string): number {
  return /^\s*-?\d+\s*$/u.test(text) ? Number(text) : Number.NaN;
}

/** The rule the setting holds; null for never. */
function ruleOf(fields: RepeatFields): Recurrence | null {
  if (fields.mode === 'never') {
    return null;
  }
  if (fields.mode === 'after') {
    return { kind: 'AfterCompletion', daysAfterCompletion: wholeOf(fields.days) };
  }
  if (fields.schedule === 'weekdays') {
    return { kind: 'Schedule', weekdays: fields.weekdays };
  }
  if (fields.schedule === 'dayOfMonth') {
    return { kind: 'Schedule', dayOfMonth: wholeOf(fields.dayOfMonth) };
  }
  return { kind: 'Schedule', interval: wholeOf(fields.interval), intervalUnit: fields.unit };
}

/**
 * The task's Repeat setting (UC-35 steps 1 and 2): how it repeats now, and the setting: never, on a schedule (days of
 * the week, a day of the month, or every N days, weeks or months) or N days after completion, saved with its first due
 * date when the task has none (step 3), a refused rule said under it (AF-01); and Stop repeating (AF-02). The setting is
 * filled from the task's rule, again whenever the rule changes, here or on another device.
 */
function Repeat({ store, task }: { store: StoreApi<TaskEditState>; task: Task }) {
  return (
    <section aria-label="Repeat" className="task-detail-section">
      <h3>Repeat</h3>
      <p className="task-repeat-now">
        {task.recurrence === null ? 'Does not repeat.' : `Repeats ${repeatText(task.recurrence)}.`}
      </p>
      <RepeatSetting key={JSON.stringify(task.recurrence)} store={store} rule={task.recurrence} />
    </section>
  );
}

/** The Repeat setting's form, filled from `rule`. */
function RepeatSetting({ store, rule }: { store: StoreApi<TaskEditState>; rule: Recurrence | null }) {
  const saving = useStore(store, (state) => state.saving);
  const repeat = useStore(store, (state) => state.repeat);
  const clearProblem = useStore(store, (state) => state.clearProblem);
  const error = useErrors(store)('recurrence');
  const [form, setForm] = useState(() => repeatFieldsOf(rule));
  const id = useId();
  const errorId = `${id}-error`;
  const invalid = {
    'aria-invalid': error === undefined ? undefined : true,
    'aria-describedby': error === undefined ? undefined : errorId,
  } as const;
  const change = (fields: Partial<RepeatFields>) => {
    setForm((current) => ({ ...current, ...fields }));
  };
  const number = (name: string, label: string, value: string, onChange: (value: string) => void) => (
    <div className="field">
      <label htmlFor={`${id}-${name}`}>{label}</label>
      <input
        id={`${id}-${name}`}
        value={value}
        inputMode="numeric"
        autoComplete="off"
        {...invalid}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </div>
  );

  return (
    <form
      aria-label="Repeat setting"
      className="task-form"
      onSubmit={(event) => {
        event.preventDefault();
        clearProblem();
        void repeat(ruleOf(form));
      }}
    >
      <fieldset className="task-repeat-choices">
        <legend>Repeats</legend>
        {(
          [
            ['never', 'Never'],
            ['schedule', 'On a schedule'],
            ['after', 'After completion'],
          ] as const
        ).map(([mode, label]) => (
          <label key={mode}>
            <input
              type="radio"
              name={`${id}-mode`}
              checked={form.mode === mode}
              onChange={() => {
                change({ mode });
              }}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {form.mode !== 'schedule' ? null : (
        <>
          <div className="field">
            <label htmlFor={`${id}-schedule`}>Schedule</label>
            <select
              id={`${id}-schedule`}
              value={form.schedule}
              onChange={(event) => {
                change({ schedule: event.target.value as RepeatFields['schedule'] });
              }}
            >
              {SCHEDULES.map((schedule) => (
                <option key={schedule.value} value={schedule.value}>
                  {schedule.label}
                </option>
              ))}
            </select>
          </div>
          {form.schedule !== 'weekdays' ? null : (
            <fieldset className="task-repeat-choices">
              <legend>Days of the week</legend>
              {WEEKDAYS.map((day) => (
                <label key={day}>
                  <input
                    type="checkbox"
                    checked={form.weekdays.includes(day)}
                    {...invalid}
                    onChange={(event) => {
                      const on = event.target.checked;
                      change({
                        weekdays: WEEKDAYS.filter((each) => (each === day ? on : form.weekdays.includes(each))),
                      });
                    }}
                  />
                  {WEEKDAY_LABELS[day]}
                </label>
              ))}
            </fieldset>
          )}
          {form.schedule !== 'dayOfMonth' ? null : (
            <>
              {number('day', 'Day of the month', form.dayOfMonth, (dayOfMonth) => {
                change({ dayOfMonth });
              })}
              <p className="field-hint">1 to 31: a month without that day takes its last day.</p>
            </>
          )}
          {form.schedule !== 'interval' ? null : (
            <div className="task-repeat-interval">
              {number('interval', 'Every', form.interval, (interval) => {
                change({ interval });
              })}
              <div className="field">
                <label htmlFor={`${id}-unit`}>Unit</label>
                <select
                  id={`${id}-unit`}
                  value={form.unit}
                  onChange={(event) => {
                    change({ unit: event.target.value as IntervalUnit });
                  }}
                >
                  {INTERVAL_UNITS.map((unit) => (
                    <option key={unit} value={unit}>
                      {unit}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </>
      )}
      {form.mode !== 'after' ? null : (
        <>
          {number('days', 'Days after completion', form.days, (days) => {
            change({ days });
          })}
          <p className="field-hint">Counted from the day it is completed.</p>
        </>
      )}
      {error === undefined ? null : (
        <p id={errorId} className="field-error">
          {error}
        </p>
      )}
      <div className="project-form-actions">
        <button type="submit" disabled={saving}>
          Save repeat
        </button>
        {rule === null ? null : (
          <button type="button" disabled={saving} onClick={() => void repeat(null)}>
            Stop repeating
          </button>
        )}
      </div>
    </form>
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
                  className="button-quiet button-small"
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
        className="task-detail-add"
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
 * An issue's state (UC-63): open, or closed and why. An open issue is closed as completed or as not planned (steps 1
 * and 2, FR-IS-04), to the end of its board's last column; a closed one is reopened (step 3, FR-IS-05), to the end of
 * the first, or its reason changed in its place (AF-01).
 */
function IssueState({ store, task }: { store: StoreApi<TaskEditState>; task: Task }) {
  const saving = useStore(store, (state) => state.saving);
  const setClosed = useStore(store, (state) => state.setClosed);
  const other = task.closeReason === 'NotPlanned' ? 'Completed' : 'NotPlanned';
  return (
    <section aria-label="State" className="task-detail-section task-detail-state">
      <h3>State</h3>
      <p>{issueStateText(task)}</p>
      <div className="task-detail-actions">
        {task.done ? (
          <>
            <button type="button" disabled={saving} onClick={() => void setClosed(null)}>
              Reopen
            </button>
            <button type="button" disabled={saving} onClick={() => void setClosed(other)}>
              {other === 'NotPlanned' ? 'Change the reason to not planned' : 'Change the reason to completed'}
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={saving} onClick={() => void setClosed('Completed')}>
              Close as completed
            </button>
            <button type="button" disabled={saving} onClick={() => void setClosed('NotPlanned')}>
              Close as not planned
            </button>
          </>
        )}
      </div>
    </section>
  );
}

/**
 * The task's Today part (UC-39): an open task neither planned nor due today or overdue is added to today in one action
 * (FR-TD-04); a planned one says the day and is removed (FR-TD-05); one due today or overdue says it is on today
 * already, offering nothing (AF-01). A done task has none (AF-02).
 */
function TodayPart({ store, task }: { store: StoreApi<TaskEditState>; task: Task }) {
  const saving = useStore(store, (state) => state.saving);
  const setPlanned = useStore(store, (state) => state.setPlanned);
  if (task.done) {
    return null;
  }
  const today = localDate(new Date());
  const offer = todayOffer(task, today);
  return (
    <section aria-label="Today" className="task-detail-section">
      <h3>Today</h3>
      {offer === null ? (
        <p>Due today or overdue: it is on today already.</p>
      ) : offer === 'remove' && task.plannedFor !== null ? (
        <p>
          {`${plannedText(task.plannedFor, today)}. `}
          <button type="button" disabled={saving} onClick={() => void setPlanned(false)}>
            Remove from today
          </button>
        </p>
      ) : (
        <button type="button" disabled={saving} onClick={() => void setPlanned(true)}>
          Add to today
        </button>
      )}
    </section>
  );
}

/**
 * A task open from its card (UC-33 step 1): where it is, its details, saved together (step 2), its project picked to
 * move it to the end of that board's first column (step 3), an issue's state, closed and reopened (UC-63), its Repeat
 * setting (UC-35), its checklist and its linked
 * notes, each change saved at once, an issue's thread of comments (UC-64), and Delete, which puts it in the Trash on its own. Each refusal is said under its field (AF-01); what another
 * device changed shows once a sync brought it (AF-02), and so does the task's being deleted there.
 */
export function TaskDetail({
  store,
  commentsStore,
  historyStore,
  onOpenNote,
}: {
  store: StoreApi<TaskEditState>;
  /** The history panel (UC-69): without it, no History. */
  historyStore?: StoreApi<HistoryState>;
  /** The issues' threads (UC-64): without it, an issue shows no comments. */
  commentsStore?: StoreApi<CommentsState>;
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
      <h2>{task === null ? 'Task' : task.kind === 'Issue' ? 'Edit issue' : 'Edit task'}</h2>
      {task === null || gone ? null : issueNumberText(task) === null ? null : (
        <p className="task-detail-number">{issueNumberText(task)}</p>
      )}
      {gone || task === null ? (
        <p>This task is no longer there: it was deleted, here or on another device.</p>
      ) : (
        <>
          {place === null ? null : (
            <p className="task-detail-place">{`In ${place.projectName}, column ${place.columnName}.`}</p>
          )}
          {problem?.field === null ? <p role="alert">{problem.message}</p> : null}
          {task.kind === 'Issue' ? <IssueState store={store} task={task} /> : null}
          <TodayPart store={store} task={task} />
          <DetailsForm key={task.id} store={store} task={task} />
          {/* An issue never repeats (FR-IS-02). */}
          {task.kind === 'Issue' ? null : <Repeat store={store} task={task} />}
          <Subtasks store={store} task={task} />
          <Links store={store} task={task} {...(onOpenNote === undefined ? {} : { onOpenNote })} />
          {task.kind !== 'Issue' || commentsStore === undefined ? null : (
            <IssueThread store={commentsStore} issueId={task.id} />
          )}
        </>
      )}
      <div className="shell-dialog-actions">
        {task === null || gone ? null : (
          <HistoryButton
            className="button-quiet"
            store={historyStore}
            subject={{ kind: 'item', id: task.id, title: task.title }}
            label={`History of ${task.title}`}
          />
        )}
        {task === null ? null : (
          <button type="button" className="button-danger" disabled={saving} onClick={() => void remove()}>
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
