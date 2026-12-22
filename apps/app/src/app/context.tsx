import { createContext, useContext } from 'react';
import type { DrawingState } from '../stores/drawing-store';
import type { StoreApi } from 'zustand/vanilla';

import type { AccountState } from '../stores/account-store';
import type { AddDeviceState } from '../stores/add-device-store';
import type { BoardState } from '../stores/board-store';
import type { CommentsState } from '../stores/comments-store';
import type { HistoryState } from '../stores/history-store';
import type { MilestonesState } from '../stores/milestones-store';
import type { TaskEditState } from '../stores/task-edit-store';
import type { TaskLinkState } from '../stores/task-link-store';
import type { TaskState } from '../stores/task-store';
import type { ChangePassphraseState } from '../stores/change-passphrase-store';
import type { CloseAccountState } from '../stores/close-account-store';
import type { DevicesState } from '../stores/devices-store';
import type { KeyReplacementState } from '../stores/key-replacement-store';
import type { CalendarState } from '../stores/calendar-store';
import type { FocusHistoryState } from '../stores/focus-history-store';
import type { PomodoroState } from '../stores/pomodoro-store';
import type { PomodoroSettingsState } from '../stores/pomodoro-settings-store';
import type { SubscriptionsState } from '../stores/subscriptions-store';
import type { DrawingsState } from '../stores/drawings-store';
import type { GoogleSignInState } from '../stores/google-sign-in-store';
import type { HomeState } from '../stores/home-store';
import type { ImageExportState } from '../stores/image-export-store';
import type { NotesState } from '../stores/notes-store';
import type { PairDeviceState } from '../stores/pair-device-store';
import type { PasswordResetState } from '../stores/password-reset-store';
import type { ProjectsState } from '../stores/projects-store';
import type { SearchState } from '../stores/search-store';
import type { RegistrationState } from '../stores/registration-store';
import type { SessionState } from '../stores/session-store';
import type { SignInState } from '../stores/sign-in-store';
import type { SignOutState } from '../stores/sign-out-store';
import type { SyncStoreState } from '../stores/sync-store';
import type { VaultScanState } from '../stores/vault-scan-store';
import type { WhereKeptState } from '../stores/where-kept-store';
import type { MoveState } from '../stores/move-store';
import type { MovedVaultState } from '../stores/moved-vault-store';
import type { BillingState } from '../stores/billing-store';
import type { PlansState } from '../stores/plans-store';
import type { UploadAgainState } from '../stores/upload-again-store';
import type { ThemeState } from '../stores/theme-store';
import type { EventFormState } from '../stores/event-form-store';
import type { TodayState } from '../stores/today-store';
import type { TrashState } from '../stores/trash-store';
import type { UpdateState } from '../stores/update-store';
import type { VaultSetupState } from '../stores/vault-setup-store';
import type { VaultRecoveryState } from '../stores/vault-recovery-store';
import type { VaultUnlockState } from '../stores/vault-unlock-store';

