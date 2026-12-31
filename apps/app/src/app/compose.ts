import { AgentKeyStore, KEEPING_SETTING, SubscriptionRefresher, type DeviceSession } from '@mosaic/core';

import { describeDevice } from '../platform/device';
import type { AppServices } from '../platform/services';
import { createAccountStore } from '../stores/account-store';
import { createBillingStore } from '../stores/billing-store';
import { createPlansStore } from '../stores/plans-store';
import { createCloseAccountStore } from '../stores/close-account-store';
import { createGoogleSignInStore } from '../stores/google-sign-in-store';
import { createHomeStore } from '../stores/home-store';
import { createDrawingStore } from '../stores/drawing-store';
import { createImageExportStore } from '../stores/image-export-store';
import { createNotesStore } from '../stores/notes-store';
import { createFocusHistoryStore } from '../stores/focus-history-store';
import { createPomodoroStore } from '../stores/pomodoro-store';
import { createPomodoroSettingsStore } from '../stores/pomodoro-settings-store';
import { createProjectsStore } from '../stores/projects-store';
import { createBoardStore } from '../stores/board-store';
import { createCalendarStore } from '../stores/calendar-store';
import { createSubscriptionsStore } from '../stores/subscriptions-store';
import { createEventFormStore } from '../stores/event-form-store';
import { createCommentsStore } from '../stores/comments-store';
import { createHistoryStore } from '../stores/history-store';
import { createMilestonesStore } from '../stores/milestones-store';
import { createTaskEditStore } from '../stores/task-edit-store';
import { createTaskLinkStore } from '../stores/task-link-store';
import { createTaskStore } from '../stores/task-store';
import { createPasswordResetStore } from '../stores/password-reset-store';
import { createRegistrationStore } from '../stores/registration-store';
import { createSearchStore } from '../stores/search-store';
import { createSessionStore, vaultOpen } from '../stores/session-store';
import { createAddDeviceStore } from '../stores/add-device-store';
import { createPairDeviceStore } from '../stores/pair-device-store';
import { createSignInStore } from '../stores/sign-in-store';
import { createSignOutStore } from '../stores/sign-out-store';
import { createSyncStore } from '../stores/sync-store';
import { createThemeStore, type PreferenceStorage } from '../stores/theme-store';
import { createTrashStore } from '../stores/trash-store';
import { createUpdateStore } from '../stores/update-store';
import { createVaultSetupStore } from '../stores/vault-setup-store';
import { createVaultScanStore } from '../stores/vault-scan-store';
import { createVaultUnlockStore } from '../stores/vault-unlock-store';
import { createChangePassphraseStore } from '../stores/change-passphrase-store';
import { createDevicesStore } from '../stores/devices-store';
import { createKeyReplacementStore } from '../stores/key-replacement-store';
import { createDrawingsStore } from '../stores/drawings-store';
import { createTodayStore } from '../stores/today-store';
import { createVaultRecoveryStore } from '../stores/vault-recovery-store';
import { createWhereKeptStore, type WhereKeptDropbox } from '../stores/where-kept-store';
import { createMoveStore } from '../stores/move-store';
import { createUploadAgainStore } from '../stores/upload-again-store';
import { createMovedVaultStore } from '../stores/moved-vault-store';
import { keepKeeping } from '../platform/keeping-choice';
import type { AppContextValue } from './context';

/** What the stores read from the browser at start. */
export interface BrowserEnvironment {
  storage: PreferenceStorage;
  systemPrefersDark: boolean;
  /** The browser's or web view's user agent, which names the device for the device list. */
  userAgent?: string;
  /** Registers a handler for the network coming back (the window's `online` event), which syncs at once (UC-15 AF-02). */
  onOnline?: (handler: () => void) => () => void;
  /**
   * Registers a handler for the app coming back to the foreground (the window's focus, the page made visible again,
   * Android's resume): the installed apps compare the vault folder with the index then (UC-17). Absent in the browser.
   */
  onForeground?: (handler: () => void) => () => void;
  /**
   * Registers a handler for the app coming back into view, on every platform, the browser included (the window's
   * focus, the page made visible again): after the checkout or the customer area was opened, the subscription is read
   * again then (UC-72, UC-74).
   */
  onReturn?: (handler: () => void) => () => void;
  /**
   * Opens the app again, composed anew: after the vault moved (UC-55), which changes how this device keeps it. Absent in
   * tests.
   */
  reload?: () => void;
}

