import { useCallback } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams, type RouteObject } from 'react-router';
import { useStore } from 'zustand';

import { AccountScreen } from '../screens/AccountScreen';
import { AddDeviceScreen } from '../screens/AddDeviceScreen';
import { BoardScreen } from '../screens/BoardScreen';
import { CalendarScreen } from '../screens/CalendarScreen';
import { CLOSE_ACCOUNT_PATH, CloseAccountScreen } from '../screens/CloseAccountScreen';
import { DevicesScreen } from '../screens/DevicesScreen';
import { DrawingScreen } from '../screens/DrawingScreen';
import { DrawingsScreen } from '../screens/DrawingsScreen';
import { GOOGLE_CALLBACK_PATH, GoogleCallbackScreen } from '../screens/GoogleCallbackScreen';
import { HomeScreen } from '../screens/HomeScreen';
import { KeyReplacementScreen } from '../screens/KeyReplacementScreen';
import { MilestonesScreen } from '../screens/MilestonesScreen';
import { InvitationScreen, VAULT_SETUP_PATH } from '../screens/InvitationScreen';
import { NotFoundScreen } from '../screens/NotFoundScreen';
import { NotesScreen } from '../screens/NotesScreen';
import { PairDeviceScreen } from '../screens/PairDeviceScreen';
import { ProjectsScreen } from '../screens/ProjectsScreen';
import {
  ACCOUNT_PATH,
  ADD_DEVICE_PATH,
  CALENDAR_PATH,
  CHANGE_PASSPHRASE_PATH,
  DEVICES_PATH,
  DRAWING_PATH,
  drawingPathOf,
  DRAWINGS_PATH,
  FOCUS_HISTORY_PATH,
  KEY_REPLACEMENT_PATH,
  milestonesPathOf,
  POMODORO_SETTINGS_PATH,
  NOTES_PATH,
  PAIR_DEVICE_PATH,
  POMODORO_PATH,
  PLANS_PATH,
  UPLOAD_AGAIN_PATH,
  PRIVACY_PATH,
  FEATURES_PATH,
  PRICES_PATH,
  TERMS_PATH,
  REFUND_POLICY_PATH,
  projectPathOf,
  PROJECTS_PATH,
  projectTaskPathOf,
  RECOVER_VAULT_PATH,
  SETTINGS_PATH,
  taskPathOf,
  TASKS_PATH,
  TRASH_PATH,
} from '../screens/paths';
import { PlansScreen } from '../screens/PlansScreen';
import { UploadAgainScreen } from '../screens/UploadAgainScreen';
import { PublicPageScreen } from '../screens/PublicPageScreen';
import { FORGOT_PASSWORD_PATH, ForgotPasswordScreen } from '../screens/ForgotPasswordScreen';
import { RESET_PASSWORD_PATH, ResetPasswordScreen } from '../screens/ResetPasswordScreen';
import { SIGN_IN_PATH, SignInScreen, UNLOCK_VAULT_PATH } from '../screens/SignInScreen';
import { UnlockVaultScreen } from '../screens/UnlockVaultScreen';
import { ChangePassphraseScreen } from '../screens/ChangePassphraseScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { TaskLinkScreen } from '../screens/TaskLinkScreen';
import { FocusHistoryScreen } from '../screens/FocusHistoryScreen';
import { PomodoroScreen } from '../screens/PomodoroScreen';
import { PomodoroSettingsScreen } from '../screens/PomodoroSettingsScreen';
import { TodayScreen } from '../screens/TodayScreen';
import { TrashScreen } from '../screens/TrashScreen';
import { RecoverVaultScreen } from '../screens/RecoverVaultScreen';
import { VaultSetupScreen } from '../screens/VaultSetupScreen';
import { parseCalendarDate, parseCalendarView, type CalendarView } from '../calendar/periods';
import { parseFocusSelection, selectionParams, type FocusSelection } from '../pomodoro/focus-periods';
import { hasAccount, vaultOpen } from '../stores/session-store';
import { useAppContext } from './context';
import { Layout } from './Layout';

/** The paths Heimdall's emails open (IR-18), which its scope's link bases name (mosaic-api's README). */
export { RESET_PASSWORD_PATH };
export const INVITATION_PATH = '/invitation';

/**
 * The vault's home (FR-TD-01): the Today dashboard on a signed-in device (UC-38), or one keeping the vault on itself
 * (UC-54), which shows the home screen as before while the vault is locked; the home screen on a device signed out.
 */
