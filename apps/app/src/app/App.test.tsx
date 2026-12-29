import { PendingChangesError, type SignOutResult } from '@mosaic/core';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { AccountState } from '../stores/account-store';
import { createAddDeviceStore } from '../stores/add-device-store';
import { createCloseAccountStore, type CloseAccountState } from '../stores/close-account-store';
import type { GoogleSignInState } from '../stores/google-sign-in-store';
import type { HomeState } from '../stores/home-store';
import { createSyncStore } from '../stores/sync-store';
import { createDrawingStore } from '../stores/drawing-store';
import { createImageExportStore } from '../stores/image-export-store';
import { createNotesStore } from '../stores/notes-store';
import { createSearchStore } from '../stores/search-store';
import { createDevicesStore } from '../stores/devices-store';
import { createBillingStore } from '../stores/billing-store';
import { createPlansStore } from '../stores/plans-store';
import { createKeyReplacementStore, type KeyReplacementState } from '../stores/key-replacement-store';
import { createPairDeviceStore } from '../stores/pair-device-store';
import type { PasswordResetState } from '../stores/password-reset-store';
import type { RegistrationState } from '../stores/registration-store';
import { createSessionStore } from '../stores/session-store';
import type { SignInState } from '../stores/sign-in-store';
import { createSignOutStore, type SignOutState } from '../stores/sign-out-store';
import { createThemeStore } from '../stores/theme-store';
import { createTrashStore } from '../stores/trash-store';
import { createProjectsStore } from '../stores/projects-store';
import { createBoardStore } from '../stores/board-store';
import { createCommentsStore } from '../stores/comments-store';
import { createHistoryStore } from '../stores/history-store';
import { createMilestonesStore } from '../stores/milestones-store';
import { createTaskEditStore } from '../stores/task-edit-store';
import { createTaskLinkStore, type TaskLinkState } from '../stores/task-link-store';
import { createTaskStore } from '../stores/task-store';
import { createDrawingsStore } from '../stores/drawings-store';
import { createFocusHistoryStore } from '../stores/focus-history-store';
import { createPomodoroStore } from '../stores/pomodoro-store';
import { createPomodoroSettingsStore } from '../stores/pomodoro-settings-store';
import { createTodayStore, type TodayState } from '../stores/today-store';
import { createCalendarStore, type CalendarState } from '../stores/calendar-store';
import { createEventFormStore } from '../stores/event-form-store';
import { createSubscriptionsStore } from '../stores/subscriptions-store';
import { createUpdateStore } from '../stores/update-store';
import { createVaultSetupStore } from '../stores/vault-setup-store';
import { createVaultUnlockStore } from '../stores/vault-unlock-store';
import { createChangePassphraseStore } from '../stores/change-passphrase-store';
import { createVaultRecoveryStore } from '../stores/vault-recovery-store';
import { createVaultScanStore } from '../stores/vault-scan-store';
import { createMovedVaultStore } from '../stores/moved-vault-store';
import { createUploadAgainStore } from '../stores/upload-again-store';
import { createWhereKeptStore } from '../stores/where-kept-store';
import { App } from './App';
import { appRoutes } from './routes';

const idleSignOut = createStore<SignOutState>()(() => ({
  status: { state: 'idle' },
  start: () => Promise.resolve(),
  confirm: () => Promise.resolve(),
  cancel: () => undefined,
  dismiss: () => undefined,
}));

