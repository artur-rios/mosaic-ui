// The routes the sign-in screens send a device on to, kept apart so the screens that share them do not import each
// other.

/** Where signing in starts (UC-02, UC-03). */
export const SIGN_IN_PATH = '/sign-in';

/** Where a registered or signed-in device without a vault goes next: creating the vault (UC-09). */
export const VAULT_SETUP_PATH = '/vault/new';

/** Where a signed-in device whose account has a vault goes next: unlocking it (UC-10). */
export const UNLOCK_VAULT_PATH = '/vault/unlock';

/** Where a device that holds the vault's keys goes: the vault's home, the Today dashboard (UC-38, FR-TD-01). */
export const VAULT_HOME_PATH = '/';

/** Where a forgotten password is reset from: asking for the email with the link (UC-04). */
export const FORGOT_PASSWORD_PATH = '/forgot-password';

/** The page Heimdall's password-reset email opens (UC-04, IR-18), which its scope's link base names. */
export const RESET_PASSWORD_PATH = '/reset-password';

/** The account screen (UC-07). */
export const ACCOUNT_PATH = '/account';

/** The privacy notice, which the account screen links (FR-AC-16): the public page's address too (FR-BL-13). */
export const PRIVACY_PATH = '/privacy';

/** The plans of the server the vault is kept through (UC-71), from the account screen. */
export const PLANS_PATH = '/account/plans';

/**
 * The public pages (UC-71, FR-BL-13): the app shows them at the addresses the web host serves them at, so the same link
 * works in the app, offline too, and on the web host, where a visitor without JavaScript gets the static page.
 */
export const FEATURES_PATH = '/features';
export const PRICES_PATH = '/prices';
export const TERMS_PATH = '/terms';
export const REFUND_POLICY_PATH = '/refund-policy';

/** Closing the account (UC-08), from the account screen; the web version's Google re-authentication returns here. */
export const CLOSE_ACCOUNT_PATH = '/account/close';

/** Adding a device from this one (UC-11): the QR code and the code, then the User's answer. */
export const ADD_DEVICE_PATH = '/devices/add';

/** Joining the vault from another device (UC-11): the code typed on the new device. */
export const PAIR_DEVICE_PATH = '/pair';

/** Changing the vault passphrase (UC-12), from the account screen. */
export const CHANGE_PASSPHRASE_PATH = '/vault/passphrase';

/** Recovering the vault with its recovery key and a new passphrase (UC-13), offered where the vault is unlocked. */
export const RECOVER_VAULT_PATH = '/vault/recover';

/** The vault's notes (UC-18): the file tree, creating a note and writing it. */
export const NOTES_PATH = '/notes';

/** A drawing open in the canvas (UC-26, FR-DG-05): its vault path in `?path=`. */
export const DRAWING_PATH = '/drawing';

/** The vault's drawings (UC-38, FR-TD-08: the dashboard links to them), each opening in the canvas. */
export const DRAWINGS_PATH = '/drawings';

/**
 * The calendar (UC-40, FR-CA-01; FR-TD-08: the dashboard links to it): its view in `?view=` (month, week, day or
 * agenda) and its day in `?date=` (YYYY-MM-DD), today when absent.
 */
export const CALENDAR_PATH = '/calendar';

/** The Pomodoro view (UC-45; FR-TD-08: the dashboard links to it): the session on, and starting one. */
export const POMODORO_PATH = '/pomodoro';

/**
 * The focus history (UC-48), from the Pomodoro view: its period in `?period=` (day, week, month or range), with a day it
 * holds in `?date=` (YYYY-MM-DD, today's when absent), or a range's days in `?from=` and `?to=`; this week when absent.
 */
export const FOCUS_HISTORY_PATH = '/pomodoro/history';

/** The vault's Pomodoro settings (UC-49), from the Pomodoro view: the focus and break lengths and the sessions before a long break. */
export const POMODORO_SETTINGS_PATH = '/pomodoro/settings';

/** The canvas route of the drawing at a vault path. */
export function drawingPathOf(path: string): string {
  return `${DRAWING_PATH}?${new URLSearchParams({ path }).toString()}`;
}

/** The vault's projects (UC-28): the list, with creating a project. */
export const PROJECTS_PATH = '/projects';

/** A project's board (UC-28 step 4), by the project's key. */
export function projectPathOf(key: string): string {
  return `${PROJECTS_PATH}/${encodeURIComponent(key)}`;
}

/** An issue project's milestones (UC-65), reached from its board, by the project's key. */
export function milestonesPathOf(key: string): string {
  return `${projectPathOf(key)}/milestones`;
}

/** A task, by its id (UC-37: a checklist line's link to it): its board, with the task open, once it is found. */
export const TASKS_PATH = '/tasks';

/** The route of the task with the id `id`. */
export function taskPathOf(id: string): string {
  return `${TASKS_PATH}/${encodeURIComponent(id)}`;
}

/** The board of the project with the key `key`, with the task `taskId` open (UC-37). */
export function projectTaskPathOf(key: string, taskId: string): string {
  return `${projectPathOf(key)}?${new URLSearchParams({ task: taskId }).toString()}`;
}

/** The account's devices (UC-14), from the account screen: the list, and removing another device. */
export const DEVICES_PATH = '/devices';

/** Replacing the keys a removed device held (UC-59): after a removal, or from the notice when keys are due. */
export const KEY_REPLACEMENT_PATH = '/keys/replace';

/** The Trash (UC-51): what was deleted, with the days left before the purge, and restoring it. */
export const TRASH_PATH = '/trash';

/** Uploading the vault again after the server deleted it (UC-76): from the sync status, on a full device. */
export const UPLOAD_AGAIN_PATH = '/vault/upload-again';

/** This device's settings (UC-19 step 4): how notes open for writing and the formatting toolbar. */
export const SETTINGS_PATH = '/settings';
