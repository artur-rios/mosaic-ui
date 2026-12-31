import { folderUnreachableText } from '@mosaic/core';
import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { VaultUnlockProblem, VaultUnlockState } from '../stores/vault-unlock-store';
import { Field } from './Field';
import { PAIR_DEVICE_PATH, RECOVER_VAULT_PATH, VAULT_HOME_PATH, VAULT_SETUP_PATH } from './paths';
import type { UnlockReason } from './VaultSetupScreen';

function isUnlockReason(state: unknown): state is UnlockReason {
  return typeof state === 'object' && state !== null && 'reason' in state;
}

function describeProblem(problem: VaultUnlockProblem): string {
  switch (problem.kind) {
    case 'passphrase-empty':
      return 'Enter the vault passphrase.';
    case 'passphrase-wrong':
      return 'This passphrase does not open the vault. Check it and try again, or use the recovery key.';
    case 'folder-unreachable':
      return folderUnreachableText(problem.reason);
    case 'offline':
      return 'Unlocking the vault on this device the first time needs a connection to the server, and this device cannot reach it.';
    case 'no-vault':
      return 'There is no vault here yet.';
    case 'vault-deleted':
      return 'The server deleted this vault after its subscription ended. Upload it again from a device that holds it, and this device joins it; without one, closing the account starts over.';
    case 'agent-device':
      return "An agent device cannot unlock the vault. It receives only its projects' keys, through pairing.";
    case 'not-signed-in':
      return 'This device is not signed in. Sign in to unlock the vault.';
    case 'unreadable':
      return "The vault's keys on the server are not ones this version of Mosaic can open. Update Mosaic, or pair this device from another one.";
    case 'personal-key-unknown':
      return "The vault's keys on the server do not say which one is the personal key, and Mosaic does not guess. Pair this device from another one instead.";
    case 'unavailable':
      return 'The vault cannot be unlocked right now. Try again later.';
    case 'no-server':
      return 'This app has no server to unlock the vault from.';
  }
}

/** Step 2: the passphrase, once. It lives in this screen only, until it is used. */
function EnterPassphrase({
  problem,
  busy,
  onUnlock,
}: {
  problem: VaultUnlockProblem | null;
  busy: boolean;
  onUnlock: (passphrase: string) => void;
}) {
  const [passphrase, setPassphrase] = useState('');
  const fieldProblem =
    problem?.kind === 'passphrase-empty' || problem?.kind === 'passphrase-wrong' ? describeProblem(problem) : undefined;
  const otherProblem = problem !== null && fieldProblem === undefined;
  return (
    <form
      aria-label="Unlock the vault"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const typed = passphrase;
        setPassphrase('');
        onUnlock(typed);
      }}
    >
      <p>
        Enter the vault passphrase chosen when the vault was created. It is not your account password, and it never
        leaves this device: this device asks for it only this once.
      </p>
      {otherProblem ? (
        <p role="alert">
          {describeProblem(problem)}
          {problem.kind === 'no-vault' ? (
            <>
              {' '}
              <Link to={VAULT_SETUP_PATH}>Create the vault</Link>
            </>
          ) : null}
        </p>
      ) : null}
      <Field
        label="Vault passphrase"
        type="password"
        autoComplete="current-password"
        value={passphrase}
        error={fieldProblem}
        onChange={setPassphrase}
      />
      <button type="submit" disabled={busy}>
        Unlock
      </button>
    </form>
  );
}

/**
 * Unlocking the vault on this device (UC-10), where signing in leads when the account has a vault, and where creating
 * one leads when another device created it meanwhile (UC-09 AF-03): the passphrase once (step 2), the progress while the
 * keys are derived and unwrapped on the device (step 3), then the vault's home. The recovery key is offered for a
 * forgotten passphrase, and a wrong passphrase says to use it (AF-01, UC-13); pairing from another device is offered instead (AF-02, UC-11), and an unreachable
 * server says unlocking needs a connection the first time (AF-04). A device that already holds the keys goes straight
 * on to the vault (FR-VK-08).
 */
export function UnlockVaultScreen({ store }: { store: StoreApi<VaultUnlockState> }) {
  const { state } = useLocation() as { state: unknown };
  const reason = isUnlockReason(state) ? state.reason : null;
  const status = useStore(store, (current) => current.status);
  const check = useStore(store, (current) => current.check);
  const unlock = useStore(store, (current) => current.unlock);

  useEffect(() => {
    void check();
  }, [check]);

  if (status.state === 'unlocked') {
    return <Navigate to={VAULT_HOME_PATH} replace />;
  }

  return (
    <section className="screen-steps screen-card" aria-labelledby="vault-unlock-heading">
      <h1 id="vault-unlock-heading">Unlock your vault</h1>
      {reason === 'exists' ? (
        <p role="status">Another device created this account&apos;s vault meanwhile: unlock it with its passphrase.</p>
      ) : null}
      {reason === 'not-kept' ? (
        <p role="status">
          The vault was created, but this device could not keep its keys: unlock it with its passphrase.
        </p>
      ) : null}
      {status.state === 'entering' || status.state === 'unlocking' ? (
        <EnterPassphrase
          problem={status.state === 'entering' ? status.problem : null}
          busy={status.state === 'unlocking'}
          onUnlock={(passphrase) => {
            void unlock(passphrase);
          }}
        />
      ) : null}
      {status.state === 'unlocking' ? (
        <p role="status" aria-live="polite">
          Unlocking the vault… This takes a moment.
        </p>
      ) : null}
      {status.state === 'entering' ? (
        <section aria-label="Forgot the passphrase?">
          <p>The recovery key you saved when the vault was created opens it too; then you choose a new passphrase.</p>
          <ul>
            <li>
              <Link to={RECOVER_VAULT_PATH}>Use the recovery key</Link>
            </li>
          </ul>
        </section>
      ) : null}
      {status.state === 'entering' ? (
        <section aria-label="Other ways in">
          <p>Or pair this device from another device that has the vault unlocked, without the passphrase.</p>
          <ul>
            <li>
              <Link to={PAIR_DEVICE_PATH}>Pair from another device</Link>
            </li>
          </ul>
        </section>
      ) : null}
    </section>
  );
}
