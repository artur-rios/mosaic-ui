import { useEffect, useId, useRef } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { KeepingOption, KeepingProblem, KeepingState } from '../stores/keeping-store';
import { LATER, remoteFolderProblemText } from '../stores/keeping-store';

const LABELS: Readonly<Record<KeepingOption, string>> = {
  device: 'On this device only',
  folder: 'A folder on this computer',
  dropbox: 'Dropbox',
  onedrive: 'OneDrive',
  server: 'A Mosaic server',
};

function describeOption(option: KeepingOption, inBrowser: boolean): string {
  switch (option) {
    case 'device':
      return inBrowser
        ? 'The vault stays in this browser, unencrypted, and never syncs: no account and no passphrase.'
        : 'The vault stays on this device, unencrypted, and never syncs: no account and no passphrase.';
    case 'folder':
      return 'Sync with the Mosaic CLI on this computer, or with another app syncing that folder, through a folder you pick. No account; everything in it is end-to-end encrypted.';
    case 'dropbox':
      return 'Sync your devices through your Dropbox: Mosaic keeps the vault, end-to-end encrypted, in its own folder there and reaches nothing else. No Mosaic account.';
    case 'onedrive':
      return 'Sync your devices through your OneDrive. It comes later.';
    case 'server':
      return 'Sync your devices through a Mosaic server, with an account. Everything is end-to-end encrypted.';
  }
}

function describeProblem(problem: KeepingProblem, address: string | null): string {
  switch (problem) {
    case 'choose-one':
      return 'Choose where to keep your data.';
    case 'invalid-address':
      return 'The server address must be an https:// URL.';
    case 'no-answer':
      return `The server at ${address ?? ''} does not answer. Check the address and your connection, or choose another way to keep your data.`;
    case 'not-mosaic':
      return `${address ?? 'That address'} answers, but not as a Mosaic server. Check the address, or choose another way to keep your data.`;
  }
}

/** The web version's warning before the vault is kept in the browser (UC-54 AF-01, FR-VK-23). */
export const BROWSER_WARNING =
  "Clearing this site's data in your browser deletes the vault, with everything in it. Nothing is kept anywhere else.";

/** The web version's hint by the server's address, which it cannot change (its content security policy). */
export const WEB_SERVER_HINT =
  'The web version works with the server it is served from. Use the desktop app or the CLI for another server.';