/** Makes the app's stores from its services: the React side of the composition root. */
export function createAppContext(services: AppServices, environment: BrowserEnvironment): AppContextValue {
  const { server } = services;
  // A vault kept on this device only (UC-54): open from the start, with no account, never syncing.
  const keptOnDevice = services.keeping?.kind === 'device';
  // A vault synced through a folder on this computer (UC-56) or through Dropbox (UC-57): open from the start, with no
  // account, syncing.
  const throughDropbox = services.dropbox !== null;
  const throughFolder = services.remoteFolder !== null || throughDropbox;
  const home = createHomeStore({
    serverUrl: services.serverUrl,
    keptOnDevice,
    // A refused address fails the check, as an unreachable server does, rather than the app's start.
    aboutServer: server === null ? null : () => Promise.resolve().then(() => server().about()),
    openRecordStore: services.recordStore,
  });
  // The database is opened and migrated at start (IR-13), before any screen needs it.
  void home.getState().openLocalData();
  // The installed apps look for a newer signed release once at start (IR-17).
  const update = createUpdateStore(services.updater);
  void update.getState().check();
  const device = describeDevice(services.platform, environment.userAgent ?? '');
  // Whether the device is signed in, and whether a renewal found its session ended; signing in resumes it.
  const session = createSessionStore({ keptOnDevice, throughFolder, throughDropbox });
  // Whether the device starts signed in: the header offers to sign out rather than in. A secure storage that cannot be
  // read reads as signed out; signing in says why.
  void services
    .deviceSessions()
    .then((sessions) => sessions.load())
    .then(
      (stored) => {
        session.getState().found(stored !== null);
      },
      () => undefined,
    );
  // The account screen (UC-07): the server's details, or offline the ones kept from before (AF-01).
  const account = createAccountStore({ account: services.account });
  // The plans screen (UC-71): what the server the vault is kept through offers, read anonymously.
  const plans = createPlansStore({ offer: services.serverOffer });
  // Signing out (UC-06) removes the device's secrets and the account details it kept, and the app shows it signed
  // out.
  const signOut = createSignOutStore({
    signOut: services.signOut,
    onSignedOut: () => {
      session.getState().signedOut();
      forgetSignIns();
    },
  });
  // Closing the account (UC-08) removes what signing out removes, and the app shows the device signed out.
  const closeAccount = createCloseAccountStore({
    closeAccount: services.closeAccount,
    identity: services.googleIdentity,
    onClosed: () => {
      session.getState().signedOut();
      forgetSignIns();
    },
  });
  const saveSession = async (signedIn: DeviceSession) => {
    await (await services.deviceSessions()).save(signedIn);
    session.getState().resume();
    signOut.getState().dismiss();
    closeAccount.getState().dismiss();
  };
  const registration = createRegistrationStore({
    // A refused address throws from accounts() and fails the check, as an unreachable server does.
    accounts: services.accounts,
    deviceKeys: services.deviceKeys,
    saveSession,
    device,
  });
  // A refused address throws from accounts() and reads as sign-in unavailable, as an unreachable server does.
  const signIn = createSignInStore({
    accounts: services.accounts,
    deviceKeys: services.deviceKeys,
    saveSession,
    device,
  });
  // A new Google token for each attempt, sent once (UC-03); offered only where the build names a Google client.
  const googleSignIn = createGoogleSignInStore({
    identity: services.googleIdentity,
    accounts: services.accounts,
    deviceKeys: services.deviceKeys,
    saveSession,
    device,
    // The web version's Google re-authentication to close the account comes back through the same callback.
    closeAccount: (answer) => closeAccount.getState().completeGoogle(answer),
  });
  // Creating the vault's keys (UC-09), where a device signed in to an account without a vault goes on to.
  const vaultSetup = createVaultSetupStore({ creation: services.vaultCreation });
  // Unlocking the vault (UC-10), where a device signed in to an account with a vault goes on to.
  const vaultUnlock = createVaultUnlockStore({ unlock: services.vaultUnlock });
  // Changing the vault passphrase (UC-12), from the account screen of an unlocked device.
  const changePassphrase = createChangePassphraseStore({ change: services.vaultPassphraseChange });
  // Recovering the vault with its recovery key (UC-13), offered where the vault is unlocked.
  const vaultRecovery = createVaultRecoveryStore({ recover: services.vaultRecovery });
  // Adding a device from this one (UC-11), which hands it the vault's keys sealed to it.
  const addDevice = createAddDeviceStore({ addDevice: services.addDevice });
  // Joining the vault from another device (UC-11): the claim answers this device's session, kept with the keys.
  const pairDevice = createPairDeviceStore({
    join: services.joinByPairing,
    // The other device's QR code, read with the camera where the platform has a scanner (step 3).
    scanner: services.qrScanner,
    device,
    onJoined: () => {
      session.getState().resume();
      signOut.getState().dismiss();
      closeAccount.getState().dismiss();
    },
  });
  // Managing the account's devices (UC-14), from the account screen.
  const devices = createDevicesStore({
    management: services.deviceManagement,
    // Changing an agent device's projects (UC-60), named by the vault's projects.
    agentProjects: services.agentProjects,
    projectChoices: services.projectChoices,
  });
  // Replacing the keys a removed device held (UC-59): read after a removal here, and once the vault syncs after the
  // app starts or the vault is unlocked; an agent device's keys are replaced then without asking.
  const keyReplacement = createKeyReplacementStore({ replacement: services.keyReplacement });
  devices.subscribe((state, previous) => {
    const removal = state.status.state === 'listed' ? state.status.removal : null;
    const before = previous.status.state === 'listed' ? previous.status.removal : null;
    if (removal !== null && removal !== before && removal.replacement.state !== 'none') {
      void keyReplacement.getState().check();
    }
  });
  // The vault's notes (UC-18): read again whenever a sync brought other devices' changes.
  const notes = createNotesStore({
    notes: services.notes,
    sync: services.sync,
    ...(services.openFile === null ? {} : { openFile: services.openFile }),
  });
  // The drawing open in the canvas (UC-26): saved through the notes, kept in step with other devices' changes.
  const drawing = createDrawingStore({ notes: services.notes, sync: services.sync });
  // Exporting a diagram or a drawing as an image (UC-27): saved where the User says, or into the vault, where the tree
  // shows it at once (AF-02).
  const imageExport = createImageExportStore({
    saveFile: services.saveFile,
    notes: services.notes,
    web: services.platform === 'web',
    onSavedToVault: () => void notes.getState().refresh(),
  });
  // The projects and the board open (UC-28): read again whenever a sync brought other devices' projects.
  const projects = createProjectsStore({ projects: services.projects, sync: services.sync });
  // A task added to today or removed from its card (UC-39) shows on the dashboard at once.
  // A task's completed focus sessions are counted against its estimate on its card and in its detail (UC-47 step 3).
  const pomodoroService = services.pomodoro;
  const focusCounts = pomodoroService === null ? null : () => pomodoroService().focusCounts();
  // A project opens on its view last shown here, or its first (UC-66, FR-VW-08); an issue project's filter offers its
  // milestones. A work item edited in a table's cell (UC-67) or on a roadmap (UC-68) shows in the counts and on the
  // dashboard, as after its detail; a milestone moved on a roadmap shows in the milestones and on the dashboard.
  const board = createBoardStore({
    projects: services.projects,
    workItems: services.workItems,
    views: services.views,
    milestones: services.milestones,
    sync: services.sync,
    onPlanned: () => void today.getState().refresh(),
    onTaskChanged: () => {
      void projects.getState().load();
      void today.getState().refresh();
    },
    onMilestoneChanged: () => {
      void milestones.getState().refresh();
      void today.getState().refresh();
    },
    focusCounts,
  });
  // Creating a task (UC-32) in the project picked among the normal ones: the board open shows its card, the projects
  // list counts it, and a note created for a link (AF-04) shows in the tree.
  const tasks = createTaskStore({
    workItems: services.workItems,
    notes: services.notes,
    projects: services.projects,
    milestones: services.milestones,
    onCreated: () => {
      void board.getState().refresh();
      void projects.getState().load();
      // One created from the dashboard, due today, or an issue there, shows on it at once (UC-61).
      void today.getState().load();
    },
    onNoteCreated: () => void notes.getState().refresh(),
  });
  // The Trash (UC-51): read again whenever a sync brought other devices' deletions; what is restored shows in the tree,
  // a project restored (UC-31) in the projects, and a task restored (UC-33) on the board open and in the counts.
  const trash = createTrashStore({
    notes: services.notes,
    projects: services.projects,
    workItems: services.workItems,
    events: services.events,
    milestones: services.milestones,
    sync: services.sync,
    onRestored: () => void notes.getState().refresh(),
    onProjectsChanged: () => void projects.getState().load(),
    onTasksChanged: () => {
      void board.getState().refresh();
      void projects.getState().load();
    },
    // An event restored (UC-41) is back on the calendar, and its reminders are decided again.
    onEventsChanged: () => {
      eventsChanged();
    },
    // A milestone restored (UC-65) is back in its project's milestones.
    onMilestonesChanged: () => void milestones.getState().refresh(),
  });
  // Editing a task open from its card (UC-33): a change shows on the board open, in the counts and on the dashboard
  // (UC-39), a task deleted in the Trash, and a note created for a link in the tree.
  const taskEdit = createTaskEditStore({
    workItems: services.workItems,
    notes: services.notes,
    projects: services.projects,
    milestones: services.milestones,
    sync: services.sync,
    focusCounts,
    onChanged: () => {
      void board.getState().refresh();
      void projects.getState().load();
      void today.getState().refresh();
    },
    onDeleted: () => {
      void board.getState().refresh();
      void projects.getState().load();
      void trash.getState().load();
    },
    onNoteCreated: () => void notes.getState().refresh(),
  });
  // An issue's thread (UC-64), in its detail: read again after each sync, so other devices' comments show.
  const comments = createCommentsStore({ comments: services.comments, sync: services.sync });
  // An issue project's milestones (UC-65), reached from its board: read again after each sync, so other devices'
  // changes and their issues' closing show; a change shows on the board and the dashboard, a deletion in the Trash.
  const milestones = createMilestonesStore({
    milestones: services.milestones,
    projects: services.projects,
    sync: services.sync,
    onChanged: () => {
      void board.getState().refresh();
      void today.getState().refresh();
      void trash.getState().load();
    },
  });
  // The history panel (UC-69): read again after each sync; an undo shows on the board, the lists, the detail open and
  // the Trash, as the change it reverses did.
  const history = createHistoryStore({
    history: services.history,
    projects: services.projects,
    sync: services.sync,
    onChanged: () => {
      void board.getState().refresh();
      void projects.getState().load();
      void today.getState().refresh();
      void trash.getState().load();
      if (milestones.getState().project !== null) {
        void milestones.getState().refresh();
      }
      const open = taskEdit.getState().task;
      if (open !== null) {
        void taskEdit.getState().open(open.id);
      }
    },
  });
  // Following a link to a task (UC-37): a task not here yet is looked for again after each sync.
  const taskLink = createTaskLinkStore({ workItems: services.workItems, sync: services.sync });
  // The Today dashboard (UC-38): read again whenever a sync brought other devices' changes, and as the day changes. A
  // task added to today or removed there (UC-39) shows on the board open.
  const today = createTodayStore({
    today: services.today,
    workItems: services.workItems,
    sync: services.sync,
    onPlanned: () => void board.getState().refresh(),
  });
  // The vault's drawings, which the dashboard links to (FR-TD-08).
  const drawings = createDrawingsStore({ notes: services.notes, sync: services.sync });
  // The calendar (UC-40), which the dashboard links to: read again whenever a sync brought other devices' changes. A work
  // item moved to another day there (UC-42) shows on the board open, in the counts and on the dashboard.
  const calendar = createCalendarStore({
    calendar: services.calendar,
    sync: services.sync,
    onRescheduled: () => {
      void board.getState().refresh();
      void today.getState().refresh();
    },
  });
  // The subscribed calendars (UC-43): listed again after every sync; a change here, or a refresh, shows on the calendar.
  const subscriptions = createSubscriptionsStore({
    subscriptions: services.subscriptions,
    feeds: services.calendarFeeds,
    sync: services.sync,
    onChanged: () => void calendar.getState().refresh(),
  });
  // Their feeds are refreshed on each device while it is signed in and the app open: at once, every 30 minutes, and a
  // subscription another device added once a sync brings it (step 5). Nothing refreshes them while the app is closed.
  const subscriptionRefresher =
    services.subscriptions === null
      ? null
      : new SubscriptionRefresher({
          subscriptions: services.subscriptions,
          onRefreshed: () => {
            void calendar.getState().refresh();
            void subscriptions.getState().load();
          },
        });
  // The events' reminders (UC-41): decided again whenever the events change here, or a sync brought other devices'.
  const reminders = services.reminders;
  function eventsChanged() {
    void calendar.getState().refresh();
    void reminders?.changed();
  }
  // The event's dialog (UC-41), from the calendar: what it saves shows there, and a deleted event in the Trash.
  const eventForm = createEventFormStore({
    events: services.events,
    notifier: services.notifier,
    onChanged: eventsChanged,
    onDeleted: () => {
      eventsChanged();
      void trash.getState().load();
    },
  });
  // Pomodoro (UC-45): the session on, read again after each sync, settled first; a session started, stopped or
  // completed here (UC-47), or synced in, has its end's notification planned again, and the board open counts the
  // focus sessions completed again, even before the next sync.
  const sessionAlarm = services.sessionAlarm;
  const pomodoro = createPomodoroStore({
    pomodoro: services.pomodoro,
    notifier: services.notifier,
    sync: services.sync,
    onChanged: () => {
      void sessionAlarm?.changed();
      void board.getState().refresh();
    },
  });
  // The focus history (UC-48), from the Pomodoro view: the period shown read again after each sync.
  const focusHistory = createFocusHistoryStore({ pomodoro: services.pomodoro, sync: services.sync });
  // The Pomodoro settings (UC-49), from the Pomodoro view: read again after each sync; a change made here offers the
  // break again by the new settings.
  const pomodoroSettings = createPomodoroSettingsStore({
    pomodoro: services.pomodoro,
    sync: services.sync,
    onChanged: () => {
      void pomodoro.getState().load();
    },
  });
  // The vault's search (UC-22): the web version's covers only the notes the browser has downloaded (AF-02).
  const search = createSearchStore({ notes: services.notes, web: services.platform === 'web' });
  // Once the device holds no session, the sign-in screens start over rather than lead on to the vault as they did.
  // What the account screen showed is forgotten with it, and so is a vault being created or unlocked: the keys went too.
  function forgetSignIns() {
    signIn.getState().restart();
    googleSignIn.getState().cancel();
    account.getState().forget();
    void vaultSetup.getState().cancel();
    vaultUnlock.getState().reset();
    changePassphrase.getState().reset();
    vaultRecovery.getState().reset();
    pairDevice.getState().cancel();
    devices.getState().forget();
    keyReplacement.getState().forget();
    notes.getState().forget();
    search.getState().forget();
    drawing.getState().forget();
    trash.getState().forget();
    projects.getState().forget();
    board.getState().forget();
    tasks.getState().clear();
    taskEdit.getState().close();
    comments.getState().close();
    history.getState().close();
    milestones.getState().forget();
    today.getState().forget();
    drawings.getState().forget();
    calendar.getState().forget();
    subscriptions.getState().forget();
    eventForm.getState().forget();
    pomodoro.getState().forget();
    focusHistory.getState().forget();
    pomodoroSettings.getState().forget();
  }
  // A renewal that finds the session ended (UC-05 AF-01, AF-02), or the server saying live that another device removed
  // this one (UC-14 step 5) or closed the account (UC-08 step 5), asks to sign in again, saying why.
  services.onSessionEnded((reason) => {
    session.getState().end(reason);
    forgetSignIns();
  });
  // The vault's sync state in the header (UC-15 step 5); a vault kept on the device says so instead.
  const sync = createSyncStore(keptOnDevice ? null : services.sync);
  // While the device is signed in it stays connected live, so the server can sign it out at once (UC-14 step 5), and
  // it syncs: at once, at every change announced live or saved here, when the network returns, and on a timer while
  // changes wait (UC-15). Its account's details load once it is signed in, kept on the device: their item limit is what
  // a file added to a note is checked against before it is copied (UC-23 AF-01).
  const live = services.liveSignOut;
  const engine = services.sync;
  // Subscribing to a plan (UC-72): the account's subscription, read at sign-in, again whenever the live connection
  // returns, and told live as SubscriptionChanged; once a payment pending is live, the changes that waited sync at once.
  // The customer area (UC-74) opens as the checkout does, and the subscription is read again on coming back.
  const billing = createBillingStore({
    billing: keptOnDevice || throughFolder ? null : services.billing,
    openBillingPage: services.openBillingPage,
    onLive: () => {
      void sync.getState().syncNow();
    },
  });
  let billingTriggers: (() => void)[] = [];
  session.subscribe((state, previous) => {
    if (state.signedIn === previous.signedIn) {
      return;
    }
    if (state.signedIn) {
      live?.().start();
      engine?.start({ live: services.live?.() ?? null, onOnline: environment.onOnline });
      if (services.billing !== null && !keptOnDevice && !throughFolder) {
        const connection = services.live?.() ?? null;
        billingTriggers = [
          // Back from the checkout or the customer area: what was done there is read (UC-74), besides
          // SubscriptionChanged.
          ...(environment.onReturn === undefined
            ? []
            : [
                environment.onReturn(() => {
                  billing.getState().returned();
                }),
              ]),
          ...(connection === null
            ? []
            : [
                connection.on('SubscriptionChanged', (payload) => {
                  billing.getState().changed(payload);
                }),
                connection.onStateChange((connected) => {
                  if (connected === 'connected') {
                    void billing.getState().load();
                  }
                }),
              ]),
        ];
        void billing.getState().load();
      }
      // The reminders missed in the last 15 minutes are notified, or Android's scheduled, and the next waited for.
      void reminders?.start();
      // A session's end missed in the last 15 minutes is notified, or Android's scheduled, and the end waited for.
      void sessionAlarm?.start();
      void subscriptionRefresher?.start();
      if (services.account !== null) {
        void account.getState().load();
      }
    } else {
      for (const stop of billingTriggers) {
        stop();
      }
      billingTriggers = [];
      billing.getState().forget();
      void live?.().stop();
      void engine?.stop();
      reminders?.stop();
      sessionAlarm?.stop();
      subscriptionRefresher?.stop();
    }
  });
  // A vault kept on this device is open from the start: its reminders, its session's end and its subscribed calendars'
  // feeds run as on a signed-in device. Its engine runs with nothing to connect to: a sync numbers the issues made here.
  if (keptOnDevice) {
    engine?.start({});
    void reminders?.start();
    void sessionAlarm?.start();
    void subscriptionRefresher?.start();
  }
  // Through a folder, the engine syncs at start, at every change saved here, and when the folder changes under it: the
  // other programs syncing it (the CLI, another app) have no live connection to announce theirs.
  const remoteFolder = services.remoteFolder;
  const dropbox = services.dropbox;
  if (dropbox !== null) {
    // Through Dropbox, the long poll of Mosaic's app folder tells of the other devices' changes, which sync takes in at
    // once (UC-57 step 4): on other online devices within seconds.
    engine?.start({ onOnline: environment.onOnline, onRemoteChanged: (handler) => dropbox.watch(handler) });
    void reminders?.start();
    void sessionAlarm?.start();
    void subscriptionRefresher?.start();
  } else if (remoteFolder !== null) {
    engine?.start({
      onRemoteChanged: (handler) => {
        let stopped = false;
        let stop: (() => void) | null = null;
        // A folder that cannot be watched is still synced at every change here and at start.
        void remoteFolder.watch(handler).then(
          (unwatch) => {
            if (stopped) {
              unwatch();
            } else {
              stop = unwatch;
            }
          },
          () => undefined,
        );
        return () => {
          stopped = true;
          stop?.();
        };
      },
    });
    void reminders?.start();
    void sessionAlarm?.start();
    void subscriptionRefresher?.start();
  }
  // Keys due are read at the first sync after the app starts or the vault is unlocked (UC-59 step 2, AF-01).
  let keysChecked = false;
  engine?.subscribe((state) => {
    if (state.status === 'locked') {
      keysChecked = false;
    } else if (state.status === 'synced' && !keysChecked) {
      keysChecked = true;
      void keyReplacement.getState().check();
    }
  });
  // A sync that finished may have brought other devices' events: their reminders are decided again.
  let remindedAfter: number | null = null;
  engine?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status === 'synced' && at !== remindedAfter) {
      remindedAfter = at;
      void reminders?.changed();
      void subscriptionRefresher?.changed();
    }
  });
  // Other apps' changes to the vault folder (UC-17): compared when the app starts on an open vault, when the vault is
  // unlocked, and when the app comes back to the foreground; never two at a time, the requests close together run once.
  // What a comparison took in shows in the tree, the dashboard, the Trash and the drawings without a restart, and the
  // note or drawing open takes it in as another device's change (UC-19 AF-01), by another app.
  const vaultScan = createVaultScanStore({
    scan: services.vaultScan,
    rebuildNoteIndex: services.rebuildNoteIndex,
    folders: services.vaultFolders,
  });
  const scanVault = () => {
    vaultScan.getState().request();
  };
  // New files wait for the first sync of a device that never synced (AF-01): compared again once it did.
  let waitingForSync = false;
  services.vaultScan?.onScanned((changes, report) => {
    waitingForSync = report.waiting.length > 0;
    if (changes.length > 0 || report.folders.length > 0) {
      void notes.getState().refresh();
      void today.getState().refresh();
      void trash.getState().load();
      void drawings.getState().load();
    }
  });
  if (services.vaultScan !== null) {
    if (vaultOpen(session.getState())) {
      scanVault();
    }
    session.subscribe((state, previous) => {
      if (state.signedIn && !previous.signedIn) {
        scanVault();
      }
    });
    let lastStatus = engine?.state.status ?? null;
    engine?.subscribe((state) => {
      const unlocked = lastStatus === 'locked' && state.status !== 'locked';
      lastStatus = state.status;
      if (unlocked || (waitingForSync && state.status === 'synced')) {
        waitingForSync = false;
        scanVault();
      }
    });
    environment.onForeground?.(scanVault);
  }
  // A forgotten password is reset through the server (UC-04); the vault and its passphrase stay as they are.
  const passwordReset = createPasswordResetStore({ accounts: services.accounts });
  return {
    version: services.version,
    stores: {
      theme: createThemeStore(environment),
      home,
      update,
      registration,
      signIn,
      googleSignIn,
      passwordReset,
      session,
      signOut,
      account,
      plans,
      billing,
      closeAccount,
      vaultSetup,
      vaultUnlock,
      changePassphrase,
      vaultRecovery,
      addDevice,
      pairDevice,
      devices,
      keyReplacement,
      sync,
      notes,
      search,
      drawing,
      imageExport,
      trash,
      projects,
      board,
      tasks,
      taskEdit,
      comments,
      milestones,
      history,
      taskLink,
      today,
      drawings,
      calendar,
      subscriptions,
      eventForm,
      pomodoro,
      focusHistory,
      pomodoroSettings,
      vaultScan,
      move:
        services.vaultMove === null
          ? null
          : createMoveStore({
              move: services.vaultMove(device.name),
              deviceKeys: services.deviceKeys,
              device,
              // The move is done (step 4): the answer to where the data is kept is the new one, and the app opens with it.
              onDone: (keeping) => {
                keepKeeping(environment.storage, keeping);
                environment.reload?.();
              },
            }),
      // Uploading the vault again after the server deleted it (UC-76), from this device: once done, it syncs, and the
      // subscription is read again, which no longer names a deletion.
      uploadAgain: createUploadAgainStore({
        upload: services.vaultMove === null || keptOnDevice || throughFolder ? null : services.vaultMove(device.name),
        onDone: () => {
          void billing.getState().load();
          void sync.getState().syncNow();
        },
      }),
      movedVault: createMovedVaultStore({
        moved: services.movedVault?.() ?? null,
        sync,
        deviceKeys: services.deviceKeys,
        device,
        agent: async () => (await new AgentKeyStore(await services.secureStorage()).load()) !== null,
        // Followed (step 5, AF-05): the app opens again kept the new way, or, removed, asks where to keep the data.
        onFollowed: (keeping) => {
          if (keeping === null) {
            environment.storage.removeItem?.(KEEPING_SETTING);
          } else {
            keepKeeping(environment.storage, keeping);
          }
          environment.reload?.();
        },
      }),
      whereKept: createWhereKeptStore({
        keeping: services.keeping,
        platform: services.platform,
        vaultFolder: services.vaultFolder,
        dropbox: dropboxSettings(services),
        // Connected again, the changes waiting go now; disconnected, the sync state says Dropbox is not connected.
        onDropboxChanged: () => {
          void sync.getState().syncNow();
        },
      }),
    },
  };
}

/** Dropbox as the settings manage it (UC-57 AF-03, AF-04): when the vault is kept through it. */
function dropboxSettings(services: AppServices): WhereKeptDropbox | null {
  const dropbox = services.dropbox;
  if (dropbox === null) {
    return null;
  }
  const connector = services.dropboxConnector;
  return {
    connected: () => dropbox.connected(),
    disconnect: () => dropbox.disconnect(),
    connect: connector === null ? null : () => connector.connect('reconnect'),
  };
}
