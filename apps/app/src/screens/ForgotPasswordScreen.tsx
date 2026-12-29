import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { PasswordResetProblem, PasswordResetState } from '../stores/password-reset-store';
import { Field } from './Field';
import { SIGN_IN_PATH } from './paths';

export { FORGOT_PASSWORD_PATH } from './paths';

/** UC-04 AF-03 and AF-04, for both steps of a reset. */
export function describePasswordResetProblem(problem: PasswordResetProblem): string {
  switch (problem.kind) {
    case 'too-many-attempts':
      return `Too many attempts. Wait ${problem.retryAfterSeconds} seconds and try again.`;
    case 'unavailable':
      return 'Password reset is unavailable right now. Try again later.';
  }
}

export const NO_SERVER_TO_RESET = 'This app has no server to reset a password with.';

/** What the server's owner is told (UC-77): Heimdall emails the link, to its own page, not Mosaic's. */
export const OWNER_RESET_REQUESTED =
  "If this is the owner's email, Heimdall is emailing a link to its own page: set the new password there. The vault passphrase does not change.";

export interface ForgotPasswordScreenProps {
  store: StoreApi<PasswordResetState>;
}

/**
 * Asking for a link to reset a forgotten password (UC-04 steps 1–2): the email, then the server's answer, which is
 * the same whether or not the address has an account, so the screen says only that a link may be on its way.
 */
export function ForgotPasswordScreen({ store }: ForgotPasswordScreenProps) {
  const recovery = useStore(store, (state) => state.recovery);
  const request = useStore(store, (state) => state.request);
  const openRecovery = useStore(store, (state) => state.openRecovery);
  const [email, setEmail] = useState('');
  const [owner, setOwner] = useState(false);

  useEffect(() => {
    openRecovery();
  }, [openRecovery]);

  return (
    <section className="screen-steps forgot-password">
      <h1>Forgot your password?</h1>
      {recovery.state === 'no-server' ? <p role="alert">{NO_SERVER_TO_RESET}</p> : null}
      {recovery.state === 'requested' ? (
        <>
          <p role="status" aria-live="polite">
            {recovery.owner === true
              ? OWNER_RESET_REQUESTED
              : 'If this email has a Mosaic account, a link to reset its password is on its way. Open it to choose a new password.'}
          </p>
          <Link to={SIGN_IN_PATH}>Back to sign in</Link>
        </>
      ) : null}
      {recovery.state === 'form' ? (
        <form
          className="sign-in-form"
          aria-label="Ask for a reset link"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void (owner ? request(email, { owner: true }) : request(email));
          }}
        >
          <p>Enter the email you sign in with, and we will email you a link to choose a new password.</p>
          <Field
            label="Email"
            type="email"
            autoComplete="email"
            value={email}
            error={recovery.fieldErrors.email}
            onChange={setEmail}
          />
          <label className="checkbox">
            <input
              type="checkbox"
              checked={owner}
              onChange={(event) => {
                setOwner(event.target.checked);
              }}
            />
            I am the server&apos;s owner
          </label>
          {recovery.problem === null ? null : <p role="alert">{describePasswordResetProblem(recovery.problem)}</p>}
          <button type="submit" disabled={recovery.submitting}>
            {recovery.submitting ? 'Sending…' : 'Email me a link'}
          </button>
        </form>
      ) : null}
    </section>
  );
}