function renderApp(
  path: string,
  update = createUpdateStore(null),
  session = createSessionStore(),
  signOut: StoreApi<SignOutState> = idleSignOut,
  closeAccount: StoreApi<CloseAccountState> = createCloseAccountStore({
    closeAccount: null,
    identity: null,
    onClosed: () => undefined,
  }),
  taskLink: StoreApi<TaskLinkState> = createTaskLinkStore({ workItems: null, sync: null }),
  today: StoreApi<TodayState> = createTodayStore({ today: null, sync: null }),
  calendar: StoreApi<CalendarState> = createCalendarStore({ calendar: null, sync: null }),
  keyReplacement: StoreApi<KeyReplacementState> = createKeyReplacementStore({ replacement: null }),
) {
  const values = new Map<string, string>();
  const theme = createThemeStore({
    storage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
    systemPrefersDark: false,
  });
  const home = createStore<HomeState>()(() => ({
    server: { state: 'reachable', url: 'https://api.example.com', version: '1.0.0' },
    localData: { state: 'ready', schemaVersion: 1 },
    checkServer: () => Promise.resolve(),
    openLocalData: () => Promise.resolve(),
  }));
  const registration = createStore<RegistrationState>()(() => ({
    status: { state: 'invitation-unusable' },
    check: () => Promise.resolve(),
    submit: () => Promise.resolve(),
  }));
  const signIn = createStore<SignInState>()(() => ({
    status: { state: 'credentials', submitting: false, fieldErrors: {}, problem: null },
    submit: () => Promise.resolve(),
    verify: () => Promise.resolve(),
    resend: () => Promise.resolve(),
    restart: () => undefined,
  }));
  const googleSignIn = createStore<GoogleSignInState>()(() => ({
    status: { state: 'idle', problem: null },
    start: () => Promise.resolve(),
    complete: () => new Promise<string>(() => undefined),
    cancel: () => undefined,
  }));
  const form = { state: 'form', submitting: false, fieldErrors: {}, problem: null } as const;
  const passwordReset = createStore<PasswordResetState>()(() => ({
    recovery: form,
    reset: form,
    openRecovery: () => undefined,
    request: () => Promise.resolve(),
    openLink: () => undefined,
    submit: () => Promise.resolve(),
  }));
  const account = createStore<AccountState>()(() => ({
    status: { state: 'idle' },
    load: () => Promise.resolve(),
    forget: () => undefined,
  }));
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  const notes = createNotesStore({ notes: null, sync: null });
  render(
    <App
      router={router}
      context={{
        version: '0.1.0',
        stores: {
          theme,
          home,
          update,
          registration,
          signIn,
          googleSignIn,
          passwordReset,
          session,
          signOut,
          account,
          plans: createPlansStore({ offer: null }),
          billing: createBillingStore({ billing: null, openBillingPage: null, onLive: () => undefined }),
          closeAccount,
          vaultSetup: createVaultSetupStore({ creation: null }),
          vaultUnlock: createVaultUnlockStore({ unlock: null }),
          changePassphrase: createChangePassphraseStore({ change: null }),
          vaultRecovery: createVaultRecoveryStore({ recover: null }),
          addDevice: createAddDeviceStore({ addDevice: null }),
          pairDevice: createPairDeviceStore({ join: null, device: { name: 'Web', platform: 'Web' } }),
          devices: createDevicesStore({ management: null }),
          keyReplacement,
          sync: createSyncStore(null),
          notes,
          search: createSearchStore({ notes: null, web: true }),
          drawing: createDrawingStore({ notes: null, sync: null }),
          imageExport: createImageExportStore({ saveFile: null, notes: null }),
          trash: createTrashStore({ notes: null, sync: null }),
          projects: createProjectsStore({ projects: null, sync: null }),
          board: createBoardStore({ projects: null, sync: null }),
          tasks: createTaskStore({ workItems: null, notes: null }),
          taskEdit: createTaskEditStore({ workItems: null, notes: null, sync: null }),
          comments: createCommentsStore({ comments: null, sync: null }),
          history: createHistoryStore({ history: null, projects: null, sync: null }),
          milestones: createMilestonesStore({ milestones: null, projects: null, sync: null }),
          taskLink,
          today,
          drawings: createDrawingsStore({ notes: null, sync: null }),
          calendar,
          eventForm: createEventFormStore({ events: null, notifier: {} }),
          subscriptions: createSubscriptionsStore({ subscriptions: null, feeds: 'direct', sync: null }),
          pomodoro: createPomodoroStore({ pomodoro: null, notifier: {}, sync: null }),
          focusHistory: createFocusHistoryStore({ pomodoro: null, sync: null }),
          pomodoroSettings: createPomodoroSettingsStore({ pomodoro: null, sync: null }),
          whereKept: createWhereKeptStore({ keeping: null, platform: 'web', vaultFolder: null }),
          vaultScan: createVaultScanStore({ scan: null }),
          move: null,
          uploadAgain: createUploadAgainStore({ upload: null }),
          movedVault: createMovedVaultStore({
            moved: null,
            sync: createSyncStore(null),
            deviceKeys: () => Promise.reject(new Error('Not expected.')),
            device: { name: 'Web', platform: 'Web' },
            agent: () => Promise.resolve(false),
            onFollowed: () => undefined,
          }),
        },
      }}
    />,
  );
  return { router, theme, session, notes };
}

/** A day with one task due and one recent note. */
const VIEW = {
  date: '2026-12-08',
  due: [
    {
      task: { id: 't1', title: 'Pay rent', dueDate: '2026-12-08', dueTime: null },
      project: { key: 'inbox', name: 'Inbox' },
      overdue: false,
    },
  ],
  planned: [],
  suggestions: [],
  recentNotes: [{ itemId: 'n1', path: 'Idea.md', title: 'Idea', changedAt: new Date(0) }],
  pinnedNotes: [],
  milestones: [],
} as unknown as import('@mosaic/core').TodayView;

