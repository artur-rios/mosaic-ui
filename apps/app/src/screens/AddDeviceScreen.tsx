import {
  agentReachWarning,
  type PairableProject,
  type PairingDeviceKind,
  type PairingRequester,
  type RemoteKind,
} from '@mosaic/core';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { AddDeviceProblem, AddDeviceState, ShownPairing } from '../stores/add-device-store';
import { PairingQrCode } from './PairingQrCode';
import { UNLOCK_VAULT_PATH, VAULT_HOME_PATH } from './paths';

/** How often the screen asks whether a device asked to pair, while it shows the code. */
export const PAIRING_REFRESH_MS = 2000;

function describeProblem(problem: AddDeviceProblem): string {
  switch (problem.kind) {
    case 'locked':
      return 'Unlock the vault on this device first: it hands its keys to the new device.';
    case 'projects-required':
      return 'Choose at least one project for an agent device.';
    case 'offline':
      return 'Adding a device needs a connection to the server, and this device cannot reach it.';
    case 'agent-device':
      return 'An agent device cannot add devices. Use a full device.';
    case 'not-signed-in':
      return 'This device is not signed in. Sign in to add a device.';
    case 'no-vault':
      return 'This account has no vault yet.';
    case 'unavailable':
      return 'A device cannot be added right now. Try again later.';
    case 'no-server':
      return 'This app has no server to pair through.';
  }
}

function kindName(kind: PairingDeviceKind): string {
  return kind === 'Full' ? 'a full device' : 'an agent device';
}

function describeRequester(requester: PairingRequester): string {
  const client = requester.client === 'Cli' ? 'the Mosaic CLI' : 'the Mosaic app';
  return `${requester.name} (${requester.platform}, ${client})`;
}

/** Step 1: a full device, or an agent device and at least one project (AF-07), with AF-06's warning before the code. */
function Choose({
  projects,
  problem,
  remoteKind,
  onOpen,
}: {
  projects: PairableProject[];
  problem: AddDeviceProblem | null;
  remoteKind: RemoteKind;
  onOpen: (kind: PairingDeviceKind, contentKeyIds: string[]) => void;
}) {
  const [kind, setKind] = useState<PairingDeviceKind>('Full');
  const [chosen, setChosen] = useState<string[]>([]);
  const warning = kind === 'Agent' ? agentReachWarning(remoteKind) : null;
  const noProjects = kind === 'Agent' && projects.length === 0;
  return (
    <form
      aria-label="Add a device"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onOpen(kind, kind === 'Agent' ? chosen : []);
      }}
    >
      <fieldset>
        <legend>What will the new device be?</legend>
        <label>
          <input
            type="radio"
            name="kind"
            checked={kind === 'Full'}
            onChange={() => {
              setKind('Full');
            }}
          />{' '}
          A full device: it receives the whole vault
        </label>
        <label>
          <input
            type="radio"
            name="kind"
            checked={kind === 'Agent'}
            onChange={() => {
              setKind('Agent');
            }}
          />{' '}
          An agent device: the Mosaic CLI, for some projects only
        </label>
      </fieldset>
      {kind === 'Agent' && projects.length > 0 ? (
        <fieldset>
          <legend>Its projects</legend>
          {projects.map((project) => (
            <label key={project.contentKeyId}>
              <input
                type="checkbox"
                checked={chosen.includes(project.contentKeyId)}
                onChange={(event) => {
                  setChosen((current) =>
                    event.target.checked
                      ? [...current, project.contentKeyId]
                      : current.filter((id) => id !== project.contentKeyId),
                  );
                }}
              />{' '}
              {project.projectId}
            </label>
          ))}
        </fieldset>
      ) : null}
      {noProjects ? (
        <p role="status">
          This vault has no projects yet, and an agent device works only in its projects: create a project first, or add
          a full device.
        </p>
      ) : null}
      {warning === null ? null : (
        <p role="note" className="vault-warning">
          {warning}
        </p>
      )}
      {problem === null ? null : <p role="alert">{describeProblem(problem)}</p>}
      <button type="submit" disabled={noProjects}>
        Show the code
      </button>
    </form>
  );
}

