import { useId } from 'react';

export interface FieldProps {
  label: string;
  type: 'text' | 'email' | 'password';
  /** A hint for the keyboard: `numeric` for a code read from an authenticator app or an email. */
  inputMode?: 'text' | 'numeric';
  autoComplete: string;
  /** False for what is not words, such as a recovery key: no spelling marks, and nothing sent to a spelling service. */
  spellCheck?: boolean;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}

/** A labelled input that says its own error, which assistive technology reads with it. */
export function Field({ label, type, autoComplete, spellCheck, inputMode, value, error, onChange }: FieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type={type}
        autoComplete={autoComplete}
        inputMode={inputMode}
        spellCheck={spellCheck}
        value={value}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : errorId}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {error === undefined ? null : (
        <p id={errorId} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}
