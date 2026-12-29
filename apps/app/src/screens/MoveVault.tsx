import { useId, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { laterText, moveSummary, placeName, type MoveState, type MoveTargetChoice } from '../stores/move-store';
import { Field } from './Field';
import { RegistrationFormView } from './InvitationScreen';
import { ChallengeForm, CredentialsForm } from './SignInScreen';

/** Where the vault is kept now: this device alone, a server, a folder on this computer (UC-56), or Dropbox (UC-57). */
export type MovedFrom = 'device' | 'server' | 'folder' | 'dropbox' | null;

const TARGETS: readonly { target: MoveTargetChoice; label: string }[] = [
  { target: 'server', label: 'A Mosaic server' },
  { target: 'device', label: 'This device only' },
  { target: 'dropbox', label: 'Dropbox' },
  { target: 'onedrive', label: 'OneDrive (comes later)' },
  { target: 'folder', label: 'A folder on this computer' },
];

/** Step 1: where the vault goes. */
function ChooseTarget({ store, from }: { store: StoreApi<MoveState>; from: MovedFrom }) {
  const status = useStore(store, (state) => state.status);
  const folderOffered = useStore(store, (state) => state.folderOffered);
  const dropboxOffered = useStore(store, (state) => state.dropboxOffered);
  const choose = useStore(store, (state) => state.choose);
  const close = useStore(store, (state) => state.close);
  const [target, setTarget] = useState<MoveTargetChoice>('server');
  const id = useId();
  if (status.step !== 'choose') {
    return null;
  }
  return (
    <form
      aria-label="Where the vault goes"
      onSubmit={(event) => {
        event.preventDefault();
        choose(target);
      }}
    >
      <fieldset>
        <legend>Move the vault to</legend>
        {TARGETS.filter(
          (option) =>
            (option.target !== 'device' || (from !== 'device' && from !== null)) &&
            (option.target !== 'folder' || (folderOffered && from !== 'folder')) &&
            (option.target !== 'dropbox' || from !== 'dropbox'),
        ).map((option) => (
          <label key={option.target} className="radio">
            <input
              type="radio"
              name={`${id}-target`}
              value={option.target}
              checked={target === option.target}
              onChange={() => {
                setTarget(option.target);
              }}
            />
            {option.target === 'dropbox' && !dropboxOffered ? 'Dropbox (not configured in this build)' : option.label}
          </label>
        ))}
      </fieldset>
      {status.later === null ? null : <p role="status">{laterText(status.later)}</p>}
      <button type="submit">Continue</button>
      <button type="button" onClick={close}>
        Cancel
      </button>
    </form>
  );
}

/** Step 1 for a folder on this computer (UC-56): picked with the system's dialog, apart from the vault folder. */
function FolderTarget({ store }: { store: StoreApi<MoveState> }) {
  const status = useStore(store, (state) => state.status);
  const chooseFolder = useStore(store, (state) => state.chooseFolder);
  const close = useStore(store, (state) => state.close);
  if (status.step !== 'folder') {
    return null;
  }
  return (
    <div className="screen-steps">
      <p>
        The vault goes, encrypted, into a folder on this computer: the Mosaic CLI, or another app syncing that folder,
        syncs with this app through it. Pick an empty folder, apart from the vault folder.
      </p>
      {status.problem === null ? null : <p role="alert">{status.problem}</p>}
      <button type="button" className="button-primary" disabled={status.picking} onClick={() => void chooseFolder()}>
        Choose the folder…
      </button>
      <button type="button" onClick={close}>
        Cancel
      </button>
    </div>
  );
}

/** Step 1 for Dropbox (UC-57): connecting it in the browser, when this device holds no tokens yet. */
function DropboxTarget({ store }: { store: StoreApi<MoveState> }) {
  const status = useStore(store, (state) => state.status);
  const connectDropbox = useStore(store, (state) => state.connectDropbox);
  const close = useStore(store, (state) => state.close);
  if (status.step !== 'dropbox') {
    return null;
  }
  return (
    <div className="screen-steps">
      <p>
        The vault goes, encrypted, into Mosaic&apos;s own folder in your Dropbox: Mosaic reaches that folder only.
        Connect your Dropbox account in the browser to go on.
      </p>
      {status.problem === null ? null : <p role="alert">{status.problem}</p>}
      <button
        type="button"
        className="button-primary"
        disabled={status.connecting}
        onClick={() => void connectDropbox()}
      >
        {status.connecting ? 'Connecting Dropbox…' : 'Connect Dropbox'}
      </button>
      <button type="button" onClick={close}>
        Cancel
      </button>
    </div>
  );
}

/** Step 1: the server's address, checked before anything else. */
function ServerAddress({ store }: { store: StoreApi<MoveState> }) {
  const status = useStore(store, (state) => state.status);
  const checkAddress = useStore(store, (state) => state.checkAddress);
  const close = useStore(store, (state) => state.close);
  const [address, setAddress] = useState('');
  if (status.step !== 'address') {
    return null;
  }
  return (
    <form
      aria-label="The server"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void checkAddress(address);
      }}
    >
      <Field
        label="Server address"
        type="text"
        autoComplete="url"
        spellCheck={false}
        value={address}
        error={status.problem ?? undefined}
        onChange={setAddress}
      />
      <button type="submit" disabled={status.checking}>
        {status.checking ? 'Checking the server…' : 'Check the server'}
      </button>
      <button type="button" onClick={close}>
        Cancel
      </button>
    </form>
  );
}