function HomeRoute() {
  const { version, stores } = useAppContext();
  const open = useStore(stores.session, vaultOpen);
  const navigate = useNavigate();
  // A note opens in the notes area, as from a task's links; a new note starts there, at the top of the vault.
  const onOpenNote = useCallback(
    (path: string) => {
      void stores.notes.getState().openNote(path);
      void navigate(NOTES_PATH);
    },
    [navigate, stores.notes],
  );
  const onNewNote = useCallback(() => {
    stores.notes.getState().startCreating('');
    void navigate(NOTES_PATH);
  }, [navigate, stores.notes]);
  if (!open) {
    return <HomeScreen version={version} store={stores.home} />;
  }
  return (
    <TodayScreen
      store={stores.today}
      home={stores.home}
      pomodoro={stores.pomodoro}
      tasks={stores.tasks}
      version={version}
      onOpenNote={onOpenNote}
      onNewNote={onNewNote}
      onOpenProject={(key) => void navigate(projectPathOf(key))}
    />
  );
}

/** The Pomodoro view (UC-45), which the dashboard links to. */
function PomodoroRoute() {
  const { stores } = useAppContext();
  return <PomodoroScreen pomodoro={stores.pomodoro} today={stores.today} />;
}

/**
 * The focus history (UC-48), from the Pomodoro view: its period in the address, `?period=month&date=2026-11-03` or
 * `?period=range&from=2026-11-01&to=2026-11-30`, so reloading and going back keep it; each period picked is a step of the
 * history. Without one, it is this week, which follows the day as it changes.
 */
function FocusHistoryRoute() {
  const { stores } = useAppContext();
  const [params, setParams] = useSearchParams();
  const onNavigate = useCallback(
    (selection: FocusSelection) => {
      setParams(selectionParams(selection));
    },
    [setParams],
  );
  return (
    <FocusHistoryScreen store={stores.focusHistory} selection={parseFocusSelection(params)} onNavigate={onNavigate} />
  );
}

/** The Pomodoro settings (UC-49), from the Pomodoro view. */
function PomodoroSettingsRoute() {
  const { stores } = useAppContext();
  return <PomodoroSettingsScreen store={stores.pomodoroSettings} />;
}

function InvitationRoute() {
  const { stores } = useAppContext();
  return <InvitationScreen store={stores.registration} google={stores.googleSignIn} />;
}

function SignInRoute() {
  const { stores } = useAppContext();
  return <SignInScreen store={stores.signIn} google={stores.googleSignIn} />;
}

function ForgotPasswordRoute() {
  const { stores } = useAppContext();
  return <ForgotPasswordScreen store={stores.passwordReset} />;
}

function ResetPasswordRoute() {
  const { stores } = useAppContext();
  return <ResetPasswordScreen store={stores.passwordReset} />;
}

function GoogleCallbackRoute() {
  const { stores } = useAppContext();
  return <GoogleCallbackScreen store={stores.googleSignIn} />;
}

function PlansRoute() {
  const { stores } = useAppContext();
  return <PlansScreen store={stores.plans} billing={stores.billing} />;
}

function UploadAgainRoute() {
  const { stores } = useAppContext();
  return <UploadAgainScreen store={stores.uploadAgain} />;
}

function AccountRoute() {
  const { stores } = useAppContext();
  return <AccountScreen store={stores.account} />;
}

function VaultSetupRoute() {
  const { stores } = useAppContext();
  return <VaultSetupScreen store={stores.vaultSetup} />;
}

function UnlockVaultRoute() {
  const { stores } = useAppContext();
  return <UnlockVaultScreen store={stores.vaultUnlock} />;
}

function ChangePassphraseRoute() {
  const { stores } = useAppContext();
  return <ChangePassphraseScreen store={stores.changePassphrase} />;
}

function RecoverVaultRoute() {
  const { stores } = useAppContext();
  return <RecoverVaultScreen store={stores.vaultRecovery} />;
}

function AddDeviceRoute() {
  const { stores } = useAppContext();
  // Through a folder or Dropbox, an agent device reaches every file there: the screen warns before the code (FR-RM-06).
  const throughFolder = useStore(stores.session, (state) => state.throughFolder);
  const throughDropbox = useStore(stores.session, (state) => state.throughDropbox);
  return (
    <AddDeviceScreen
      store={stores.addDevice}
      remoteKind={throughDropbox ? 'dropbox' : throughFolder ? 'folder' : 'server'}
    />
  );
}

function PairDeviceRoute() {
  const { stores } = useAppContext();
  return <PairDeviceScreen store={stores.pairDevice} />;
}

function KeyReplacementRoute() {
  const { stores } = useAppContext();
  const account = useStore(stores.session, hasAccount);
  return <KeyReplacementScreen store={stores.keyReplacement} account={account} />;
}

