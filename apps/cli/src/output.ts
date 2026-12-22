import { AmbiguousIdError, MosaicError, type IdMatch, type Notification } from '@mosaic/core';

// The CLI's one output convention (FR-CL-03, NFR-24). With --json, a command's result is one JSON document on
// stdout and its exit status is 0; a failure is `{"error":{"code","message"}}` on stderr with a non-zero status
// from EXIT_CODES, `matches` added when a text named more than one item (FR-CL-05: `[{"id","kind","title"}]`);
// a read's result carries `outOfDate`, true when it answered from this device's data because its sync did not finish
// (FR-CL-09); warnings and notifications are JSON lines on stderr too, so stdout only ever holds the result.
// Without --json the same goes out as text. A message never holds a key, a token or a file's content: errors
// other than Mosaic's own are reported without their details.

export const EXIT_CODES = {
  ok: 0,
  /** Any error not listed below, unexpected ones included. */
  failure: 1,
  /** The command line is wrong: an unknown command or option, a missing or extra argument. */
  usage: 2,
  /**
   * The command's behavior arrives with a later use case; or it needs a server, and the vault is kept on this computer
   * only, or synced through a folder (UC-56), until it is moved (UC-55).
   */
  notAvailableYet: 3,
  /**
   * The data folder or the database cannot be used; or a file of the vault is not what the command needs: a drawing to
   * export that is not a valid Excalidraw file (UC-27); or the vault folder went while files of it were indexed, and is
   * not made again (UC-17 AF-03).
   */
  localData: 4,
  /**
   * There is no keychain and no key file the user opted in to, or the key file is not private; or a recovered vault's
   * keys could not be kept, though its new passphrase is set.
   */
  secureStorage: 5,
  /**
   * The remote cannot be reached, or did not answer in time; or the remote folder is gone, unreadable, no longer
   * permitted or without its vault, or stayed locked by the app (UC-56 AF-02, AF-03); or Dropbox asked Mosaic to slow
   * down (`drive-rate-limited`, UC-57 AF-02).
   */
  remoteUnreachable: 6,
  /**
   * The remote refused the device session, the session has ended, the CLI is not signed in, a sign-in's challenge
   * expired, or the server does not know the account's email yet (UC-08): sign in again. Or Dropbox's sign-in expired
   * or was revoked, or Dropbox is not connected here (UC-57 AF-03, AF-04): `mosaic dropbox connect`.
   */
  signInNeeded: 7,
  /**
   * The remote refused the request, or answered something unexpected; or the vault passphrase or the recovery key does
   * not open the vault, or the account has no vault to unlock; or a pairing was not found, expired, declined or already used, or the keys it
   * handed over did not open; or a sync's upload was refused: the quota is full, an item is past the item limit, the
   * server needs a subscription, or a change uses a content key this device does not hold; or a file to attach is past
   * the account's item limit, refused before it is copied (`attachment-too-large`, UC-23 AF-01); or an address `mosaic
   * init` was given answers, but not as a Mosaic server (UC-54 AF-03).
   */
  remoteRefused: 8,
  /** There is no vault on this computer, and nothing says where to keep it (UC-54): run `mosaic init` first. */
  noVault: 9,
  /**
   * The vault was moved to another remote (UC-55): this device no longer syncs here. The message says where; `mosaic move
   * follow` connects to it.
   */
  vaultMoved: 10,
} as const;

