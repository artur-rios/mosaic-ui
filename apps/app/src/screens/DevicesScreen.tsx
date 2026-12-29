import {
  canRemove,
  currentDevice,
  namedProjects,
  type AccountDevice,
  type AgentProjectReplacement,
  type KeyReplacementOutcome,
} from '@mosaic/core';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { SignOutButton } from '../app/SignOut';
import type {
  DevicesProblem,
  DevicesState,
  ProjectChoices,
  ProjectsChange,
  ShownProjectsChange,
  ShownRemoval,
} from '../stores/devices-store';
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
    case 'keys-being-replaced':
      return `${problem.deviceName ?? 'Another device'} is replacing the vault's keys. Nothing changed: try again once it is done.`;
    case 'project-key-replaced':
      return "A project's key was replaced meanwhile. Nothing changed: choose the projects again.";
  }
}

/** An agent device's projects by name (UC-60 step 1), as this device knows them. */
function projectNames(device: AccountDevice, choices: ProjectChoices | null): string[] {
  if (choices === null) {
    return device.projects ?? [];
  }
  return namedProjects(device.projects ?? [], choices.projects, choices.successors).map(
    (project) => project.name ?? 'A project this device does not hold',
  );
}

function replacementSaid(name: string, state: AgentProjectReplacement): string {
  switch (state) {
    case 'replaced':
      return `The key of ${name} is replaced, sealed only to the devices that keep it.`;
    case 'deferred':
      return `The key of ${name} is due to be replaced, which goes on when the connection returns.`;
    case 'held':
      return `The key of ${name} is due: the device replacing the keys now replaces it too.`;
    case 'passphrase-needed':
      return `The key of ${name} is replaced with the vault's keys, which need the vault passphrase.`;
  }
}

