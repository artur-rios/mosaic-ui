import type { SessionEndReason } from '@mosaic/core';
import type { ReactNode } from 'react';
import { Link, Navigate, Outlet, useLocation } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { HistoryPanel } from '../screens/HistoryPanel';
import {
  ACCOUNT_PATH,
  KEY_REPLACEMENT_PATH,
  NOTES_PATH,
  PROJECTS_PATH,
  SETTINGS_PATH,
  TRASH_PATH,
} from '../screens/paths';
import { SIGN_IN_PATH } from '../screens/SignInScreen';
import type { CloseAccountState } from '../stores/close-account-store';
import type { KeyReplacementState } from '../stores/key-replacement-store';
import { hasAccount, vaultOpen, type SessionState } from '../stores/session-store';
import { parseThemePreference } from '../theme/theme';
import { useAppContext } from './context';
import { SignOutButton, SignOutNotices } from './SignOut';
import { MovedVault } from './MovedVault';
import { SyncStatus } from './SyncStatus';
import { VaultScanStatus } from './VaultScanStatus';
import { UpdateNotice } from './UpdateNotice';

/**
 * UC-05 AF-01 and AF-02: a renewal found the device session ended, so the app says so and asks to sign in again,
 * taking the device to the sign-in screen, until it signs in.
 */
const ENDED: Readonly<Record<SessionEndReason, string>> = {
  ended: "This device's session has ended. Sign in again.",
  removed:
    'Another device of your account removed this one: it is signed out, and its keys and the account details it kept are removed from it. Sign in again to use it.',
  'account-closed':
    'The account was closed on another device: this device is signed out, and holds nothing of it any more.',
};

function SessionEndedNotice({ store }: { store: StoreApi<SessionState> }) {
  const ended = useStore(store, (state) => state.ended);
  const reason = useStore(store, (state) => state.endReason);
  const { pathname } = useLocation();

  if (!ended) {
    return null;
  }
  return (
    <>
      <p role="alert" className="shell-notice">
        {ENDED[reason ?? 'ended']}
      </p>
      {pathname === SIGN_IN_PATH ? null : <Navigate to={SIGN_IN_PATH} replace />}
    </>
  );
}

/**
 * UC-08 step 5: the account is closed and this device holds nothing of it; the sign-in screen says so, until the
 * device signs in again.
 */
function AccountClosedNotice({ store }: { store: StoreApi<CloseAccountState> }) {
  const closed = useStore(store, (state) => state.status.state === 'closed');
  const { pathname } = useLocation();

  return closed && pathname === SIGN_IN_PATH ? (
    <p role="status" className="shell-notice">
      The account is closed: everything Mosaic&apos;s server kept for it is deleted, and this device holds nothing of
      it. The vault folders on your devices stay as plain files.
    </p>
  ) : null;
}

/**
 * UC-59: keys a removed device held are due, or their replacement paused or waits; the notice leads to replacing them,
 * on every screen but that one.
 */
function KeyReplacementNotice({ store }: { store: StoreApi<KeyReplacementState> }) {
  const status = useStore(store, (state) => state.status);
  const { pathname } = useLocation();
  if (pathname === KEY_REPLACEMENT_PATH || (status.state !== 'due' && status.state !== 'replacing')) {
    return null;
  }
  return (
    <p role="status" className="shell-notice">
      {status.state === 'replacing'
        ? 'The keys of a removed device are being replaced.'
        : 'A removed device held keys that are due to be replaced.'}{' '}
      <Link to={KEY_REPLACEMENT_PATH}>{status.state === 'replacing' ? 'See the progress' : 'Replace now'}</Link>
    </p>
  );
}

/** Where the sync state shows on a device that syncs: a vault kept on this device says it does not (UC-54). */
function KeptOnDevice({ children }: { children?: ReactNode }) {
  return (
    <section aria-label="Sync" className="sync-status" data-status="kept-on-device">
      <span className="sync-status-headline">Kept on this device: it does not sync.</span>
      {children}
    </section>
  );
}

/**
 * The shell around every screen: the app's name, the account (UC-07) and signing in or out (UC-06) when signed in,
 * the theme choice and the screen itself.
 */
export function Layout() {
  const { stores } = useAppContext();
  const preference = useStore(stores.theme, (state) => state.preference);
  const choose = useStore(stores.theme, (state) => state.choose);
  const signedIn = useStore(stores.session, (state) => state.signedIn);
  const keptOnDevice = useStore(stores.session, (state) => state.keptOnDevice);
  const throughFolder = useStore(stores.session, (state) => state.throughFolder);
  const account = useStore(stores.session, hasAccount);
  const open = useStore(stores.session, vaultOpen);

  return (
    <div className="shell">
      <header className="shell-header">
        <Link to="/" className="shell-title">
          Mosaic
        </Link>
        {open ? (
          <>
            <Link to={NOTES_PATH} className="shell-notes">
              Notes
            </Link>
            <Link to={PROJECTS_PATH} className="shell-projects">
              Projects
            </Link>
            <Link to={TRASH_PATH} className="shell-trash">
              Trash
            </Link>
            <Link to={SETTINGS_PATH} className="shell-settings">
              Settings
            </Link>
            {/* A vault kept on this device or synced through a folder has no account to show or sign out of. */}
            {!account ? null : (
              <>
                <Link to={ACCOUNT_PATH} className="shell-account">
                  Account
                </Link>
                <SignOutButton store={stores.signOut} />
              </>
            )}
          </>
        ) : (
          <Link to={SIGN_IN_PATH} className="shell-sign-in">
            Sign in
          </Link>
        )}
        <label className="shell-theme">
          Theme
          <select
            value={preference}
            onChange={(event) => {
              choose(parseThemePreference(event.target.value));
            }}
          >
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
      </header>
      {/* The vault was moved by another device (UC-55 step 5): where it went, and how this device follows it. */}
      <MovedVault store={stores.movedVault} />
      <KeyReplacementNotice store={stores.keyReplacement} />
      {/* The sync region also says what the last comparison of the vault folder found (UC-17 AF-02, AF-03). */}
      {keptOnDevice ? (
        <KeptOnDevice>
          <VaultScanStatus store={stores.vaultScan} />
        </KeptOnDevice>
      ) : signedIn || throughFolder ? (
        <SyncStatus store={stores.sync} billing={stores.billing}>
          <VaultScanStatus store={stores.vaultScan} />
        </SyncStatus>
      ) : null}
      <UpdateNotice store={stores.update} />
      <SessionEndedNotice store={stores.session} />
      <SignOutNotices store={stores.signOut} />
      <AccountClosedNotice store={stores.closeAccount} />
      <main className="shell-main">
        <Outlet />
      </main>
      {open ? <HistoryPanel store={stores.history} /> : null}
    </div>
  );
}