const CODE_EXIT: Readonly<Record<string, number>> = {
  usage: EXIT_CODES.usage,
  'not-available-yet': EXIT_CODES.notAvailableYet,
  'no-vault': EXIT_CODES.noVault,
  'vault-moved': EXIT_CODES.vaultMoved,
  'vault-moved-elsewhere': EXIT_CODES.vaultMoved,
  'vault-exists-there': EXIT_CODES.remoteRefused,
  'move-over-quota': EXIT_CODES.remoteRefused,
  // The new server takes payments and the account there has no plan (UC-55 with UC-72): refused as a quota is.
  'move-subscription-required': EXIT_CODES.remoteRefused,
  'move-item-too-large': EXIT_CODES.remoteRefused,
  'move-passphrase-required': EXIT_CODES.usage,
  'move-not-possible': EXIT_CODES.usage,
  'no-move': EXIT_CODES.usage,
  'kept-on-device': EXIT_CODES.notAvailableYet,
  'kept-in-folder': EXIT_CODES.notAvailableYet,
  'kept-in-dropbox': EXIT_CODES.notAvailableYet,
  'dropbox-not-configured': EXIT_CODES.notAvailableYet,
  'dropbox-code-needed': EXIT_CODES.usage,
  'dropbox-sign-in-cancelled': EXIT_CODES.remoteRefused,
  'dropbox-sign-in-failed': EXIT_CODES.remoteRefused,
  'dropbox-route-error': EXIT_CODES.remoteRefused,
  'drive-rate-limited': EXIT_CODES.remoteUnreachable,
  'drive-signed-out': EXIT_CODES.signInNeeded,
  'drive-not-connected': EXIT_CODES.signInNeeded,
  'drive-full': EXIT_CODES.remoteRefused,
  'remote-folder-overlaps-vault': EXIT_CODES.usage,
  'remote-folder-not-empty': EXIT_CODES.remoteRefused,
  'remote-device-list-untrusted': EXIT_CODES.remoteRefused,
  'not-mosaic-server': EXIT_CODES.remoteRefused,
  'data-folder-unusable': EXIT_CODES.localData,
  'migration-failed': EXIT_CODES.localData,
  'migration-missing': EXIT_CODES.localData,
  'schema-too-new': EXIT_CODES.localData,
  'unsafe-path': EXIT_CODES.localData,
  'vault-file-not-found': EXIT_CODES.localData,
  'vault-path-taken': EXIT_CODES.localData,
  'vault-folder-gone': EXIT_CODES.localData,
  'secure-storage-unavailable': EXIT_CODES.secureStorage,
  'key-file-insecure': EXIT_CODES.secureStorage,
  'remote-unavailable': EXIT_CODES.remoteUnreachable,
  'remote-timeout': EXIT_CODES.remoteUnreachable,
  'remote-folder-locked': EXIT_CODES.remoteUnreachable,
  'remote-unauthorized': EXIT_CODES.signInNeeded,
  'challenge-expired': EXIT_CODES.signInNeeded,
  'session-ended': EXIT_CODES.signInNeeded,
  'not-signed-in': EXIT_CODES.signInNeeded,
  'credentials-wrong': EXIT_CODES.remoteRefused,
  'two-factor-code-wrong': EXIT_CODES.remoteRefused,
  'sign-in-refused': EXIT_CODES.remoteRefused,
  // UC-02 AF-01 without a terminal: a code to pass with the command.
  'two-factor-code-needed': EXIT_CODES.usage,
  // A challenge kept between commands that expired or a newer sign-in replaced: sign in again.
  'sign-in-ended': EXIT_CODES.remoteRefused,
  // UC-01: an invitation that cannot be used, an email registered already, fields the server refused.
  'invitation-unusable': EXIT_CODES.remoteRefused,
  'already-registered': EXIT_CODES.remoteRefused,
  'registration-refused': EXIT_CODES.remoteRefused,
  'too-many-attempts': EXIT_CODES.remoteRefused,
  'remote-conflict': EXIT_CODES.remoteRefused,
  'remote-refused': EXIT_CODES.remoteRefused,
  'remote-bad-response': EXIT_CODES.remoteRefused,
  'google-sign-in-failed': EXIT_CODES.remoteRefused,
  'agent-device-refused': EXIT_CODES.remoteRefused,
  // FR-CL-05: an id given by fewer than 8 of its first characters, or a text naming more than one note or file.
  'id-prefix-too-short': EXIT_CODES.usage,
  'entry-ambiguous': EXIT_CODES.usage,
  'reauthentication-failed': EXIT_CODES.remoteRefused,
  'account-email-unknown': EXIT_CODES.signInNeeded,
  'google-sign-in-cancelled': EXIT_CODES.remoteRefused,
  'invite-only': EXIT_CODES.remoteRefused,
  'google-email-has-password': EXIT_CODES.remoteRefused,
  'google-email-unverified': EXIT_CODES.remoteRefused,
  'reset-link-unusable': EXIT_CODES.remoteRefused,
  'password-reset-refused': EXIT_CODES.remoteRefused,
  'passwords-differ': EXIT_CODES.usage,
  'passphrase-empty': EXIT_CODES.usage,
  'vault-secret-wrong': EXIT_CODES.remoteRefused,
  'vault-not-found': EXIT_CODES.remoteRefused,
  'wrapped-key-unreadable': EXIT_CODES.remoteRefused,
  'personal-key-unknown': EXIT_CODES.remoteRefused,
  'invalid-server-address': EXIT_CODES.remoteRefused,
  'invalid-identifier': EXIT_CODES.remoteRefused,
  'pairing-code-invalid': EXIT_CODES.usage,
  'pairing-not-found': EXIT_CODES.remoteRefused,
  'pairing-expired': EXIT_CODES.remoteRefused,
  'pairing-declined': EXIT_CODES.remoteRefused,
  'pairing-already-requested': EXIT_CODES.remoteRefused,
  'pairing-finished': EXIT_CODES.remoteRefused,
  'sealed-key-unreadable': EXIT_CODES.remoteRefused,
  'agent-projects-required': EXIT_CODES.usage,
  'vault-locked': EXIT_CODES.remoteRefused,
  'passphrase-mismatch': EXIT_CODES.usage,
  'current-passphrase-empty': EXIT_CODES.usage,
  'remote-envelope-changed': EXIT_CODES.remoteRefused,
  'recovery-key-empty': EXIT_CODES.usage,
  'recovery-key-invalid': EXIT_CODES.usage,
  'recovered-keys-not-kept': EXIT_CODES.secureStorage,
  'current-device-removal': EXIT_CODES.remoteRefused,
  'device-not-found': EXIT_CODES.remoteRefused,
  'device-ambiguous': EXIT_CODES.usage,
  'quota-exceeded': EXIT_CODES.remoteRefused,
  'item-too-large': EXIT_CODES.remoteRefused,
  // The same limit, met before the file is copied rather than at its upload: the same status (UC-23 AF-01).
  'attachment-too-large': EXIT_CODES.remoteRefused,
  'subscription-required': EXIT_CODES.remoteRefused,
  // UC-76: the subscription ended, the server deleted the vault, or an agent waits for its projects after the vault
  // went up again; uploading it again refused.
  'subscription-ended': EXIT_CODES.remoteRefused,
  'vault-deleted': EXIT_CODES.remoteRefused,
  'vault-uploaded-again': EXIT_CODES.remoteRefused,
  'vault-not-deleted': EXIT_CODES.remoteRefused,
  'vault-uploaded-elsewhere': EXIT_CODES.remoteRefused,
  'upload-again-subscription-required': EXIT_CODES.remoteRefused,
  // Subscribing (UC-72): a server without payments, a plan already live (AF-04), a payment overdue (FR-BL-15),
  // payments out of reach (AF-02).
  'payments-disabled': EXIT_CODES.remoteRefused,
  'subscription-exists': EXIT_CODES.remoteRefused,
  'subscription-unpaid': EXIT_CODES.remoteRefused,
  'checkout-unavailable': EXIT_CODES.remoteUnreachable,
  // Syncing paused for a payment overdue (FR-BL-15): the server refuses uploads until it is paid.
  'payment-overdue': EXIT_CODES.remoteRefused,
  // Changing the plan (UC-73): the server's refusals, and payments or the server out of reach.
  'plan-invalid': EXIT_CODES.remoteRefused,
  'no-paid-subscription': EXIT_CODES.remoteRefused,
  grant: EXIT_CODES.remoteRefused,
  'subscription-past-due': EXIT_CODES.remoteRefused,
  'subscription-cancelled': EXIT_CODES.remoteRefused,
  'change-scheduled': EXIT_CODES.remoteRefused,
  'plan-current': EXIT_CODES.remoteRefused,
  'data-too-large': EXIT_CODES.remoteRefused,
  'change-refused': EXIT_CODES.remoteRefused,
  'billing-unavailable': EXIT_CODES.remoteUnreachable,
  // Managing billing (UC-74): payments out of reach; an account without a paid subscription is no-paid-subscription.
  'portal-unavailable': EXIT_CODES.remoteUnreachable,
  // Granting a plan (UC-77): the server's refusals, with Heimdall or the server out of reach. credentials-wrong,
  // agent-device-refused, plan-invalid and payments-disabled are mapped above; challenge-expired
  // too, as signing in again (7), which for a grant means sending the password again.
  'not-owner': EXIT_CODES.remoteRefused,
  'code-wrong': EXIT_CODES.remoteRefused,
  'account-not-found': EXIT_CODES.remoteRefused,
  'email-ambiguous': EXIT_CODES.remoteRefused,
  'paid-subscription-live': EXIT_CODES.remoteRefused,
  'no-grant': EXIT_CODES.remoteRefused,
  'grant-end-past': EXIT_CODES.usage,
  'email-invalid': EXIT_CODES.usage,
  'reauthentication-invalid': EXIT_CODES.usage,
  'grant-unavailable': EXIT_CODES.remoteUnreachable,
  'content-key-unavailable': EXIT_CODES.remoteRefused,
  'name-invalid': EXIT_CODES.usage,
  'folder-name-invalid': EXIT_CODES.usage,
  'templates-folder-not-set': EXIT_CODES.usage,
  'template-not-found': EXIT_CODES.usage,
  'note-not-found': EXIT_CODES.usage,
  'entry-not-found': EXIT_CODES.usage,
  'folder-into-itself': EXIT_CODES.usage,
  'note-input-unreadable': EXIT_CODES.usage,
  'drawing-not-found': EXIT_CODES.usage,
  'output-exists': EXIT_CODES.usage,
  'output-unwritable': EXIT_CODES.usage,
  'drawing-invalid': EXIT_CODES.localData,
  'diagram-not-found': EXIT_CODES.usage,
  'diagram-not-drawn': EXIT_CODES.localData,
  'history-entry-not-found': EXIT_CODES.usage,
  'history-entry-ambiguous': EXIT_CODES.usage,
  'history-device-not-found': EXIT_CODES.usage,
  'history-item-gone': EXIT_CODES.usage,
  'history-item-in-trash': EXIT_CODES.usage,
  'history-project-gone': EXIT_CODES.usage,
  'history-nothing-to-undo': EXIT_CODES.usage,
  // A field changed since the change undone, named (UC-69 AF-01): refused as a conflict is, until --anyway.
  'history-changed-since': EXIT_CODES.remoteRefused,
  'trash-entry-not-found': EXIT_CODES.usage,
  'trash-entry-ambiguous': EXIT_CODES.usage,
  'trash-entry-in-folder': EXIT_CODES.usage,
  'trash-entry-in-project': EXIT_CODES.usage,
  'project-name-required': EXIT_CODES.usage,
  'project-name-taken': EXIT_CODES.usage,
  'project-key-required': EXIT_CODES.usage,
  'project-key-too-long': EXIT_CODES.usage,
  'project-key-invalid': EXIT_CODES.usage,
  'project-key-taken': EXIT_CODES.usage,
  'project-name-reserved': EXIT_CODES.usage,
  'project-key-reserved': EXIT_CODES.usage,
  'project-not-found': EXIT_CODES.usage,
  'inbox-not-deletable': EXIT_CODES.usage,
  'project-work-items-choice-required': EXIT_CODES.usage,
  'project-move-target-invalid': EXIT_CODES.usage,
  'no-other-issue-project': EXIT_CODES.usage,
  'column-name-required': EXIT_CODES.usage,
  'column-name-taken': EXIT_CODES.usage,
  'column-limit-reached': EXIT_CODES.usage,
  'column-minimum-reached': EXIT_CODES.usage,
  'column-not-found': EXIT_CODES.usage,
  'column-move-to-itself': EXIT_CODES.usage,
  'column-position-invalid': EXIT_CODES.usage,
  // A project's views (UC-66): what the User gave is refused, saying why (AF-01 to AF-03).
  'view-name-required': EXIT_CODES.usage,
  'view-name-too-long': EXIT_CODES.usage,
  'view-name-taken': EXIT_CODES.usage,
  'view-type-invalid': EXIT_CODES.usage,
  'view-setting-invalid': EXIT_CODES.usage,
  'view-limit-reached': EXIT_CODES.usage,
  'view-minimum-reached': EXIT_CODES.usage,
  'view-not-found': EXIT_CODES.usage,
  'view-ambiguous': EXIT_CODES.usage,
  'task-title-required': EXIT_CODES.usage,
  'task-title-too-long': EXIT_CODES.usage,
  'task-date-invalid': EXIT_CODES.usage,
  'task-time-invalid': EXIT_CODES.usage,
  'task-due-date-required': EXIT_CODES.usage,
  'task-start-after-due': EXIT_CODES.usage,
  'task-not-due': EXIT_CODES.usage,
  'task-estimate-invalid': EXIT_CODES.usage,
  'subtask-text-required': EXIT_CODES.usage,
  'linked-note-not-found': EXIT_CODES.usage,
  'task-project-not-normal': EXIT_CODES.usage,
  'issue-project-not-issue': EXIT_CODES.usage,
  'issue-project-needed': EXIT_CODES.usage,
  'issue-project-in-trash': EXIT_CODES.usage,
  'no-issue-project': EXIT_CODES.usage,
  'trash-project-not-needed': EXIT_CODES.usage,
  'issue-not-found': EXIT_CODES.usage,
  'issue-ambiguous': EXIT_CODES.usage,
  'issue-not-numbered': EXIT_CODES.remoteRefused,
  // A comment empty or over 65,536 characters (UC-64 AF-01), or none with that id in a thread.
  'comment-body-required': EXIT_CODES.usage,
  'comment-body-too-long': EXIT_CODES.usage,
  'comment-not-found': EXIT_CODES.usage,
  'comment-ambiguous': EXIT_CODES.usage,
  // A milestone's title missing, too long or taken (UC-65 AF-01), its date or project wrong, or none with that title or
  // id; an issue's milestone of another project, closed, or on a task (FR-IS-08).
  'milestone-title-required': EXIT_CODES.usage,
  'milestone-title-too-long': EXIT_CODES.usage,
  'milestone-title-taken': EXIT_CODES.usage,
  'milestone-date-invalid': EXIT_CODES.usage,
  'milestone-project-not-issue': EXIT_CODES.usage,
  'milestone-not-found': EXIT_CODES.usage,
  'milestone-ambiguous': EXIT_CODES.usage,
  'milestone-other-project': EXIT_CODES.usage,
  'milestone-closed': EXIT_CODES.usage,
  'task-milestone-not-issue': EXIT_CODES.usage,
  'task-inbox-not-found': EXIT_CODES.usage,
  'task-not-found': EXIT_CODES.usage,
  'task-ambiguous': EXIT_CODES.usage,
  'task-link-not-found': EXIT_CODES.usage,
  'subtask-not-found': EXIT_CODES.usage,
  'checklist-line-not-found': EXIT_CODES.usage,
  'recurrence-weekday-required': EXIT_CODES.usage,
  'recurrence-day-of-month-invalid': EXIT_CODES.usage,
  'recurrence-interval-invalid': EXIT_CODES.usage,
  'recurrence-days-invalid': EXIT_CODES.usage,
  'recurrence-invalid': EXIT_CODES.usage,
  'issue-cannot-repeat': EXIT_CODES.usage,
  'task-done': EXIT_CODES.usage,
  'task-already-due': EXIT_CODES.usage,
  // No session on to pause, resume or stop, or not in the state the command needs (UC-46).
  'pomodoro-session-not-on': EXIT_CODES.usage,
  'pomodoro-session-already-paused': EXIT_CODES.usage,
  'pomodoro-session-not-paused': EXIT_CODES.usage,
  // A Pomodoro setting out of its range, or not a whole number (UC-49 AF-01).
  'pomodoro-settings-invalid': EXIT_CODES.usage,
  'task-already-planned': EXIT_CODES.usage,
  'task-not-planned': EXIT_CODES.usage,
  'calendar-date-invalid': EXIT_CODES.usage,
  'calendar-range-invalid': EXIT_CODES.usage,
  'calendar-entry-not-movable': EXIT_CODES.usage,
  'event-title-required': EXIT_CODES.usage,
  'event-title-too-long': EXIT_CODES.usage,
  'event-date-invalid': EXIT_CODES.usage,
  'event-times-required': EXIT_CODES.usage,
  'event-end-not-after-start': EXIT_CODES.usage,
  'event-reminder-invalid': EXIT_CODES.usage,
  'event-occurrence-repeat': EXIT_CODES.usage,
  'event-repeat-interval-invalid': EXIT_CODES.usage,
  'event-repeat-weekday-required': EXIT_CODES.usage,
  'event-repeat-count-invalid': EXIT_CODES.usage,
  'event-repeat-until-invalid': EXIT_CODES.usage,
  'event-repeat-invalid': EXIT_CODES.usage,
  'event-not-found': EXIT_CODES.usage,
  'event-ambiguous': EXIT_CODES.usage,
  'event-occurrence-not-found': EXIT_CODES.usage,
  // The subscribed calendars (UC-43): what the User gave is wrong, exit 2; the calendar's server could not be reached or
  // did not answer in time, exit 6; it answered something Mosaic does not take, exit 8.
  'subscription-name-required': EXIT_CODES.usage,
  'subscription-name-too-long': EXIT_CODES.usage,
  'calendar-color-invalid': EXIT_CODES.usage,
  'subscription-not-found': EXIT_CODES.usage,
  'subscription-ambiguous': EXIT_CODES.usage,
  'calendar-feed-address-invalid': EXIT_CODES.usage,
  'calendar-feed-unreachable': EXIT_CODES.remoteUnreachable,
  'calendar-feed-too-slow': EXIT_CODES.remoteUnreachable,
  'calendar-feed-address-not-public': EXIT_CODES.remoteRefused,
  'calendar-feed-error-status': EXIT_CODES.remoteRefused,
  'calendar-feed-too-many-redirects': EXIT_CODES.remoteRefused,
  'calendar-feed-too-large': EXIT_CODES.remoteRefused,
  'calendar-feed-rate-limited': EXIT_CODES.remoteRefused,
  'calendar-feed-not-calendar': EXIT_CODES.remoteRefused,
  'calendar-feed-too-many-events': EXIT_CODES.remoteRefused,
  'remote-content-key-taken': EXIT_CODES.remoteRefused,
  // Replacing the keys removed devices held (UC-59): another device is at it, or its keys or devices changed meanwhile,
  // exit 8; the remote could not be reached, exit 6; the new recovery key was not saved, so nothing changed, exit 1.
  'key-replacement-held': EXIT_CODES.remoteRefused,
  // UC-60: changing an agent device's projects.
  'agent-last-project': EXIT_CODES.remoteRefused,
  'project-key-replaced': EXIT_CODES.remoteRefused,
  'full-device-has-no-projects': EXIT_CODES.remoteRefused,
  'key-replacement-not-claimed': EXIT_CODES.remoteRefused,
  'vault-key-version-changed': EXIT_CODES.remoteRefused,
  'content-keys-changed': EXIT_CODES.remoteRefused,
  'key-replacement-paused': EXIT_CODES.remoteUnreachable,
};