/** Step 1: signing in on that server, or registering there with an invitation. */
function Account({ store }: { store: StoreApi<MoveState> }) {
  const status = useStore(store, (state) => state.status);
  const signIn = useStore(store, (state) => state.signIn);
  const registration = useStore(store, (state) => state.registration);
  const cancel = useStore(store, (state) => state.cancel);
  const [invited, setInvited] = useState(false);
  const [code, setCode] = useState('');
  if (status.step !== 'account' || signIn === null || registration === null) {
    return null;
  }
  return (
    <div className="screen-steps">
      <p>
        Sign in to your account on {status.address}. The vault there must be empty: an account with a vault is refused.
      </p>
      {invited ? (
        <>
          <form
            aria-label="Invitation"
            onSubmit={(event) => {
              event.preventDefault();
              void registration.getState().check(code);
            }}
          >
            <Field
              label="Invitation code"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={code}
              error={undefined}
              onChange={setCode}
            />
            <button type="submit">Check the invitation</button>
          </form>
          <RegistrationFormView store={registration} />
          <button
            type="button"
            className="button-quiet"
            onClick={() => {
              setInvited(false);
            }}
          >
            Sign in instead
          </button>
        </>
      ) : (
        <>
          <CredentialsForm store={signIn} links={false} />
          <ChallengeForm store={signIn} />
          <button
            type="button"
            className="button-quiet"
            onClick={() => {
              setInvited(true);
            }}
          >
            Register with an invitation instead
          </button>
        </>
      )}
      <button type="button" onClick={() => void cancel()}>
        Cancel the move
      </button>
    </div>
  );
}

/** Step 2 for a vault kept on this device: a passphrase around its keys (UC-09), chosen twice. */
function Passphrase({ store }: { store: StoreApi<MoveState> }) {
  const status = useStore(store, (state) => state.status);
  const choosePassphrase = useStore(store, (state) => state.choosePassphrase);
  const cancel = useStore(store, (state) => state.cancel);
  const [passphrase, setPassphrase] = useState('');
  const [repeated, setRepeated] = useState('');
  if (status.step !== 'passphrase') {
    return null;
  }
  return (
    <form
      aria-label="Choose the vault passphrase"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void choosePassphrase(passphrase, repeated);
      }}
    >
      <p>
        On a server or in a folder, the vault opens with a passphrase. Choose one: it wraps the keys this device has,
        and nothing is encrypted again.
      </p>
      <Field
        label="Vault passphrase"
        type="password"
        autoComplete="new-password"
        value={passphrase}
        error={undefined}
        onChange={setPassphrase}
      />
      <Field
        label="Repeat the vault passphrase"
        type="password"
        autoComplete="new-password"
        value={repeated}
        error={status.problem ?? undefined}
        onChange={setRepeated}
      />
      <button type="submit" disabled={status.busy}>
        Continue
      </button>
      <button type="button" onClick={() => void cancel()}>
        Cancel the move
      </button>
    </form>
  );
}

/** Step 2: the recovery key, shown once. */
function RecoveryKey({ store }: { store: StoreApi<MoveState> }) {
  const status = useStore(store, (state) => state.status);
  const noted = useStore(store, (state) => state.recoveryKeyNoted);
  const [kept, setKept] = useState(false);
  if (status.step !== 'recovery-key') {
    return null;
  }
  return (
    <div className="screen-steps">
      <p>Your recovery key, shown once. Write it down and keep it safe:</p>
      <p className="recovery-key">
        <code>{status.recoveryKey}</code>
      </p>
      <p>
        If you lose both the vault passphrase and the recovery key, nobody can open the vault again: not you, and not
        Mosaic.
      </p>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={kept}
          onChange={(event) => {
            setKept(event.target.checked);
          }}
        />
        I have written down the recovery key
      </label>
      <button type="button" className="button-primary" disabled={!kept} onClick={() => void noted()}>
        Continue
      </button>
    </div>
  );
}