/** The app at `path` on a signed-in device with its vault open. */
function signedIn(path: string, view = VIEW) {
  const session = createSessionStore();
  session.getState().found(true);
  const today = createTodayStore({ today: () => ({ read: () => Promise.resolve(view) }), sync: null });
  const calendar = createCalendarStore({
    calendar: () => ({ entries: () => Promise.resolve([]), reschedule: () => Promise.reject(new Error('no')) }),
    sync: null,
  });
  return renderApp(path, createUpdateStore(null), session, idleSignOut, undefined, undefined, today, calendar);
}

describe('App', () => {
  it('given keys of a removed device due, when a screen is shown, then a notice leads to replacing them (UC-59)', async () => {
    // Arrange
    const keyReplacement = createKeyReplacementStore({
      replacement: () => ({
        status: () =>
          Promise.resolve({
            pending: true,
            resumable: false,
            needsPassphrase: true,
            keysDue: { vaultKey: true, contentKeyIds: [] },
            claim: null,
          }),
        prepare: () => Promise.reject(new Error('Not expected.')),
        run: () => Promise.reject(new Error('Not expected.')),
      }),
    });
    await keyReplacement.getState().check();
    const { router } = renderApp(
      '/privacy',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      keyReplacement,
    );

    // Act
    await userEvent.click(await screen.findByRole('link', { name: 'Replace now' }));

    // Assert
    expect(router.state.location.pathname).toBe('/keys/replace');
    expect(await screen.findByRole('heading', { name: 'Replace the keys' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Replace now' })).toBeNull();
  });

  it('given the root path, when opened, then shows the home screen with the version', async () => {
    // Act
    renderApp('/');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Mosaic' })).toBeTruthy();
    expect(screen.getByText('Version 0.1.0')).toBeTruthy();
  });

  it('given the password-reset path, when opened, then shows the password-reset page', async () => {
    // Act
    renderApp('/reset-password?token=abc');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Reset your password' })).toBeTruthy();
  });

  it('given the password-reset path, when opened, then asks for the new password', async () => {
    // Act
    renderApp('/reset-password?token=abc');

    // Assert
    expect(await screen.findByRole('form', { name: 'Choose a new password' })).toBeTruthy();
  });

  it('given the forgotten-password path, when opened, then asks for the email to send a link to', async () => {
    // Act
    renderApp('/forgot-password');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Forgot your password?' })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Ask for a reset link' })).toBeTruthy();
  });

  it('given the invitation path, when opened, then shows the invitation page', async () => {
    // Act
    renderApp('/invitation?code=ABC');

    // Assert
    expect(await screen.findByRole('heading', { name: 'You are invited to Mosaic' })).toBeTruthy();
  });

  it("given Google's redirect back, when opened, then says it is signing in with Google", async () => {
    // Act
    renderApp('/sign-in/google#state=s&id_token=t');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Signing in with Google' })).toBeTruthy();
  });

  it('given the sign-in path and a Google client, when opened, then offers Google beside the password', async () => {
    // Act
    renderApp('/sign-in');

    // Assert
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeTruthy();
  });

  it('given the vault setup path, when opened, then asks for the vault passphrase (UC-09)', async () => {
    // Act
    renderApp('/vault/new');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Create your vault' })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Choose the vault passphrase' })).toBeTruthy();
  });

  it('given the sign-in path, when opened, then asks for the email and the password', async () => {
    // Act
    renderApp('/sign-in');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Sign in to Mosaic' })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Sign in' })).toBeTruthy();
  });

  it('given the vault unlock path, when opened, then asks for the vault passphrase', async () => {
    // Act
    renderApp('/vault/unlock');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Unlock your vault' })).toBeTruthy();
    expect(await screen.findByLabelText('Vault passphrase')).toBeTruthy();
  });

  it('given the vault recovery path, when opened, then asks for the recovery key and a new passphrase (UC-13)', async () => {
    // Act
    renderApp('/vault/recover');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Recover your vault' })).toBeTruthy();
    expect(screen.getByLabelText('Recovery key')).toBeTruthy();
  });

  it('given any screen, when the shell is shown, then it links to signing in', async () => {
    // Arrange
    const { router } = renderApp('/');

    // Act
    await userEvent.click(await screen.findByRole('link', { name: 'Sign in' }));

    // Assert
    expect(router.state.location.pathname).toBe('/sign-in');
  });

  it('given an unknown path, when opened, then says the page does not exist and links home', async () => {
    // Act
    renderApp('/nowhere');

    // Assert
    expect(await screen.findByRole('heading', { name: 'This page does not exist' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to the home screen' }).getAttribute('href')).toBe('/');
  });

  it('given the app, when the dark theme is chosen, then the document turns dark', async () => {
    // Arrange
    const { theme } = renderApp('/');

    // Act
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Theme' }), 'dark');

    // Assert
    expect(theme.getState().theme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('given a newer release found, when a screen opens, then the shell offers it', async () => {
    // Arrange
    const update = createUpdateStore({
      check: () => Promise.resolve({ version: '2.0.0', downloadAndInstall: () => Promise.resolve() }),
    });
    await update.getState().check();

    // Act
    renderApp('/invitation?code=ABC', update);

    // Assert
    expect(await screen.findByRole('button', { name: 'Install' })).toBeDefined();
    expect(screen.getByText('Mosaic 2.0.0 is available.')).toBeDefined();
  });

  it('given the session ended under a signed-in screen, when the app is told, then it says so and goes to the sign-in screen (UC-05 AF-01)', async () => {
    // Arrange
    const session = createSessionStore();
    const { router } = renderApp('/vault/unlock', createUpdateStore(null), session);

    // Act
    act(() => {
      session.getState().end();
    });

    // Assert
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      "This device's session has ended. Sign in again.",
    );
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(screen.getByRole('heading', { name: 'Sign in to Mosaic' })).toBeTruthy();
  });

  it.each([
    [
      'removed',
      'Another device of your account removed this one: it is signed out, and its keys and the account details it kept are removed from it. Sign in again to use it.',
    ],
    [
      'account-closed',
      'The account was closed on another device: this device is signed out, and holds nothing of it any more.',
    ],
  ] as const)(
    'given the session ended live as %s, when the app is told, then it says why (UC-14 step 5)',
    async (reason, text) => {
      // Arrange
      const session = createSessionStore();
      renderApp('/vault/unlock', createUpdateStore(null), session);

      // Act
      act(() => {
        session.getState().end(reason);
      });

      // Assert
      expect(await screen.findByRole('alert')).toHaveProperty('textContent', text);
    },
  );

  it('given the session resumed, when the device signs in again, then nothing is asked any more', async () => {
    // Arrange
    const session = createSessionStore();
    session.getState().end();
    renderApp('/sign-in', createUpdateStore(null), session);
    await screen.findByText("This device's session has ended. Sign in again.");

    // Act
    act(() => {
      session.getState().resume();
    });

    // Assert
    expect(screen.queryByText("This device's session has ended. Sign in again.")).toBeNull();
  });
});

type SignOutCall = (options: { discardPendingChanges: boolean }) => Promise<SignOutResult>;

/** A signed-in device on `path`, whose sign-out answers as `signOut` does. */
function renderSignedIn(path: string, signOut: SignOutCall) {
  const session = createSessionStore();
  session.getState().found(true);
  const calls = vi.fn<SignOutCall>(signOut);
  const store = createSignOutStore({
    signOut: () => Promise.resolve({ signOut: calls }),
    onSignedOut: () => {
      session.getState().signedOut();
    },
  });
  const rendered = renderApp(path, createUpdateStore(null), session, store);
  return { ...rendered, calls };
}

function withPending(pending: number, result: SignOutResult = { serverSession: 'ended' }): SignOutCall {
  return ({ discardPendingChanges }) =>
    discardPendingChanges || pending === 0 ? Promise.resolve(result) : Promise.reject(new PendingChangesError(pending));
}

describe('Signing out (UC-06)', () => {
  it('given a signed-in device, when a screen is shown, then the header offers to sign out instead of in', async () => {
    // Act
    renderSignedIn('/vault/new', withPending(0));

    // Assert
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
  });

  it('given no changes waiting, when the User signs out, then the app shows the sign-in screen saying so (main flow)', async () => {
    // Arrange
    const { router, calls } = renderSignedIn('/vault/new', withPending(0));

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    // Assert
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'This device is signed out.');
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(screen.getByRole('heading', { name: 'Sign in to Mosaic' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(calls).toHaveBeenCalledExactlyOnceWith({ discardPendingChanges: false });
  });

  it('given changes waiting, when the User signs out, then the app warns about them before anything is signed out', async () => {
    // Arrange
    renderSignedIn('/vault/new', withPending(2));

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    // Assert
    const dialog = await screen.findByRole('alertdialog', { name: 'Sign out with changes not uploaded?' });
    expect(dialog.textContent).toContain('2 changes have not been uploaded yet.');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  it('given the warning about one change, when shown, then it counts one change', async () => {
    // Arrange
    renderSignedIn('/vault/new', withPending(1));

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    // Assert
    expect((await screen.findByRole('alertdialog')).textContent).toContain('1 change has not been uploaded yet.');
  });

  it('given the warning, when the User cancels, then nothing is signed out (AF-01)', async () => {
    // Arrange
    const { router, calls } = renderSignedIn('/vault/new', withPending(2));
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await screen.findByRole('alertdialog');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(router.state.location.pathname).toBe('/vault/new');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(calls).toHaveBeenCalledOnce();
  });

  it('given the warning, when shown, then the button that signs out anyway carries the destructive look', async () => {
    // Arrange
    renderSignedIn('/vault/new', withPending(2));

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await screen.findByRole('alertdialog');

    // Assert
    expect(screen.getByRole('button', { name: 'Sign out anyway' }).classList.contains('button-danger')).toBe(true);
    expect(screen.getByRole('button', { name: 'Cancel' }).classList.contains('button-danger')).toBe(false);
  });

  it('given the warning, when the User signs out anyway, then the device is signed out', async () => {
    // Arrange
    const { router, calls } = renderSignedIn('/vault/new', withPending(2));
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await screen.findByRole('alertdialog');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));

    // Assert
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'This device is signed out.');
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(calls).toHaveBeenLastCalledWith({ discardPendingChanges: true });
  });

  it('given the device offline, when the User signs out, then it is signed out and the app says the session will end on its own (AF-02)', async () => {
    // Arrange
    const { router } = renderSignedIn('/vault/unlock', withPending(0, { serverSession: 'not-ended' }));

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    // Assert
    expect(await screen.findByRole('status')).toHaveProperty(
      'textContent',
      "This device is signed out. The server could not be reached, so this device's session ends when it expires, or when you remove this device from another one.",
    );
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy();
  });

  it('given secure storage refusing, when the User signs out, then the app says so and the device stays signed in', async () => {
    // Arrange
    const { router } = renderSignedIn('/vault/new', () => Promise.reject(new Error('The keychain is locked.')));

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    // Assert
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'This device could not be signed out: its secure storage could not be used. Try again.',
    );
    expect(router.state.location.pathname).toBe('/vault/new');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  it('given a device that signed out, when the User goes elsewhere, then the app lets it and stops saying it', async () => {
    // Arrange
    const { router } = renderSignedIn('/vault/new', withPending(0));
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await screen.findByRole('status');

    // Act
    await act(() => router.navigate('/'));

    // Assert
    expect(router.state.location.pathname).toBe('/');
    expect(screen.queryByText('This device is signed out.')).toBeNull();
  });
});

describe('Creating a note (UC-18)', () => {
  it('given a signed-in device, when a screen is shown, then the header links the notes', async () => {
    // Arrange
    const { router } = renderSignedIn('/vault/new', withPending(0));

    // Act
    await userEvent.click(await screen.findByRole('link', { name: 'Notes' }));

    // Assert
    expect(router.state.location.pathname).toBe('/notes');
    expect(await screen.findByRole('heading', { name: 'Notes' })).toBeTruthy();
  });

  it('given a signed-out device, when a screen is shown, then the header does not link the notes', async () => {
    // Act
    renderApp('/');

    // Assert
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Notes' })).toBeNull();
  });
});

describe('Making a drawing (UC-26)', () => {
  it('given a drawing asked to open on the notes screen, when it opens, then the canvas route shows it, and Close goes back to the notes', async () => {
    // Arrange
    const { router, notes } = renderApp('/notes');
    await screen.findByRole('heading', { name: 'Notes' });

    // Act
    act(() => {
      notes.setState({ drawingToOpen: { path: 'Sketches/Plan.excalidraw', seq: 1 } });
    });

    // Assert
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe('/drawing');
    });
    expect(router.state.location.search).toBe('?path=Sketches%2FPlan.excalidraw');
    expect(await screen.findByRole('region', { name: 'Drawing Plan' })).toBeTruthy();
    expect(notes.getState().drawingToOpen).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Close the drawing' }));
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe('/notes');
    });
  });

  it('given the canvas route opened directly, when it is closed, then the notes show', async () => {
    // Arrange
    const { router } = renderApp('/drawing?path=Plan.excalidraw');
    await screen.findByRole('region', { name: 'Drawing Plan' });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Close the drawing' }));

    // Assert
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe('/notes');
    });
  });
});