export function exitCodeFor(code: string): number {
  return CODE_EXIT[code] ?? EXIT_CODES.failure;
}

/** The command line itself is wrong (commander's errors become this). */
export class UsageError extends MosaicError {
  constructor(message: string) {
    super('usage', message);
  }
}

export interface ErrorDescription {
  code: string;
  message: string;
  /** The items a text named when it named more than one (FR-CL-05, UC-70 AF-03). */
  matches?: IdMatch[];
}

export function describeError(error: unknown): ErrorDescription {
  if (error instanceof AmbiguousIdError) {
    return {
      code: error.code,
      message: error.message,
      matches: error.matches.map(({ id, kind, title }) => ({ id, kind, title })),
    };
  }
  if (error instanceof MosaicError) {
    return { code: error.code, message: error.message };
  }
  return { code: 'internal', message: 'An unexpected error stopped the command.' };
}

export interface Streams {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** The warnings that say a command answered from this device's data, its sync not finished (FR-CL-09, AF-05). */
function saysOutOfDate(code: string): boolean {
  return code.endsWith('-out-of-date') || code === 'sync-failing' || code === 'sync-delayed';
}

/** The matches of an ambiguity as text: one per line, the kinds in a column. */
function matchLines(matches: readonly IdMatch[]): string {
  const width = Math.max(...matches.map((match) => match.kind.length));
  return matches.map((match) => `  ${match.id}  ${match.kind.padEnd(width)}  ${match.title}\n`).join('');
}

export class Output {
  /** Whether the command run is a read, whose JSON result says whether it may be out of date (FR-CL-09). */
  reading = false;
  private outOfDate = false;

