import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { VaultRecoveryProblem, VaultRecoveryState } from '../stores/vault-recovery-store';
import { Field } from './Field';
import { PAIR_DEVICE_PATH, SIGN_IN_PATH, UNLOCK_VAULT_PATH, VAULT_HOME_PATH } from './paths';

const WARNING =
  'Mosaic cannot recover your vault for you. If you lose both the vault passphrase and the recovery key, ' +
  'nobody can open the vault again: not you, and not Mosaic.';

function describeProblem(problem: VaultRecoveryProblem): string {
  switch (problem.kind) {
    case 'recovery-key-empty':
      return 'Enter the recovery key.';
    case 'recovery-key-invalid':
      return 'This is not a recovery key: it has 32 letters and digits, in eight groups of four.';
    case 'recovery-key-wrong':
      return 'This recovery key does not open the vault. Check it and try again: it is the one shown when the vault was created. Without the vault passphrase or its recovery key, the vault cannot be recovered, by you or by Mosaic.';
    case 'passphrase-empty':
      return 'Choose a new vault passphrase.';
    case 'passphrase-mismatch':
      return 'The two new passphrases are not the same. Type it again.';
    case 'offline':
      return 'Recovering the vault needs a connection to the server, and this device cannot reach it. Nothing changed.';
    case 'changed-elsewhere':
      return 'The vault passphrase was changed on another device meanwhile. Nothing changed: recover the vault again, or unlock it with the passphrase now current.';
    case 'not-kept':
      return "The new vault passphrase is set, but this device could not keep the vault's keys. Unlock the vault with the new passphrase.";
    case 'no-vault':
      return 'This account has no vault yet. Nothing changed.';
    case 'vault-deleted':
      return 'The server deleted this vault after its subscription ended. Upload it again from a device that holds it, and this device joins it; without one, closing the account starts over.';
    case 'agent-device':
      return "An agent device cannot recover the vault. It receives only its projects' keys, through pairing.";
    case 'not-signed-in':
      return 'This device is not signed in. Nothing changed.';
    case 'unreadable':
      return "The vault's keys on the server are not ones this version of Mosaic can open. Update Mosaic. Nothing changed.";
    case 'personal-key-unknown':
      return "The vault's keys on the server do not say which one is the personal key, and Mosaic does not guess. Nothing changed: pair this device from another one instead.";
    case 'too-many-attempts':
      return `Too many changes. Wait ${String(problem.retryAfterSeconds)} seconds and try again. Nothing changed.`;
    case 'unavailable':
      return 'The vault cannot be recovered right now. Nothing changed. Try again later.';
    case 'no-server':
      return 'This app has no server to recover the vault from.';
  }
}

/** Where a problem leads, when another screen settles it. */
function NextStep({ problem }: { problem: VaultRecoveryProblem }) {
  switch (problem.kind) {
    case 'not-kept':
      return (
        <>
          {' '}
          <Link to={UNLOCK_VAULT_PATH}>Unlock the vault</Link>
        </>
      );
    case 'personal-key-unknown':
      return (
        <>
          {' '}
          <Link to={PAIR_DEVICE_PATH}>Pair from another device</Link>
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

const FIELD_OF: Partial<Record<VaultRecoveryProblem['kind'], 'recoveryKey' | 'next' | 'repeated'>> = {
  'recovery-key-empty': 'recoveryKey',
  'recovery-key-invalid': 'recoveryKey',
  'recovery-key-wrong': 'recoveryKey',
  'passphrase-empty': 'next',
  'passphrase-mismatch': 'repeated',
};

/** Steps 1 and 3: the recovery key and the new passphrase twice. They live in this screen only, until they are used. */
function EnterRecovery({
  problem,
  busy,
  onRecover,
}: {
  problem: VaultRecoveryProblem | null;
  busy: boolean;
  onRecover: (recoveryKey: string, next: string, repeated: string) => void;
}) {
  const [recoveryKey, setRecoveryKey] = useState('');
  const [next, setNext] = useState('');
  const [repeated, setRepeated] = useState('');
  const field = problem === null ? undefined : FIELD_OF[problem.kind];
  const errorFor = (name: 'recoveryKey' | 'next' | 'repeated') =>
    problem !== null && field === name ? describeProblem(problem) : undefined;
  return (
    <form
      aria-label="Recover the vault"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const typed = [recoveryKey, next, repeated] as const;
        setRecoveryKey('');
        setNext('');
        setRepeated('');
        onRecover(...typed);
      }}
    >
      <p>
        Enter the recovery key shown when the vault was created: 32 letters and digits in groups of four. Case, spaces
        and hyphens do not matter. It opens the vault on this device, and then a new passphrase replaces the one you
        forgot. The recovery key and the passphrase never leave this device.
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
        label="Recovery key"
        type="text"
        autoComplete="off"
        spellCheck={false}
        value={recoveryKey}
        error={errorFor('recoveryKey')}
        onChange={setRecoveryKey}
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
        Recover the vault
      </button>
    </form>
  );
}

/**
 * Recovering the vault when its passphrase is forgotten (UC-13), from the unlock screen: the recovery key and a new
 * passphrase twice (steps 1 and 3), the progress while the recovery envelope is opened and the new key derived on the
 * device (steps 2-3), then the reminder to keep the recovery key safe and the vault's home (step 4). A recovery key
 * that is not one, or does not open the vault, says so and repeats that the vault cannot be recovered without the
 * passphrase or the recovery key (AF-01); a new passphrase empty or typed differently asks again (AF-02); an unreachable
 * server says recovery needs a connection (AF-03). Nothing changes unless the new passphrase is set.
 */
export function RecoverVaultScreen({ store }: { store: StoreApi<VaultRecoveryState> }) {
  const status = useStore(store, (current) => current.status);
  const recover = useStore(store, (current) => current.recover);
  const reset = useStore(store, (current) => current.reset);

  useEffect(() => {
    reset();
  }, [reset]);

  return (
    <section className="screen-steps screen-card" aria-labelledby="recover-vault-heading">
      <h1 id="recover-vault-heading">Recover your vault</h1>
      {status.state === 'recovered' ? (
        <>
          <p role="status">
            Your vault is recovered: this device holds its keys, and the new passphrase unlocks it on a new device.
          </p>
          <p>
            Keep your recovery key safe: it did not change, and it still opens the vault if you forget the passphrase
            again.
          </p>
          <p className="vault-warning">
            <strong>{WARNING}</strong>
          </p>
          <p>
            <Link to={VAULT_HOME_PATH}>Go to your vault</Link>
          </p>
        </>
      ) : (
        <>
          <EnterRecovery
            problem={status.state === 'entering' ? status.problem : null}
            busy={status.state === 'recovering'}
            onRecover={(recoveryKey, next, repeated) => {
              void recover(recoveryKey, next, repeated);
            }}
          />
          {status.state === 'entering' ? (
            <p>
              Remembered the passphrase? <Link to={UNLOCK_VAULT_PATH}>Unlock with the passphrase</Link>
            </p>
          ) : null}
        </>
      )}
      {status.state === 'recovering' ? (
        <p role="status" aria-live="polite">
          Recovering the vault… This takes a moment.
        </p>
      ) : null}
    </section>
  );
}
