import { useEffect, useId, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { RegistrationProblem, RegistrationState } from '../stores/registration-store';
import { PrivacyNotice } from './PrivacyNotice';

/** Where a registered device goes next: creating the vault (UC-09). */
export const VAULT_SETUP_PATH = '/vault/new';

function describeProblem(problem: RegistrationProblem, action: 'check' | 'register'): string {
  switch (problem.kind) {
    case 'already-registered':
      return 'This email already has a Mosaic account. Sign in instead.';
    case 'too-many-attempts':
      return `Too many attempts. Wait ${problem.retryAfterSeconds} seconds and try again.`;
    case 'unavailable':
      return action === 'check'
        ? 'Your invitation cannot be checked right now. Try again later.'
        : 'Registration is unavailable right now. Try again later.';
  }
}

interface FieldProps {
  label: string;
  type: 'text' | 'email' | 'password';
  autoComplete: string;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}

function Field({ label, type, autoComplete, value, error, onChange }: FieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type={type}
        autoComplete={autoComplete}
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

interface RegistrationFormProps {
  store: StoreApi<RegistrationState>;
}

function RegistrationFormView({ store }: RegistrationFormProps) {
  const status = useStore(store, (state) => state.status);
  const submit = useStore(store, (state) => state.submit);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [accepted, setAccepted] = useState(false);

  if (status.state !== 'form') {
    return null;
  }
  const { submitting, fieldErrors, problem } = status;

  return (
    <form
      className="registration"
      aria-label="Register"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit({ name, email, password, privacyNoticeAccepted: accepted });
      }}
    >
      <Field label="Name" type="text" autoComplete="name" value={name} error={fieldErrors.name} onChange={setName} />
      <Field
        label="Email"
        type="email"
        autoComplete="email"
        value={email}
        error={fieldErrors.email}
        onChange={setEmail}
      />
      <Field
        label="Password"
        type="password"
        autoComplete="new-password"
        value={password}
        error={fieldErrors.password}
        onChange={setPassword}
      />
      <PrivacyNotice />
      <label className="checkbox">
        <input
          type="checkbox"
          checked={accepted}
          onChange={(event) => {
            setAccepted(event.target.checked);
          }}
        />
        I have read and accept the privacy notice
      </label>
      {problem === null ? null : <p role="alert">{describeProblem(problem, 'register')}</p>}
      <button type="submit" disabled={!accepted || submitting}>
        {submitting ? 'Creating your account…' : 'Create account'}
      </button>
    </form>
  );
}

export interface InvitationScreenProps {
  store: StoreApi<RegistrationState>;
}

/**
 * Where Heimdall's invitation email leads (UC-01, IR-18): `/invitation?code=…` on the web version, and the same
 * route in the installed apps through their deep links. It checks the code, then offers the registration form
 * with the privacy notice.
 */
export function InvitationScreen({ store }: InvitationScreenProps) {
  const [params] = useSearchParams();
  const code = params.get('code');
  const status = useStore(store, (state) => state.status);
  const check = useStore(store, (state) => state.check);

  useEffect(() => {
    void check(code);
  }, [check, code]);

  if (status.state === 'registered') {
    return <Navigate to={VAULT_SETUP_PATH} replace />;
  }

  return (
    <section className="invitation">
      <h1>You are invited to Mosaic</h1>
      {status.state === 'checking' ? (
        <p role="status" aria-live="polite">
          Checking your invitation…
        </p>
      ) : null}
      {status.state === 'no-server' ? <p role="alert">This app has no server to register with.</p> : null}
      {status.state === 'invitation-unusable' ? (
        <p role="alert">
          This invitation cannot be used: it may have expired, been used or been withdrawn. Ask the person who invited
          you for a new one.
        </p>
      ) : null}
      {status.state === 'check-failed' ? (
        <>
          <p role="alert">{describeProblem(status.problem, 'check')}</p>
          <button type="button" onClick={() => void check(code)}>
            Try again
          </button>
        </>
      ) : null}
      <RegistrationFormView store={store} />
    </section>
  );
}
