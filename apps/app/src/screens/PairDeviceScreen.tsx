import { folderUnreachableText } from '@mosaic/core';
import { useState } from 'react';
import { Navigate } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { PairDeviceProblem, PairDeviceState } from '../stores/pair-device-store';
import { Field } from './Field';
import { VAULT_HOME_PATH } from './paths';

function describeProblem(problem: PairDeviceProblem): string {
  switch (problem.kind) {
    case 'code-invalid':
      return 'Enter the 8-character code the other device shows.';
    case 'not-found':
      return 'This code does not open a pairing. Check it, or start again on the other device.';
    case 'expired':
      return 'This pairing has expired. Start again on the other device to get a new code.';
    case 'declined':
      return 'The pairing was declined on the other device.';
    case 'already-requested':
      return 'Another device already used this code. Start again on the other device to get a new one.';
    case 'agent-only-cli':
      return 'This code is for an agent device, which only the Mosaic CLI can be. Pair this app as a full device.';
    case 'unreadable':
      return 'The keys this device received did not open. Nothing was kept: start again on the other device.';
    case 'too-many-attempts':
      return `Too many attempts. Wait ${String(problem.retryAfterSeconds)} seconds and try again.`;
    case 'folder-unreachable':
      return folderUnreachableText(problem.reason);
    case 'offline':
      return 'Pairing needs a connection to the server, and this device cannot reach it.';
    case 'unavailable':
      return 'This device cannot be paired right now. Try again later.';
    case 'no-server':
      return 'This app has no server to pair through.';
  }
}

/** Step 3: the code, typed once (AF-05). */
function EnterCode({ problem, onPair }: { problem: PairDeviceProblem | null; onPair: (code: string) => void }) {
  const [code, setCode] = useState('');
  const fieldProblem = problem?.kind === 'code-invalid' ? describeProblem(problem) : undefined;
  return (
    <form
      aria-label="Pair this device"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const typed = code;
        setCode('');
        onPair(typed);
      }}
    >
      <p>
        On a device where your vault is unlocked, choose to add a device: it shows a code. Type it here. No passphrase
        is needed, and you approve this device there.
      </p>
      {problem !== null && fieldProblem === undefined ? <p role="alert">{describeProblem(problem)}</p> : null}
      <Field label="Pairing code" type="text" autoComplete="off" value={code} error={fieldProblem} onChange={setCode} />
      <button type="submit">Pair</button>
    </form>
  );
}

/**
 * Joining the vault from another device (UC-11, the new device's side): the code typed (step 3; AF-05, the QR code
 * cannot be scanned here yet), the wait while the User approves on the other device (steps 4–5), then the vault's home
 * (step 6) with the session and keys it received. A declined, expired or used code says so (AF-01–AF-04).
 */
export function PairDeviceScreen({ store }: { store: StoreApi<PairDeviceState> }) {
  const status = useStore(store, (state) => state.status);
  const pair = useStore(store, (state) => state.pair);
  const cancel = useStore(store, (state) => state.cancel);

  if (status.state === 'joined') {
    return <Navigate to={VAULT_HOME_PATH} replace />;
  }

  return (
    <section className="screen-steps screen-card" aria-labelledby="pair-device-heading">
      <h1 id="pair-device-heading">Pair this device</h1>
      {status.state === 'entering' ? (
        <EnterCode
          problem={status.problem}
          onPair={(code) => {
            void pair(code);
          }}
        />
      ) : null}
      {status.state === 'requesting' ? (
        <p role="status" className="state-note">
          Asking to pair…
        </p>
      ) : null}
      {status.state === 'waiting' ? (
        <section aria-label="Waiting for approval">
          <p role="status" aria-live="polite">
            Approve this device on the other device. Waiting until{' '}
            {status.expiresAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}…
          </p>
          <p>
            Security code: <strong aria-label="Security code">{status.fingerprint}</strong>
          </p>
          <p>The other device shows a security code too: approve this device there only if it shows this same code.</p>
          <button type="button" onClick={cancel}>
            Cancel
          </button>
        </section>
      ) : null}
    </section>
  );
}