function DevicesRoute() {
  const { stores } = useAppContext();
  return <DevicesScreen store={stores.devices} signOut={stores.signOut} historyStore={stores.history} />;
}

function NotesRoute() {
  const { stores } = useAppContext();
  const theme = useStore(stores.theme, (state) => state.theme);
  const navigate = useNavigate();
  return (
    <NotesScreen
      store={stores.notes}
      search={stores.search}
      theme={theme}
      onOpenDrawing={(path) => void navigate(drawingPathOf(path))}
      exports={stores.imageExport}
      tasks={stores.tasks}
      onOpenTask={(id) => void navigate(taskPathOf(id))}
    />
  );
}

/** A drawing in the canvas (UC-26); Close goes back to where it was opened from, else to the notes. */
function DrawingRoute() {
  const { stores } = useAppContext();
  const theme = useStore(stores.theme, (state) => state.theme);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <DrawingScreen
      store={stores.drawing}
      path={params.get('path')}
      theme={theme}
      exports={stores.imageExport}
      onOpenDrawing={(copy) => void navigate(drawingPathOf(copy))}
      onClose={() => {
        // The first page this app opened has no page before it to go back to.
        void (location.key === 'default' ? navigate(NOTES_PATH, { replace: true }) : navigate(-1));
      }}
    />
  );
}

/** The vault's drawings (UC-38, FR-TD-08), each opening in the canvas. */
function DrawingsRoute() {
  const { stores } = useAppContext();
  const navigate = useNavigate();
  return <DrawingsScreen store={stores.drawings} onOpen={(path) => void navigate(drawingPathOf(path))} />;
}

/** The projects (UC-28): a project created, or chosen, opens its board. */
function ProjectsRoute() {
  const { stores } = useAppContext();
  const navigate = useNavigate();
  return <ProjectsScreen store={stores.projects} onOpen={(key) => void navigate(projectPathOf(key))} />;
}

/**
 * A project's board (UC-28 step 4), by the key in its path; given another key (UC-29), here or on another device, it
 * moves to its new path, in place of the old one, which addresses nothing now.
 */
function BoardRoute() {
  const { stores } = useAppContext();
  const { key = '' } = useParams();
  // A task a link named opens with the board (UC-37).
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const onKeyChanged = useCallback(
    (moved: string) => void navigate(projectPathOf(moved), { replace: true }),
    [navigate],
  );
  // The project deleted (UC-31), the Inbox's board opens in its place; without an Inbox here yet, the projects.
  const onDeleted = useCallback(
    (inbox: string | null) => void navigate(inbox === null ? PROJECTS_PATH : projectPathOf(inbox), { replace: true }),
    [navigate],
  );
  // A note a task links to opens in the notes area (FR-TK-06).
  const onOpenNote = useCallback(
    (path: string) => {
      stores.taskEdit.getState().close();
      void stores.notes.getState().openNote(path);
      void navigate(NOTES_PATH);
    },
    [navigate, stores.notes, stores.taskEdit],
  );
  return (
    <BoardScreen
      store={stores.board}
      taskStore={stores.tasks}
      taskEditStore={stores.taskEdit}
      commentsStore={stores.comments}
      historyStore={stores.history}
      projectKey={key}
      onKeyChanged={onKeyChanged}
      onDeleted={onDeleted}
      onOpenNote={onOpenNote}
      onOpenProject={(moved) => void navigate(projectPathOf(moved))}
      onOpenMilestones={() => void navigate(milestonesPathOf(key))}
      openTask={params.get('task')}
    />
  );
}

/** An issue project's milestones (UC-65), by the project's key, reached from its board and going back to it. */
function MilestonesRoute() {
  const { stores } = useAppContext();
  const { key = '' } = useParams();
  const navigate = useNavigate();
  return (
    <MilestonesScreen
      store={stores.milestones}
      projectKey={key}
      historyStore={stores.history}
      onOpenBoard={() => void navigate(projectPathOf(key))}
    />
  );
}

/** A link to a task (UC-37): its board, with it open, in the link's place once it is found; or where it is. */
function TaskLinkRoute() {
  const { stores } = useAppContext();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const onFound = useCallback(
    (key: string, taskId: string) => void navigate(projectTaskPathOf(key, taskId), { replace: true }),
    [navigate],
  );
  return <TaskLinkScreen store={stores.taskLink} taskId={id} onFound={onFound} />;
}

/**
 * The calendar (UC-40): its view and its day in the address, `?view=week&date=2026-12-09`, so reloading and going back
 * keep them; each move between views and periods is a step of the history. Without a day, it is today's period, which
 * follows the day as it changes.
 */
