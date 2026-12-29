import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { uploadSize, type UploadAgainProblem, type UploadAgainState } from '../stores/upload-again-store';
import { Field } from './Field';
import { VAULT_HOME_PATH, PLANS_PATH, UNLOCK_VAULT_PATH } from './paths';

const PASSPHRASE_WARNING =
  'If you forget the passphrase and lose the recovery key, nobody can open the vault again: not you, and not Mosaic.';

/**
 * What uploading the vault again does, said before anything is confirmed (UC-76): the old recovery key stops working, the
 * new one is shown once, and the other devices catch up by themselves.
 */
export const UPLOAD_AGAIN_WARNINGS: readonly string[] = [
  'The vault goes up under a passphrase you choose now, with a new recovery key. The old recovery key stops working.',
  'The new recovery key is shown only once: save it before the upload starts.',
  'Your other devices catch up by themselves at their next sync, each with what it has that this one does not. Agent devices are given their projects again from a full device.',
];

export function describeUploadAgainProblem(problem: UploadAgainProblem): string {
  switch (problem.kind) {
    case 'passphrase-empty':
      return 'Choose a vault passphrase.';
    case 'passphrase-mismatch':
      return 'The two passphrases are not the same. Type it again.';
    case 'subscription-required':
      return 'Uploading the vault again needs a subscription. Subscribe again first.';
    case 'not-deleted':
      return 'The server holds this vault: there is nothing to upload again.';
    case 'uploaded-elsewhere':
      return 'Another device uploaded the vault again first. This device syncs with it instead.';
    case 'offline':
      return 'This device cannot reach the server. Nothing was sent. Try again once it is back.';
    case 'blocked':
      return problem.reason === 'agent'
        ? 'An agent device cannot upload the vault. Upload it from a full device.'
        : 'Unlock the vault first.';
    case 'refused':
      return problem.message;
  }
}

function Problem({ problem }: { problem: UploadAgainProblem }) {
  return (
    <div role="alert">
      <p>{describeUploadAgainProblem(problem)}</p>
      {problem.kind === 'subscription-required' ? <Link to={PLANS_PATH}>See plans</Link> : null}
      {problem.kind === 'blocked' && problem.reason === 'locked' ? (
        <Link to={UNLOCK_VAULT_PATH}>Unlock the vault</Link>
      ) : null}
    </div>
  );
}

/** What goes up, the warnings, and the passphrase, twice: entries kept in this screen only, until they are used. */
function ChoosePassphrase({
  items,
  bytes,
  problem,
  busy,
  onChoose,
}: {
  items: number;
  bytes: number;
  problem: UploadAgainProblem | null;
  busy: boolean;
  onChoose: (passphrase: string, repeated: string) => void;
}) {
  const [passphrase, setPassphrase] = useState('');
  const [repeated, setRepeated] = useState('');
  const passphraseProblem = problem?.kind === 'passphrase-empty' ? describeUploadAgainProblem(problem) : undefined;
  const repeatedProblem = problem?.kind === 'passphrase-mismatch' ? describeUploadAgainProblem(problem) : undefined;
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
      <p>This device uploads the vault from what it holds: {uploadSize(items, bytes)}.</p>
      <ul className="vault-warning">
        {UPLOAD_AGAIN_WARNINGS.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>
      <p className="vault-warning">
        <strong>{PASSPHRASE_WARNING}</strong>
      </p>
      {otherProblem ? <Problem problem={problem} /> : null}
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
        Create the new recovery key
      </button>
    </form>
  );
}

/** The new recovery key, shown once, and the confirmation that it was saved, which starts the upload. */
function SaveRecoveryKey({ recoveryKey, onConfirm }: { recoveryKey: string; onConfirm: () => void }) {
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
      <h2>Your new recovery key</h2>
      <p>
        Write it down or keep it in a password manager now: Mosaic shows it only this once. The old recovery key stops
        working once the vault is uploaded.
      </p>
      <p className="recovery-key">
        <code aria-label="Recovery key">{recoveryKey}</code>
      </p>
      <p className="vault-warning">
        <strong>{PASSPHRASE_WARNING}</strong>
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
          I saved the recovery key somewhere safe
        </label>
      </div>
      <button type="submit" disabled={!saved}>
        Upload the vault again
      </button>
    </form>
  );
}

/**
 * Uploading the vault again after the server deleted it (UC-76), from a full device that holds it, once subscribed
 * again: the warnings, a passphrase, the new recovery key shown once, then the items going up.
 */
export function UploadAgainScreen({ store }: { store: StoreApi<UploadAgainState> }) {
  const status = useStore(store, (state) => state.status);
  const check = useStore(store, (state) => state.check);
  const choose = useStore(store, (state) => state.choose);
  const confirm = useStore(store, (state) => state.confirm);

  useEffect(() => {
    void check();
  }, [check]);

  let body;
  switch (status.state) {
    case 'idle':
    case 'checking':
      body = (
        <p role="status" className="state-note">
          Checking the vault on the server…
        </p>
      );
      break;
    case 'unable':
      body = <Problem problem={status.problem} />;
      break;
    case 'ready':
    case 'preparing':
      body = (
        <ChoosePassphrase
          items={status.items}
          bytes={status.bytes}
          problem={status.state === 'ready' ? status.problem : null}
          busy={status.state === 'preparing'}
          onChoose={(passphrase, repeated) => {
            void choose(passphrase, repeated);
          }}
        />
      );
      break;
    case 'confirming':
      body = (
        <SaveRecoveryKey
          recoveryKey={status.recoveryKey}
          onConfirm={() => {
            void confirm();
          }}
        />
      );
      break;
    case 'uploading':
      body = (
        <p role="status">
          Uploading the vault: {String(status.done)} of {String(status.total)}.
        </p>
      );
      break;
    case 'done':
      body = (
        <div role="status">
          <p>
            The vault is on the server again ({status.items === 1 ? '1 item' : `${String(status.items)} items`}). Your
            other devices catch up by themselves.
          </p>
          <Link to={VAULT_HOME_PATH}>Back to the vault</Link>
        </div>
      );
      break;
    case 'failed':
      body = (
        <>
          <Problem problem={status.problem} />
          <p>What went up stays there. Syncing sends the rest.</p>
        </>
      );
      break;
  }

  return (
    <section className="screen-steps" aria-labelledby="upload-again-heading">
      <h1 id="upload-again-heading">Upload the vault again</h1>
      {body}
    </section>
  );
}
