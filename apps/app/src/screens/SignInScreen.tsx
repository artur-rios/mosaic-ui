import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { GoogleSignInState } from '../stores/google-sign-in-store';
import type { SignInProblem, SignInState } from '../stores/sign-in-store';
import { Field } from './Field';
import { GoogleSignIn } from './GoogleSignIn';
import { FORGOT_PASSWORD_PATH, PAIR_DEVICE_PATH, SIGN_IN_PATH, UNLOCK_VAULT_PATH, VAULT_SETUP_PATH } from './paths';
import { PublicPagesLinks } from './PublicPageScreen';

export { SIGN_IN_PATH, UNLOCK_VAULT_PATH } from './paths';

function describeProblem(problem: SignInProblem): string {
  switch (problem.kind) {
    case 'credentials-wrong':
      return 'The email or password is wrong.';
    case 'challenge-expired':
      return 'This sign-in has expired. Sign in again.';
    case 'code-wrong':
      return 'The code is wrong or was already used.';
    case 'too-many-attempts':
      return `Too many attempts. Wait ${problem.retryAfterSeconds} seconds and try again.`;
    case 'unavailable':
      return 'Sign-in is unavailable right now. Try again later.';
  }
}

interface FormProps {
  store: StoreApi<SignInState>;
  /**
   * Whether the form offers the configured server's password reset and pairing: not where it signs in to another
   * server, as moving the vault does (UC-55).
   */
  links?: boolean;
  /** Told when signing in as the server's owner is chosen or not, so Google is offered only when it is not. */
  onOwnerChange?: (owner: boolean) => void;
}

/** Step 1: the email and the password. The password lives in this form only, until it is sent. */
export function CredentialsForm({ store, links = true, onOwnerChange }: FormProps) {
  const status = useStore(store, (state) => state.status);
  const submit = useStore(store, (state) => state.submit);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [owner, setOwner] = useState(false);

  if (status.state !== 'credentials') {
    return null;
  }
  const { submitting, fieldErrors, problem } = status;

  return (
    <form
      className="sign-in-form"
      aria-label="Sign in"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit(owner ? { email, password, owner: true } : { email, password });
      }}
    >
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
        autoComplete="current-password"
        value={password}
        error={fieldErrors.password}
        onChange={setPassword}
      />
      {links ? (
        // The owner's sign-in (UC-77) is chosen, never a fallback of a User's that failed.
        <label className="checkbox">
          <input
            type="checkbox"
            checked={owner}
            onChange={(event) => {
              setOwner(event.target.checked);
              onOwnerChange?.(event.target.checked);
            }}
          />
          Sign in as the server&apos;s owner
        </label>
      ) : null}
      {problem === null ? null : <p role="alert">{describeProblem(problem)}</p>}
      <button type="submit" disabled={submitting}>
        {submitting ? 'Signing in…' : 'Sign in'}
      </button>
      {links ? (
        <>
          <Link to={FORGOT_PASSWORD_PATH}>Forgot your password?</Link>
          <p>
            Already using Mosaic on another device? <Link to={PAIR_DEVICE_PATH}>Pair with another device</Link>
          </p>
        </>
      ) : null}
    </form>
  );
}

/** AF-01: the code from the authenticator app or the email, or one of the recovery codes. */
export function ChallengeForm({ store }: FormProps) {
  const status = useStore(store, (state) => state.status);
  const verify = useStore(store, (state) => state.verify);
  const resend = useStore(store, (state) => state.resend);
  const restart = useStore(store, (state) => state.restart);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);

  if (status.state !== 'challenge') {
    return null;
  }
  const { methods, submitting, fieldErrors, problem, codeResent } = status;
  const byEmail = methods.includes('Email');
  const byApp = methods.includes('App');
  const where =
    byApp && byEmail
      ? 'your authenticator app or the email we just sent'
      : byEmail
        ? 'the email we just sent'
        : 'your authenticator app';

  return (
    <form
      className="sign-in-form"
      aria-label="Two-factor code"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void verify({ code, recovery });
      }}
    >
      <p>{recovery ? 'Enter one of the recovery codes you saved.' : `Enter the code from ${where}.`}</p>
      <Field
        label={recovery ? 'Recovery code' : 'Code'}
        type="text"
        autoComplete="one-time-code"
        inputMode={recovery ? 'text' : 'numeric'}
        value={code}
        error={fieldErrors.code}
        onChange={setCode}
      />
      <label className="checkbox">
        <input
          type="checkbox"
          checked={recovery}
          onChange={(event) => {
            setRecovery(event.target.checked);
          }}
        />
        Use a recovery code
      </label>
      {problem === null ? null : <p role="alert">{describeProblem(problem)}</p>}
      {codeResent ? (
        <p role="status" aria-live="polite">
          If this sign-in is still waiting for a code, a new one is on its way to your email.
        </p>
      ) : null}
      <button type="submit" disabled={submitting}>
        {submitting ? 'Verifying…' : 'Verify'}
      </button>
      {byEmail ? (
        <button type="button" disabled={submitting} onClick={() => void resend()}>
          Email me a new code
        </button>
      ) : null}
      <button type="button" disabled={submitting} onClick={restart}>
        Start over
      </button>
    </form>
  );
}

export interface SignInScreenProps {
  store: StoreApi<SignInState>;
  /** Signing in with Google instead (UC-03), where the app offers it. */
  google?: StoreApi<GoogleSignInState>;
}

/**
 * Signing in with a password (UC-02): the email and the password, then Heimdall's two-factor challenge when it asks
 * for one, then on to the vault: creating it (UC-09) when the account has none, unlocking it (UC-10) when it has.
 * Signing in with Google (UC-03) is offered beside the password where the app has a Google client for its platform.
 */
export function SignInScreen({ store, google }: SignInScreenProps) {
  const status = useStore(store, (state) => state.status);
  const [owner, setOwner] = useState(false);

  if (status.state === 'signed-in') {
    return <Navigate to={status.hasVault ? UNLOCK_VAULT_PATH : VAULT_SETUP_PATH} replace />;
  }

  return (
    <section className="screen-steps sign-in">
      <h1>Sign in to Mosaic</h1>
      {status.state === 'no-server' ? <p role="alert">This app has no server to sign in to.</p> : null}
      <CredentialsForm store={store} onOwnerChange={setOwner} />
      {/* The server's owner signs in with a password only: no Google path (UC-77). */}
      {google === undefined || status.state !== 'credentials' || owner ? null : (
        <GoogleSignIn store={google} invitationCode={null} returnTo={SIGN_IN_PATH} />
      )}
      <ChallengeForm store={store} />
      <PublicPagesLinks />
    </section>
  );
}