  constructor(
    private readonly streams: Streams,
    readonly json: boolean,
  ) {}

  /** The command's result: JSON on stdout, or `text(value)` without --json; a read's with `outOfDate`. */
  result<T>(value: T, text: (value: T) => string): void {
    if (!this.json) {
      this.streams.stdout(`${text(value)}\n`);
      return;
    }
    const answered =
      this.reading && typeof value === 'object' && value !== null && !Array.isArray(value)
        ? { ...value, outOfDate: this.outOfDate }
        : value;
    this.streams.stdout(`${JSON.stringify(answered)}\n`);
  }

  /** Writes the error on stderr and answers the exit status for it. */
  error(error: unknown): number {
    const described = describeError(error);
    if (this.json) {
      this.streams.stderr(`${JSON.stringify({ error: described })}\n`);
    } else {
      const { matches } = described;
      this.streams.stderr(
        `error: ${described.message}\n${matches === undefined || matches.length === 0 ? '' : matchLines(matches)}`,
      );
    }
    return exitCodeFor(described.code);
  }

  warning(code: string, message: string): void {
    if (saysOutOfDate(code)) {
      this.outOfDate = true;
    }
    this.streams.stderr(this.json ? `${JSON.stringify({ warning: { code, message } })}\n` : `warning: ${message}\n`);
  }

  notification(notification: Notification): void {
    const text = notification.body === undefined ? notification.title : `${notification.title}: ${notification.body}`;
    this.streams.stderr(this.json ? `${JSON.stringify({ notification })}\n` : `${text}\n`);
  }
}
