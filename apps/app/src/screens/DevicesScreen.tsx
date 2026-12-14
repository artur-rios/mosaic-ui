import { canRemove, currentDevice, type AccountDevice, type KeyReplacementOutcome } from '@mosaic/core';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { SignOutButton } from '../app/SignOut';
import type { DevicesProblem, DevicesState, ShownRemoval } from '../stores/devices-store';
import type { HistoryState } from '../stores/history-store';
import type { SignOutState } from '../stores/sign-out-store';
import { HistoryButton } from './HistoryPanel';
import { KEY_REPLACEMENT_PATH } from './paths';

// The app speaks English: its dates read the same on every device.
const DATE = new Intl.DateTimeFormat('en', { dateStyle: 'long' });

const OFFLINE = 'Managing devices needs a connection to the server, and this device cannot reach it.';
const AGENT_REFUSED = 'An agent device cannot remove devices. Use a full device.';

function describeProblem(problem: DevicesProblem): string {
  switch (problem.kind) {
    case 'current-device':
      return "This is the device you are using. Sign it out instead: removing is for the account's other devices.";
    case 'not-found':
      return 'This account has no such device any more: it may have been removed from another device.';
    case 'agent-device':
      return AGENT_REFUSED;
    case 'offline':
      return OFFLINE;
    case 'not-signed-in':
      return 'This device is not signed in. Sign in to see its devices.';
    case 'too-many-attempts':
      return `Too many removals. Wait ${String(problem.retryAfterSeconds)} seconds and try again.`;
    case 'unavailable':
      return 'The devices cannot be managed right now. Try again later.';
    case 'no-server':
      return 'This app has no server to manage devices through.';
  }
}

function describeDevice(device: AccountDevice): string {
  const client = device.client === 'Cli' ? 'Mosaic CLI' : 'Mosaic app';
  const kind = device.kind === 'Agent' ? 'Agent device' : 'Full device';
  return `${device.platform} · ${client} · ${kind}`;
}

/** Step 4: what became of the removed device's keys (UC-59): replaced, or due, with the way to replace them. */
function KeysSaid({ replacement }: { replacement: KeyReplacementOutcome }) {
  switch (replacement.state) {
    case 'none':
      return null;
    case 'replaced':
      return <p>The keys it held are replaced: it cannot read what changes from now on.</p>;
    case 'passphrase-needed':
      return (
        <p>
          The removed device held the vault&apos;s keys. Replace them now, with the vault passphrase, so that it cannot
          open what changes from now on. <Link to={KEY_REPLACEMENT_PATH}>Replace the keys</Link>
        </p>
      );
    case 'deferred':
      return (
        <p>
          {replacement.keysDue.vaultKey
            ? "The removed device held the vault's keys, which are due to be replaced."
            : "The removed device held its projects' keys, which are due to be replaced."}{' '}
          Until they are, a copy it kept can still open what it could open before.{' '}
          <Link to={KEY_REPLACEMENT_PATH}>Replace the keys</Link>
        </p>
      );
  }
}

