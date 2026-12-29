import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { PasswordResetState } from '../stores/password-reset-store';
import { Field } from './Field';
import { describePasswordResetProblem, NO_SERVER_TO_RESET } from './ForgotPasswordScreen';
import { FORGOT_PASSWORD_PATH, SIGN_IN_PATH } from './paths';

export { RESET_PASSWORD_PATH } from './paths';

export interface ResetPasswordScreenProps {
  store: StoreApi<PasswordResetState>;
}

/**
 * Where Heimdall's password-reset email leads (UC-04 steps 3–5, FR-AC-07, IR-18): `/reset-password?token=…` on the
 * web version, and the same route in the installed apps through their deep links. It asks for the new password, sets
 * it with the link's token, then says the vault passphrase did not change and offers to sign in.
 */
export function ResetPasswordScreen({ store }: ResetPasswordScreenProps) {
  const [params] = useSearchParams();
  const token = params.get('token');
  const reset = useStore(store, (state) => state.reset);
  const openLink = useStore(store, (state) => state.openLink);
  const submit = useStore(store, (state) => state.submit);
  const [password, setPassword] = useState('');

  useEffect(() => {
    openLink(token);
  }, [openLink, token]);

  return (
    <section className="screen-steps reset-password">
      <h1>Reset your password</h1>
      {reset.state === 'no-server' ? <p role="alert">{NO_SERVER_TO_RESET}</p> : null}
      {reset.state === 'link-unusable' ? (
        <>
          <p role="alert">This link no longer works: it may have expired or been used already.</p>
          <Link to={FORGOT_PASSWORD_PATH}>Ask for a new link</Link>
        </>
      ) : null}
      {reset.state === 'changed' ? (
        <>
          <p role="status" aria-live="polite">
            Your password has changed. Your vault passphrase has not: unlock your vault with it as before.
          </p>
          <Link to={SIGN_IN_PATH}>Sign in with your new password</Link>
        </>
      ) : null}
      {reset.state === 'form' ? (
        <form
          className="sign-in-form"
          aria-label="Choose a new password"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit(password);
          }}
        >
          <p>Choose a new password for signing in. Your vault passphrase stays as it is.</p>
          <Field
            label="New password"
            type="password"
            autoComplete="new-password"
            value={password}
            error={reset.fieldErrors.password}
            onChange={setPassword}
          />
          {reset.problem === null ? null : <p role="alert">{describePasswordResetProblem(reset.problem)}</p>}
          <button type="submit" disabled={reset.submitting}>
            {reset.submitting ? 'Setting the password…' : 'Set the new password'}
          </button>
        </form>
      ) : null}
    </section>
  );
}
