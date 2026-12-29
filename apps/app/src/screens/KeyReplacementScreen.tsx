import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { KeyReplacementProblem, KeyReplacementState, KeyReplacementStatus } from '../stores/key-replacement-store';
import { Field } from './Field';
import { CHANGE_PASSPHRASE_PATH, UNLOCK_VAULT_PATH } from './paths';

const WARNING =
  'Mosaic cannot recover your vault for you. If you lose both the vault passphrase and the recovery key, ' +
  'nobody can open the vault again: not you, and not Mosaic.';

function describeProblem(problem: KeyReplacementProblem): string {
  switch (problem.kind) {
    case 'passphrase-wrong':
      return 'This is not the vault passphrase. Nothing was replaced.';
    case 'passphrase-empty':
      return 'Enter the vault passphrase.';
    case 'paused':
      return 'The key replacement paused: this device cannot reach the vault now. What it did is kept, and it goes on when the connection returns.';
    case 'held':
      return `${problem.name ?? 'Another device'} is replacing the keys now. This device takes the new keys when it is done.`;
    case 'retiring':
      return "Another device's change still uses an old key. It is re-encrypted, and the old key retired, at the next run.";
    case 'agent-device':
      return 'An agent device does not replace keys. Use a full device.';
    case 'locked':
      return 'Unlock the vault on this device first: only a full device holding the vault key replaces keys.';
    case 'not-signed-in':
      return 'This device is not signed in. Sign in to replace the keys.';
    case 'unavailable':
      return 'The keys cannot be replaced right now. Try again later.';
  }
}

/** Step 2: the vault passphrase, which opens the vault's envelope before a new vault key is made. */
function PassphraseForm({
  problem,
  onStart,
}: {
  problem: KeyReplacementProblem | null;
  onStart: (passphrase: string) => void;
}) {
  const [passphrase, setPassphrase] = useState('');
  const fieldProblem = problem?.kind === 'passphrase-wrong' || problem?.kind === 'passphrase-empty';
  return (
    <form
      aria-label="Replace the keys"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const typed = passphrase;
        setPassphrase('');
        onStart(typed);
      }}
    >
      <p>
        The vault key changes, and with it the recovery key: you get a new one to save. The vault passphrase stays the
        same.
      </p>
      {problem !== null && !fieldProblem ? <p role="alert">{describeProblem(problem)}</p> : null}
      <Field
        label="Vault passphrase"
        type="password"
        autoComplete="current-password"
        value={passphrase}
        error={problem !== null && fieldProblem ? describeProblem(problem) : undefined}
        onChange={setPassphrase}
      />
      <button type="submit">Replace the keys</button>
    </form>
  );
}

/** Step 2 and AF-03: the new recovery key, shown once, and the confirmation that it was saved. */
function SaveRecoveryKey({
  recoveryKey,
  onConfirm,
  onCancel,
}: {
  recoveryKey: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [saved, setSaved] = useState(false);
  return (
    <form
      aria-label="Save the new recovery key"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onConfirm();
      }}
    >
      <h2>Your new recovery key</h2>
      <p>
        Write it down or keep it in a password manager now: Mosaic shows it only this once. Once the keys are replaced,
        the old recovery key no longer opens the vault.
      </p>
      <p className="recovery-key">
        <code aria-label="Recovery key">{recoveryKey}</code>
      </p>
      <p className="vault-warning">
        <strong>{WARNING}</strong>
      </p>
      <div className="field">
        <label>
          <input
            type="checkbox"
            checked={saved}
            onChange={(event) => {
              setSaved(event.target.checked);
            }}
          />{' '}
          I saved the new recovery key somewhere safe
        </label>
      </div>
      <button type="submit" disabled={!saved}>
        Replace the keys
      </button>
      <button type="button" onClick={onCancel}>
        Not now
      </button>
    </form>
  );
}

const STEPS = { storing: 'Storing the new keys', 're-encrypting': 'Re-encrypting', retiring: 'Retiring the old keys' };