/** Steps 2–4 done: what was given, what was taken, and what became of each key taken. */
function ProjectsChanged({
  change,
  choices,
  onDismiss,
}: {
  change: ShownProjectsChange;
  choices: ProjectChoices | null;
  onDismiss: () => void;
}) {
  const name = (keyId: string) =>
    namedProjects([keyId], choices?.projects ?? [], choices?.successors)[0]?.name ?? 'a project';
  const { result } = change;
  return (
    <div role="status" className="devices-projects-changed">
      <p>{change.name}&apos;s projects are changed.</p>
      {result.added.length === 0 ? null : (
        <p>Given: {result.added.map(name).join(', ')}. It reads their items, older ones too, when it next syncs.</p>
      )}
      {result.removed.length === 0 ? null : (
        <p>
          Taken away: {result.removed.map(name).join(', ')}. It no longer receives their items, and drops them when it
          next syncs.
        </p>
      )}
      {result.replacements.map(({ keyId, state }) => (
        <p key={keyId}>
          {replacementSaid(name(keyId), state)}
          {state === 'passphrase-needed' || state === 'deferred' ? (
            <>
              {' '}
              <Link to={KEY_REPLACEMENT_PATH}>Replace the keys</Link>
            </>
          ) : null}
        </p>
      ))}
      {result.left === undefined ? null : (
        <p>
          {result.left.reason === 'offline'
            ? 'The connection was lost midway: the other projects were not taken. Try again.'
            : 'Another device began replacing the keys midway: the other projects were not taken. Try again once it is done.'}
        </p>
      )}
      <button type="button" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

/** "n of m" (step 4): the project being taken away, and how far its key's replacement is. */
function progressSaid(change: ProjectsChange, choices: ProjectChoices | null): string {
  const progress = change.progress;
  if (progress === null) {
    return 'Saving…';
  }
  const name = namedProjects([progress.keyId], choices?.projects ?? [], choices?.successors)[0]?.name ?? 'a project';
  const step =
    progress.step?.step === 're-encrypting'
      ? ` Re-encrypted ${String(progress.step.done)} of ${String(progress.step.total)} items.`
      : '';
  return `Taking ${name} away (${String(progress.removal)} of ${String(progress.removals)}): replacing its key.${step}`;
}

/** UC-60 steps 1–2: the vault's projects, the agent device's chosen; AF-01 when none would be left. */
function ChangeProjects({
  change,
  choices,
  onToggle,
  onSave,
  onCancel,
  onRemoveInstead,
}: {
  change: ProjectsChange;
  choices: ProjectChoices | null;
  onToggle: (keyId: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onRemoveInstead: () => void;
}) {
  if (change.lastProject) {
    return (
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="last-project-title"
        aria-describedby="last-project-description"
        className="shell-dialog"
      >
        <h2 id="last-project-title">{change.device.name} keeps at least one project</h2>
        <p id="last-project-description">
          An agent device cannot lose its last project. Remove the device instead? Otherwise nothing changes.
        </p>
        <div className="shell-dialog-actions">
          <button type="button" onClick={onCancel}>
            Keep its projects
          </button>
          <button type="button" onClick={onRemoveInstead}>
            Remove the device instead
          </button>
        </div>
      </div>
    );
  }
  // Each project by its current key, as the agent device's projects are named (a replaced key's successor).
  const projects = [...(choices?.projects ?? [])]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((project) => ({
      ...project,
      contentKeyId:
        namedProjects([project.contentKeyId], [project], choices?.successors)[0]?.keyId ?? project.contentKeyId,
    }));
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="change-projects-title" className="shell-dialog">
      <h2 id="change-projects-title">{change.device.name}&apos;s projects</h2>
      <p>
        A project given is sealed to this device alone. A project taken away is no longer sent to it, and its key is
        replaced for the devices that keep it.
      </p>
      <fieldset disabled={change.saving}>
        <legend>Projects</legend>
        {projects.map((project) => (
          <label key={project.id}>
            <input
              type="checkbox"
              checked={change.chosen.includes(project.contentKeyId)}
              onChange={() => {
                onToggle(project.contentKeyId);
              }}
            />{' '}
            {project.name}
          </label>
        ))}
      </fieldset>
      {change.saving ? <p role="status">{progressSaid(change, choices)}</p> : null}
      <div className="shell-dialog-actions">
        <button type="button" onClick={onCancel} disabled={change.saving}>
          Cancel
        </button>
        <button type="button" className="button-primary" onClick={onSave} disabled={change.saving}>
          {change.saving ? 'Saving…' : 'Save the projects'}
        </button>
      </div>
    </div>
  );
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
        <button type="button" className="button-danger" onClick={onConfirm} disabled={removing}>
          {removing ? 'Removing…' : 'Remove the device'}
        </button>
      </div>
    </div>
  );
}

/** One device of the list (step 1), and an agent device's projects by name, which a full device changes (UC-60). */
function DeviceItem({
  device,
  removable,
  onRemove,
  changeable,
  onChangeProjects,
  choices,
  historyStore,
}: {
  device: AccountDevice;
  removable: boolean;
  onRemove: () => void;
  changeable: boolean;
  onChangeProjects: () => void;
  choices: ProjectChoices | null;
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
                  {projectNames(device, choices).map((name, index) => (
                    <li key={`${name}-${String(index)}`}>{name}</li>
                  ))}
                </ul>
              )}
            </dd>
          </>
        )}
      </dl>
      {device.kind === 'Agent' && changeable ? (
        <button type="button" onClick={onChangeProjects} aria-label={`Change ${device.name}'s projects`}>
          Change projects
        </button>
      ) : null}
      <HistoryButton
        store={historyStore}
        subject={{ kind: 'device', id: device.id, name: device.name }}
        label={`Changes by this device, ${device.name}`}
      >
        Changes by this device
      </HistoryButton>
      {removable ? (
        <button type="button" className="button-quiet" onClick={onRemove}>
          Remove
        </button>
      ) : null}
    </li>
  );
}

/**
 * The account's devices (UC-14): each device still signed in, the one in use marked, with its platform, client, kind,
 * an agent device's projects by name, which a full device changes (UC-60), sign-in date and last activity (step 1);
 * removing another device after a confirmation (steps 2–3), and what that means for the keys it held (step 4). The device in use is not removed: signing it out is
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
  const changeProjects = useStore(store, (state) => state.changeProjects);
  const toggleProject = useStore(store, (state) => state.toggleProject);
  const saveProjects = useStore(store, (state) => state.saveProjects);
  const removeInstead = useStore(store, (state) => state.removeInstead);
  const cancelProjects = useStore(store, (state) => state.cancelProjects);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="screen-steps" aria-labelledby="devices-heading">
      <h1 id="devices-heading">Devices</h1>
      {status.state === 'loading' ? (
        <p role="status" className="state-note">
          Loading the devices…
        </p>
      ) : null}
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
          {status.projectsChanged === null ? null : (
            <ProjectsChanged change={status.projectsChanged} choices={status.choices} onDismiss={dismiss} />
          )}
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
                // UC-60: an unlocked full device changes an agent device's projects; an agent device none (FR-CL-12).
                changeable={currentDevice(status.list)?.kind === 'Full' && status.choices !== null}
                onChangeProjects={() => {
                  changeProjects(device);
                }}
                choices={status.choices}
                historyStore={historyStore}
              />
            ))}
          </ul>
          {status.changing === null ? null : (
            <ChangeProjects
              change={status.changing}
              choices={status.choices}
              onToggle={toggleProject}
              onSave={() => {
                void saveProjects();
              }}
              onCancel={cancelProjects}
              onRemoveInstead={removeInstead}
            />
          )}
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
