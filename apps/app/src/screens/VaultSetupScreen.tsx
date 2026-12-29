import { folderUnreachableText } from '@mosaic/core';
import { useState } from 'react';
import { Navigate } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { VaultSetupProblem, VaultSetupState } from '../stores/vault-setup-store';
import { Field } from './Field';
import { UNLOCK_VAULT_PATH } from './paths';

export { VAULT_SETUP_PATH } from './paths';

/** What the unlock screen is told when the vault was not created here after all (AF-03). */
export interface UnlockReason {
  reason: 'exists' | 'not-kept';
}

const WARNING =
  'Mosaic cannot recover your vault for you. If you lose both the vault passphrase and the recovery key, ' +
  'nobody can open the vault again: not you, and not Mosaic.';

function describeProblem(problem: VaultSetupProblem): string {
  switch (problem.kind) {
    case 'passphrase-empty':
      return 'Choose a vault passphrase.';
    case 'passphrase-mismatch':
      return 'The two passphrases are not the same. Type it again.';
    case 'folder-unreachable':
      return folderUnreachableText(problem.reason);
    case 'offline':
      return 'Turning on sync needs a connection to the server, and this device cannot reach it. Nothing was sent.';
    case 'agent-device':
      return 'An agent device cannot create the vault. Use a full device.';
    case 'vault-deleted':
      return 'The server deleted this vault after its subscription ended, so no new one is made over it. Upload it again from a device that holds it, and this device joins it; without one, closing the account starts over.';
    case 'not-signed-in':
      return 'This device is not signed in. Sign in to turn on sync.';
    case 'unavailable':
      return 'The vault cannot be created right now. Try again later.';
    case 'no-server':
      return 'This app has no server to keep the vault on.';
  }
}

/** Step 1: the passphrase, twice, and the warning. The two entries live in this screen only, until they are used. */
function ChoosePassphrase({
  problem,
  busy,
  onChoose,
}: {
  problem: VaultSetupProblem | null;
  busy: boolean;
  onChoose: (passphrase: string, repeated: string) => void;
}) {
  const [passphrase, setPassphrase] = useState('');
  const [repeated, setRepeated] = useState('');
  const passphraseProblem = problem?.kind === 'passphrase-empty' ? describeProblem(problem) : undefined;
  const repeatedProblem = problem?.kind === 'passphrase-mismatch' ? describeProblem(problem) : undefined;
  const otherProblem = problem !== null && passphraseProblem === undefined && repeatedProblem === undefined;
  return (
    <form
      aria-label="Choose the vault passphrase"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const chosen = [passphrase, repeated] as const;
        setPassphrase('');
        setRepeated('');
        onChoose(...chosen);
      }}
    >
      <p>
        The vault passphrase encrypts your vault before anything leaves this device. It is not your account password,
        and Mosaic never receives it.
      </p>
      <p className="vault-warning">
        <strong>{WARNING}</strong>
      </p>
      {otherProblem ? <p role="alert">{describeProblem(problem)}</p> : null}
      <Field
        label="Vault passphrase"
        type="password"
        autoComplete="new-password"
        value={passphrase}
        error={passphraseProblem}
        onChange={setPassphrase}
      />
      <Field
        label="Repeat the vault passphrase"
        type="password"
        autoComplete="new-password"
        value={repeated}
        error={repeatedProblem}
        onChange={setRepeated}
      />
      <button type="submit" disabled={busy}>
        Create the vault&apos;s keys
      </button>
    </form>
  );
}

/** Step 3 and AF-02: the recovery key, shown once, and the confirmation that it was saved. */
function SaveRecoveryKey({
  recoveryKey,
  problem,
  busy,
  onConfirm,
  onCancel,
}: {
  recoveryKey: string;
  problem: VaultSetupProblem | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [saved, setSaved] = useState(false);
  return (
    <form
      aria-label="Save the recovery key"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onConfirm();
      }}
    >
      <h2>Your recovery key</h2>
      <p>
        Write it down or keep it in a password manager now: Mosaic shows it only this once. It opens the vault if you
        forget the passphrase.
      </p>
      <p className="recovery-key">
        <code aria-label="Recovery key">{recoveryKey}</code>
      </p>
      <p className="vault-warning">
        <strong>{WARNING}</strong>
      </p>
      {problem === null ? null : <p role="alert">{describeProblem(problem)}</p>}
      <div className="field">
        <label>
          <input
            type="checkbox"
            checked={saved}
            disabled={busy}
            onChange={(event) => {
              setSaved(event.target.checked);
            }}
          />{' '}
          I saved the recovery key somewhere safe
        </label>
      </div>
      <button type="submit" disabled={busy || !saved}>
        Turn on sync
      </button>
      <button type="button" disabled={busy} onClick={onCancel}>
        Not now
      </button>
    </form>
  );
}

/**
 * Creating the vault's keys (UC-09), where registering or signing in leads when the account has no vault: the
 * passphrase twice with the warning (step 1, AF-01), the recovery key shown once with the same warning and the
 * confirmation that it was saved (step 3); not confirming creates nothing (AF-02). Once confirmed, the keys go to the
 * server and into secure storage (steps 4-5). A vault another device created meanwhile is unlocked instead (AF-03),
 * and an unreachable server says the vault needs a connection (AF-05).
 */
export function VaultSetupScreen({ store }: { store: StoreApi<VaultSetupState> }) {
  const status = useStore(store, (state) => state.status);
  const { choose, confirm, cancel } = store.getState();

  if (status.state === 'unlock') {
    const state: UnlockReason = { reason: status.reason };
    return <Navigate to={UNLOCK_VAULT_PATH} replace state={state} />;
  }

  return (
    <section className="screen-steps screen-card" aria-labelledby="vault-setup-heading">
      <h1 id="vault-setup-heading">{status.state === 'created' ? 'Your vault is ready' : 'Create your vault'}</h1>
      {status.state === 'choosing' || status.state === 'preparing' ? (
        <ChoosePassphrase
          problem={status.state === 'choosing' ? status.problem : null}
          busy={status.state === 'preparing'}
          onChoose={(passphrase, repeated) => {
            void choose(passphrase, repeated);
          }}
        />
      ) : null}
      {status.state === 'preparing' ? (
        <p role="status" aria-live="polite">
          Creating the vault&apos;s keys…
        </p>
      ) : null}
      {status.state === 'confirming' || status.state === 'storing' ? (
        <SaveRecoveryKey
          recoveryKey={status.recoveryKey}
          problem={status.state === 'confirming' ? status.problem : null}
          busy={status.state === 'storing'}
          onConfirm={() => {
            void confirm();
          }}
          onCancel={() => {
            void cancel();
          }}
        />
      ) : null}
      {status.state === 'storing' ? (
        <p role="status" aria-live="polite">
          Storing the vault&apos;s keys…
        </p>
      ) : null}
      {status.state === 'created' ? (
        <p role="status">
          The vault&apos;s keys are stored on the server, encrypted, and on this device. Syncing your items is not
          available in this version yet.
        </p>
      ) : null}
    </section>
  );
}