describe('Following a link to a task (UC-37)', () => {
  const ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

  it('given a task found, when its link opens, then its board opens with it, in place of the link', async () => {
    // Arrange
    const taskLink = createTaskLinkStore({
      workItems: () => ({
        locateTask: () =>
          Promise.resolve({ state: 'open', task: { id: ID }, project: { key: 'home' } } as unknown as Awaited<
            ReturnType<import('@mosaic/core').WorkItems['locateTask']>
          >),
      }),
      sync: null,
    });

    // Act
    const { router } = renderApp(
      `/tasks/${ID}`,
      createUpdateStore(null),
      createSessionStore(),
      idleSignOut,
      undefined,
      taskLink,
    );

    // Assert
    await vi.waitFor(() => {
      expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(`/projects/home?task=${ID}`);
    });
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('given no vault, when a link to a task opens, then it says tasks need one', async () => {
    // Act
    renderApp(`/tasks/${ID}`);

    // Assert
    expect(await screen.findByText('Tasks need a vault: sign in to a server and create or unlock it.')).toBeTruthy();
  });
});

describe('Restoring from the Trash (UC-51)', () => {
  it('given a signed-in device, when a screen is shown, then the header links the Trash', async () => {
    // Arrange
    const { router } = renderSignedIn('/vault/new', withPending(0));

    // Act
    await userEvent.click(await screen.findByRole('link', { name: 'Trash' }));

    // Assert
    expect(router.state.location.pathname).toBe('/trash');
    expect(await screen.findByRole('heading', { name: 'Trash', level: 1 })).toBeTruthy();
  });

  it('given a signed-out device, when a screen is shown, then the header does not link the Trash', async () => {
    // Act
    renderApp('/');

    // Assert
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Trash' })).toBeNull();
  });
});

describe('Creating a project (UC-28)', () => {
  it('given a signed-in device, when a screen is shown, then the header links the projects', async () => {
    // Arrange
    const { router } = renderSignedIn('/vault/new', withPending(0));

    // Act
    await userEvent.click(await screen.findByRole('link', { name: 'Projects' }));

    // Assert
    expect(router.state.location.pathname).toBe('/projects');
    expect(await screen.findByRole('heading', { name: 'Projects', level: 1 })).toBeTruthy();
  });

  it("given a project's key in the path, when opened, then its board screen shows", async () => {
    // Act
    renderSignedIn('/projects/app', withPending(0));

    // Assert
    expect(await screen.findByRole('heading', { name: 'Board', level: 1 })).toBeTruthy();
  });

  it('given a signed-out device, when a screen is shown, then the header does not link the projects', async () => {
    // Act
    renderApp('/');

    // Assert
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Projects' })).toBeNull();
  });
});

describe("This device's settings (UC-19 step 4)", () => {
  it('given a signed-in device, when a screen is shown, then the header links the settings', async () => {
    // Arrange
    const { router } = renderSignedIn('/vault/new', withPending(0));

    // Act
    await userEvent.click(await screen.findByRole('link', { name: 'Settings' }));

    // Assert
    expect(router.state.location.pathname).toBe('/settings');
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy();
  });
});

describe('Viewing the account (UC-07)', () => {
  it('given a signed-in device, when a screen is shown, then the header links the account screen', async () => {
    // Arrange
    const { router } = renderSignedIn('/vault/new', withPending(0));

    // Act
    await userEvent.click(await screen.findByRole('link', { name: 'Account' }));

    // Assert
    expect(router.state.location.pathname).toBe('/account');
    expect(await screen.findByRole('heading', { name: 'Your account' })).toBeTruthy();
  });

  it('given a signed-out device, when a screen is shown, then the header does not link the account screen', async () => {
    // Act
    renderApp('/');

    // Assert
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Account' })).toBeNull();
  });

  it.each([
    ['/features', 'Features'],
    ['/prices', 'Prices'],
    ['/terms', 'Terms of service'],
    ['/refund-policy', 'Refund policy'],
  ])('given the public page %s, when opened in the app, then it shows it (UC-71)', async (path, heading) => {
    // Act
    renderApp(path);

    // Assert
    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeTruthy();
  });

  it('given the plans path without a server, when opened, then it says there are no plans to show (UC-71)', async () => {
    // Act
    renderApp('/account/plans');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Plans' })).toBeTruthy();
    expect(
      await screen.findByText('This vault is not kept on a Mosaic server, so there are no plans to show.'),
    ).toBeTruthy();
  });

  it('given the privacy path, when opened, then shows the privacy notice (FR-AC-16)', async () => {
    // Act
    renderApp('/privacy');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Privacy notice' })).toBeTruthy();
    expect(screen.getByText(/keeps a copy of your name and email address/u)).toBeTruthy();
  });
});

describe('Closing the account (UC-08)', () => {
  function renderClosing(answer: () => Promise<{ kind: 'closed' }>) {
    const session = createSessionStore();
    session.getState().found(true);
    const close = vi.fn(answer);
    const closeAccount = createCloseAccountStore({
      closeAccount: () => Promise.resolve({ close }),
      identity: null,
      onClosed: () => {
        session.getState().signedOut();
      },
    });
    const rendered = renderApp('/account/close', createUpdateStore(null), session, idleSignOut, closeAccount);
    return { ...rendered, close };
  }

  it('given a signed-in device, when the User confirms with the password, then the account is closed and the sign-in screen says so (main flow)', async () => {
    // Arrange
    const { router, close } = renderClosing(() => Promise.resolve({ kind: 'closed' }));
    await userEvent.type(await screen.findByLabelText('Password'), 'correct horse battery');
    await userEvent.click(screen.getByRole('button', { name: 'Close the account' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Close the account for good?' });

    // Act
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close the account' }));

    // Assert
    expect(close).toHaveBeenCalledExactlyOnceWith({ password: 'correct horse battery' });
    expect(await screen.findByRole('heading', { name: 'Sign in to Mosaic' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(screen.getByRole('status').textContent).toMatch(/^The account is closed/u);
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy();
  });

  it('given the confirmation, when the User cancels, then nothing is closed and the closure stays open (AF-02)', async () => {
    // Arrange
    const { router, close } = renderClosing(() => Promise.resolve({ kind: 'closed' }));
    await userEvent.type(await screen.findByLabelText('Password'), 'correct horse battery');
    await userEvent.click(screen.getByRole('button', { name: 'Close the account' }));

    // Act
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(close).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(router.state.location.pathname).toBe('/account/close');
  });
});

describe('The Today dashboard (UC-38)', () => {
  it('given a signed-in device with its vault, when the app opens, then it opens on the dashboard, its status with it (FR-TD-01)', async () => {
    // Act
    signedIn('/');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Today', level: 1 })).toBeTruthy();
    expect(await screen.findByRole('link', { name: 'Pay rent, Inbox, due 2026-12-08' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'This device' })).getByText('Version 0.1.0')).toBeTruthy();
  });

  it('given a signed-out device, when the app opens, then the home screen shows as before', async () => {
    // Act
    renderApp('/');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Mosaic', level: 1 })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Today' })).toBeNull();
  });

  it('given the dashboard, when a due task is followed, then its board opens with it', async () => {
    // Arrange
    const { router } = signedIn('/');

    // Act
    await userEvent.click(await screen.findByRole('link', { name: 'Pay rent, Inbox, due 2026-12-08' }));

    // Assert
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/projects/inbox?task=t1');
  });

  it('given the dashboard, when New note is chosen, then the notes open on a new note at the top of the vault', async () => {
    // Arrange
    const { router, notes } = signedIn('/');

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'New note' }));

    // Assert
    expect(router.state.location.pathname).toBe('/notes');
    expect(notes.getState().creating).toEqual({ folder: '' });
  });

  it('given the dashboard, when a recent note is chosen, then the notes open', async () => {
    // Arrange
    const { router, notes } = signedIn('/');
    const openNote = vi.spyOn(notes.getState(), 'openNote');

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Idea' }));

    // Assert
    expect(router.state.location.pathname).toBe('/notes');
    expect(openNote).toHaveBeenCalledWith('Idea.md');
  });

  it('given the Pomodoro link, when followed, then the Pomodoro view opens (UC-45, FR-TD-08)', async () => {
    // Arrange
    const { router } = signedIn('/');

    // Act
    await userEvent.click(await screen.findByRole('link', { name: 'Pomodoro' }));

    // Assert
    expect(router.state.location.pathname).toBe('/pomodoro');
    expect(await screen.findByRole('heading', { name: 'Pomodoro', level: 1 })).toBeTruthy();
  });

  it('given the focus history’s address, when opened, then the focus history shows (UC-48)', async () => {
    // Act
    const { router } = signedIn('/pomodoro/history?period=month');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Focus history', level: 1 })).toBeTruthy();
    expect(router.state.location.search).toBe('?period=month');
  });

  it('given the Pomodoro settings’ address, when opened, then the Pomodoro settings show (UC-49)', async () => {
    // Act
    signedIn('/pomodoro/settings');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Pomodoro settings', level: 1 })).toBeTruthy();
  });

  it('given the calendar link, when followed, then the calendar shows today’s month (UC-40)', async () => {
    // Arrange
    const { router } = signedIn('/');

    // Act
    await userEvent.click(await screen.findByRole('link', { name: 'Calendar' }));

    // Assert
    expect(router.state.location.pathname).toBe('/calendar');
    expect(await screen.findByRole('heading', { name: 'Calendar', level: 1 })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Month' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('given the calendar’s address with a view and a day, when opened, then that view shows that day’s period, and a move is kept in the address (UC-40)', async () => {
    // Arrange
    const session = createSessionStore();
    session.getState().found(true);
    const entries = [
      {
        kind: 'work-item',
        id: 't1',
        title: 'Pay rent',
        date: '2026-12-09',
        time: '18:00',
        done: false,
        task: { id: 't1' },
        project: { key: 'inbox', name: 'Inbox' },
      },
    ] as unknown as import('@mosaic/core').CalendarEntry[];
    const calendar = createCalendarStore({
      calendar: () => ({ entries: () => Promise.resolve(entries), reschedule: () => Promise.reject(new Error('no')) }),
      sync: null,
    });
    const { router } = renderApp(
      '/calendar?view=week&date=2026-12-09',
      createUpdateStore(null),
      session,
      idleSignOut,
      undefined,
      undefined,
      undefined,
      calendar,
    );

    // Act
    const link = await screen.findByRole('link', { name: 'Task: Pay rent, Inbox, at 18:00, open' });
    const title = screen.getByRole('heading', { level: 2 }).textContent;
    await userEvent.click(screen.getByRole('button', { name: 'Next week' }));
    const moved = `${router.state.location.pathname}${router.state.location.search}`;
    await userEvent.click(screen.getByRole('button', { name: 'Previous week' }));
    await userEvent.click(await screen.findByRole('link', { name: 'Task: Pay rent, Inbox, at 18:00, open' }));

    // Assert
    expect(link).toBeTruthy();
    expect(title).toBe('Dec 7 – Dec 13, 2026');
    expect(moved).toBe('/calendar?view=week&date=2026-12-16');
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/projects/inbox?task=t1');
  });

  it('given the drawings link, when followed, then the drawings show', async () => {
    // Arrange
    const { router } = signedIn('/');

    // Act
    await userEvent.click(await screen.findByRole('link', { name: 'Drawings' }));

    // Assert
    expect(router.state.location.pathname).toBe('/drawings');
    expect(await screen.findByRole('heading', { name: 'Drawings', level: 1 })).toBeTruthy();
  });
});

describe('App: a vault kept on this device (UC-54)', () => {
  it('given the vault kept on this device, when the app opens, then the header links the vault, says it does not sync, and offers no account or sign-in', async () => {
    // Act
    renderApp('/settings', createUpdateStore(null), createSessionStore({ keptOnDevice: true }));

    // Assert
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy();
    for (const name of ['Notes', 'Projects', 'Trash', 'Settings']) {
      expect(screen.getByRole('link', { name })).toBeTruthy();
    }
    expect(screen.queryByRole('link', { name: 'Account' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Sync' }).textContent).toBe('Kept on this device: it does not sync.');
  });
});

describe('App: the shell on Bifrost', () => {
  it('given a signed-in account, when the shell shows, then each of its links and the theme choice is there once', async () => {
    // Act
    signedIn('/settings');
    await screen.findByRole('heading', { name: 'Settings', level: 1 });

    // Assert
    for (const name of ['Mosaic', 'Notes', 'Projects', 'Trash', 'Settings', 'Account']) {
      expect(screen.getAllByRole('link', { name })).toHaveLength(1);
    }
    expect(screen.getAllByRole('button', { name: 'Sign out' })).toHaveLength(1);
    expect(screen.getAllByRole('combobox', { name: 'Theme' })).toHaveLength(1);
  });

  it('given the shell, when its logo is drawn, then it is decorative and the link is still named Mosaic', async () => {
    // Act
    signedIn('/settings');
    const link = await screen.findByRole('link', { name: 'Mosaic' });

    // Assert
    const logo = link.querySelector('img');
    expect(logo?.getAttribute('alt')).toBe('');
    expect(logo?.getAttribute('aria-hidden')).toBe('true');
    expect(link.querySelector('.shell-title-text')?.textContent).toBe('Mosaic');
  });

  it.each([
    ['/notes', 'Notes'],
    ['/', 'Mosaic'],
  ])('given the app at %s, when the shell shows, then the %s link alone is the current page', async (path, name) => {
    // Act
    signedIn(path);
    await screen.findByRole('link', { name: 'Notes' });

    // Assert
    const current = [...document.querySelectorAll('.shell-header [aria-current]')];
    expect(current).toEqual([screen.getByRole('link', { name })]);
    expect(current[0]?.getAttribute('aria-current')).toBe('page');
  });

  it("given the shell's links, when read, then each icon is hidden from assistive technology", async () => {
    // Act
    signedIn('/settings');
    await screen.findByRole('link', { name: 'Notes' });

    // Assert
    const icons = [...document.querySelectorAll('.shell-header svg')];
    expect(icons).toHaveLength(6);
    expect(icons.map((icon) => icon.getAttribute('aria-hidden'))).toEqual(icons.map(() => 'true'));
  });

  it('given the vault closed, when the shell shows, then Sign in is alone in the navigation', async () => {
    // Act
    renderApp('/');
    await screen.findByRole('link', { name: 'Sign in' });

    // Assert
    const navigation = document.querySelector('.shell-nav');
    expect(navigation?.classList.contains('shell-nav-single')).toBe(true);
    expect([...document.querySelectorAll('.shell-nav a')]).toEqual([screen.getByRole('link', { name: 'Sign in' })]);
  });

  it('given the shell, when its notices and the screen are drawn, then they are inside the content panel, after the header', async () => {
    // Arrange
    const update = createUpdateStore({
      check: () => Promise.resolve({ version: '2.0.0', downloadAndInstall: () => Promise.resolve() }),
    });
    await update.getState().check();

    // Act
    renderApp('/settings', update, createSessionStore({ keptOnDevice: true }));
    const sync = await screen.findByRole('region', { name: 'Sync' });

    // Assert
    const content = document.querySelector('.shell-header + .shell-content');
    expect([...(content?.children ?? [])]).toEqual([
      sync,
      document.querySelector('.update-notice'),
      screen.getByRole('main'),
    ]);
  });
});
