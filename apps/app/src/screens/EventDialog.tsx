import { WEEKDAYS, type EventField, type RepeatChoice, type RepeatFrequency, type Weekday } from '@mosaic/core';
import { useId, useState, type ReactNode } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { EventFormOpen, EventFormState, EventFormValues } from '../stores/event-form-store';

/** Which devices remind (the owner's decision of 2026-12-09): the CLI notifies none. */
export const REMINDER_NOTICE = 'Reminders appear on Android, and on the desktop and web while Mosaic is open.';

/** The reminders the form offers, in minutes before the start. */
const REMINDER_CHOICES = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10_080] as const;

const WEEKDAY_LABELS: Record<Weekday, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
};

const FREQUENCY_LABELS: Record<RepeatFrequency, string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  yearly: 'Yearly',
};

const UNITS: Record<RepeatFrequency, string> = { daily: 'days', weekly: 'weeks', monthly: 'months', yearly: 'years' };

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

/** A reminder in words: "At the start", "10 minutes before", "1 hour before", "2 days before", "1 week before". */
export function reminderText(minutes: number): string {
  if (minutes === 0) {
    return 'At the start';
  }
  if (minutes % 10_080 === 0) {
    return `${plural(minutes / 10_080, 'week')} before`;
  }
  if (minutes % 1440 === 0) {
    return `${plural(minutes / 1440, 'day')} before`;
  }
  if (minutes % 60 === 0) {
    return `${plural(minutes / 60, 'hour')} before`;
  }
  return `${plural(minutes, 'minute')} before`;
}

/** The repeat as the form holds it while the User changes it. */
interface RepeatFields {
  frequency: 'none' | 'custom' | RepeatFrequency;
  interval: string;
  weekdays: Weekday[];
  ends: 'never' | 'on' | 'after';
  until: string;
  count: string;
}

function weekdayOf(date: string): Weekday {
  return WEEKDAYS[(new Date(`${date}T12:00:00.000Z`).getUTCDay() + 6) % 7] ?? 'mon';
}

function repeatFieldsOf(repeat: EventFormValues['repeat']): RepeatFields {
  const fields: RepeatFields = {
    frequency: 'none',
    interval: '1',
    weekdays: [],
    ends: 'never',
    until: '',
    count: '10',
  };
  if (repeat === null) {
    return fields;
  }
  if (repeat === 'custom') {
    return { ...fields, frequency: 'custom' };
  }
  return {
    ...fields,
    frequency: repeat.frequency,
    interval: String(repeat.interval),
    weekdays: repeat.weekdays,
    ends: repeat.ends.kind,
    ...(repeat.ends.kind === 'on' ? { until: repeat.ends.date } : {}),
    ...(repeat.ends.kind === 'after' ? { count: String(repeat.ends.count) } : {}),
  };
}

/** A whole number as typed, or NaN, which the event refuses saying why. */
const wholeOf = (text: string) => (/^\s*\d+\s*$/u.test(text) ? Number(text) : Number.NaN);

function repeatOf(fields: RepeatFields): EventFormValues['repeat'] {
  if (fields.frequency === 'none') {
    return null;
  }
  if (fields.frequency === 'custom') {
    return 'custom';
  }
  const choice: RepeatChoice = {
    frequency: fields.frequency,
    interval: wholeOf(fields.interval),
    weekdays: fields.frequency === 'weekly' ? WEEKDAYS.filter((day) => fields.weekdays.includes(day)) : [],
    ends:
      fields.ends === 'on'
        ? { kind: 'on', date: fields.until }
        : fields.ends === 'after'
          ? { kind: 'after', count: wholeOf(fields.count) }
          : { kind: 'never' },
  };
  return choice;
}