function Progress({ status }: { status: Extract<KeyReplacementStatus, { state: 'replacing' }> }) {
  const { progress } = status;
  return (
    <p role="status">
      {progress === null
        ? 'Replacing the keys…'
        : progress.total === 0
          ? `${STEPS[progress.step]}…`
          : `${STEPS[progress.step]}: ${String(progress.done)} of ${String(progress.total)}…`}
    </p>
  );
}

/**
 * Replacing the keys a removed device held (UC-59): what is due, the vault passphrase when the vault key is (step 2),
 * the new recovery key shown once (AF-03: nothing happens without its confirmation), the progress (step 4), and the
 * offer to change the passphrase and the account password once done (FR-VK-22).
 */
export function KeyReplacementScreen({
  store,
  account,
}: {
  store: StoreApi<KeyReplacementState>;
  /** Whether the vault is on a server account, whose password the User may also change. */
  account: boolean;
}) {
  const status = useStore(store, (state) => state.status);
  const check = useStore(store, (state) => state.check);
  const start = useStore(store, (state) => state.start);
  const confirmSaved = useStore(store, (state) => state.confirmSaved);
  const discard = useStore(store, (state) => state.discard);
  const resume = useStore(store, (state) => state.resume);

  useEffect(() => {
    if (status.state === 'idle' || status.state === 'none') {
      void check();
    }
    // Checked when the screen opens; what follows is the store's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [check]);

  return (
    <section className="screen-steps" aria-labelledby="key-replacement-heading">
      <h1 id="key-replacement-heading">Replace the keys</h1>
      {status.state === 'idle' || status.state === 'checking' ? (
        <p role="status" className="state-note">
          Reading the keys due…
        </p>
      ) : null}
      {status.state === 'none' ? <p className="state-note">No keys are due to be replaced.</p> : null}
      {status.state === 'due' ? (
        <>
          <p>
            {status.vaultKey
              ? "A full device was removed: it held the vault's keys. Replace them, so that what changes from now on is encrypted with keys it never had."
              : "An agent device was removed: it held its projects' keys. Replace them, so that what changes from now on is encrypted with keys it never had."}
          </p>
          {status.needsPassphrase ? (
            <PassphraseForm
              problem={status.problem}
              onStart={(passphrase) => {
                void start(passphrase);
              }}
            />
          ) : (
            <>
              {status.problem === null ? null : (
                <p role="alert">
                  {describeProblem(status.problem)}
                  {status.problem.kind === 'locked' ? (
                    <>
                      {' '}
                      <Link to={UNLOCK_VAULT_PATH}>Unlock the vault</Link>
                    </>
                  ) : null}
                </p>
              )}
              <button
                type="button"
                className="button-primary"
                onClick={() => {
                  void resume();
                }}
              >
                Replace now
              </button>
            </>
          )}
        </>
      ) : null}
      {status.state === 'preparing' ? <p role="status">Making the new vault key…</p> : null}
      {status.state === 'saving-recovery-key' ? (
        <SaveRecoveryKey
          recoveryKey={status.recoveryKey}
          onConfirm={() => {
            void confirmSaved();
          }}
          onCancel={() => {
            void discard();
          }}
        />
      ) : null}
      {status.state === 'replacing' ? <Progress status={status} /> : null}
      {status.state === 'replaced' ? (
        <div role="status">
          <p>
            {status.elsewhere
              ? 'Another device replaced the keys first. This device took the new ones.'
              : 'The keys are replaced: the removed device cannot open what changes from now on.'}
          </p>
          {status.vaultKey ? (
            <p>
              If the removed device may have known the vault passphrase, also{' '}
              <Link to={CHANGE_PASSPHRASE_PATH}>Change the vault passphrase</Link>.
            </p>
          ) : null}
          {account ? (
            <p>If the device was lost or stolen, also change your account password, so it cannot sign in again.</p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
