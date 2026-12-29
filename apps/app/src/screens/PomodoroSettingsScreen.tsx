import { POMODORO_SETTING_FIELDS, POMODORO_SETTING_RANGES, type PomodoroSettingField } from '@mosaic/core';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { PomodoroSettingsForm, PomodoroSettingsState } from '../stores/pomodoro-settings-store';
import { POMODORO_PATH } from './paths';

/** Each setting's label and what it counts. */
const FIELDS: Readonly<Record<PomodoroSettingField, { label: string; unit: string }>> = {
  focusMinutes: { label: 'Focus length', unit: 'Minutes' },
  shortBreakMinutes: { label: 'Short break', unit: 'Minutes' },
  longBreakMinutes: { label: 'Long break', unit: 'Minutes' },
  sessionsBeforeLongBreak: { label: 'Sessions before a long break', unit: 'Focus sessions' },
};

const LOAD_PROBLEMS = {
  locked: "The vault's keys are not on this device: unlock the vault to see the Pomodoro settings.",
  unavailable: 'The Pomodoro settings cannot be read right now. Try again.',
};

const SAID: Readonly<Record<PomodoroSettingField, string>> = {
  focusMinutes: 'the focus length',
  shortBreakMinutes: 'the short break',
  longBreakMinutes: 'the long break',
  sessionsBeforeLongBreak: 'the sessions before a long break',
};

/** What a save said: what it changed, or that nothing was to change. */
export function describeSaved(changed: readonly PomodoroSettingField[]): string {
  if (changed.length === 0) {
    return 'Nothing to save: the settings already say so.';
  }
  const names = changed.map((field) => SAID[field]);
  const what = names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
  return `Saved ${what}. Every device takes them for its next session; a session on keeps its end.`;
}

/** A setting's field: its label, the value typed, its range as a hint, and why it was refused (AF-01). */
function SettingField({
  field,
  value,
  error,
  inputRef,
  onChange,
}: {
  field: PomodoroSettingField;
  value: string;
  error: string | undefined;
  inputRef: (input: HTMLInputElement | null) => void;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const { label, unit } = FIELDS[field];
  const { min, max } = POMODORO_SETTING_RANGES[field];
  const described = [...(error === undefined ? [] : [`${id}-error`]), `${id}-hint`];
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        ref={inputRef}
        value={value}
        inputMode="numeric"
        autoComplete="off"
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={described.join(' ')}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {error === undefined ? null : (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
      <p id={`${id}-hint`} className="field-hint">
        {`${unit}, from ${String(min)} to ${String(max)}.`}
      </p>
    </div>
  );
}

/**
 * The Pomodoro settings (UC-49, FR-PO-09), from the Pomodoro view: the focus length, the short and long breaks' and the
 * focus sessions before a long break, the vault's own, 25, 5, 15 and 4 until changed (step 1). Save checks and saves
 * them (step 2): a value that is no whole number from 1 to its most says why under its field, which takes the focus,
 * and nothing is saved (AF-01). Every device takes them for its next session; a session on keeps its end (AF-02). A
 * change made on another device shows after the sync that brings it, in the fields the User has not typed in.
 */
export function PomodoroSettingsScreen({ store }: { store: StoreApi<PomodoroSettingsState> }) {
  const available = useStore(store, (state) => state.available);
  const settings = useStore(store, (state) => state.settings);
  const loadProblem = useStore(store, (state) => state.loadProblem);
  const saving = useStore(store, (state) => state.saving);
  const problems = useStore(store, (state) => state.problems);
  const saveProblem = useStore(store, (state) => state.saveProblem);
  const saved = useStore(store, (state) => state.saved);
  const load = useStore(store, (state) => state.load);
  const save = useStore(store, (state) => state.save);
  const edit = useStore(store, (state) => state.edit);
  const [typed, setTyped] = useState<Partial<PomodoroSettingsForm>>({});
  const inputs = useRef(new Map<PomodoroSettingField, HTMLInputElement>());

  useEffect(() => {
    edit();
    void load();
  }, [edit, load]);

  const heading = <h1 id="pomodoro-settings-heading">Pomodoro settings</h1>;
  if (!available) {
    return (
      <section aria-labelledby="pomodoro-settings-heading" className="screen-steps pomodoro-settings">
        {heading}
        <p className="state-note">The Pomodoro settings need the vault: sign in and unlock it first.</p>
      </section>
    );
  }
  if (settings === null) {
    return (
      <section aria-labelledby="pomodoro-settings-heading" className="screen-steps pomodoro-settings">
        {heading}
        {loadProblem === null ? null : <p role="alert">{LOAD_PROBLEMS[loadProblem]}</p>}
      </section>
    );
  }
  const form = Object.fromEntries(
    POMODORO_SETTING_FIELDS.map((field) => [field, typed[field] ?? String(settings[field])]),
  ) as PomodoroSettingsForm;
  return (
    <section aria-labelledby="pomodoro-settings-heading" className="screen-steps pomodoro-settings">
      {heading}
      <p>
        These settings are the vault&apos;s: every device takes them for the next session it starts, and a session on
        keeps its end.
      </p>
      <form
        aria-label="Pomodoro settings"
        className="task-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save(form).then((done) => {
            if (done) {
              setTyped({});
              return;
            }
            const refused = POMODORO_SETTING_FIELDS.find((field) => store.getState().problems[field] !== undefined);
            if (refused !== undefined) {
              inputs.current.get(refused)?.focus();
            }
          });
        }}
      >
        {POMODORO_SETTING_FIELDS.map((field) => (
          <SettingField
            key={field}
            field={field}
            value={form[field]}
            error={problems[field]}
            inputRef={(input) => {
              if (input === null) {
                inputs.current.delete(field);
              } else {
                inputs.current.set(field, input);
              }
            }}
            onChange={(value) => {
              edit();
              setTyped((current) => ({ ...current, [field]: value }));
            }}
          />
        ))}
        <div className="project-form-actions">
          <button type="submit" disabled={saving}>
            Save
          </button>
        </div>
        {saveProblem === null ? null : <p role="alert">{saveProblem}</p>}
        {saved === null ? null : <p role="status">{describeSaved(saved)}</p>}
      </form>
      <p>
        <Link to={POMODORO_PATH}>Back to Pomodoro</Link>
      </p>
    </section>
  );
}