/** The stores the composition root made, one per feature, shared by the screens. */
export interface AppStores {
  theme: StoreApi<ThemeState>;
  home: StoreApi<HomeState>;
  update: StoreApi<UpdateState>;
  registration: StoreApi<RegistrationState>;
  signIn: StoreApi<SignInState>;
  googleSignIn: StoreApi<GoogleSignInState>;
  passwordReset: StoreApi<PasswordResetState>;
  session: StoreApi<SessionState>;
  signOut: StoreApi<SignOutState>;
  account: StoreApi<AccountState>;
  plans: StoreApi<PlansState>;
  /** The account's subscription and subscribing to a plan (UC-72). */
  billing: StoreApi<BillingState>;
  closeAccount: StoreApi<CloseAccountState>;
  vaultSetup: StoreApi<VaultSetupState>;
  vaultUnlock: StoreApi<VaultUnlockState>;
  changePassphrase: StoreApi<ChangePassphraseState>;
  vaultRecovery: StoreApi<VaultRecoveryState>;
  addDevice: StoreApi<AddDeviceState>;
  pairDevice: StoreApi<PairDeviceState>;
  devices: StoreApi<DevicesState>;
  keyReplacement: StoreApi<KeyReplacementState>;
  sync: StoreApi<SyncStoreState>;
  notes: StoreApi<NotesState>;
  /** The vault's search (UC-22). */
  search: StoreApi<SearchState>;
  /** The drawing open in the canvas (UC-26). */
  drawing: StoreApi<DrawingState>;
  /** Exporting a diagram or a drawing as an image (UC-27). */
  imageExport: StoreApi<ImageExportState>;
  /** The Trash (UC-51): listing what was deleted, and restoring it. */
  trash: StoreApi<TrashState>;
  /** The projects (UC-28): the list, and creating a project. */
  projects: StoreApi<ProjectsState>;
  /** The project's board open (UC-28 step 4). */
  board: StoreApi<BoardState>;
  /**
   * Creating a task (UC-32), or an issue in an issue project (UC-61): from a project's board, or, for no project, in the
   * Inbox (the dashboard).
   */
  tasks: StoreApi<TaskState>;
  /** Editing a task open from its card (UC-33): its fields, subtasks, links and project, and deleting it. */
  taskEdit: StoreApi<TaskEditState>;
  /** An issue's thread (UC-64), in its detail: its comments, written, edited and deleted. */
  comments: StoreApi<CommentsState>;
  /** An issue project's milestones (UC-65): listed with their progress, created, edited, closed, reopened, deleted. */
  milestones: StoreApi<MilestonesState>;
  /** The history panel (UC-69): an item's history or a device's changes, and undoing a change. */
  history: StoreApi<HistoryState>;
  /** Following a link to a task (UC-37): looking it up by its id, to open its board with it. */
  taskLink: StoreApi<TaskLinkState>;
  /** The Today dashboard (UC-38): what is due, the recent and pinned notes, read again as the day changes. */
  today: StoreApi<TodayState>;
  /** The vault's drawings, which the dashboard links to (UC-38, FR-TD-08). */
  drawings: StoreApi<DrawingsState>;
  /** The calendar (UC-40): what is on the days shown, read again after each sync. */
  calendar: StoreApi<CalendarState>;
  subscriptions: StoreApi<SubscriptionsState>;
  /** The event's dialog (UC-41): a new event, or an event or occurrence opened from the calendar. */
  eventForm: StoreApi<EventFormState>;
  /** Pomodoro (UC-45): the session on, Focus and ▶, on the dashboard and the Pomodoro view. */
  pomodoro: StoreApi<PomodoroState>;
  /** The focus history (UC-48), from the Pomodoro view: the sums of the period shown, read again after each sync. */
  focusHistory: StoreApi<FocusHistoryState>;
  /** The Pomodoro settings (UC-49), from the Pomodoro view: read when shown and again after each sync. */
  pomodoroSettings: StoreApi<PomodoroSettingsState>;
  /** Where the data is kept (UC-54 AF-04), which the settings show. */
  whereKept: StoreApi<WhereKeptState>;
  /** Moving the vault to another remote (UC-55); null without a vault on this device. */
  move: StoreApi<MoveState> | null;
  /** Uploading the vault again after the server deleted it (UC-76). */
  uploadAgain: StoreApi<UploadAgainState>;
  /** Following a move made on another device (UC-55 step 5, AF-05). */
  movedVault: StoreApi<MovedVaultState>;
  vaultScan: StoreApi<VaultScanState>;
}

export interface AppContextValue {
  version: string;
  stores: AppStores;
}

export const AppContext = createContext<AppContextValue | null>(null);

/** The app's context; only screens rendered inside App call it. */
export function useAppContext(): AppContextValue {
  const value = useContext(AppContext);
  if (value === null) {
    throw new Error('useAppContext is called outside App.');
  }
  return value;
}
