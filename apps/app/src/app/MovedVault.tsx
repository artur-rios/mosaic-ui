import { useEffect } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { ChallengeForm, CredentialsForm } from '../screens/SignInScreen';
import type { MovedVaultState } from '../stores/moved-vault-store';

/** AF-05: keep a copy of its own, or remove it, asked first. */
function KeepOrRemove({ store }: { store: StoreApi<MovedVaultState> }) {
  const status = useStore(store, (state) => state.status);
  const keepCopy = useStore(store, (state) => state.keepCopy);
  const askRemove = useStore(store, (state) => state.askRemove);
  const remove = useStore(store, (state) => state.remove);
  const dismiss = useStore(store, (state) => state.dismiss);
  const busy = status.state === 'busy';
  if (status.state === 'confirm-remove') {
    return (
      <div role="alertdialog" aria-label="Remove the vault from this device">
        <p>Remove the vault from this device? Its notes and files here are deleted, and its keys forgotten.</p>
        <button type="button" className="button-danger" onClick={() => void remove()}>
          Remove it
        </button>
        <button type="button" onClick={dismiss}>
          Keep it for now
        </button>
      </div>
    );
  }
  return (
    <p>
      <button type="button" disabled={busy} onClick={() => void keepCopy()}>
        Keep a copy on this device
      </button>{' '}
      <button type="button" disabled={busy} onClick={askRemove}>
        Remove it from this device
      </button>
    </p>
  );
}

/**
 * The vault was moved by another device (UC-55 step 5, AF-05): this device no longer syncs with the remote it left, and
 * keeps its data until it follows. Moved to a server: the new address, and signing in there to join it, or, when this
 * app cannot reach it (a web version the server's CORS does not allow), why, with AF-05's choice. Moved to another device: keep a copy
 * of its own, or remove it.
 */
export function MovedVault({ store }: { store: StoreApi<MovedVaultState> }) {
  const moved = useStore(store, (state) => state.moved);
  const unreachable = useStore(store, (state) => state.unreachable);
  const agent = useStore(store, (state) => state.agent);
  const status = useStore(store, (state) => state.status);
  const signIn = useStore(store, (state) => state.signIn);
  const canFollowToFolder = useStore(store, (state) => state.canFollowToFolder);
  const followToFolder = useStore(store, (state) => state.followToFolder);
  const canFollowToDropbox = useStore(store, (state) => state.canFollowToDropbox);
  const followToDropbox = useStore(store, (state) => state.followToDropbox);
  const load = useStore(store, (state) => state.load);

  useEffect(() => {
    void load();
  }, [load]);

  if (moved === null) {
    return null;
  }
  return (
    <section aria-label="The vault was moved" className="shell-notice moved-vault">
      {moved.kind === 'Device' ? (
        <>
          <p role="status">The vault was moved to {moved.deviceName} and no longer syncs.</p>
          <p>Your data here stays readable until you choose.</p>
          <KeepOrRemove store={store} />
        </>
      ) : moved.kind === 'Dropbox' ? (
        agent ? (
          <p role="status">The vault was moved to Dropbox. Pair this device again from a full device there.</p>
        ) : canFollowToDropbox ? (
          <>
            <p role="status">
              The vault was moved to Dropbox. Connect your Dropbox to go on syncing through it: your data stays on this
              device until then.
            </p>
            <button type="button" disabled={status.state === 'busy'} onClick={() => void followToDropbox()}>
              Connect Dropbox
            </button>
          </>
        ) : (
          <>
            <p role="status">
              The vault was moved to Dropbox. Dropbox is not configured in this build of Mosaic, so this device cannot
              follow it there.
            </p>
            <KeepOrRemove store={store} />
          </>
        )
      ) : moved.kind === 'Folder' ? (
        agent ? (
          <p role="status">
            The vault was moved to the folder {moved.address} on this computer. Pair this device again from a full
            device there.
          </p>
        ) : canFollowToFolder ? (
          <>
            <p role="status">
              The vault was moved to the folder {moved.address} on this computer. Choose that folder to go on syncing
              through it: your data stays on this device until then.
            </p>
            <button type="button" disabled={status.state === 'busy'} onClick={() => void followToFolder()}>
              Choose that folder…
            </button>
          </>
        ) : (
          <>
            <p role="status">
              The vault was moved to the folder {moved.address} on a computer. This version of Mosaic cannot sync
              through a folder: only the Windows and Linux apps and the CLI can.
            </p>
            <KeepOrRemove store={store} />
          </>
        )
      ) : agent ? (
        <p role="status">
          The vault was moved to the Mosaic server at {moved.address}. Pair this device again from a full device there.
        </p>
      ) : unreachable === null && signIn !== null ? (
        <>
          <p role="status">
            The vault was moved to the Mosaic server at {moved.address}. Sign in there to go on syncing: your data stays
            on this device until then.
          </p>
          <CredentialsForm store={signIn} links={false} />
          <ChallengeForm store={signIn} />
        </>
      ) : (
        <>
          <p role="status">The vault was moved to the Mosaic server at {moved.address}.</p>
          <p role="alert">{unreachable}</p>
          <KeepOrRemove store={store} />
        </>
      )}
      {status.state === 'busy' ? (
        <p role="status" aria-live="polite">
          Working…
        </p>
      ) : null}
      {status.state === 'failed' ? <p role="alert">{status.problem}</p> : null}
    </section>
  );
}