function Question({ store }: { store: StoreApi<KeepingState> }) {
  const options = useStore(store, (state) => state.options);
  const option = useStore(store, (state) => state.option);
  const address = useStore(store, (state) => state.address);
  const addressEditable = useStore(store, (state) => state.addressEditable);
  const inBrowser = useStore(store, (state) => state.inBrowser);
  const dropboxConfigured = useStore(store, (state) => state.dropboxConfigured);
  const checking = useStore(store, (state) => state.checking);
  const problem = useStore(store, (state) => state.problem);
  const problemAddress = useStore(store, (state) => state.problemAddress);
  const select = useStore(store, (state) => state.select);
  const setAddress = useStore(store, (state) => state.setAddress);
  const submit = useStore(store, (state) => state.submit);
  const id = useId();

  return (
    <form
      className="screen-steps screen-card"
      aria-labelledby={`${id}-heading`}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h1 id={`${id}-heading`}>Where should Mosaic keep your data?</h1>
      <p>You can change this later in the settings.</p>
      <fieldset role="radiogroup" aria-labelledby={`${id}-heading`}>
        {options.map((each) => {
          const later = LATER[each] !== undefined || (each === 'dropbox' && !dropboxConfigured);
          return (
            <div key={each} className="field">
              <label>
                <input
                  type="radio"
                  name={`${id}-keeping`}
                  value={each}
                  checked={option === each}
                  disabled={later}
                  aria-describedby={`${id}-${each}`}
                  onChange={() => {
                    select(each);
                  }}
                />
                {LABELS[each]}
              </label>
              <p id={`${id}-${each}`} className="field-hint">
                {each === 'dropbox' && !dropboxConfigured
                  ? 'Dropbox is not configured in this build of Mosaic.'
                  : describeOption(each, inBrowser)}
              </p>
              {each === 'device' && option === 'device' && inBrowser ? (
                <p role="alert" className="field-error vault-warning">
                  {BROWSER_WARNING}
                </p>
              ) : null}
              {each === 'server' && option === 'server' ? (
                <div className="field">
                  <label htmlFor={`${id}-address`}>Server address</label>
                  <input
                    id={`${id}-address`}
                    type="url"
                    autoComplete="url"
                    spellCheck={false}
                    value={address}
                    readOnly={!addressEditable}
                    aria-describedby={addressEditable ? undefined : `${id}-address-hint`}
                    onChange={(event) => {
                      setAddress(event.target.value);
                    }}
                  />
                  {addressEditable ? null : (
                    <p id={`${id}-address-hint`} className="field-hint">
                      {WEB_SERVER_HINT}
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
      </fieldset>
      {problem === null ? null : (
        <p role="alert" className="field-error">
          {describeProblem(problem, problemAddress)}
        </p>
      )}
      {checking ? (
        <p role="status" aria-live="polite">
          Checking the server…
        </p>
      ) : null}
      <button type="submit" disabled={checking}>
        {option === 'device' && inBrowser ? 'Keep it in this browser' : 'Continue'}
      </button>
    </form>
  );
}

/** Connecting Dropbox (UC-57 step 1): in the browser, Mosaic asking for its own folder there only. */
function ConnectDropbox({ store }: { store: StoreApi<KeepingState> }) {
  const connecting = useStore(store, (state) => state.connectingDropbox);
  const problem = useStore(store, (state) => state.dropboxProblem);
  const connectDropbox = useStore(store, (state) => state.connectDropbox);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();

  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <section className="screen-steps screen-card" aria-labelledby={`${id}-heading`}>
      <h1 id={`${id}-heading`} ref={heading} tabIndex={-1}>
        Connect your Dropbox
      </h1>
      <p>
        Dropbox asks you to allow Mosaic into its own folder, Apps/Mosaic: Mosaic reaches nothing else in your Dropbox.
        A new vault is created there, or the one already there is joined with its passphrase or from another device.
      </p>
      {problem === null ? null : (
        <p role="alert" className="field-error">
          {problem}
        </p>
      )}
      <button type="button" disabled={connecting} onClick={() => void connectDropbox()}>
        {connecting ? 'Connecting Dropbox…' : 'Connect Dropbox'}
      </button>
    </section>
  );
}

/** The folder to sync through (UC-56 step 1): picked with the system's dialog, apart from the vault folder. */
function RemoteFolder({ store }: { store: StoreApi<KeepingState> }) {
  const picking = useStore(store, (state) => state.pickingFolder);
  const problem = useStore(store, (state) => state.remoteProblem);
  const problemFolder = useStore(store, (state) => state.remoteProblemFolder);
  const chooseRemoteFolder = useStore(store, (state) => state.chooseRemoteFolder);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();

  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <section className="screen-steps screen-card" aria-labelledby={`${id}-heading`}>
      <h1 id={`${id}-heading`} ref={heading} tabIndex={-1}>
        Which folder should Mosaic sync through?
      </h1>
      <p>
        Mosaic keeps the encrypted vault in this folder, and the Mosaic CLI, or another app syncing the folder, syncs
        with this app through it. Pick an empty folder to create a vault, or the folder where Mosaic already keeps one
        to join it. It must be apart from the vault folder.
      </p>
      {problem === null ? null : (
        <p role="alert" className="field-error">
          {remoteFolderProblemText(problem, problemFolder)}
        </p>
      )}
      <button type="button" disabled={picking} onClick={() => void chooseRemoteFolder()}>
        Choose the folder…
      </button>
    </section>
  );
}

function VaultFolder({ store }: { store: StoreApi<KeepingState> }) {
  const defaultFolder = useStore(store, (state) => state.defaultFolder);
  const picking = useStore(store, (state) => state.pickingFolder);
  const unusable = useStore(store, (state) => state.unusableFolder);
  const keepDefaultFolder = useStore(store, (state) => state.keepDefaultFolder);
  const chooseFolder = useStore(store, (state) => state.chooseFolder);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();

  // The question is gone: the next one takes the focus, so a screen reader reads it.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <section className="screen-steps screen-card" aria-labelledby={`${id}-heading`}>
      <h1 id={`${id}-heading`} ref={heading} tabIndex={-1}>
        Where should the vault folder be?
      </h1>
      <p>
        Your notes and drawings are files in this folder, which other apps can open too. Pick an empty folder, or one
        that already holds notes, such as an Obsidian vault: Mosaic adds them to the vault.
      </p>
      {unusable === null ? null : (
        <p role="alert" className="field-error">
          {unusable === ''
            ? 'Mosaic cannot read and write that folder. Choose another folder.'
            : `Mosaic cannot read and write ${unusable}. Choose another folder.`}
        </p>
      )}
      <button type="button" disabled={picking || defaultFolder === null} onClick={() => void keepDefaultFolder()}>
        {defaultFolder === null ? 'Use the default folder' : `Use ${defaultFolder}`}
      </button>
      <button type="button" disabled={picking} onClick={() => void chooseFolder()}>
        Choose another folder…
      </button>
    </section>
  );
}

/**
 * The first-open question (UC-54): how the data is kept, when the app opens with no vault on the device, then the
 * vault folder on an installed app. Shown before the app opens; once answered, the app opens with the answer.
 */
export function FirstOpenScreen({ store }: { store: StoreApi<KeepingState> }) {
  const step = useStore(store, (state) => state.step);
  return (
    <main className="shell-main first-open">
      {step === 'question' ? <Question store={store} /> : null}
      {step === 'dropbox' ? <ConnectDropbox store={store} /> : null}
      {step === 'folder' ? <VaultFolder store={store} /> : null}
      {step === 'remote' ? <RemoteFolder store={store} /> : null}
      {step === 'kept' ? (
        <p role="status" aria-live="polite" className="state-note">
          Opening Mosaic…
        </p>
      ) : null}
    </main>
  );
}
