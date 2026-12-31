import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { ChangePassphraseProblem, ChangePassphraseState } from '../stores/change-passphrase-store';
import { Field } from './Field';
import { ACCOUNT_PATH, SIGN_IN_PATH, UNLOCK_VAULT_PATH } from './paths';

const WARNING =
  'Mosaic cannot recover your vault for you. If you lose both the vault passphrase and the recovery key, ' +
  'nobody can open the vault again: not you, and not Mosaic.';

function describeProblem(problem: ChangePassphraseProblem): string {
  switch (problem.kind) {
    case 'current-empty':
      return 'Enter the current vault passphrase.';
    case 'passphrase-wrong':
      return 'This is not the current vault passphrase. Nothing changed.';
    case 'passphrase-empty':
      return 'Choose a new vault passphrase.';
    case 'passphrase-mismatch':
      return 'The two new passphrases are not the same. Type it again.';
    case 'offline':
      return 'Changing the vault passphrase needs a connection to the server, and this device cannot reach it. Nothing changed.';
    case 'changed-elsewhere':
      return 'The vault passphrase was changed on another device meanwhile. Nothing changed here: enter the current passphrase again.';
    case 'locked':
      return 'This device does not hold the vault key, so it cannot change the passphrase. Nothing changed.';
    case 'no-vault':
      return 'This account has no vault yet. Nothing changed.';
    case 'agent-device':
      return 'An agent device cannot change the vault passphrase. Use a full device. Nothing changed.';
    case 'not-signed-in':
      return 'This device is not signed in. Nothing changed.';
    case 'unreadable':
      return "The vault's passphrase envelope on the server is not one this version of Mosaic can open. Update Mosaic. Nothing changed.";
    case 'too-many-attempts':
      return `Too many changes. Wait ${String(problem.retryAfterSeconds)} seconds and try again. Nothing changed.`;
    case 'unavailable':
      return 'The vault passphrase cannot be changed right now. Nothing changed. Try again later.';
    case 'no-server':
      return 'This app has no server to change the vault passphrase on.';
  }
}

/** Where a problem leads, when another screen settles it. */
function NextStep({ problem }: { problem: ChangePassphraseProblem }) {
  switch (problem.kind) {
    case 'locked':
      return (
        <>
          {' '}
          <Link to={UNLOCK_VAULT_PATH}>Unlock the vault</Link>
        </>
      );
    case 'not-signed-in':
      return (
        <>
          {' '}
          <Link to={SIGN_IN_PATH}>Sign in</Link>
        </>
      );
    default:
      return null;
  }
}

const FIELD_OF: Partial<Record<ChangePassphraseProblem['kind'], 'current' | 'next' | 'repeated'>> = {
  'current-empty': 'current',
  'passphrase-wrong': 'current',
  'passphrase-empty': 'next',
  'passphrase-mismatch': 'repeated',
};

/** Step 1: the current passphrase and the new one twice. They live in this screen only, until they are used. */
function EnterPassphrases({
  problem,
  busy,
  onChange,
}: {
  problem: ChangePassphraseProblem | null;
  busy: boolean;
  onChange: (current: string, next: string, repeated: string) => void;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeated, setRepeated] = useState('');
  const field = problem === null ? undefined : FIELD_OF[problem.kind];
  const errorFor = (name: 'current' | 'next' | 'repeated') =>
    problem !== null && field === name ? describeProblem(problem) : undefined;
  return (
    <form
      aria-label="Change the vault passphrase"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const typed = [current, next, repeated] as const;
        setCurrent('');
        setNext('');
        setRepeated('');
        onChange(...typed);
      }}
    >
      <p>
        The new passphrase opens the vault on a new device from now on. Your devices keep their keys, and nothing in the
        vault is encrypted again: only the envelope that holds the vault key changes, on this device, and the
        passphrases never leave it.
      </p>
      <p className="vault-warning">
        <strong>{WARNING}</strong>
      </p>
      {problem !== null && field === undefined ? (
        <p role="alert">
          {describeProblem(problem)}
          <NextStep problem={problem} />
        </p>
      ) : null}
      <Field
        label="Current vault passphrase"
        type="password"
        autoComplete="current-password"
        value={current}
        error={errorFor('current')}
        onChange={setCurrent}
      />
      <Field
        label="New vault passphrase"
        type="password"
        autoComplete="new-password"
        value={next}
        error={errorFor('next')}
        onChange={setNext}
      />
      <Field
        label="Repeat the new vault passphrase"
        type="password"
        autoComplete="new-password"
        value={repeated}
        error={errorFor('repeated')}
        onChange={setRepeated}
      />
      <button type="submit" disabled={busy}>
        Change the passphrase
      </button>
    </form>
  );
}

/**
 * Changing the vault passphrase (UC-12), from the account screen: the current passphrase and the new one twice (step
 * 1), the progress while the current one is checked and the new key derived on the device (steps 2-4), and the result
 * (step 5). A wrong current passphrase (AF-01), a new one empty or typed differently (AF-02), and an unreachable server
 * (AF-03) say so, and nothing changes.
 */
export function ChangePassphraseScreen({ store }: { store: StoreApi<ChangePassphraseState> }) {
  const status = useStore(store, (current) => current.status);
  const change = useStore(store, (current) => current.change);
  const reset = useStore(store, (current) => current.reset);

  useEffect(() => {
    reset();
  }, [reset]);

  return (
    <section className="screen-steps screen-card" aria-labelledby="change-passphrase-heading">
      <h1 id="change-passphrase-heading">Change the vault passphrase</h1>
      {status.state === 'changed' ? (
        <>
          <p role="status">
            The vault passphrase changed on every device. Your devices keep their keys, so none of them asks for it: use
            the new passphrase to unlock the vault on a new device.
          </p>
          <p className="vault-warning">
            <strong>{WARNING}</strong>
          </p>
          <p>
            <Link to={ACCOUNT_PATH}>Back to your account</Link>
          </p>
        </>
      ) : (
        <EnterPassphrases
          problem={status.state === 'entering' ? status.problem : null}
          busy={status.state === 'changing'}
          onChange={(current, next, repeated) => {
            void change(current, next, repeated);
          }}
        />
      )}
      {status.state === 'changing' ? (
        <p role="status" aria-live="polite">
          Changing the vault passphrase… This takes a moment.
        </p>
      ) : null}
    </section>
  );
}