/** Steps 3–4: the device is removed, and what that means for its keys and the account's password. */
function Removed({ removal, onDismiss }: { removal: ShownRemoval; onDismiss: () => void }) {
  return (
    <div role="status" className="devices-removed">
      <p>
        {removal.name} is removed: it is signed out. It removes its keys and the account details it kept when it next
        reaches the server.
      </p>
      <KeysSaid replacement={removal.replacement} />
      <p>If the device was lost or stolen, also change your account password, so it cannot be used to sign in again.</p>
      <button type="button" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

/** Step 2: the removal is confirmed first. */
function Confirm({
  device,
  removing,
  onConfirm,
  onCancel,
}: {
  device: AccountDevice;
  removing: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="remove-device-title"
      aria-describedby="remove-device-description"
      className="shell-dialog"
    >
      <h2 id="remove-device-title">Remove {device.name}?</h2>
      <p id="remove-device-description">
        It is signed out at once, and removes its keys and the account details it kept when it next reaches the server.
        The files in its vault folder stay.
      </p>
      <div className="shell-dialog-actions">
        <button type="button" onClick={onCancel} disabled={removing}>
          Cancel
        </button>
        <button type="button" onClick={onConfirm} disabled={removing}>
          {removing ? 'Removing…' : 'Remove the device'}
        </button>
      </div>
    </div>
  );
}

/** One device of the list (step 1), and an agent device's projects (AF-05), whose change comes with UC-60. */
function DeviceItem({
  device,
  removable,
  onRemove,
  historyStore,
}: {
  device: AccountDevice;
  removable: boolean;
  onRemove: () => void;
  historyStore: StoreApi<HistoryState> | undefined;
}) {
  const heading = `device-${device.id}`;
  return (
    <li aria-labelledby={heading} className="devices-item">
      <h2 id={heading}>{device.name}</h2>
      {device.current ? <span className="devices-current">This device</span> : null}
      <p>{describeDevice(device)}</p>
      <dl>
        <dt>Signed in</dt>
        <dd>{DATE.format(device.signedInAt)}</dd>
        <dt>Last active</dt>
        <dd>{DATE.format(device.lastActiveAt)}</dd>
        {device.projects === null ? null : (
          <>
            <dt>Projects</dt>
            <dd>
              {device.projects.length === 0 ? (
                'None'
              ) : (
                <ul>
                  {device.projects.map((project) => (
                    <li key={project}>{project}</li>
                  ))}
                </ul>
              )}
            </dd>
          </>
        )}
      </dl>
      {device.kind === 'Agent' ? (
        <p>
          <button type="button" disabled>
            Change projects
          </button>{' '}
          <span>Not available in this version yet.</span>
        </p>
      ) : null}
      <HistoryButton
        store={historyStore}
        subject={{ kind: 'device', id: device.id, name: device.name }}
        label={`Changes by this device, ${device.name}`}
      >
        Changes by this device
      </HistoryButton>
      {removable ? (
        <button type="button" onClick={onRemove}>
          Remove
        </button>
      ) : null}
    </li>
  );
}

/**
 * The account's devices (UC-14): each device still signed in, the one in use marked, with its platform, client, kind,
 * an agent device's projects, sign-in date and last activity (step 1); removing another device after a confirmation
 * (steps 2–3), and what that means for the keys it held (step 4). The device in use is not removed: signing it out is
 * offered instead (AF-01). An agent device removes none (AF-04).
 */
export function DevicesScreen({
  store,
  signOut,
  historyStore,
}: {
  store: StoreApi<DevicesState>;
  signOut: StoreApi<SignOutState>;
  /** The history panel (UC-69): without it, a device offers no Changes by this device. */
  historyStore?: StoreApi<HistoryState>;
}) {
  const status = useStore(store, (state) => state.status);
  const load = useStore(store, (state) => state.load);
  const askToRemove = useStore(store, (state) => state.askToRemove);
  const confirm = useStore(store, (state) => state.confirm);
  const cancel = useStore(store, (state) => state.cancel);
  const dismiss = useStore(store, (state) => state.dismiss);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section aria-labelledby="devices-heading">
      <h1 id="devices-heading">Devices</h1>
      {status.state === 'loading' ? <p role="status">Loading the devices…</p> : null}
      {status.state === 'failed' ? (
        <>
          <p role="alert">{describeProblem(status.problem)}</p>
          <button
            type="button"
            onClick={() => {
              void load();
            }}
          >
            Try again
          </button>
        </>
      ) : null}
      {status.state === 'listed' ? (
        <>
          {status.removal === null ? null : <Removed removal={status.removal} onDismiss={dismiss} />}
          {status.problem === null ? null : (
            <div role="alert">
              <p>{describeProblem(status.problem)}</p>
              {status.problem.kind === 'current-device' ? <SignOutButton store={signOut} /> : null}
            </div>
          )}
          {currentDevice(status.list)?.kind === 'Agent' ? <p>{AGENT_REFUSED}</p> : null}
          <ul aria-label="Devices" className="devices-list">
            {status.list.devices.map((device) => (
              <DeviceItem
                key={device.id}
                device={device}
                // The device in use offers removal too, which says to sign it out instead (AF-01).
                removable={
                  device.current ? currentDevice(status.list)?.kind === 'Full' : canRemove(status.list, device)
                }
                onRemove={() => {
                  askToRemove(device);
                }}
                historyStore={historyStore}
              />
            ))}
          </ul>
          {status.confirming === null ? null : (
            <Confirm
              device={status.confirming}
              removing={status.removing}
              onConfirm={() => {
                void confirm();
              }}
              onCancel={cancel}
            />
          )}
        </>
      ) : null}
    </section>
  );
}