/** An input of the form, labelled, saying its own refusal, which assistive technology reads with it. */
function EventInput({
  label,
  type = 'text',
  value,
  error,
  onChange,
}: {
  label: string;
  type?: 'text' | 'date' | 'datetime-local' | 'textarea';
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const shared = {
    id,
    value,
    'aria-invalid': error === undefined ? undefined : true,
    'aria-describedby': error === undefined ? undefined : `${id}-error`,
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
    </div>
  );
}

/** The reminders (FR-CA-04): each with a way to remove it, and one to add, which says which devices remind. */
function Reminders({
  reminders,
  error,
  onChange,
}: {
  reminders: number[];
  error: string | undefined;
  onChange: (reminders: number[]) => void;
}) {
  const id = useId();
  const choices = REMINDER_CHOICES.filter((minutes) => !reminders.includes(minutes));
  return (
    <fieldset className="event-reminders">
      <legend>Reminders</legend>
      {reminders.length === 0 ? null : (
        <ul>
          {reminders.map((minutes) => (
            <li key={minutes}>
              <span>{reminderText(minutes)}</span>{' '}
              <button
                type="button"
                className="button-quiet"
                aria-label={`Remove the reminder ${reminderText(minutes).toLowerCase()}`}
                onClick={() => {
                  onChange(reminders.filter((each) => each !== minutes));
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="field">
        <label htmlFor={id}>Add a reminder</label>
        <select
          id={id}
          value=""
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={[`${id}-notice`, ...(error === undefined ? [] : [`${id}-error`])].join(' ')}
          onChange={(event) => {
            const minutes = Number(event.target.value);
            onChange([...reminders, minutes].sort((a, b) => a - b));
          }}
        >
          <option value="" disabled>
            Choose when
          </option>
          {choices.map((minutes) => (
            <option key={minutes} value={minutes}>
              {reminderText(minutes)}
            </option>
          ))}
        </select>
      </div>
      {error === undefined ? null : (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
      <p id={`${id}-notice`} className="field-hint">
        {REMINDER_NOTICE}
      </p>
    </fieldset>
  );
}

/**
 * The repeat (the owner's decision of 2026-12-09): every N days, weeks on chosen days, months on the start's day of the
 * month, or years, ending never, on a day, or after N times. A rule the form cannot show stays as "Custom repeat".
 */
function Repeat({
  fields,
  firstDay,
  error,
  onChange,
}: {
  fields: RepeatFields;
  firstDay: string;
  error: string | undefined;
  onChange: (fields: RepeatFields) => void;
}) {
  const id = useId();
  const invalid = {
    'aria-invalid': error === undefined ? undefined : true,
    'aria-describedby': error === undefined ? undefined : `${id}-error`,
  } as const;
  const change = (changed: Partial<RepeatFields>) => {
    onChange({ ...fields, ...changed });
  };
  const frequency = fields.frequency === 'none' || fields.frequency === 'custom' ? null : fields.frequency;
  const repeats = frequency !== null;
  return (
    <fieldset className="event-repeat">
      <legend>Repeat</legend>
      <div className="field">
        <label htmlFor={`${id}-frequency`}>Repeats</label>
        <select
          id={`${id}-frequency`}
          value={fields.frequency}
          {...(repeats ? {} : invalid)}
          onChange={(event) => {
            const frequency = event.target.value as RepeatFields['frequency'];
            change({
              frequency,
              ...(frequency === 'weekly' && fields.weekdays.length === 0 ? { weekdays: [weekdayOf(firstDay)] } : {}),
            });
          }}
        >
          <option value="none">Does not repeat</option>
          {fields.frequency === 'custom' ? <option value="custom">Custom repeat</option> : null}
          {(Object.keys(FREQUENCY_LABELS) as RepeatFrequency[]).map((frequency) => (
            <option key={frequency} value={frequency}>
              {FREQUENCY_LABELS[frequency]}
            </option>
          ))}
        </select>
      </div>
      {frequency === null ? null : (
        <>
          <div className="field">
            <label htmlFor={`${id}-interval`}>Every</label>
            <input
              id={`${id}-interval`}
              value={fields.interval}
              inputMode="numeric"
              autoComplete="off"
              {...invalid}
              onChange={(event) => {
                change({ interval: event.target.value });
              }}
            />
            <span className="field-unit">{UNITS[frequency]}</span>
          </div>
          {fields.frequency !== 'weekly' ? null : (
            <fieldset className="task-repeat-choices">
              <legend>Days of the week</legend>
              {WEEKDAYS.map((day) => (
                <label key={day}>
                  <input
                    type="checkbox"
                    checked={fields.weekdays.includes(day)}
                    {...invalid}
                    onChange={(event) => {
                      const on = event.target.checked;
                      change({
                        weekdays: WEEKDAYS.filter((each) => (each === day ? on : fields.weekdays.includes(each))),
                      });
                    }}
                  />
                  {WEEKDAY_LABELS[day]}
                </label>
              ))}
            </fieldset>
          )}
          {fields.frequency !== 'monthly' ? null : (
            <p className="field-hint">{`On day ${String(Number(firstDay.slice(8)))} of each month.`}</p>
          )}
          <fieldset className="task-repeat-choices">
            <legend>Ends</legend>
            {(
              [
                ['never', 'Never'],
                ['on', 'On'],
                ['after', 'After'],
              ] as const
            ).map(([ends, label]) => (
              <label key={ends}>
                <input
                  type="radio"
                  name={`${id}-ends`}
                  checked={fields.ends === ends}
                  onChange={() => {
                    change({ ends });
                  }}
                />
                {label}
              </label>
            ))}
          </fieldset>
          {fields.ends !== 'on' ? null : (
            <div className="field">
              <label htmlFor={`${id}-until`}>Last day</label>
              <input
                id={`${id}-until`}
                type="date"
                value={fields.until}
                {...invalid}
                onChange={(event) => {
                  change({ until: event.target.value });
                }}
              />
            </div>
          )}
          {fields.ends !== 'after' ? null : (
            <div className="field">
              <label htmlFor={`${id}-count`}>Times</label>
              <input
                id={`${id}-count`}
                value={fields.count}
                inputMode="numeric"
                autoComplete="off"
                {...invalid}
                onChange={(event) => {
                  change({ count: event.target.value });
                }}
              />
            </div>
          )}
        </>
      )}
      {error === undefined ? null : (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** "This occurrence or the whole series" (AF-03), over the dialog, until answered or cancelled. */
function Question({
  title,
  description,
  hint,
  thisDisabled,
  onAnswer,
  onCancel,
}: {
  title: string;
  description: string;
  hint?: string;
  thisDisabled: boolean;
  onAnswer: (scope: 'this' | 'series') => void;
  onCancel: () => void;
}) {
  const id = useId();
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      className="shell-dialog event-question"
    >
      <h3 id={`${id}-title`}>{title}</h3>
      <p id={`${id}-description`}>{description}</p>
      {hint === undefined ? null : <p className="field-hint">{hint}</p>}
      <div className="shell-dialog-actions">
        <button
          type="button"
          disabled={thisDisabled}
          onClick={() => {
            onAnswer('this');
          }}
        >
          This occurrence
        </button>
        <button
          type="button"
          onClick={() => {
            onAnswer('series');
          }}
        >
          The whole series
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** The form of the event or occurrence open, filled from it. */
function EventForm({ store, open }: { store: StoreApi<EventFormState>; open: EventFormOpen }) {
  const saving = useStore(store, (state) => state.saving);
  const problem = useStore(store, (state) => state.problem);
  const save = useStore(store, (state) => state.save);
  const remove = useStore(store, (state) => state.remove);
  const close = useStore(store, (state) => state.close);
  const [values, setValues] = useState(open.values);
  const [repeat, setRepeat] = useState(() => repeatFieldsOf(open.values.repeat));
  const [asking, setAsking] = useState<'save' | 'delete' | null>(null);
  const errorOf = (...fields: EventField[]) => {
    const field = problem?.field ?? null;
    return field !== null && fields.includes(field) ? problem?.message : undefined;
  };
  const change = (changed: Partial<EventFormValues>) => {
    setValues((current) => ({ ...current, ...changed }));
  };
  const submitted = (): EventFormValues => ({ ...values, repeat: repeatOf(repeat) });
  const firstDay = values.allDay ? values.date : values.start.slice(0, 10);
  const repeatChanged = JSON.stringify(repeatOf(repeat)) !== JSON.stringify(open.values.repeat);
  const occurrence = open.occurrence !== null;

  let question: ReactNode = null;
  if (asking === 'save') {
    question = (
      <Question
        title="Change this occurrence or the whole series?"
        description="This occurrence keeps its own title, times, place, notes and reminders from now on. The whole series changes every occurrence."
        {...(repeatChanged ? { hint: 'A change to the repeat is the whole series’.' } : {})}
        thisDisabled={repeatChanged}
        onAnswer={(scope) => {
          setAsking(null);
          void save(submitted(), scope);
        }}
        onCancel={() => {
          setAsking(null);
        }}
      />
    );
  } else if (asking === 'delete') {
    question = (
      <Question
        title="Delete this occurrence or the whole series?"
        description="This occurrence is skipped. The whole series goes to the Trash, its reminders with it."
        thisDisabled={false}
        onAnswer={(scope) => {
          setAsking(null);
          void remove(scope);
        }}
        onCancel={() => {
          setAsking(null);
        }}
      />
    );
  }

  return (
    <>
      {open.repeatText === null ? null : (
        <p className="event-repeat-now">
          {open.repeatText === 'Custom repeat'
            ? 'Custom repeat: set in another app, and kept as it is.'
            : `Repeats ${open.repeatText.charAt(0).toLowerCase()}${open.repeatText.slice(1)}.`}
        </p>
      )}
      {problem?.field === null ? <p role="alert">{problem.message}</p> : null}
      <form
        aria-label="Event"
        className="task-form event-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (occurrence) {
            setAsking('save');
          } else {
            void save(submitted(), 'series');
          }
        }}
      >
        <EventInput
          label="Title"
          value={values.title}
          error={errorOf('title')}
          onChange={(title) => {
            change({ title });
          }}
        />
        <label className="event-all-day">
          <input
            type="checkbox"
            checked={values.allDay}
            onChange={(event) => {
              const allDay = event.target.checked;
              change(allDay ? { allDay, date: values.start.slice(0, 10) } : { allDay });
            }}
          />
          All day
        </label>
        {values.allDay ? (
          <EventInput
            label="Date"
            type="date"
            value={values.date}
            error={errorOf('date')}
            onChange={(date) => {
              change({ date });
            }}
          />
        ) : (
          <>
            <EventInput
              label="Start"
              type="datetime-local"
              value={values.start}
              error={errorOf('start', 'date')}
              onChange={(start) => {
                change({ start });
              }}
            />
            <EventInput
              label="End"
              type="datetime-local"
              value={values.end}
              error={errorOf('end')}
              onChange={(end) => {
                change({ end });
              }}
            />
          </>
        )}
        <EventInput
          label="Place"
          value={values.place}
          error={errorOf('place')}
          onChange={(place) => {
            change({ place });
          }}
        />
        <EventInput
          label="Notes"
          type="textarea"
          value={values.notes}
          error={errorOf('notes')}
          onChange={(notes) => {
            change({ notes });
          }}
        />
        <Reminders
          reminders={values.reminders}
          error={errorOf('reminders')}
          onChange={(reminders) => {
            change({ reminders });
          }}
        />
        <Repeat fields={repeat} firstDay={firstDay} error={errorOf('repeat')} onChange={setRepeat} />
        <div className="shell-dialog-actions">
          <button type="submit" disabled={saving}>
            Save
          </button>
          {open.eventId === null ? null : (
            <button
              type="button"
              className="button-danger"
              disabled={saving}
              onClick={() => {
                if (occurrence) {
                  setAsking('delete');
                } else {
                  void remove('series');
                }
              }}
            >
              Delete
            </button>
          )}
          <button type="button" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
      {question}
    </>
  );
}

/**
 * The event's dialog (UC-41): its form (step 1), saved (step 2), each refusal under its field (AF-01); Delete, which puts
 * it in the Trash (AF-02); and for an occurrence of a repeating event, the question "this occurrence or the whole series"
 * before saving or deleting (AF-03). Nothing shows while nothing is open.
 */
export function EventDialog({ store }: { store: StoreApi<EventFormState> }) {
  const open = useStore(store, (state) => state.open);
  const gone = useStore(store, (state) => state.gone);
  const close = useStore(store, (state) => state.close);
  if (open === null && !gone) {
    return null;
  }
  const eventId = open?.eventId ?? null;
  const name = open === null || eventId === null ? 'New event' : `Event ${open.values.title}`;
  return (
    <div role="dialog" aria-modal="true" aria-label={gone ? 'Event' : name} className="shell-dialog event-dialog">
      <h2>{open === null ? 'Event' : open.eventId === null ? 'New event' : 'Edit event'}</h2>
      {open === null ? (
        <>
          <p>This event is no longer there: it was deleted, here or on another device.</p>
          <div className="shell-dialog-actions">
            <button type="button" onClick={close}>
              Close
            </button>
          </div>
        </>
      ) : (
        <EventForm
          key={`${open.eventId ?? 'new'}:${open.occurrence ?? ''}:${open.values.start}:${String(open.values.allDay)}`}
          store={store}
          open={open}
        />
      )}
    </div>
  );
}