/** Step 2: the QR code and the code, which work until the pairing expires. */
function Showing({ pairing, onCancel }: { pairing: ShownPairing; onCancel: () => void }) {
  const until = pairing.expiresAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <section aria-label="Pairing code">
      <p>
        On the new device, open Mosaic and choose to pair with another device, then type this code. It works until{' '}
        {until}, once, for {kindName(pairing.deviceKind)}.
      </p>
      <PairingQrCode text={pairing.qrText} label="QR code to pair the new device" />
      <p className="pairing-code" aria-label="Code">
        {pairing.code}
      </p>
      <p role="status" aria-live="polite">
        Waiting for the new device…
      </p>
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
    </section>
  );
}

/**
 * Adding a device from this one (UC-11, the Other device's side): the new device's kind and, for an agent device, its
 * projects (step 1); the QR code and the code (step 2); the device that asked, by name and kind, to approve or decline
 * (steps 4–5, AF-03); and how it ended, expiry included (AF-01). The keys are sealed on this device and only they leave
 * it.
 */
export function AddDeviceScreen({
  store,
  remoteKind = 'server',
}: {
  store: StoreApi<AddDeviceState>;
  remoteKind?: RemoteKind;
}) {
  const status = useStore(store, (state) => state.status);
  const { start, open, refresh, approve, decline } = useStore(store, (state) => state);
  const showing = status.state === 'showing';

  useEffect(() => {
    void start();
  }, [start]);

  useEffect(() => {
    if (!showing) {
      return undefined;
    }
    const timer = setInterval(() => {
      void refresh();
    }, PAIRING_REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [showing, refresh]);

  return (
    <section className="screen-steps" aria-labelledby="add-device-heading">
      <h1 id="add-device-heading">Add a device</h1>
      {status.state === 'choosing' ? (
        <Choose
          projects={status.projects}
          problem={status.problem}
          remoteKind={remoteKind}
          onOpen={(kind, ids) => {
            void open(kind, ids);
          }}
        />
      ) : null}
      {status.state === 'opening' ? (
        <p role="status" className="state-note">
          Opening the pairing…
        </p>
      ) : null}
      {status.state === 'showing' ? (
        <Showing
          pairing={status.pairing}
          onCancel={() => {
            void decline();
          }}
        />
      ) : null}
      {status.state === 'deciding' || status.state === 'approving' ? (
        <section aria-label="Approve the device">
          <p>
            {describeRequester(status.requester)} asks to join your vault as {kindName(status.pairing.deviceKind)}.
            Approve it only if it is your device and you are pairing it now.
          </p>
          <p>
            Security code: <strong aria-label="Security code">{status.fingerprint}</strong>
          </p>
          <p>Approve only if the new device shows the same code.</p>
          <button
            type="button"
            disabled={status.state === 'approving'}
            onClick={() => {
              void approve();
            }}
          >
            Approve
          </button>{' '}
          <button
            type="button"
            disabled={status.state === 'approving'}
            onClick={() => {
              void decline();
            }}
          >
            Decline
          </button>
          {status.state === 'approving' ? <p role="status">Handing the keys to the new device…</p> : null}
        </section>
      ) : null}
      {status.state === 'approved' ? (
        <p role="status">
          {describeRequester(status.requester)} is approved as {kindName(status.deviceKind)}: it finishes joining by
          itself. <Link to={VAULT_HOME_PATH}>Back to the vault</Link>
        </p>
      ) : null}
      {status.state === 'declined' || status.state === 'expired' ? (
        <p role="status">
          {status.state === 'declined'
            ? 'The pairing is closed: no device can use its code.'
            : 'The pairing has expired. Start again to show a new code.'}{' '}
          <button
            type="button"
            onClick={() => {
              void start();
            }}
          >
            Start again
          </button>
        </p>
      ) : null}
      {status.state === 'failed' ? (
        <p role="alert">
          {describeProblem(status.problem)}
          {status.problem.kind === 'locked' ? (
            <>
              {' '}
              <Link to={UNLOCK_VAULT_PATH}>Unlock the vault</Link>
            </>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