function CalendarRoute() {
  const { stores } = useAppContext();
  const [params, setParams] = useSearchParams();
  const onNavigate = useCallback(
    (view: CalendarView, date: string | null) => {
      setParams(date === null ? { view } : { view, date });
    },
    [setParams],
  );
  return (
    <CalendarScreen
      store={stores.calendar}
      eventForm={stores.eventForm}
      {...(stores.subscriptions.getState().available ? { subscriptions: stores.subscriptions } : {})}
      view={parseCalendarView(params.get('view'))}
      date={parseCalendarDate(params.get('date'))}
      onNavigate={onNavigate}
    />
  );
}

function TrashRoute() {
  const { stores } = useAppContext();
  return <TrashScreen store={stores.trash} />;
}

function SettingsRoute() {
  const { stores } = useAppContext();
  return (
    <SettingsScreen
      notes={stores.notes}
      whereKept={stores.whereKept}
      vaultScan={stores.vaultScan}
      {...(stores.move === null ? {} : { move: stores.move })}
      sync={stores.sync}
    />
  );
}

function CloseAccountRoute() {
  const { stores } = useAppContext();
  return <CloseAccountScreen store={stores.closeAccount} />;
}

/** The app's routes: the same in a browser and in the Tauri shell. */
export const appRoutes: RouteObject[] = [
  {
    element: <Layout />,
    children: [
      { index: true, element: <HomeRoute /> },
      { path: RESET_PASSWORD_PATH, element: <ResetPasswordRoute /> },
      { path: FORGOT_PASSWORD_PATH, element: <ForgotPasswordRoute /> },
      { path: INVITATION_PATH, element: <InvitationRoute /> },
      { path: SIGN_IN_PATH, element: <SignInRoute /> },
      { path: GOOGLE_CALLBACK_PATH, element: <GoogleCallbackRoute /> },
      { path: VAULT_SETUP_PATH, element: <VaultSetupRoute /> },
      { path: UNLOCK_VAULT_PATH, element: <UnlockVaultRoute /> },
      { path: CHANGE_PASSPHRASE_PATH, element: <ChangePassphraseRoute /> },
      { path: RECOVER_VAULT_PATH, element: <RecoverVaultRoute /> },
      { path: DEVICES_PATH, element: <DevicesRoute /> },
      { path: KEY_REPLACEMENT_PATH, element: <KeyReplacementRoute /> },
      { path: ADD_DEVICE_PATH, element: <AddDeviceRoute /> },
      { path: PAIR_DEVICE_PATH, element: <PairDeviceRoute /> },
      { path: NOTES_PATH, element: <NotesRoute /> },
      { path: DRAWING_PATH, element: <DrawingRoute /> },
      { path: DRAWINGS_PATH, element: <DrawingsRoute /> },
      { path: CALENDAR_PATH, element: <CalendarRoute /> },
      { path: POMODORO_PATH, element: <PomodoroRoute /> },
      { path: FOCUS_HISTORY_PATH, element: <FocusHistoryRoute /> },
      { path: POMODORO_SETTINGS_PATH, element: <PomodoroSettingsRoute /> },
      { path: PROJECTS_PATH, element: <ProjectsRoute /> },
      { path: `${PROJECTS_PATH}/:key`, element: <BoardRoute /> },
      { path: `${PROJECTS_PATH}/:key/milestones`, element: <MilestonesRoute /> },
      { path: `${TASKS_PATH}/:id`, element: <TaskLinkRoute /> },
      { path: TRASH_PATH, element: <TrashRoute /> },
      { path: SETTINGS_PATH, element: <SettingsRoute /> },
      { path: ACCOUNT_PATH, element: <AccountRoute /> },
      { path: CLOSE_ACCOUNT_PATH, element: <CloseAccountRoute /> },
      { path: PLANS_PATH, element: <PlansRoute /> },
      { path: UPLOAD_AGAIN_PATH, element: <UploadAgainRoute /> },
      // The public pages (UC-71, FR-BL-13), at the addresses the web host serves their static copies at.
      { path: FEATURES_PATH, element: <PublicPageScreen slug="features" /> },
      { path: PRICES_PATH, element: <PublicPageScreen slug="prices" /> },
      { path: TERMS_PATH, element: <PublicPageScreen slug="terms" /> },
      { path: REFUND_POLICY_PATH, element: <PublicPageScreen slug="refund-policy" /> },
      { path: PRIVACY_PATH, element: <PublicPageScreen slug="privacy" /> },
      { path: '*', element: <NotFoundScreen /> },
    ],
  },
];
