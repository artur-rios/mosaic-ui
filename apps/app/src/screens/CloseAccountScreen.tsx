import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { CloseAccountProblem, CloseAccountState } from '../stores/close-account-store';
import { Field } from './Field';
import { ACCOUNT_PATH, SIGN_IN_PATH } from './paths';

export { CLOSE_ACCOUNT_PATH } from './paths';

function describeProblem(problem: CloseAccountProblem): string {
  switch (problem.kind) {
    case 'reauthentication':
      return problem.message;
    case 'agent-device':
      return 'An agent device cannot close the account. Use a full device.';
    case 'email-unknown':
      return "Mosaic does not know this account's email yet. Sign in again, then close the account. Nothing was deleted.";
    case 'too-many-attempts':
      return `Too many attempts. Wait ${String(problem.retryAfterSeconds)} seconds and try again. Nothing was deleted.`;
    case 'unavailable':
      return 'The account cannot be closed right now. Nothing was deleted. Try again later.';
    case 'offline':
      return 'Closing the account needs a connection to the server, and this device cannot reach it. Nothing was deleted.';
    case 'not-signed-in':
      return 'This device is not signed in. Sign in to close the account.';
    case 'no-server':
      return 'This app has no server to close the account on.';
  }
}

/** Step 1: what closing deletes, and what stays. */
function Explanation() {
  return (
    <div className="close-account-explanation">
      <p>Closing the account deletes everything Mosaic&apos;s server keeps for it, at once:</p>
      <ul>
        <li>your name and email as Mosaic keeps them;</li>
        <li>your items, their history and their keys;</li>
        <li>your devices, their sessions and their pairings;</li>
        <li>your subscription, which is cancelled.</li>
      </ul>
      <p>What stays:</p>
      <ul>
        <li>the vault folders on your devices, as plain files you can still open;</li>
        <li>your sign-in identity, which other apps may use.</li>
      </ul>
      <p>
        <strong>This cannot be undone.</strong> Every device of the account is signed out, and forgets its keys.
      </p>
    </div>
  );
}

/** Step 2 and AF-02: the last question before anything is sent. */
function Confirmation({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="close-account-confirm-title"
      aria-describedby="close-account-confirm-description"
      className="shell-dialog"
    >
      <h2 id="close-account-confirm-title">Close the account for good?</h2>
      <p id="close-account-confirm-description">
        Everything Mosaic&apos;s server keeps for the account is deleted, and cannot be brought back.
      </p>
      <div className="shell-dialog-actions">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="button-danger" onClick={onConfirm}>
          Close the account
        </button>
      </div>
    </div>
  );
}

/**
 * Closing the account (UC-08): what is deleted and what stays (step 1), the re-authentication with the password and
 * its code, or with Google, and the confirmation (step 2); cancelling deletes nothing (AF-02), and a failure says why
 * nothing was deleted (AF-01, AF-03), or that closing needs a connection (AF-04). Once closed, the device holds
 * nothing of the account and shows the sign-in screen (step 5). The password and the code live in this screen only,
 * until they are sent.
 */
export function CloseAccountScreen({ store }: { store: StoreApi<CloseAccountState> }) {
  const status = useStore(store, (state) => state.status);
  const { ask, cancel, closeWithPassword, answerChallenge, closeWithGoogle } = store.getState();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const googleOffered = useStore(store, (state) => state.googleOffered);

  if (status.state === 'closed') {
    return <Navigate to={SIGN_IN_PATH} replace />;
  }
  const busy = status.state === 'closing' || status.state === 'waiting-for-google';
  const problem = status.state === 'idle' || status.state === 'challenge' ? status.problem : null;

  return (
    <section className="screen-steps" aria-labelledby="close-account-heading">
      <h1 id="close-account-heading">Close the account</h1>
      <Explanation />
      {problem === null ? null : <p role="alert">{describeProblem(problem)}</p>}
      {status.state === 'challenge' ? (
        <form
          aria-label="Two-factor code"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void answerChallenge(code).then(() => {
              setCode('');
            });
          }}
        >
          <p>
            Enter the code from{' '}
            {status.methods.includes('Email') ? 'your authenticator app or your email' : 'your authenticator app'}, or
            one of your recovery codes.
          </p>
          <Field
            label="Code"
            type="text"
            inputMode="text"
            autoComplete="one-time-code"
            value={code}
            error={undefined}
            onChange={setCode}
          />
          <button type="submit" className="button-danger" disabled={code.trim() === ''}>
            Close the account
          </button>
        </form>
      ) : (
        <form
          aria-label="Confirm with your password"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            ask('password');
          }}
        >
          <Field
            label="Password"
            type="password"
            autoComplete="current-password"
            value={password}
            error={undefined}
            onChange={setPassword}
          />
          <button type="submit" disabled={busy || password === ''}>
            Close the account
          </button>
          {googleOffered ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                ask('google');
              }}
            >
              Confirm with Google and close the account
            </button>
          ) : null}
        </form>
      )}
      {busy ? (
        <p role="status" aria-live="polite">
          {status.state === 'waiting-for-google' ? 'Waiting for Google…' : 'Closing the account…'}
        </p>
      ) : null}
      <p>
        <Link
          to={ACCOUNT_PATH}
          onClick={() => {
            cancel();
          }}
        >
          Keep the account
        </Link>
      </p>
      {status.state === 'confirming' ? (
        <Confirmation
          onCancel={cancel}
          onConfirm={() => {
            if (status.method === 'google') {
              void closeWithGoogle();
              return;
            }
            const typed = password;
            setPassword('');
            void closeWithPassword(typed);
          }}
        />
      ) : null}
    </section>
  );
}