/** Before anything is sent: what the move sends, and where; the old remote keeps its copy. */
function Confirm({ store }: { store: StoreApi<MoveState> }) {
  const status = useStore(store, (state) => state.status);
  const start = useStore(store, (state) => state.start);
  const cancel = useStore(store, (state) => state.cancel);
  if (status.step !== 'confirm') {
    return null;
  }
  return (
    <div className="screen-steps">
      {status.address === null ? (
        <p>
          The vault stays on this device only and no longer syncs. Your other devices stop syncing with it: each offers
          to keep a copy of its own, or to remove it. The server keeps its copy.
        </p>
      ) : (
        <p>
          {status.resuming ? 'The move goes on: ' : ''}
          {moveSummary(status.items, status.bytes)} go to {placeName(status.address)}. Your other devices stop syncing
          until they connect there. The vault where it is now is not deleted.
        </p>
      )}
      <button type="button" className="button-primary" disabled={status.busy} onClick={() => void start()}>
        Move the vault
      </button>
      <button type="button" disabled={status.busy} onClick={() => void cancel()}>
        Cancel the move
      </button>
    </div>
  );
}

/** Step 3: the items going up, "n of m", announced politely. */
function Moving({ store }: { store: StoreApi<MoveState> }) {
  const status = useStore(store, (state) => state.status);
  if (status.step !== 'moving') {
    return null;
  }
  const text =
    status.address === null
      ? 'Moving the vault to this device…'
      : status.total === 0
        ? 'Moving the vault…'
        : `${String(status.done)} of ${String(status.total)} items moved`;
  return (
    <div className="screen-steps">
      <progress
        aria-label="Moving the vault"
        max={status.total === 0 ? undefined : status.total}
        value={status.total === 0 ? undefined : status.done}
      />
      <p role="status" aria-live="polite">
        {text}
      </p>
    </div>
  );
}

function Outcome({ store }: { store: StoreApi<MoveState> }) {
  const status = useStore(store, (state) => state.status);
  const close = useStore(store, (state) => state.close);
  const resume = useStore(store, (state) => state.resume);
  const cancel = useStore(store, (state) => state.cancel);
  switch (status.step) {
    case 'done':
      return (
        <p role="status">
          {status.keeping.kind === 'device'
            ? 'The vault is kept on this device only now.'
            : status.keeping.kind === 'folder'
              ? `The vault was moved to the folder ${status.keeping.path}.`
              : status.keeping.kind === 'dropbox'
                ? 'The vault was moved to Dropbox.'
                : `The vault was moved to ${status.keeping.url}.`}
        </p>
      );
    case 'cancelled':
      return (
        <>
          <p role="status">{status.message}</p>
          <button type="button" onClick={close}>
            Close
          </button>
        </>
      );
    case 'failed':
      return (
        <>
          <p role="alert">{status.problem}</p>
          {status.resumable ? (
            <>
              <button type="button" className="button-primary" onClick={() => void resume()}>
                Go on with the move
              </button>
              <button type="button" onClick={() => void cancel()}>
                Cancel the move
              </button>
            </>
          ) : (
            <button type="button" onClick={() => void cancel()}>
              Close
            </button>
          )}
        </>
      );
    default:
      return null;
  }
}

/**
 * Moving the vault to another remote (UC-55): offered on an unlocked full device that is online. The target choice,
 * the server checked and signed in to, the passphrase and recovery key for a vault kept on this device, what the move
 * sends, its progress, and how it ended.
 */
export function MoveVault({ store, from, online }: { store: StoreApi<MoveState>; from: MovedFrom; online: boolean }) {
  const status = useStore(store, (state) => state.status);
  const blocked = useStore(store, (state) => state.blocked);
  const underWay = useStore(store, (state) => state.underWay);
  const open = useStore(store, (state) => state.open);
  const resume = useStore(store, (state) => state.resume);
  const cancel = useStore(store, (state) => state.cancel);
  const id = useId();
  const why =
    blocked === 'agent'
      ? 'An agent device cannot move the vault. Use a full device.'
      : blocked === 'locked'
        ? 'Unlock the vault on this device to move it.'
        : !online
          ? 'Moving the vault needs a connection.'
          : null;

  return (
    <div className={status.step === 'closed' ? 'screen-steps' : 'screen-steps card move-vault'}>
      {status.step === 'closed' ? (
        <>
          {underWay === null ? null : (
            <div className="screen-steps">
              <p role="status">
                A move of the vault to {placeName(underWay)} stopped midway. It goes on from where it was.
              </p>
              <button type="button" className="button-primary" disabled={why !== null} onClick={() => void resume()}>
                Go on with the move
              </button>
              <button type="button" onClick={() => void cancel()}>
                Cancel the move
              </button>
            </div>
          )}
          <button
            type="button"
            disabled={why !== null || underWay !== null}
            aria-describedby={why === null ? undefined : `${id}-why`}
            onClick={open}
          >
            Change where the data is kept
          </button>
          {why === null ? null : (
            <p id={`${id}-why`} className="field-hint">
              {why}
            </p>
          )}
        </>
      ) : null}
      <ChooseTarget store={store} from={from} />
      <FolderTarget store={store} />
      <DropboxTarget store={store} />
      <ServerAddress store={store} />
      <Account store={store} />
      <Passphrase store={store} />
      <RecoveryKey store={store} />
      <Confirm store={store} />
      <Moving store={store} />
      <Outcome store={store} />
    </div>
  );
}
