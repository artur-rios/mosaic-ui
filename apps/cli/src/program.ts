import {
  AGENT_NOT_ITS_PROJECT,
  AgentDeviceRefusedError,
  AgentKeyStore,
  MosaicError,
  VaultKeyStore,
} from '@mosaic/core';
import { Command, CommanderError, Option } from 'commander';

import { about, formatAbout } from './commands/about';
import { account, formatAccount } from './commands/account';
import { formatPlans, plans } from './commands/plans';
import {
  changePlan,
  formatChangePlan,
  formatKeepPlan,
  formatPortal,
  formatSubscribe,
  formatSubscription,
  keepPlan,
  portal as openPortal,
  subscribe as subscribeToPlan,
  subscription as showSubscription,
  type ChangePlanOptions,
} from './commands/subscribe';
import { closeAccount, formatCloseAccount, type CloseAccountOptions } from './commands/close-account';
import { adminGrant, formatAdminGrant, type GrantOptions } from './commands/admin';
import {
  forgotPassword,
  formatForgotPassword,
  formatResetPassword,
  resetPassword,
  type ForgotPasswordOptions,
  type ResetPasswordOptions,
} from './commands/password-reset';
import { addDevice, formatAddDevice, type AddDeviceOptions } from './commands/device';
import {
  deviceProjects,
  formatDeviceList,
  formatDeviceProjects,
  formatRemoveDevice,
  listDevices,
  removeDevice,
  type RemoveDeviceOptions,
} from './commands/devices';
import { formatReplaceKeys, replaceKeys, type ReplaceKeysOptions } from './commands/keys';
import {
  formatInit,
  init,
  KeptOnThisComputerError,
  NoVaultError,
  requireServerKeeping,
  requireSyncing,
  serverAnswered,
  type InitOptions,
} from './commands/init';
import { KeptInFolderError } from './commands/folder';
import {
  dropboxConnect,
  dropboxDisconnect,
  formatDropboxConnect,
  formatDropboxDisconnect,
  KeptInDropboxError,
} from './commands/dropbox';
import {
  cancelMove,
  followMove,
  formatCancelMove,
  formatFollow,
  formatMove,
  formatMoveStatus,
  move,
  moveStatus,
  type FollowOptions,
  type MoveOptions,
} from './commands/move';
import {
  formatUploadAgain,
  UPLOAD_AGAIN_WARNING,
  uploadVaultAgain,
  type UploadAgainOptions,
} from './commands/upload-again';
import { formatPair, pair, type PairOptions } from './commands/pair';
import {
  deviceHistory,
  formatDeviceHistory,
  formatHistoryUndone,
  formatItemHistory,
  itemHistory,
  undoHistory,
  type HistorySubject,
} from './commands/history';
import { IMAGE_FORMATS, type ImageFormat } from './drawings/drawing-assets';
import { formatRenewSession, renewSession } from './commands/session';
import { formatRegister, register, type RegisterOptions } from './commands/register';
import { formatSignIn, signIn, type SignInOptions } from './commands/sign-in';
import { formatSignOut, signOut, type SignOutOptions } from './commands/sign-out';
import { addToToday, formatToday, formatTodayChanged, removeFromToday, today } from './commands/today';
import { calendar, formatCalendar } from './commands/calendar';
import {
  focus,
  focusBreak,
  focusHistory,
  focusPause,
  focusResume,
  focusSettings,
  focusStart,
  focusStop,
  formatFocus,
  formatFocusChanged,
  formatFocusHistory,
  formatFocusSettings,
  formatFocusStarted,
  type FocusChange,
} from './commands/focus';
import {
  formatSubscribed,
  formatSubscriptions,
  formatSubscriptionsRefreshed,
  formatUnsubscribed,
  refreshSubscriptions,
  subscribe,
  subscriptions,
  unsubscribe,
} from './commands/calendar-subscriptions';
import {
  addEvent,
  deleteEvent,
  editEvent,
  formatEventDeleted,
  formatEventSaved,
  formatEventShown,
  showEvent,
  type EventFlags,
  type OccurrenceFlags,
} from './commands/event';
import {
  createDrawing,
  exportDrawing,
  formatDrawingExported,
  createFolder,
  createNote,
  formatDrawingCreated,
  formatDrawings,
  listDrawings,
  editNote,
  formatFolderCreated,
  formatOrganized,
  moveFolder,
  moveNote,
  noteBacklinks,
  noteTags,
  searchNotes,
  formatNoteSearch,
  formatNoteTags,
  noteLinks,
  formatNoteBacklinks,
  formatNoteLinks,
  renameFolder,
  renameNote,
  formatNoteCreated,
  formatNoteEdited,
  formatNoteTemplates,
  formatTemplatesFolder,
  formatNoteAttached,
  formatAttachmentsFolder,
  attachToNote,
  setAttachmentsFolder,
  noteTemplates,
  setTemplatesFolder,
  formatNotePinned,
  formatPinnedNotes,
  formatNotes,
  formatNoteShown,
  listNotes,
  showNote,
  moveAttachment,
  moveDrawing,
  renameAttachment,
  renameDrawing,
  DIAGRAM_FORMATS,
  exportDiagram,
  formatDiagramExported,
  formatDiagrams,
  listDiagrams,
  pinNote,
  pinnedNotes,
  noteConflicts,
  formatNoteConflicts,
  deleteAttachment,
  deleteDrawing,
  deleteFolder,
  deleteNote,
  formatDeleted,
} from './commands/note';
import {
  createProject,
  deleteProject,
  formatProjectCreated,
  formatProjectDeleted,
  formatProjectRenamed,
  formatProjects,
  listProjects,
  PROJECT_KIND_OPTIONS,
  renameProject,
  type ProjectKindOption,
} from './commands/project';
import {
  addColumn,
  formatColumnAdded,
  formatColumnMoved,
  formatColumnRemoved,
  formatColumnRenamed,
  formatColumns,
  listColumns,
  moveColumn,
  removeColumn,
  renameColumn,
} from './commands/project-column';
import { formatSync, formatSyncStatus, syncNow, syncStatus } from './commands/sync';
import {
  addIssueSubtask,
  closeIssue,
  createIssue,
  deleteIssue,
  editIssue,
  formatIssueChanged,
  formatIssueCreated,
  formatIssueDeleted,
  formatIssues,
  formatIssueShown,
  formatIssueState,
  formatIssueSubtaskChanged,
  moveIssueSubtask,
  removeIssueSubtask,
  renameIssueSubtask,
  reopenIssue,
  listIssues,
  setIssueSubtaskDone,
  showIssue,
} from './commands/issue';
import {
  addComment,
  deleteComment,
  editComment,
  formatCommentAdded,
  formatCommentDeleted,
  formatCommentEdited,
  formatComments,
  listComments,
} from './commands/issue-comment';
import {
  closeMilestone,
  createMilestone,
  deleteMilestone,
  editMilestone,
  formatMilestoneChanged,
  formatMilestoneDeleted,
  formatMilestones,
  listMilestones,
  reopenMilestone,
} from './commands/milestone';
import {
  addView,
  deleteView,
  editView,
  formatViewChanged,
  formatViewDeleted,
  formatViews,
  formatViewShown,
  listViews,
  renameView,
  retypeView,
  showView,
} from './commands/view';
import {
  addSubtask,
  completeTask,
  createTask,
  deleteTask,
  editTask,
  formatSubtaskChanged,
  formatTaskChanged,
  formatTaskCreated,
  formatTaskDeleted,
  formatTaskFromLine,
  formatTaskMoved,
  formatTaskRepeated,
  formatTaskRescheduled,
  formatTasks,
  formatTaskShown,
  listTasks,
  moveSubtask,
  moveTask,
  removeSubtask,
  renameSubtask,
  reopenTask,
  repeatTask,
  rescheduleTask,
  setSubtaskDone,
  showTask,
  taskFromLine,
} from './commands/task';
import {
  deleteFromTrash,
  emptyTrash,
  formatTrash,
  formatTrashDeleted,
  formatTrashEmptied,
  formatTrashRestored,
  listTrash,
  restoreFromTrash,
} from './commands/trash';
import { formatUnlockVault, unlockVault, type UnlockVaultOptions } from './commands/vault';
import { changePassphrase, formatChangePassphrase, type ChangePassphraseOptions } from './commands/change-passphrase';
import { formatRecoverVault, recoverVault, type RecoverVaultOptions } from './commands/recover';
import { indexRebuild } from './commands/index-rebuild';
import { formatIndexRebuilt } from './commands/vault-scan';
import { COMMAND_DOCS, MORE_EXAMPLES, type CommandDoc } from './command-docs';
import { EXIT_CODES, Output, UsageError, type Streams } from './output';
import type { Services } from './services';

export interface RunOptions {
  services: Services;
  streams: Streams;
}

// commander's own outcomes that are not failures: help or the version was asked for.
const DONE = new Set(['commander.helpDisplayed', 'commander.version']);

/** --json anywhere before a `--` that ends the options. */
function wantsJson(argv: readonly string[]): boolean {
  const end = argv.indexOf('--');
  return (end === -1 ? argv : argv.slice(0, end)).includes('--json');
}

export function createProgram(services: Services, output: Output, streams: Streams): Command {
  const program = new Command('mosaic')
    .description("Mosaic's command-line interface: a device of its own, for people and agents.")
    .option('--json', 'answer in JSON: the result on stdout, errors and warnings on stderr')
    .option('--no-input', 'never wait for input: fail naming the option that is missing instead')
    .version(services.version, '-V, --version', 'print the version')
    .helpOption('-h, --help', 'print help for a command')
    .helpCommand('help [command]', 'print help for a command')
    .configureHelp({ showGlobalOptions: true })
    .exitOverride()
    .configureOutput({
      writeOut: streams.stdout,
      // In JSON mode commander's own messages are left out: the error JSON says the same.
      writeErr: output.json ? () => undefined : streams.stderr,
    });

  program
    .command('about')
    .description('open the data folder, applying its migrations, and report the version, data folder and schema')
    .action(async () => {
      const report = await about(services, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatAbout);
    });

  program
    .command('init')
    .description(
      'choose where this CLI keeps your data: on this computer only, through a folder the Mosaic app here shares, through Dropbox, or through a Mosaic server; asked at a terminal when --keep is omitted',
    )
    .option(
      '--keep <where>',
      "device: on this computer only, never synced; folder: through a folder on this computer; dropbox: through Mosaic's own folder in your Dropbox; server: through a Mosaic server",
    )
    .option('--server <url>', "with --keep server: the server's address (default: the configured server)")
    .option('--folder <path>', 'with --keep folder: the folder to sync through, outside the vault folder')
    .option(
      '--passphrase-stdin',
      "read the vault passphrase from standard input: a new vault's in an empty folder or Dropbox; otherwise the one to join with, after the password with --password-stdin",
    )
    .option('--yes', 'with --keep folder or dropbox and nothing there yet: create the vault without asking')
    .option('--dropbox-code <code>', 'with --keep dropbox: the code Dropbox showed after you allowed Mosaic')
    .option(
      '--pair-code <code>',
      'join the vault with the code another device shows, as the full or agent device it adds (UC-11)',
    )
    .option(
      '--name <name>',
      "with --pair-code: this device's name in the device list (default: Mosaic CLI on <platform>)",
    )
    .option(
      '--email <email>',
      "with --keep server: the account's email, to sign in, then join with the vault passphrase",
    )
    .option(
      '--password-stdin',
      'with --email: read the password from standard input, on its first line when --passphrase-stdin reads the second',
    )
    .option('--code <code>', 'with --email: the code of the second factor, when the account asks for one')
    .option('--recovery-code <code>', "with --email: one of the account's recovery codes, instead of --code")
    .addHelpText(
      'after',
      [
        '',
        'Dropbox prints an address to open: allow Mosaic, then paste the code Dropbox shows, or, without a terminal,',
        'run `mosaic init --keep dropbox --dropbox-code <code>` with it. A build without a Dropbox app key exits 3.',
        'OneDrive comes later. A server is checked before it is kept: one that does not answer exits 6,',
        'one that is not Mosaic exits 8. Another command run before `mosaic init`, with no vault here, exits 9.',
        'A folder must be empty, or hold a vault the Mosaic app made there, which is joined next with `mosaic vault',
        'unlock` or `mosaic pair`. In an empty folder the CLI makes the vault, its passphrase and its recovery key,',
        'printed once. Through a folder, every command syncs with it first: the CLI watches nothing between commands.',
        '',
        'Then it joins the vault kept there (UC-70): with --pair-code, as the full or agent device the other device',
        'adds; or with the vault passphrase as a full device, through a server signing in first (--email, the password',
        'and the passphrase on two lines of standard input). At a terminal with neither given it asks how; with',
        '--no-input it joins nothing, says "joined": false, and names the commands that join next. A way of joining',
        'given without a value it needs fails naming the option, before anything is sent.',
        '',
        'Examples:',
        '  mosaic init',
        '  mosaic init --keep device',
        '  mosaic init --keep folder --folder ~/Sync/Mosaic',
        '  mosaic init --keep dropbox',
        '  printf "%s\\n" "$PASSPHRASE" | mosaic init --json --no-input --yes --keep dropbox --dropbox-code "$CODE" --passphrase-stdin',
        '  mosaic init --json --no-input --keep server --server https://mosaic.example.org',
        '  mosaic init --keep folder --folder ~/Sync/Mosaic --pair-code ABCD-EFGH --name "Build agent" --json --no-input',
        '  printf "%s\\n%s\\n" "$PASSWORD" "$PASSPHRASE" | mosaic init --keep server --email ada@example.com \\',
        '    --password-stdin --passphrase-stdin --json --no-input',
      ].join('\n'),
    )
    .action(async (options: Omit<InitOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await init(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatInit);
    });

  program
    .command('sign-in')
    .description(
      'sign this CLI in as a full device with an email and a password, or with Google, keeping its session in the keychain',
    )
    .option('--email <email>', 'the email to sign in with; asked when omitted at a terminal')
    .option(
      '--password-stdin',
      'read the password from standard input; without it the password is asked at a terminal, without echo',
    )
    .option('--code <code>', 'the code from your authenticator app or email, when the account asks for one')
    .option('--recovery-code <code>', 'one of your recovery codes, instead of --code')
    .option('--resend-code', 'email a new code for the sign-in waiting for one, then answer it with --code')
    .option('--google', 'sign in with Google in a browser instead of a password; needs a terminal')
    .option(
      '--invitation-code <code>',
      "with --google: your invitation's code, to register where Mosaic is invite-only",
    )
    .option(
      '--owner',
      "sign in as the server's owner, the Scope Admin of its Heimdall scope, to grant plans; never with --google",
    )
    .addHelpText(
      'after',
      [
        '',
        'At a terminal a second factor is asked for, Enter alone emailing a new code. Without one, and without --code or',
        '--recovery-code, the sign-in waits on this device for its code, in the keychain or the key file, and exits 2',
        '(two-factor-code-needed): `mosaic sign-in --code <code>` or `--recovery-code <code>` answers it, the emailed code',
        'included, and `mosaic sign-in --resend-code` emails a new one. One that expired, or that a newer sign-in replaced,',
        'exits 8 (sign-in-ended): sign in again.',
        '',
        'Examples:',
        '  mosaic sign-in --email ada@example.com',
        '  mosaic sign-in --google',
        '  mosaic sign-in --owner --email owner@example.com',
        '  printf %s "$PASSWORD" | mosaic sign-in --json --no-input --email ada@example.com --password-stdin',
        '  mosaic sign-in --code 123456 --json',
        '  mosaic sign-in --resend-code',
        '  printf %s "$PASSWORD" | mosaic sign-in --json --no-input --email ada@example.com --password-stdin --code 123456',
      ].join('\n'),
    )
    .action(async (options: Omit<SignInOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      requireServerKeeping(services, 'there is no account to sign in to');
      const report = await signIn(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      await serverAnswered(services);
      output.result(report, formatSignIn);
    });

  program
    .command('sign-out')
    .description(
      'sign this CLI out: the server ends its device session, and its session and keys leave the keychain; the data folder stays',
    )
    .option('--yes', 'sign out even with changes not uploaded yet, without asking')
    .addHelpText(
      'after',
      ['', 'Examples:', '  mosaic sign-out', '  mosaic sign-out --json --no-input --yes'].join('\n'),
    )
    .action(async (options: Omit<SignOutOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await signOut(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatSignOut);
    });

  program
    .command('plans')
    .description(
      'show the plans of the server this CLI keeps its vault through, with their storage, largest item and prices, monthly and yearly in USD (before tax) and BRL; a server without payments has none, and shows its limits instead',
    )
    .addHelpText('after', ['', 'Examples:', '  mosaic plans', '  mosaic plans --json'].join('\n'))
    .action(async () => {
      output.result(await plans(services), formatPlans);
    });

  program
    .command('subscribe')
    .description(
      "subscribe to a plan of the server this CLI keeps its vault through: prints the address of Paddle's checkout, where you pay, and opens it in your browser at a terminal",
    )
    .argument('<plan>', 'sync, sync-plus or sync-pro, as `mosaic plans` lists them')
    .requiredOption('--period <period>', 'monthly or yearly')
    .option('--no-browser', 'print the address only, without opening a browser')
    .addHelpText(
      'after',
      [
        '',
        "The card or Pix is entered in Paddle's checkout only: Mosaic never sees it. The plan starts once Paddle confirms",
        'the payment; `mosaic subscription` shows it, and sync goes on then. With --json, or without a terminal, no',
        'browser is opened. An account whose plan is live is refused, exit 8 (subscription-exists); a server without',
        'payments, exit 8 (payments-disabled); Paddle out of reach, exit 6 (checkout-unavailable).',
        '',
        'Examples:',
        '  mosaic subscribe sync-plus --period yearly',
        '  mosaic subscribe sync --period monthly --json',
      ].join('\n'),
    )
    .action(async (plan: string, options: { period: string; browser: boolean }) => {
      const { input } = program.opts<{ input: boolean }>();
      const openBrowser = options.browser && input && !output.json && services.terminal.interactive;
      const report = await subscribeToPlan(services, { plan, period: options.period, openBrowser }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatSubscribe);
    });

  const subscriptionCommand = program
    .command('subscription')
    .description(
      "show the account's subscription: its plan, period, status and when it renews, a change scheduled for the renewal, or that syncing needs one",
    )
    .addHelpText(
      'after',
      [
        '',
        'Examples:',
        '  mosaic subscription',
        '  mosaic subscription --json',
        '  mosaic subscription change sync-pro --period yearly',
        '  mosaic subscription keep',
        '  mosaic subscription portal',
      ].join('\n'),
    )
    .action(async () => {
      const report = await showSubscription(services, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatSubscription);
    });

  subscriptionCommand
    .command('change')
    .description(
      'change the plan: shows when the change applies and what Paddle charges, then asks to confirm; a bigger plan applies at once, a smaller one, or monthly from yearly, at the renewal',
    )
    .argument('<plan>', 'sync, sync-plus or sync-pro, as `mosaic plans` lists them')
    .requiredOption('--period <period>', 'monthly or yearly')
    .option('--yes', 'change without asking to confirm; needed with --no-input or without a terminal')
    .addHelpText(
      'after',
      [
        '',
        'A change that makes nothing smaller is charged by Paddle at once, for the rest of the period, and applies once',
        'Paddle confirms it. Any other, and any change paid with Pix, is scheduled for the renewal: nothing is charged',
        'now, and `mosaic subscription keep` keeps your plan until then. With Pix, Paddle asks you to authorize the new',
        'amount at the renewal. A smaller plan your data does not fit is refused, saying how much to delete, exit 8',
        '(data-too-large); other refusals exit 8 too (payment-declined, change-scheduled, renewal-in-progress, …), and',
        'Paddle out of reach exits 6 (paddle-unavailable).',
        '',
        'Examples:',
        '  mosaic subscription change sync-pro --period yearly',
        '  mosaic subscription change sync --period monthly --json --no-input --yes',
      ].join('\n'),
    )
    .action(async (plan: string, options: Pick<ChangePlanOptions, 'period' | 'yes'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await changePlan(services, { ...options, plan, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatChangePlan);
    });

  subscriptionCommand
    .command('keep')
    .description('keep your plan: clears a change scheduled for the renewal; with none scheduled, nothing changes')
    .addHelpText(
      'after',
      [
        '',
        'Paddle out of reach exits 6 (paddle-unavailable), and the change stays scheduled.',
        '',
        'Examples:',
        '  mosaic subscription keep',
        '  mosaic subscription keep --json',
      ].join('\n'),
    )
    .action(async () => {
      const report = await keepPlan(services, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatKeepPlan);
    });

  subscriptionCommand
    .command('portal')
    .description(
      "manage billing in Paddle's customer portal: prints its links, for the payment method, the invoices and cancelling, and opens the one asked for in your browser at a terminal",
    )
    .option('--cancel', 'give the link that cancels the subscription first, and open it')
    .option('--payment-method', 'give the link that updates the payment method first, and open it')
    .option('--no-browser', 'print the links only, without opening a browser')
    .addHelpText(
      'after',
      [
        '',
        "The payment method, the invoices and cancelling are in Paddle's customer portal: Mosaic never sees them. The links",
        'let whoever holds them into your portal for a short while: they are never kept, and running the command again gives',
        'new ones. A cancellation keeps the plan until the end of the period paid; `mosaic subscription` shows it once',
        'Paddle tells the server. Within 14 days of the first payment, it says how to ask Paddle for a refund. With --json,',
        'or without a terminal, no browser is opened. A page Paddle gives no link to gives the overview, with a warning',
        '(portal-link-missing). An account without a paid subscription is refused, exit 8 (no-paid-subscription); a server',
        'without payments, exit 8 (payments-disabled); Paddle out of reach, exit 6 (portal-unavailable).',
        '',
        'Examples:',
        '  mosaic subscription portal',
        '  mosaic subscription portal --cancel',
        '  mosaic subscription portal --payment-method --no-browser --json',
      ].join('\n'),
    )
    .action(async (options: { cancel?: boolean; paymentMethod?: boolean; browser: boolean }) => {
      if (options.cancel === true && options.paymentMethod === true) {
        throw new UsageError('Pass --cancel or --payment-method, not both.');
      }
      const { input } = program.opts<{ input: boolean }>();
      const openBrowser = options.browser && input && !output.json && services.terminal.interactive;
      const link =
        options.cancel === true ? 'cancel' : options.paymentMethod === true ? 'updatePaymentMethod' : 'overview';
      const report = await openPortal(services, { link, openBrowser }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatPortal);
    });

  const accountCommand = program
    .command('account')
    .description(
      "show the account's name, email, creation date, plan and storage; offline, the last ones received, with a warning",
    )
    .addHelpText(
      'after',
      ['', 'Examples:', '  mosaic account', '  mosaic account --json', '  mosaic account close'].join('\n'),
    )
    .action(async () => {
      const report = await account(services, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatAccount);
    });

  accountCommand
    .command('close')
    .description(
      "close the account: after your password (and code) or Google, the server deletes everything it keeps for it; this computer's session and keys go too, the data folder stays",
    )
    .option('--yes', 'close without asking to confirm; needed with --no-input or without a terminal')
    .option(
      '--password-stdin',
      'read the password from standard input; without it the password is asked at a terminal, without echo',
    )
    .option('--code <code>', 'the code from your authenticator app or email, when the account asks for one')
    .option('--recovery-code <code>', 'one of your recovery codes, instead of --code')
    .option('--google', 'confirm with Google in a browser instead of a password; needs a terminal')
    .addHelpText(
      'after',
      [
        '',
        'Examples:',
        '  mosaic account close',
        '  mosaic account close --google',
        '  printf %s "$PASSWORD" | mosaic account close --json --no-input --yes --password-stdin --code 123456',
      ].join('\n'),
    )
    .action(async (options: Omit<CloseAccountOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await closeAccount(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatCloseAccount);
    });

  program
    .command('register')
    .description("register with an invitation and sign this CLI in as the new account's first device (UC-01)")
    .option('--invitation <code-or-link>', "the invitation's code, or the link of the invitation email")
    .option('--name <name>', 'your name')
    .option('--email <email>', 'your email')
    .option('--password-stdin', 'read the password from standard input instead of asking for it twice')
    .option(
      '--accept-privacy-notice',
      "accept the privacy notice, at /privacy on Mosaic's web pages, without being asked",
    )
    .addHelpText(
      'after',
      [
        '',
        'The invitation is checked first: one that is invalid, used, revoked or expired ends it, exit 8',
        '(invitation-unusable). At a terminal each value missing is asked, the password twice without echo; with',
        '--no-input or without a terminal a value missing fails naming its option, before anything is sent. Fields the',
        'server refuses exit 8 saying why (registration-refused); an email registered already exits 8',
        '(already-registered): sign in instead. The new account has no vault: create it in the Mosaic app, then run',
        '`mosaic vault unlock`.',
        '',
        'Examples:',
        '  mosaic register --invitation "https://<web host>/invitation?code=…"',
        '  printf "%s\\n" "$PASSWORD" | mosaic register --json --no-input --invitation "$CODE" --name Ada \\',
        '    --email ada@example.com --password-stdin --accept-privacy-notice',
      ].join('\n'),
    )
    .action(async (options: Omit<RegisterOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await register(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatRegister);
    });

  const adminCommand = program
    .command('admin')
    .description("the server's owner's commands: signed in with `mosaic sign-in --owner`");

  adminCommand
    .command('grant')
    .description(
      "as the server's owner, grant the account an email names a plan for free, until a day or with no end, or --remove its grant; asks for the owner's password every time",
    )
    .argument('<email>', 'the email the account signs in with')
    .option('--plan <plan>', 'sync, sync-plus or sync-pro, as `mosaic plans` lists them')
    .option('--until <day>', 'the last day of the grant, such as 2099-12-31; without it the grant has no end')
    .option('--remove', "remove the account's grant instead: it ends now, and the server keeps the vault for a while")
    .option(
      '--password-stdin',
      "read the owner's password from standard input; without it the password is asked at a terminal, without echo",
    )
    .option('--code <code>', "the code from the owner's authenticator app or email, when the identity asks for one")
    .option('--recovery-code <code>', 'one of the recovery codes, instead of --code')
    .addHelpText(
      'after',
      [
        '',
        'Sign in as the owner first: `mosaic sign-in --owner --email <owner email>`. The server checks the password with',
        'Heimdall on every grant, and keeps nothing; the device session alone grants nothing.',
        '',
        'Examples:',
        '  mosaic admin grant grace@example.com --plan sync-plus --until 2099-12-31',
        '  mosaic admin grant grace@example.com --plan sync-pro',
        '  mosaic admin grant grace@example.com --remove',
        '  printf %s "$PASSWORD" | mosaic admin grant grace@example.com --plan sync --json --no-input --password-stdin',
      ].join('\n'),
    )
    .action(async (email: string, options: Omit<GrantOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await adminGrant(services, email, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatAdminGrant);
    });

  program
    .command('forgot-password')
    .description('email yourself a link to reset a forgotten password; the answer is the same for any address')
    .option('--email <email>', 'the email you sign in with; asked when omitted at a terminal')
    .option('--owner', "as the server's owner: Heimdall emails a link to its own reset page")
    .addHelpText(
      'after',
      [
        '',
        'Examples:',
        '  mosaic forgot-password --email ada@example.com',
        '  mosaic forgot-password --owner --email owner@example.com',
      ].join('\n'),
    )
    .action(async (options: Omit<ForgotPasswordOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      output.result(await forgotPassword(services, { ...options, input }), formatForgotPassword);
    });

  program
    .command('reset-password')
    .description("set a new password with the emailed reset link; the vault's passphrase does not change")
    .option('--token <link>', 'the reset link from the email, or its token; asked when omitted at a terminal')
    .option(
      '--password-stdin',
      'read the new password from standard input; without it the password is asked twice at a terminal, without echo',
    )
    .addHelpText(
      'after',
      [
        '',
        'Examples:',
        "  mosaic reset-password --token 'https://mosaic.example.net/reset-password?token=…'",
        '  printf %s "$NEW_PASSWORD" | mosaic reset-password --json --no-input --token "$LINK" --password-stdin',
      ].join('\n'),
    )
    .action(async (options: Omit<ResetPasswordOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      output.result(await resetPassword(services, { ...options, input }), formatResetPassword);
    });

  program
    .command('pair')
    .description(
      'join a vault with the code another device shows, as the full or agent device it was opened for; you approve it there',
    )
    .option('--code <code>', 'the 8-character code the other device shows; asked when omitted at a terminal')
    .option('--name <name>', 'the name this device has in the device list (default: Mosaic CLI on <platform>)')
    .addHelpText(
      'after',
      [
        '',
        'Examples:',
        '  mosaic pair',
        '  mosaic pair --code 7KQM-4WXD --name "Build box"',
        '  mosaic pair --json --no-input --code 7KQM-4WXD',
      ].join('\n'),
    )
    .action(async (options: Omit<PairOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      requireSyncing(services, 'it joins no other vault');
      const report = await pair(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      await serverAnswered(services);
      output.result(report, formatPair);
    });

  const device = program.command('device').description("this account's devices");

  device
    .command('add')
    .description(
      'add a device from this one, which holds the vault: prints a code to type on the new device, then asks you to approve it',
    )
    .option('--kind <kind>', 'full: the whole vault; agent: the projects given with --project', 'full')
    .option(
      '--project <projectId>',
      "an agent device's project, repeated for each; at least one",
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .addHelpText(
      'after',
      [
        '',
        'Approving is always asked at a terminal: compare the security code it prints with the one the new device shows.',
        '',
        'Examples:',
        '  mosaic device add',
        '  mosaic device add --kind agent --project <projectId>',
      ].join('\n'),
    )
    .action(async (options: Omit<AddDeviceOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await addDevice(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatAddDevice);
    });

  device
    .command('list')
    .description(
      "this account's devices still signed in, this one marked: platform, client, kind, an agent's projects, sign-in and last activity",
    )
    .addHelpText('after', ['', 'Examples:', '  mosaic device list', '  mosaic device list --json'].join('\n'))
    .action(async () => {
      const report = await listDevices(services, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatDeviceList);
    });

  device
    .command('remove')
    .description(
      'remove another device of this account: its session ends and its keys are revoked; to remove this one, use `mosaic sign-out`',
    )
    .argument('<id>', 'the device to remove, as `mosaic device list` shows its id')
    .option(
      '--yes',
      'remove it without asking, and replace the vault key without asking whether its new recovery key was saved: it is in the result; needed with --no-input or without a terminal',
    )
    .option(
      '--passphrase-stdin',
      'read the vault passphrase from standard input, to replace the keys a removed full device held; without it it is asked at a terminal, without echo',
    )
    .addHelpText(
      'after',
      [
        '',
        "From a full device, the keys the removed device held are replaced (UC-59): an agent device's projects' keys at once;",
        "a full device's vault key with the vault passphrase and a new recovery key, shown once. Without a passphrase",
        '(--no-input), they stay due: replace them later with `mosaic keys replace`.',
        '',
        'Examples:',
        '  mosaic device remove 4f1c2a7e-0000-4000-8000-000000000000',
        '  printf %s "$PASSPHRASE" | mosaic device remove 4f1c2a7e-0000-4000-8000-000000000000 --yes --json --no-input --passphrase-stdin',
      ].join('\n'),
    )
    .action(async (deviceId: string, options: Pick<RemoveDeviceOptions, 'yes' | 'passphraseStdin'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await removeDevice(
        services,
        { deviceId, yes: options.yes, passphraseStdin: options.passphraseStdin, input },
        (code, message) => {
          output.warning(code, message);
        },
      );
      output.result(report, formatRemoveDevice);
    });

  device
    .command('projects')
    .description(
      "an agent device's projects by name; with --add and --remove, change them from this full device: a project taken away has its key replaced at once",
    )
    .argument('<id>', 'the agent device, as `mosaic device list` shows its id')
    .option(
      '--add <project>',
      'a project to give it, by key, name or id; repeated for each',
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option(
      '--remove <project>',
      'a project to take from it, by key, name or id; repeated for each',
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .addHelpText(
      'after',
      [
        '',
        'A project given is sealed to the agent device alone: it reads its items, older ones too, at its next sync. A project',
        'taken goes at once: the server no longer sends it nor takes its changes, its key is replaced, sealed only to the',
        'devices that keep it, and the agent device drops its items at its next sync. An agent device keeps at least one',
        'project: taking its last asks whether to remove the device instead, and fails (exit 8) with --no-input.',
        '',
        'Examples:',
        '  mosaic device projects 4f1c2a7e-0000-4000-8000-000000000000',
        '  mosaic device projects 4f1c2a7e-0000-4000-8000-000000000000 --add web --remove api --json',
      ].join('\n'),
    )
    .action(async (deviceId: string, options: { add: string[]; remove: string[] }) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await deviceProjects(
        services,
        { deviceId, add: options.add, remove: options.remove, input },
        (code, message) => {
          output.warning(code, message);
        },
      );
      output.result(report, formatDeviceProjects);
    });

  program
    .command('keys')
    .description("the vault's keys")
    .command('replace')
    .description(
      "replace the keys removed devices held that are due, from this full device: the vault key with the vault passphrase and a new recovery key, projects' keys without asking; a replacement stopped midway goes on",
    )
    .option(
      '--yes',
      'replace the vault key without asking whether its new recovery key was saved: it is in the result; needed with --no-input or without a terminal',
    )
    .option(
      '--passphrase-stdin',
      'read the vault passphrase from standard input; without it it is asked at a terminal, without echo',
    )
    .addHelpText(
      'after',
      [
        '',
        'The items are re-encrypted with the new keys, and the old keys retired. Another device replacing them now exits 8;',
        'unreachable, the replacement pauses, keeps what it did, and goes on at the next run.',
        'If you lose both the vault passphrase and the recovery key, nobody can open the vault again.',
        '',
        'Examples:',
        '  mosaic keys replace',
        '  printf %s "$PASSPHRASE" | mosaic keys replace --json --no-input --yes --passphrase-stdin',
      ].join('\n'),
    )
    .action(async (options: Omit<ReplaceKeysOptions, 'input' | 'limits'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await replaceKeys(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatReplaceKeys);
    });

  const moving = program
    .command('move')
    .description(
      'move the vault to another remote: to a Mosaic server, to a folder on this computer, to Dropbox, or to this computer only',
    )
    .option(
      '--keep <where>',
      "server: to a Mosaic server; folder: to a folder on this computer; dropbox: to Mosaic's own folder in your Dropbox; device: to this computer only, never synced",
    )
    .option('--server <url>', "with --keep server: the server's address")
    .option('--folder <path>', 'with --keep folder: the folder, empty, outside the vault folder')
    .option('--email <email>', "your account's email on that server")
    .option('--password-stdin', 'read the password from standard input (its first line, with --passphrase-stdin)')
    .option(
      '--passphrase-stdin',
      'for a vault kept on this computer: read the new vault passphrase from standard input',
    )
    .option('--code <code>', 'the code from your authenticator app or email, when that account asks for one')
    .option('--recovery-code <code>', 'a recovery code, in place of --code')
    .option('--dropbox-code <code>', 'with --keep dropbox: the code Dropbox showed after you allowed Mosaic')
    .option('--yes', 'move without asking; needed with --no-input or without a terminal')
    .addHelpText(
      'after',
      [
        '',
        'The vault on the server left is never deleted. Stopped midway, `mosaic move` there again goes on from where it',
        'was. A vault kept on this computer gets a passphrase and a recovery key, printed once. Dropbox is connected',
        'first, the code it shows taken at a terminal or with --dropbox-code (without it, exit 2). OneDrive comes later.',
        'The account, the folder or Dropbox there already holding a vault exits 8; an agent device cannot move it.',
        '',
        'Examples:',
        '  mosaic move --keep server --server https://mosaic.example.org --email me@example.org',
        '  printf "%s\\n" "$PASSWORD" | mosaic move --json --no-input --yes --keep server --server https://mosaic.example.org --email me@example.org --password-stdin',
        '  mosaic move --keep folder --folder ~/Sync/Mosaic --yes',
        '  mosaic move --keep dropbox --yes',
        '  mosaic move --keep device --yes',
      ].join('\n'),
    )
    .action(async (options: Omit<MoveOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await move(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatMove);
    });

  moving
    .command('status')
    .description('show the move under way on this computer, and where the vault was moved, without reaching a server')
    .action(async () => {
      output.result(await moveStatus(services), formatMoveStatus);
    });

  moving
    .command('cancel')
    .description('cancel the move under way: the vault stays where it is')
    .option('--yes', 'cancel without asking; needed with --no-input or without a terminal')
    .action(async (options: { yes?: boolean }) => {
      const { input } = program.opts<{ input: boolean }>();
      // The options `move` declares too are parsed as its own: they count for this command.
      const report = await cancelMove(services, { ...moving.opts(), ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatCancelMove);
    });

  moving
    .command('follow')
    .description(
      'after the vault was moved: connect to its new server, or, moved to another device, keep a copy here or remove it',
    )
    .option('--email <email>', "your account's email on the new server")
    .option('--password-stdin', 'read the password from standard input (its first line, with --passphrase-stdin)')
    .option(
      '--passphrase-stdin',
      "read the vault passphrase from standard input, when this computer's keys do not open it there",
    )
    .option('--code <code>', 'the code from your authenticator app or email, when that account asks for one')
    .option('--recovery-code <code>', 'a recovery code, in place of --code')
    .option('--dropbox-code <code>', 'moved to Dropbox: the code Dropbox showed after you allowed Mosaic')
    .option('--keep-copy', 'moved to another device: keep a copy on this computer only')
    .option('--remove', 'moved to another device: remove the vault from this computer')
    .option('--yes', 'remove without asking; needed with --no-input or without a terminal')
    .addHelpText(
      'after',
      [
        '',
        'A moved vault makes `mosaic sync` exit 10, saying where it went. Its data stays on this computer until this',
        'command joins the new server, keeps a copy or removes it.',
        '',
        'Examples:',
        '  mosaic move follow --email me@example.org',
        '  mosaic move follow --keep-copy',
        '  mosaic move follow --remove --yes',
      ].join('\n'),
    )
    .action(async (options: Omit<FollowOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      // The options `move` declares too are parsed as its own: they count for this command.
      const report = await followMove(services, { ...moving.opts(), ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatFollow);
    });

  const dropbox = program
    .command('dropbox')
    .description('connect this CLI to Dropbox, or disconnect it, when the vault syncs through Dropbox');

  dropbox
    .command('connect')
    .description(
      'connect Dropbox: open the address printed, allow Mosaic into its own folder there, and paste the code Dropbox shows',
    )
    .option('--code <code>', 'the code Dropbox showed for the connection the previous command started')
    .addHelpText(
      'after',
      [
        '',
        'At a terminal, the code is asked for. Without one, the address goes out as the `dropbox-connect` warning,',
        'and `mosaic dropbox connect --code <code>` finishes. Mosaic reaches only its own folder in your Dropbox;',
        "the tokens stay in this computer's keychain. A build without a Dropbox app key exits 3.",
        '',
        'Examples:',
        '  mosaic dropbox connect',
        '  mosaic dropbox connect --json --no-input --code "$CODE"',
      ].join('\n'),
    )
    .action(async (options: { code?: string }) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await dropboxConnect(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatDropboxConnect);
    });

  dropbox
    .command('disconnect')
    .description(
      "disconnect Dropbox: revoke this computer's access when Dropbox answers, and forget it here in any case; the vault stays here, unsynced",
    )
    .addHelpText(
      'after',
      ['', 'Examples:', '  mosaic dropbox disconnect', '  mosaic dropbox disconnect --json'].join('\n'),
    )
    .action(async () => {
      const report = await dropboxDisconnect(services, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatDropboxDisconnect);
    });

  const sync = program
    .command('sync')
    .description(
      "sync the vault once: download every other device's change since the last sync, checked and merged, and upload this device's waiting changes, encrypted and signed",
    )
    .addHelpText(
      'after',
      [
        '',
        'Unreachable, it exits 6 and the changes wait on this device for the next sync.',
        'Once the subscription ended it exits 8 (subscription-ended), saying when the server deletes its copy of the',
        'vault; once it deleted it, 8 too (vault-deleted): upload it again with `mosaic vault upload-again`.',
        '',
        'Examples:',
        '  mosaic sync',
        '  mosaic sync --json',
        '  mosaic sync status',
      ].join('\n'),
    )
    .action(async () => {
      const report = await syncNow(services, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatSync);
    });

  sync
    .command('status')
    .description('show what this device holds and what waits to upload, without reaching the server')
    .addHelpText('after', ['', 'Examples:', '  mosaic sync status', '  mosaic sync status --json'].join('\n'))
    .action(async () => {
      const report = await syncStatus(services, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatSyncStatus);
    });

  const todayCommand = program
    .command('today')
    .description(
      "today's dashboard, as the app opens on it, after one sync (UC-38); add a task to it or remove one (UC-39)",
    )
    .addHelpText(
      'after',
      [
        '',
        'It prints the open tasks due today or overdue, from every project, the Inbox included, overdue first and marked',
        '"overdue"; the open tasks planned for today or an earlier day, the oldest plan first, an earlier day said; up to',
        '8 suggestions to add, the tasks started first, then those due within 7 days; the pinned notes; the 8 notes',
        'changed most recently on any device, the pinned ones left out; the focus session on, if any (UC-45); and the',
        'open milestones due today or overdue, each with its open issues not due by their own date (UC-65). Today is',
        "this computer's day. It syncs once first; unreachable, it lists them as this device last synced them, a",
        'warning saying so.',
        '',
        'With --json it answers {date, due, planned, suggestions, recentNotes, pinnedNotes, focus, milestones}: each due',
        'task with its id, title, project {id, key, name}, dueDate, dueTime and overdue; each planned one with its id,',
        'title, project, plannedFor and earlier; each suggestion with its id, title, project, reason ("started" or "due") and date; each',
        "note with its itemId, path and title, a recent one with changedAt too. An agent device lists its projects' tasks,",
        'and no notes: recentNotes and pinnedNotes are null. focus is the session as `mosaic focus` gives it, null when',
        'none is on, and on an agent device. Each milestone has its id, title, project, dueDate, overdue, progress',
        '{closed, total} and issues, each {id, title, reference}.',
        '',
        'Examples:',
        '  mosaic today',
        '  mosaic today --json',
        '  mosaic today add 3f2a91c4',
      ].join('\n'),
    )
    .action(async () => {
      output.result(await today(services, warnOf), formatToday);
    });

  const todayTaskHelp = (lines: string[]) =>
    [
      '',
      ...lines,
      'The task is given by its id, or by at least its first 8 characters that no other task shares, in any case, as `mosaic task list`',
      'shows it. It syncs once first, then once more to upload the change; unreachable, the change is made here and',
      'uploads at the next `mosaic sync`, a warning saying so.',
    ].join('\n');

  todayCommand
    .command('add')
    .description('add an open task to today, so the dashboard lists it until it is done, then sync once (UC-39)')
    .argument('<task>', 'the task: its id, or at least its first 8 characters, as `mosaic task list` shows it')
    .addHelpText(
      'after',
      todayTaskHelp([
        "Its plan records today, by this computer's calendar. A done task, one due today or overdue (listed already) and",
        'one planned already are refused, exit 2. --json gives the task, its plan in plannedFor. An agent device plans its',
        "projects' tasks.",
        '',
        'Examples:',
        '  mosaic today add 3f2a91c4',
        '  mosaic today add 3f2a91c4 --json',
        '',
      ]),
    )
    .action(async (given: string) => {
      output.result(await addToToday(services, warnOf, { task: given }), formatTodayChanged);
    });

  todayCommand
    .command('remove')
    .description('take a planned task off today: its plan is deleted, then sync once (UC-39)')
    .argument('<task>', 'the task: its id, or at least its first 8 characters, as `mosaic task list` shows it')
    .addHelpText(
      'after',
      todayTaskHelp([
        'A task not planned is refused, exit 2. A task due today or overdue stays listed, as due.',
        '',
        'Examples:',
        '  mosaic today remove 3f2a91c4',
        '  mosaic today remove 3f2a91c4 --json',
        '',
      ]),
    )
    .action(async (given: string) => {
      output.result(await removeFromToday(services, warnOf, { task: given }), formatTodayChanged);
    });

  const focusCommand = program
    .command('focus')
    .description(
      'the Pomodoro session on, after one sync, its time left counted from its end time (UC-45), or what comes next once it ended (UC-47); start, pause, resume or stop one (UC-46), or take a break',
    )
    .addHelpText(
      'after',
      [
        '',
        'It prints the session on, a focus session or a break, running or paused, with the task it is for, its time left',
        "by this computer's clock and when it ends. Every device of the vault shows the same session: at most one is on.",
        'It syncs once first; unreachable, it shows it as this device last synced it, a warning saying so. When a session',
        'this computer started was stopped by one started later on another device, it says so once, naming that device.',
        '',
        'A session whose end has passed is marked completed, here when no other device did it first, and uploaded; the',
        'CLI never notifies the end. Once none is on, it says what comes next after the session completed last: a short',
        'break, or a long one once the focus sessions completed today since the last long break reach the Pomodoro',
        "settings' number (4 until they are changed), started with `mosaic focus break`; after a break, the next focus",
        "session. After a focus session for a task, it gives the task's completed focus sessions against its estimate.",
        'A stopped session never counts.',
        '',
        'With --json it answers {session, completed, offer}. session is null when none is on, else its id, kind ("focus",',
        '"short-break" or "long-break"), workItem ({id, title}, null for a session on its own and a break), state',
        '("running", "paused", "completed" or "stopped"), startedAt, endsAt and pausedAt (ISO 8601), remainingSeconds and',
        'startedHere. completed lists the sessions this command marked completed. offer is null when nothing is offered,',
        'else {next, minutes, focusSessions, after, count}: next is the kind offered, after the session completed it',
        "follows, focusSessions those completed today since the last long break, and count {done, estimate} the task's",
        "count, null for a session on its own or a break. An agent device is refused, exit 8: Pomodoro is a full device's.",
        '',
        'Examples:',
        '  mosaic focus',
        '  mosaic focus --json',
        '  mosaic focus start',
        '  mosaic focus pause',
        '  mosaic focus break',
        '  mosaic focus history',
        '  mosaic focus settings',
        '',
      ].join('\n'),
    )
    .action(async () => {
      output.result(await focus(services, warnOf), formatFocus);
    });

  focusCommand
    .command('break')
    .description('start the break offered after a focus session, or the one named, then sync once (UC-47)')
    .option('--short', 'a short break, whatever is offered')
    .option('--long', 'a long break, whatever is offered')
    .option('--yes', 'stop the session on without asking; needed with --no-input or without a terminal')
    .addHelpText(
      'after',
      [
        '',
        'Without --short or --long it starts the break `mosaic focus` offers: a short break after a focus session, or a',
        "long one once the focus sessions completed today since the last long break reach the Pomodoro settings' number;",
        'a short break when none is offered. It runs for its length in the settings (5 or 15 minutes until they are',
        'changed), for no task: a break counts toward nothing. Every device counts down to the same end and notifies it;',
        'the CLI never notifies the end itself. At most one session is on per vault: when one is running or paused, it',
        'asks, at a terminal, whether to stop it and start the break; answered no, nothing changes. --yes stops it without',
        'asking. It syncs once first, then once more to upload the break; unreachable, it starts here and uploads at the',
        'next `mosaic sync`. With --json: {session, stopped, synced}, each session as `mosaic focus` gives it.',
        "An agent device is refused, exit 8: Pomodoro is a full device's.",
        '',
        'Examples:',
        '  mosaic focus break',
        '  mosaic focus break --long --yes --json --no-input',
        '',
      ].join('\n'),
    )
    .action(async (options: { short?: boolean; long?: boolean; yes?: boolean }) => {
      if (options.short === true && options.long === true) {
        throw new UsageError('Pass --long or --short, not both.');
      }
      const { input } = program.opts<{ input: boolean }>();
      const kind = options.long === true ? 'long-break' : options.short === true ? 'short-break' : undefined;
      output.result(
        await focusBreak(services, warnOf, { ...(kind === undefined ? {} : { kind }), yes: options.yes, input }),
        formatFocusStarted,
      );
    });

  focusCommand
    .command('start')
    .description('start a focus session, alone or for a task, then sync once (UC-45)')
    .argument(
      '[task]',
      'the task it is for: its id, or at least its first 8 characters, as `mosaic task list` shows it',
    )
    .option('--yes', 'stop the session on without asking; needed with --no-input or without a terminal')
    .addHelpText(
      'after',
      [
        '',
        "It runs for the focus length of the Pomodoro settings (25 minutes until they are changed), from this computer's",
        'clock, and every device counts down to the same end and notifies it. The CLI never notifies the end itself. At',
        'most one session is on per vault: when one is running or paused, it asks, at a terminal, whether to stop it and',
        'start this one; answered no, nothing changes. --yes stops it without asking. It syncs once first, then once more',
        'to upload the session; unreachable, the session starts here and uploads at the next `mosaic sync`. A task no id',
        'matches is refused, exit 2. With --json: {session, stopped, synced}, each session as `mosaic focus` gives it.',
        "An agent device is refused, exit 8: Pomodoro is a full device's.",
        '',
        'Examples:',
        '  mosaic focus start',
        '  mosaic focus start 3f2a91c4',
        '  mosaic focus start 3f2a91c4 --yes --json --no-input',
        '',
      ].join('\n'),
    )
    .action(async (given: string | undefined, options: { yes?: boolean }) => {
      const { input } = program.opts<{ input: boolean }>();
      output.result(
        await focusStart(services, warnOf, {
          ...(given === undefined ? {} : { task: given }),
          yes: options.yes,
          input,
        }),
        formatFocusStarted,
      );
    });

  const focusChanges: { change: FocusChange; description: string; help: string[] }[] = [
    {
      change: 'pause',
      description: 'pause the focus session running, then sync once (UC-46)',
      help: [
        'Its time left is kept from now: every device shows it paused, with the same time left, and cancels the',
        'notification of its end. A session paused already is refused, exit 2 (pomodoro-session-already-paused).',
      ],
    },
    {
      change: 'resume',
      description: 'resume the focus session paused, then sync once (UC-46)',
      help: [
        "It runs again until this computer's now plus the time left at its pause: every device counts down to that new",
        'end and notifies it. A session running is refused, exit 2 (pomodoro-session-not-paused).',
      ],
    },
    {
      change: 'stop',
      description: 'stop the focus session on, running or paused, then sync once (UC-46)',
      help: [
        'It is marked stopped, and never counts as focus done: every device shows no session on and cancels the',
        'notification of its end. Nothing is asked: start another with `mosaic focus start`.',
      ],
    },
  ];
  for (const { change, description, help } of focusChanges) {
    focusCommand
      .command(change)
      .description(description)
      .addHelpText(
        'after',
        [
          '',
          ...help,
          'With no session on, or its end passed, it is refused, exit 2 (pomodoro-session-not-on). Two devices changing',
          'the session at once: the later change wins on every device. It syncs once first, then once more to upload the',
          'change; unreachable, the change is made here and uploads at the next `mosaic sync`.',
          'With --json: {session, synced}, the session as `mosaic focus` gives it. An agent device is refused, exit 8:',
          "Pomodoro is a full device's.",
          '',
          'Examples:',
          `  mosaic focus ${change}`,
          `  mosaic focus ${change} --json`,
          '',
        ].join('\n'),
      )
      .action(async () => {
        const run = { pause: focusPause, resume: focusResume, stop: focusStop }[change];
        output.result(await run(services, warnOf), (report) => formatFocusChanged(change, report));
      });
  }

  focusCommand
    .command('history')
    .description(
      'the focus time of this week, or another period, per day, per project and per task, after one sync (UC-48)',
    )
    .option('--today', 'today only')
    .option('--week', 'this week, from Monday to Sunday (the default)')
    .option('--month', 'this month')
    .option('--from <date>', 'the first day of a range, YYYY-MM-DD, with --to')
    .option('--to <date>', 'the last day of a range, YYYY-MM-DD, included, with --from')
    .addHelpText(
      'after',
      [
        '',
        "It sums the completed focus sessions of the period, by this computer's calendar: this week unless --today,",
        '--month, or --from with --to say another. Each counts on the day it ended, for the length it started with, its',
        'pauses never counted; a stopped session and a break never count. It prints the total, then the time per day,',
        'per project and per task, the most first: a task in the Trash keeps its title and project, marked "in the',
        'Trash"; the tasks deleted permanently or purged are one "deleted work item", and the sessions for no task "No',
        'work item", of no project. A period without any says so. It syncs once first, and completes a session whose',
        'end has passed, as `mosaic focus` does; unreachable, it sums them as this device last synced them, a warning',
        'saying so. Two periods at once, --from without --to, a day that is not one or a range ending before it starts',
        'are refused, exit 2.',
        '',
        'With --json it answers {period, totalSeconds, sessions, days, projects, workItems}: period {kind, from, to},',
        'kind "day", "week", "month" or "range"; totalSeconds and sessions the total; days each {date, focusSeconds,',
        'sessions}; projects each {project, focusSeconds, sessions}, project {id, key, name} or null; workItems each',
        '{kind, id, title, inTrash, project, focusSeconds, sessions}, kind "task", or "deleted" and "none" with id,',
        "title and project null. An agent device is refused, exit 8: Pomodoro is a full device's.",
        '',
        'Examples:',
        '  mosaic focus history',
        '  mosaic focus history --today',
        '  mosaic focus history --from 2026-11-01 --to 2026-11-30 --json',
        '',
      ].join('\n'),
    )
    .action(async (options: { today?: boolean; week?: boolean; month?: boolean; from?: string; to?: string }) => {
      output.result(await focusHistory(services, warnOf, options), formatFocusHistory);
    });

  focusCommand
    .command('settings')
    .description(
      'the Pomodoro settings, the focus and break lengths and the sessions before a long break, or change them (UC-49)',
    )
    .option('--focus <minutes>', 'the focus length, in minutes: 1 to 240')
    .option('--short-break <minutes>', "the short break's length, in minutes: 1 to 120")
    .option('--long-break <minutes>', "the long break's length, in minutes: 1 to 120")
    .option('--sessions <count>', 'the focus sessions before a long break: 1 to 12')
    .addHelpText(
      'after',
      [
        '',
        "Without options it prints the vault's Pomodoro settings after one sync: 25 minutes of focus, a 5-minute short",
        'break and a 15-minute long break after 4 focus sessions, until they are changed. With options it changes the',
        'values given, keeping the others, then syncs once more to upload them; unreachable, the change is made here and',
        'uploads at the next `mosaic sync`. Every device takes them for the next session it starts, and for the break it',
        'offers: a session on keeps its end. Each value is a whole number from 1 to its most; one that is not is refused,',
        'exit 2 (pomodoro-settings-invalid), saying which and why, and nothing is changed.',
        '',
        'With --json it answers {settings, changed, synced}: settings {focusMinutes, shortBreakMinutes, longBreakMinutes,',
        'sessionsBeforeLongBreak}, as they are once it is done; changed the values it changed, by those names, empty',
        'when none; synced whether the change was uploaded, null when nothing changed. An agent device is refused, exit',
        "8: Pomodoro is a full device's.",
        '',
        'Examples:',
        '  mosaic focus settings',
        '  mosaic focus settings --focus 50 --short-break 10',
        '  mosaic focus settings --sessions 3 --json',
        '',
      ].join('\n'),
    )
    .action(async (options: { focus?: string; shortBreak?: string; longBreak?: string; sessions?: string }) => {
      output.result(await focusSettings(services, warnOf, options), formatFocusSettings);
    });

  const calendarCommand = program
    .command('calendar')
    .description(
      "what is on the calendar, day by day, after one sync: the work items with a due date, the events' occurrences and the subscribed calendars' (UC-40, UC-41, UC-43)",
    )
    .option('--from <date>', "the first day, YYYY-MM-DD (default: today, by this computer's calendar)")
    .option('--to <date>', 'the last day, YYYY-MM-DD, included (default: 7 days after the first)')
    .addHelpText(
      'after',
      [
        '',
        'It prints, under each day that has any, the work items due that day, from every project, the Inbox included,',
        'done ones marked "done", a closed issue "closed — completed" or "closed — not planned": each with the first 8',
        'characters of its id, its due time or "all day", and its project',
        "key; and the events starting that day, a repeating one's occurrences each on its day, with their times from start",
        'to end and "event" for a kind; and the subscribed calendars\' events, read-only, their calendar\'s name for a kind:',
        'those taking the whole day first, then by time. The range is today through the next 7 days unless --from',
        'and --to say otherwise. It syncs once first; unreachable, it lists them as this device last synced them, a',
        'warning saying so. A subscribed calendar not fetched on this computer, or last refreshed more than 30 minutes',
        'ago, is fetched first; one that cannot be keeps the events fetched before, a warning saying they may be out of',
        'date. A day that is not one, or a range ending before it starts, is refused, exit 2.',
        '',
        'With --json it answers {from, to, entries}: each entry with its kind, "work-item" for a work item, its id, title,',
        "project {id, key, name}, date, time (HH:MM or null), done and closeReason (a closed issue's Completed or",
        'NotPlanned, else null); "event" for an event, its id, title, date, time,',
        "start, end (YYYY-MM-DDTHH:MM±HH:MM, or the day all day), allDay and place, and for a repeating one's occurrence,",
        'occurrence: its original start, which `mosaic event --occurrence` takes; "subscribed-event" for a subscribed',
        "calendar's, its id (the event's UID), title, date, time, start, end, allDay, place, description, occurrence for",
        "a repeating one, and subscription {id, name}. An agent device is refused: the calendar is a full device's.",
        '',
        'Examples:',
        '  mosaic calendar',
        '  mosaic calendar --from 2026-12-01 --to 2026-12-31 --json',
      ].join('\n'),
    )
    .action(async (options: { from?: string; to?: string }) => {
      output.result(await calendar(services, warnOf, options), formatCalendar);
    });

  const subscriptionHelp = [
    "A subscribed calendar is read-only: its events show on the calendar in its color, from this computer's copy of",
    'it, which `mosaic calendar` and `mosaic calendar refresh` fetch again. The CLI fetches it directly from its',
    'provider, as the installed apps do: at most 10 MB, within 20 seconds and 3 redirects. Its address is private: it',
    "syncs to the account's devices encrypted, and is printed only with `mosaic calendar subscriptions --show-address`.",
    "An agent device is refused, exit 8: the calendar is a full device's.",
  ];

  calendarCommand
    .command('subscribe')
    .description('subscribe to a calendar by its iCalendar address, read-only, then sync once to upload it (UC-43)')
    .requiredOption('--name <name>', 'its name on the calendar: 1 to 100 characters')
    .requiredOption('--address <url>', 'its private iCalendar address, https:// (or http://), as its provider gives it')
    .option(
      '--color <name>',
      'its color: blue, green, gold, orange, red, pink, brown, indigo (default: the first unused)',
    )
    .addHelpText(
      'after',
      [
        '',
        ...subscriptionHelp,
        'The calendar is fetched and read first: an address that cannot be reached, answers an error or is not a',
        'calendar subscribes nothing, saying why: exit 6 when it cannot be reached or did not answer in time, 8 when it',
        'answered something Mosaic does not take. An empty or long name, a color not of the palette or an address that',
        'is not http(s) is refused, exit 2; a webcal:// address is its https:// one, written for other apps.',
        '',
        'The colors: blue, green, gold, orange, red, pink, brown, indigo.',
        '',
        'Examples:',
        '  mosaic calendar subscribe --name Team --address https://calendar.example/private-3f2a/basic.ics',
        '  mosaic calendar subscribe --name Holidays --address https://calendar.example/holidays.ics --color gold --json',
        '',
      ].join('\n'),
    )
    .action(async (options: { name: string; address: string; color?: string }) => {
      output.result(await subscribe(services, warnOf, options), formatSubscribed);
    });

  calendarCommand
    .command('subscriptions')
    .description('list the subscribed calendars after one sync, and when this computer last fetched each (UC-43)')
    .option('--show-address', 'print each private address too')
    .addHelpText(
      'after',
      [
        '',
        ...subscriptionHelp,
        'With --json: {subscriptions: [{id, name, color, fetched, refreshedAt, outOfDate, failure}]}, and address with',
        '--show-address. outOfDate says its last refresh failed, and its events may be out of date.',
        '',
        'Examples:',
        '  mosaic calendar subscriptions',
        '  mosaic calendar subscriptions --show-address --json',
        '',
      ].join('\n'),
    )
    .action(async (options: { showAddress?: boolean }) => {
      output.result(await subscriptions(services, warnOf, options), formatSubscriptions);
    });

  calendarCommand
    .command('refresh')
    .description('fetch the subscribed calendars again after one sync, or the one given (UC-43)')
    .argument(
      '[subscription]',
      'the subscribed calendar: its name, its id or at least its first 8 characters (default: all)',
    )
    .addHelpText(
      'after',
      [
        '',
        ...subscriptionHelp,
        'A calendar that cannot be fetched keeps the events fetched before, marked possibly out of date, a warning',
        'saying so; the one given that cannot be fails, saying why. With --json: {refreshed: [{subscription, error}]},',
        'the error {code, message} or null.',
        '',
        'Examples:',
        '  mosaic calendar refresh',
        '  mosaic calendar refresh Team --json',
        '',
      ].join('\n'),
    )
    .action(async (given: string | undefined) => {
      output.result(
        await refreshSubscriptions(services, warnOf, given === undefined ? {} : { subscription: given }),
        formatSubscriptionsRefreshed,
      );
    });

  calendarCommand
    .command('unsubscribe')
    .description('remove a subscribed calendar and its events, on every device, then sync once (UC-44)')
    .argument('<subscription>', 'the subscribed calendar: its name, its id or at least its first 8 characters')
    .option('--yes', 'remove it without asking; needed with --no-input or without a terminal')
    .addHelpText(
      'after',
      [
        '',
        'It asks first, at a terminal: a removed subscription is deleted at once, not kept in the Trash, and cannot be',
        'restored; subscribing again brings it back. Its events leave the calendar, and this computer forgets its copy',
        'of them. One sync then sends the removal, and every other device removes it at its next sync, even one that',
        'renamed it meanwhile. Unreachable, the removal waits on this computer and is sent at the next `mosaic sync`. A',
        'subscription no name or id matches is refused, exit 2. With --json: {subscription, synced}.',
        "An agent device is refused, exit 8: the calendar is a full device's.",
        '',
        'Examples:',
        '  mosaic calendar unsubscribe Team',
        '  mosaic calendar unsubscribe Team --yes --json --no-input',
        '',
      ].join('\n'),
    )
    .action(async (given: string, options: { yes?: boolean }) => {
      const { input } = program.opts<{ input: boolean }>();
      output.result(
        await unsubscribe(services, warnOf, { subscription: given, yes: options.yes, input }),
        formatUnsubscribed,
      );
    });

  const event = program
    .command('event')
    .description(
      "the calendar's events: added, changed, shown and deleted, one occurrence or the whole series (UC-41)",
    );
  const formOptions = (command: Command) =>
    command
      .option('--start <time>', "its start, YYYY-MM-DDTHH:MM on this computer's clock")
      .option('--end <time>', 'its end, YYYY-MM-DDTHH:MM, after its start (default: an hour after the start)')
      .option('--date <date>', 'its day, YYYY-MM-DD, for an all-day event (instead of --start and --end)')
      .option('--place <text>', 'where it is; "" for none')
      .option('--notes <text>', 'its notes; "" for none')
      .option(
        '--remind <times>',
        'its reminders before the start, separated by commas: 0, 10m, 2h, 1d, 1w; "none" for none',
      )
      .option('--repeat <rule>', 'daily, weekly, monthly (on its day of the month), yearly, or none')
      .option('--every <n>', 'every N days, weeks, months or years (default: 1)')
      .option(
        '--on <days>',
        'with --repeat weekly, the days of the week, mon to sun, separated by commas (default: its own)',
      )
      .option('--until <date>', 'the last day it repeats, YYYY-MM-DD')
      .option('--count <n>', 'how many times it happens, 1 to 999');
  const occurrenceOptions = (command: Command) =>
    command
      .option(
        '--occurrence <start>',
        "an occurrence of a repeating event, by its original start: its day, its time on this computer's clock, or as `mosaic calendar --json` gives it",
      )
      .option('--this', 'with --occurrence: that occurrence alone')
      .option('--series', 'with --occurrence: the whole series');
  const eventHelp = [
    '',
    "Times are on this computer's clock; a repeating event keeps its time of day across daylight saving changes, in",
    'the time zone it was set in. A reminder is notified by the app on Android, and on the desktop and the web while',
    'Mosaic is open: this CLI notifies none. An empty title, an end not after the start, or a repeat that cannot be is',
    "refused, saying why, exit 2. An agent device is refused, exit 8: the calendar is a full device's.",
  ];

  formOptions(
    event
      .command('add')
      .description('add an event to the calendar, then sync once to upload it (UC-41)')
      .argument('<title>', 'its title: 1 to 200 characters'),
  )
    .addHelpText(
      'after',
      [
        ...eventHelp,
        '',
        'Examples:',
        '  mosaic event add "Standup" --start 2027-01-04T09:00 --end 2027-01-04T09:15 --remind 10m',
        '  mosaic event add "Gym" --start 2027-01-04T18:00 --repeat weekly --on mon,wed --until 2027-03-01',
        '  mosaic event add "Holiday" --date 2027-04-02 --json',
        '',
      ].join('\n'),
    )
    .action(async (title: string, options: EventFlags) => {
      output.result(await addEvent(services, warnOf, { ...options, title }), formatEventSaved);
    });

  occurrenceOptions(
    formOptions(
      event
        .command('edit')
        .description('change an event, or one occurrence of a repeating one, then sync once (UC-41)')
        .argument('<event>', 'the event: its id or at least its first 8 characters')
        .option('--title <title>', 'its new title'),
    ),
  )
    .addHelpText(
      'after',
      [
        ...eventHelp,
        'Only the options given change. With --occurrence and --this, that occurrence alone changes, and keeps its own',
        'title, times, place, notes and reminders from then on; with --series, the whole series changes, moved as much',
        'as its times given for that occurrence move it. --repeat goes with the whole series only.',
        '',
        'Examples:',
        '  mosaic event edit 3f2a91c4 --place "Room 4"',
        '  mosaic event edit 3f2a91c4 --occurrence 2027-01-11T09:00 --this --start 2027-01-11T10:00 --end 2027-01-11T10:15',
        '  mosaic event edit 3f2a91c4 --repeat none',
        '',
      ].join('\n'),
    )
    .action(async (given: string, options: EventFlags & OccurrenceFlags & { title?: string }) => {
      output.result(await editEvent(services, warnOf, { ...options, event: given }), formatEventSaved);
    });

  occurrenceOptions(
    event
      .command('delete')
      .description('move an event to the Trash, or remove one occurrence of a repeating one, then sync once (UC-41)')
      .argument('<event>', 'the event: its id or at least its first 8 characters'),
  )
    .addHelpText(
      'after',
      [
        '',
        'The event goes to the Trash, its reminders cancelled: `mosaic trash restore` brings it back. With --occurrence',
        'and --this, that occurrence alone is removed, and the others stay; with --series, the whole event goes.',
        '',
        'Examples:',
        '  mosaic event delete 3f2a91c4',
        '  mosaic event delete 3f2a91c4 --occurrence 2027-01-11T09:00 --this',
        '',
      ].join('\n'),
    )
    .action(async (given: string, options: OccurrenceFlags) => {
      output.result(await deleteEvent(services, warnOf, { ...options, event: given }), formatEventDeleted);
    });

  event
    .command('show')
    .description('show an event, or one occurrence of a repeating one, after one sync (UC-41)')
    .argument('<event>', 'the event: its id or at least its first 8 characters')
    .option('--occurrence <start>', 'an occurrence, by its original start')
    .addHelpText(
      'after',
      [
        '',
        'With --json: {event: {id, title, allDay, start, end, place, notes, reminders (minutes before the start), repeat',
        '{rule, timeZone, description, custom} or null}}, and occurrence {occurrence, title, allDay, start, end, place,',
        'notes, reminders, changed} with --occurrence.',
        '',
        'Examples:',
        '  mosaic event show 3f2a91c4',
        '  mosaic event show 3f2a91c4 --occurrence 2027-01-11 --json',
        '',
      ].join('\n'),
    )
    .action(async (given: string, options: { occurrence?: string }) => {
      output.result(await showEvent(services, warnOf, { ...options, event: given }), formatEventShown);
    });

  const note = program.command('note').description("the vault's notes: Markdown files in this CLI's vault folder");

  note
    .command('create')
    .description('create a note in the vault folder, blank or from a template, then sync once to upload it (UC-18)')
    .argument('<name>', 'the note\'s name; ".md" is added when missing')
    .option(
      '--folder <folder>',
      'the folder it goes in, "/"-separated, made if missing; the top of the vault without it',
    )
    .option('--template <name>', 'a template of the templates folder, by name (see `mosaic note templates`)')
    .addHelpText(
      'after',
      [
        '',
        'A name cannot be empty, hold \\ / : * ? " < > | or control characters, be a name Windows reserves, end with a',
        "space or a period, or be another note's or folder's name in its folder in any case: it exits 2 saying why.",
        'Unreachable, the note stays on this device and uploads at the next `mosaic sync`.',
        '',
        'Examples:',
        '  mosaic note create Groceries',
        '  mosaic note create "Weekly review" --folder Work/Reviews --template Weekly',
        '  mosaic note create Idea --folder Projects --json',
      ].join('\n'),
    )
    .action(async (name: string, options: { folder?: string; template?: string }) => {
      const report = await createNote(
        services,
        (code, message) => {
          output.warning(code, message);
        },
        { name, ...options },
      );
      output.result(report, formatNoteCreated);
    });

  note
    .command('edit')
    .description(
      'write a note: in $VISUAL or $EDITOR, or from a file or standard input; saved only if it changed, then synced once (UC-19)',
    )
    .argument(
      '<note>',
      'the note\'s path in the vault folder, "/"-separated, ".md" and the case optional, or its id or at least its first 8 characters',
    )
    .option('--from <file>', "take the note's new text from this file instead of an editor")
    .option('--stdin', "take the note's new text from standard input instead of an editor")
    .addHelpText(
      'after',
      [
        '',
        'Without --from or --stdin the note opens in $VISUAL, else $EDITOR, as a private copy (readable by you only,',
        'in a folder of its own) that is removed when the editor exits; it needs a terminal, so with --no-input or',
        'without one the command exits 2 naming --from and --stdin. Only the text that changed is written: line',
        'breaks (CRLF or LF), a BOM, tabs and every other byte stay as they were. A change the note had meanwhile is',
        'merged, or kept beside it as a conflict copy when it is on the same lines. Unreachable, the note stays on',
        'this device and uploads at the next `mosaic sync`.',
        '',
        'Examples:',
        '  mosaic note edit Groceries',
        '  EDITOR="code --wait" mosaic note edit Projects/Idea',
        '  mosaic note edit Projects/Idea.md --from ~/draft.md --json --no-input',
        '  printf "# Plan\\n" | mosaic note edit Plan --stdin --json --no-input',
      ].join('\n'),
    )
    .action(async (name: string, options: { from?: string; stdin?: boolean }) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await editNote(
        services,
        (code, message) => {
          output.warning(code, message);
        },
        { note: name, ...options, input },
      );
      output.result(report, formatNoteEdited);
    });

  note
    .command('templates')
    .description("list the templates folder's templates, by the name --template takes")
    .addHelpText('after', ['', 'Examples:', '  mosaic note templates', '  mosaic note templates --json'].join('\n'))
    .action(async () => {
      output.result(await noteTemplates(services), formatNoteTemplates);
    });

  note
    .command('templates-folder')
    .description("set the vault folder's folder whose notes are this device's templates (UC-18 AF-02)")
    .argument('<folder>', 'the folder, "/"-separated')
    .addHelpText('after', ['', 'Examples:', '  mosaic note templates-folder Templates'].join('\n'))
    .action(async (folder: string) => {
      output.result(await setTemplatesFolder(services, folder), formatTemplatesFolder);
    });

  note
    .command('attach')
    .description("add a file to the vault and embed it at a note's end, then sync once to upload both (UC-23)")
    .argument(
      '<note>',
      'the note\'s path in the vault folder, "/"-separated, ".md" and the case optional, or its id or at least its first 8 characters',
    )
    .argument('<file>', 'the file to add, on this computer')
    .addHelpText(
      'after',
      [
        '',
        'The file is copied into the attachments folder (`attachments` at the top of the vault folder, or the one set',
        'with `mosaic note attachments-folder`) under its name, made valid and numbered when taken, and `![[name]]`',
        "goes on a line of its own at the note's end. Images and PDFs show inside the note in the app. A file larger",
        "than the server's item limit is not uploaded: it stays on this device and the command exits 8 naming the",
        'limit. Unreachable, both wait on this device and upload at the next `mosaic sync`. An agent device keeps no',
        'personal notes: it is refused.',
        '',
        'Examples:',
        '  mosaic note attach Trip ~/Downloads/ticket.pdf',
        '  mosaic note attach Projects/Idea sketch.png --json',
      ].join('\n'),
    )
    .action(async (name: string, file: string) => {
      const report = await attachToNote(
        services,
        (code, message) => {
          output.warning(code, message);
        },
        { note: name, file },
      );
      output.result(report, formatNoteAttached);
    });

  note
    .command('attachments-folder')
    .description("set the vault folder's folder that files added to notes go to on this device (UC-23)")
    .argument('<folder>', 'the folder, "/"-separated; "/" for the top of the vault folder')
    .addHelpText(
      'after',
      ['', 'Examples:', '  mosaic note attachments-folder Media', '  mosaic note attachments-folder /'].join('\n'),
    )
    .action(async (folder: string) => {
      output.result(await setAttachmentsFolder(services, folder), formatAttachmentsFolder);
    });

  const linksHelp = [
    '',
    "It syncs once first, so the links are the vault's as every device left them; unreachable, they are read as this",
    'device last synced them, a warning saying so. Links are resolved as Obsidian resolves them: by path, else by name,',
    'the nearest note first. An agent device keeps no personal notes: it is refused.',
  ];

  note
    .command('links')
    .description("list a note's links and embeds, each with the file it leads to or that nothing is there (UC-21)")
    .argument(
      '<note>',
      'the note\'s path in the vault folder, "/"-separated, ".md" and the case optional, or its id or at least its first 8 characters',
    )
    .addHelpText(
      'after',
      [...linksHelp, '', 'Examples:', '  mosaic note links Index', '  mosaic note links Index --json'].join('\n'),
    )
    .action(async (given: string) => {
      output.result(
        await noteLinks(
          services,
          (code, message) => {
            output.warning(code, message);
          },
          given,
        ),
        formatNoteLinks,
      );
    });

  note
    .command('backlinks')
    .description('list the notes linking to a note, with the line of each link (UC-21)')
    .argument(
      '<note>',
      'the note\'s path in the vault folder, "/"-separated, ".md" and the case optional, or its id or at least its first 8 characters',
    )
    .addHelpText(
      'after',
      [
        ...linksHelp,
        '',
        'Examples:',
        '  mosaic note backlinks Projects/Idea',
        '  mosaic note backlinks Idea --json',
      ].join('\n'),
    )
    .action(async (given: string) => {
      output.result(
        await noteBacklinks(
          services,
          (code, message) => {
            output.warning(code, message);
          },
          given,
        ),
        formatNoteBacklinks,
      );
    });

  const searchHelp = [
    '',
    "It syncs once first, so the notes are the vault's as every device left them; unreachable, they are searched as",
    'this device last synced them, a warning saying so. The search reads the note index kept in the data folder, which',
    'each command brings up to date with the files that changed. An agent device keeps no personal notes: it is refused.',
  ];

  note
    .command('search')
    .description('search the full text of the notes, or list the notes with a tag (UC-22)')
    .argument(
      '[words...]',
      'what to search for: each word matches the words starting with it, in any case and with or without accents',
    )
    .option('--tag <tag>', 'only the notes with this tag or one nested under it, in any case; "#" optional')
    .option('--limit <n>', 'list at most this many notes, best first (default 50)')
    .addHelpText(
      'after',
      [
        '',
        'Every word must be in a note, or in its name or folder; words in double quotes match as a phrase, so quote',
        'them twice in a shell: \'"weekly plan"\'. AND, OR, NOT, NEAR, *, - and the like are only words here. With',
        '--tag alone, every note with the tag is listed. Each note comes with the part of its text around a match,',
        'matches in **bold** (`--json`: their offsets), and the line it is on.',
        ...searchHelp,
        '',
        'Examples:',
        '  mosaic note search weekly plan',
        '  mosaic note search \'"weekly plan"\' --tag work --json',
        '  mosaic note search --tag project/alpha --limit 10',
      ].join('\n'),
    )
    .action(async (words: string[], options: { tag?: string; limit?: string }) => {
      output.result(
        await searchNotes(
          services,
          (code, message) => {
            output.warning(code, message);
          },
          { query: words.join(' '), ...options },
        ),
        formatNoteSearch,
      );
    });

  note
    .command('tags')
    .description("list the tags of the vault's notes, each with how many notes have it (UC-22)")
    .addHelpText(
      'after',
      [...searchHelp, '', 'Examples:', '  mosaic note tags', '  mosaic note tags --json'].join('\n'),
    )
    .action(async () => {
      output.result(
        await noteTags(services, (code, message) => {
          output.warning(code, message);
        }),
        formatNoteTags,
      );
    });

  const organizeHelp = [
    'Links and embeds to what moved, in every note of the vault folder, are rewritten to follow it: only their link',
    'text changes, every other byte of those notes staying as it was. A name taken in the target folder, in any case,',
    'or one the vault cannot hold exits 2 saying why. Unreachable, the change waits on this device and uploads at the',
    'next `mosaic sync`.',
  ];
  const warnOf = (code: string, message: string) => {
    output.warning(code, message);
  };
  const deleteHelp = [
    "It leaves the vault folder for the Trash, kept by item in this CLI's data folder outside the vault, and syncs once:",
    'every device moves it to its Trash too. Nothing asks to confirm: the Trash is the undo, until it is emptied. Links',
    'and embeds to it stay as written and lead nowhere; a pin of a note that went is released. An agent device keeps no',
    'personal notes: it is refused. Unreachable, the deletion waits on this device and uploads at the next `mosaic sync`.',
  ];

  note
    .command('rename')
    .description('rename a note in its folder; links to it in other notes follow, then sync once (UC-20)')
    .argument(
      '<note>',
      'the note\'s path in the vault folder, "/"-separated, ".md" and the case optional, or its id or at least its first 8 characters',
    )
    .argument('<name>', 'its new name; ".md" is added when missing')
    .addHelpText(
      'after',
      [
        '',
        ...organizeHelp,
        '',
        'Examples:',
        '  mosaic note rename Idea Plan',
        '  mosaic note rename Projects/Idea Plan --json',
      ].join('\n'),
    )
    .action(async (given: string, name: string) => {
      output.result(await renameNote(services, warnOf, { note: given, name }), formatOrganized);
    });

  note
    .command('move')
    .description('move a note into another folder; links to it in other notes follow, then sync once (UC-20)')
    .argument(
      '<note>',
      'the note\'s path in the vault folder, "/"-separated, ".md" and the case optional, or its id or at least its first 8 characters',
    )
    .argument('<folder>', 'the folder it goes in, "/"-separated, made if missing; "/" is the top of the vault')
    .addHelpText(
      'after',
      [
        '',
        ...organizeHelp,
        '',
        'Examples:',
        '  mosaic note move Inbox/Idea Projects',
        '  mosaic note move Projects/Idea / --json',
      ].join('\n'),
    )
    .action(async (given: string, folder: string) => {
      output.result(await moveNote(services, warnOf, { note: given, folder }), formatOrganized);
    });

  note
    .command('delete')
    .description('move a note to the Trash, then sync once so every device does (UC-50)')
    .argument(
      '<note>',
      'the note\'s path in the vault folder, "/"-separated, ".md" and the case optional, or its id or at least its first 8 characters',
    )
    .addHelpText(
      'after',
      [
        '',
        ...deleteHelp,
        '',
        'Examples:',
        '  mosaic note delete Idea',
        '  mosaic note delete Projects/Idea --json',
      ].join('\n'),
    )
    .action(async (given: string) => {
      output.result(await deleteNote(services, warnOf, { note: given }), formatDeleted);
    });

  const pinHelp = [
    '',
    "It syncs once first, so it acts on the note's pin as every device left it, and once after, to upload the change.",
    'A pin names the note, not its path: it follows the note when it is renamed or moved, and every device lists it.',
    'A note already as asked is left so, and the command still exits 0. Unreachable, the change waits on this device',
    'and uploads at the next `mosaic sync`. An agent device keeps no personal notes: it is refused.',
  ];

  note
    .command('pin')
    .description('pin a note, so the Today dashboard and every device list it among the pinned notes (UC-24)')
    .argument(
      '<note>',
      'the note\'s path in the vault folder, "/"-separated, ".md" and the case optional, or its id or at least its first 8 characters',
    )
    .addHelpText(
      'after',
      [...pinHelp, '', 'Examples:', '  mosaic note pin Projects/Plan', '  mosaic note unpin Projects/Plan --json'].join(
        '\n',
      ),
    )
    .action(async (given: string) => {
      output.result(await pinNote(services, warnOf, { note: given, pinned: true }), formatNotePinned);
    });

  note
    .command('unpin')
    .description('unpin a note, so it leaves the pinned notes on every device (UC-24)')
    .argument(
      '<note>',
      'the note\'s path in the vault folder, "/"-separated, ".md" and the case optional, or its id or at least its first 8 characters',
    )
    .addHelpText(
      'after',
      [...pinHelp, '', 'Examples:', '  mosaic note unpin Projects/Plan', '  mosaic note pinned'].join('\n'),
    )
    .action(async (given: string) => {
      output.result(await pinNote(services, warnOf, { note: given, pinned: false }), formatNotePinned);
    });

  note
    .command('list')
    .description("list the vault's notes by path, after one sync (FR-CL-02)")
    .option('--folder <folder>', 'only the notes in this folder and its subfolders, in any case')
    .addHelpText(
      'after',
      [
        '',
        "It syncs once first; unreachable, the notes are this device's, a warning saying so. Files and folders whose name",
        'starts with a period are left out. An agent device keeps no personal notes: it is refused.',
        '',
        'Examples:',
        '  mosaic note list',
        '  mosaic note list --folder Work --json',
      ].join('\n'),
    )
    .action(async (options: { folder?: string }) => {
      output.result(await listNotes(services, warnOf, options), formatNotes);
    });

  note
    .command('show')
    .description("print a note's text, after one sync (FR-CL-02)")
    .argument('<note>', 'the note: its path, ".md" and the case optional, or its id or at least its first 8 characters')
    .addHelpText(
      'after',
      [
        '',
        'The text is printed as the file holds it, for reading or piping. It syncs once first; unreachable, the note is',
        "this device's, a warning saying so. `mosaic note edit` changes it. An agent device keeps no personal notes: it is",
        'refused.',
        '',
        'Examples:',
        '  mosaic note show Work/Plan',
        '  mosaic note show Work/Plan --json',
      ].join('\n'),
    )
    .action(async (given: string) => {
      output.result(await showNote(services, warnOf, { note: given }), formatNoteShown);
    });

  note
    .command('pinned')
    .description('list the pinned notes by name, after one sync (UC-24)')
    .addHelpText(
      'after',
      [
        '',
        "It syncs once first, so the pins are the vault's as every device left them; unreachable, they are as this device",
        'last synced them, a warning saying so. The pin of a note deleted since, on any device or by another app, is',
        'removed and that change uploaded. An agent device keeps no personal notes: it is refused.',
        '',
        'Examples:',
        '  mosaic note pinned',
        '  mosaic note pinned --json',
      ].join('\n'),
    )
    .action(async () => {
      output.result(await pinnedNotes(services, warnOf), formatPinnedNotes);
    });

  note
    .command('conflicts')
    .description('list the notes, drawings and files with conflict copies beside them, after one sync (UC-16)')
    .addHelpText(
      'after',
      [
        '',
        'When two devices changed the same lines of a note, or the same drawing or file, the device that merged kept its',
        'own version and wrote the other beside it as "<name> (conflict copy from <device>, <date>)". It syncs once first,',
        "so the copies are the vault's as every device left them, and those its own merge makes are listed; unreachable,",
        'they are as this device last synced them, a warning saying so. A copy is an ordinary file: compare it with its',
        'file, edit the file with `mosaic note edit`, then delete the copy to the Trash with `mosaic note delete <copy>`',
        '(`mosaic drawing delete`, `mosaic attachment delete`); the file is no longer listed once no copy is left. An',
        'agent device keeps no personal notes: it is refused.',
        '',
        'Examples:',
        '  mosaic note conflicts',
        '  mosaic note conflicts --json',
        '  mosaic note delete "Plan (conflict copy from Phone, 2026-12-05)"',
      ].join('\n'),
    )
    .action(async () => {
      output.result(await noteConflicts(services, warnOf), formatNoteConflicts);
    });

  const drawing = program
    .command('drawing')
    .description("the vault's Excalidraw drawings: made, listed and exported here, drawn in the app (UC-26, UC-27)");

  drawing
    .command('create')
    .description('create an empty drawing in the vault folder, then sync once to upload it (UC-26)')
    .argument('<name>', 'the drawing\'s name; ".excalidraw" is added when missing')
    .option(
      '--folder <folder>',
      'the folder it goes in, "/"-separated, made if missing; the top of the vault without it',
    )
    .addHelpText(
      'after',
      [
        '',
        'A name cannot be empty, hold \\ / : * ? " < > | or control characters, be a name Windows reserves, end with a',
        "space or a period, or be another file's or folder's name in its folder in any case: it exits 2 saying why.",
        'Drawings are not edited in a terminal: open the drawing in the app to draw on it. Embed it in a note with',
        '![[name.excalidraw]]. Unreachable, the drawing stays on this device and uploads at the next `mosaic sync`.',
        '',
        'Examples:',
        '  mosaic drawing create Sketch',
        '  mosaic drawing create "Floor plan" --folder Home --json',
      ].join('\n'),
    )
    .action(async (name: string, options: { folder?: string }) => {
      output.result(await createDrawing(services, warnOf, { name, ...options }), formatDrawingCreated);
    });

  drawing
    .command('list')
    .description("list the vault's drawings by path, after one sync")
    .addHelpText(
      'after',
      [
        '',
        "It syncs once first, so the list is the vault's as every device left it; unreachable, it is as this device last",
        'synced it, a warning saying so. An agent device keeps no drawings: it is refused.',
        '',
        'Examples:',
        '  mosaic drawing list',
        '  mosaic drawing list --json',
      ].join('\n'),
    )
    .action(async () => {
      output.result(await listDrawings(services, warnOf), formatDrawings);
    });

  drawing
    .command('export')
    .description('export a drawing as a PNG or SVG image on this computer, after one sync (UC-27)')
    .argument(
      '<drawing>',
      'the drawing, "/"-separated, ".excalidraw" optional, in any case, or its id or at least its first 8 characters',
    )
    .addOption(
      new Option('--format <format>', 'the image format: a PNG at twice its size, or an SVG')
        .choices(IMAGE_FORMATS)
        .makeOptionMandatory(),
    )
    .option(
      '-o, --output <file>',
      "where to write it; the drawing's name with the format's extension, here, without it",
    )
    .option('--force', 'replace a file already there')
    .addHelpText(
      'after',
      [
        '',
        'The image is drawn as the app exports it, on its background, light: an SVG with its fonts inside it, a PNG at',
        'twice its size. It is made here, from the drawing and the fonts this executable holds: nothing is fetched.',
        'Text in Chinese, Japanese or Korean is left out of a PNG, as the CLI holds no font for it; an SVG keeps it, in',
        'the fonts of the computer that shows it. A file already where the image would go is never replaced without',
        '--force: it exits 2. A file that is not a valid drawing exits 4, and nothing is written. An agent device keeps',
        'no drawings: it is refused.',
        '',
        'Examples:',
        '  mosaic drawing export Sketch --format png',
        '  mosaic drawing export "Home/Floor plan" --format svg --output ~/plan.svg --json',
      ].join('\n'),
    )
    .action(async (name: string, options: { format: ImageFormat; output?: string; force?: boolean }) => {
      output.result(
        await exportDrawing(services, warnOf, {
          drawing: name,
          format: options.format,
          ...(options.output === undefined ? {} : { output: options.output }),
          force: options.force === true,
        }),
        formatDrawingExported,
      );
    });

  drawing
    .command('rename')
    .description('rename a drawing in its folder; embeds of it in the notes follow, then sync once (UC-20)')
    .argument(
      '<drawing>',
      'the drawing, "/"-separated, ".excalidraw" optional, in any case, or its id or at least its first 8 characters',
    )
    .argument('<name>', 'its new name; ".excalidraw" is added when missing')
    .addHelpText(
      'after',
      [
        '',
        ...organizeHelp,
        '',
        'Examples:',
        '  mosaic drawing rename Sketch Plan',
        '  mosaic drawing rename Work/Sketch Plan --json',
      ].join('\n'),
    )
    .action(async (given: string, name: string) => {
      output.result(await renameDrawing(services, warnOf, { drawing: given, name }), formatOrganized);
    });

  drawing
    .command('move')
    .description('move a drawing into another folder; embeds of it in the notes follow, then sync once (UC-20)')
    .argument(
      '<drawing>',
      'the drawing, "/"-separated, ".excalidraw" optional, in any case, or its id or at least its first 8 characters',
    )
    .argument('<folder>', 'the folder it goes in, "/"-separated, made if missing; "/" is the top of the vault')
    .addHelpText(
      'after',
      [
        '',
        ...organizeHelp,
        '',
        'Examples:',
        '  mosaic drawing move Sketch Drawings',
        '  mosaic drawing move Drawings/Sketch / --json',
      ].join('\n'),
    )
    .action(async (given: string, folder: string) => {
      output.result(await moveDrawing(services, warnOf, { drawing: given, folder }), formatOrganized);
    });

  drawing
    .command('delete')
    .description('move a drawing to the Trash, then sync once so every device does (UC-50)')
    .argument(
      '<drawing>',
      'the drawing, "/"-separated, ".excalidraw" optional, in any case, or its id or at least its first 8 characters',
    )
    .addHelpText(
      'after',
      [
        '',
        ...deleteHelp,
        '',
        'Examples:',
        '  mosaic drawing delete Sketch',
        '  mosaic drawing delete "Home/Floor plan" --json',
      ].join('\n'),
    )
    .action(async (given: string) => {
      output.result(await deleteDrawing(services, warnOf, { drawing: given }), formatDeleted);
    });

  const diagram = program
    .command('diagram')
    .description("a note's Mermaid diagrams, its ```mermaid blocks: listed, and exported as images or as their source");

  diagram
    .command('list')
    .description("list a note's Mermaid diagrams by number, after one sync (UC-70)")
    .argument('<note>', 'the note: its path, ".md" and the case optional, or its id or at least its first 8 characters')
    .addHelpText(
      'after',
      [
        '',
        'Each diagram comes with its number, which `mosaic diagram export --number` takes, the line of its opening',
        'fence and its type. An agent device keeps no personal notes: it is refused.',
        '',
        'Examples:',
        '  mosaic diagram list Work/Plan',
        '  mosaic diagram list Work/Plan --json',
      ].join('\n'),
    )
    .action(async (given: string) => {
      output.result(await listDiagrams(services, warnOf, { note: given }), formatDiagrams);
    });

  diagram
    .command('export')
    .description(
      "export one of a note's Mermaid diagrams as a PNG or SVG image, or as its source, after one sync (UC-27)",
    )
    .argument('<note>', 'the note: its path, ".md" and the case optional, or its id or at least its first 8 characters')
    .addOption(
      new Option('--format <format>', "a PNG at twice its size, an SVG, or the diagram's source as it is (.mmd)")
        .choices(DIAGRAM_FORMATS)
        .makeOptionMandatory(),
    )
    .option(
      '--number <n>',
      'which of its diagrams, from 1 (see `mosaic diagram list`); needed when it has more than one',
    )
    .option(
      '-o, --output <file>',
      "where to write it; the note's name, the diagram's number when it has several, and the format's extension, here",
    )
    .option('--force', 'replace a file already there')
    .addHelpText(
      'after',
      [
        '',
        'An image is drawn as the app exports it, light, on its background: an SVG, or a PNG at twice its size with its',
        "text in this executable's own fonts. It is made here: nothing is fetched. --format mmd writes the diagram's",
        'source as the note holds it, which every Mermaid tool opens. A file already where it would go is never replaced',
        'without --force: it exits 2. A diagram the renderer cannot draw exits 4 with the reason, and nothing is',
        'written. An agent device keeps no personal notes: it is refused.',
        '',
        'Examples:',
        '  mosaic diagram export Work/Plan --format png',
        '  mosaic diagram export Work/Plan --number 2 --format svg --output ~/plan.svg --json',
        '  mosaic diagram export Work/Plan --number 2 --format mmd',
      ].join('\n'),
    )
    .action(async (given: string, options: { format: string; number?: string; output?: string; force?: boolean }) => {
      output.result(
        await exportDiagram(services, warnOf, {
          note: given,
          format: options.format,
          ...(options.number === undefined ? {} : { number: options.number }),
          ...(options.output === undefined ? {} : { output: options.output }),
          force: options.force === true,
        }),
        formatDiagramExported,
      );
    });

  const attachment = program
    .command('attachment')
    .description("the vault's attachments: the images, PDFs and other files added to notes (UC-23)");

  attachment
    .command('rename')
    .description(
      'rename an attachment in its folder, its new name taken whole; links to it follow, then sync once (UC-20)',
    )
    .argument(
      '<file>',
      'the file\'s path in the vault folder, "/"-separated, in any case, or its id or at least its first 8 characters',
    )
    .argument('<name>', 'its new name, with its extension')
    .addHelpText(
      'after',
      [
        '',
        ...organizeHelp,
        '',
        'Examples:',
        '  mosaic attachment rename attachments/scan.png receipt.png',
        '  mosaic attachment rename attachments/scan.png receipt.png --json',
      ].join('\n'),
    )
    .action(async (given: string, name: string) => {
      output.result(await renameAttachment(services, warnOf, { file: given, name }), formatOrganized);
    });

  attachment
    .command('move')
    .description('move an attachment into another folder; links to it in the notes follow, then sync once (UC-20)')
    .argument(
      '<file>',
      'the file\'s path in the vault folder, "/"-separated, in any case, or its id or at least its first 8 characters',
    )
    .argument('<folder>', 'the folder it goes in, "/"-separated, made if missing; "/" is the top of the vault')
    .addHelpText(
      'after',
      [
        '',
        ...organizeHelp,
        '',
        'Examples:',
        '  mosaic attachment move scan.png Attachments',
        '  mosaic attachment move Attachments/scan.png / --json',
      ].join('\n'),
    )
    .action(async (given: string, folder: string) => {
      output.result(await moveAttachment(services, warnOf, { file: given, folder }), formatOrganized);
    });

  attachment
    .command('delete')
    .description('move an attachment to the Trash, then sync once so every device does (UC-50)')
    .argument(
      '<file>',
      'the file\'s path in the vault folder, "/"-separated, in any case, or its id or at least its first 8 characters; not a note or a drawing',
    )
    .addHelpText(
      'after',
      [
        '',
        ...deleteHelp,
        '',
        'Examples:',
        '  mosaic attachment delete attachments/scan.png',
        '  mosaic attachment delete "attachments/Trip ticket.pdf" --json',
      ].join('\n'),
    )
    .action(async (given: string) => {
      output.result(await deleteAttachment(services, warnOf, { file: given }), formatDeleted);
    });

  const folder = program
    .command('folder')
    .description("the vault folder's folders: made, renamed, moved and deleted (UC-20, UC-50)");

  folder
    .command('create')
    .description('create an empty folder in the vault folder, then sync once so every device has it (UC-20)')
    .argument('<path>', 'the folder, "/"-separated; the folders holding it are made if missing')
    .addHelpText(
      'after',
      [
        '',
        'A name cannot be empty, hold \\ / : * ? " < > | or control characters, be a name Windows reserves, end with a',
        "space or a period, or be another file's or folder's name in its folder in any case: it exits 2 saying why.",
        '',
        'Examples:',
        '  mosaic folder create Projects',
        '  mosaic folder create Work/Reviews --json',
      ].join('\n'),
    )
    .action(async (path: string) => {
      output.result(await createFolder(services, warnOf, path), formatFolderCreated);
    });

  folder
    .command('rename')
    .description('rename a folder, everything in it with it; links to all of it follow, then sync once (UC-20)')
    .argument(
      '<folder>',
      'the folder\'s path in the vault folder, "/"-separated, in any case, or its id or at least its first 8 characters',
    )
    .argument('<name>', 'its new name')
    .addHelpText(
      'after',
      [
        '',
        ...organizeHelp,
        '',
        'Examples:',
        '  mosaic folder rename Projects Work',
        '  mosaic folder rename Work/Old Archive --json',
      ].join('\n'),
    )
    .action(async (given: string, name: string) => {
      output.result(await renameFolder(services, warnOf, { folder: given, name }), formatOrganized);
    });

  folder
    .command('move')
    .description('move a folder, everything in it with it, into another; links follow, then sync once (UC-20)')
    .argument(
      '<folder>',
      'the folder\'s path in the vault folder, "/"-separated, in any case, or its id or at least its first 8 characters',
    )
    .argument('<to>', 'the folder it goes in, made if missing; "/" is the top of the vault; never itself or inside it')
    .addHelpText(
      'after',
      [
        '',
        ...organizeHelp,
        'A folder cannot go into itself or a folder inside it: that exits 2.',
        '',
        'Examples:',
        '  mosaic folder move Projects Archive',
        '  mosaic folder move Archive/Projects / --json',
      ].join('\n'),
    )
    .action(async (given: string, to: string) => {
      output.result(await moveFolder(services, warnOf, { folder: given, to }), formatOrganized);
    });

  folder
    .command('delete')
    .description('move a folder and everything in it to the Trash, as one, then sync once so every device does (UC-50)')
    .argument(
      '<folder>',
      'the folder\'s path in the vault folder, "/"-separated, in any case, or its id or at least its first 8 characters',
    )
    .addHelpText(
      'after',
      [
        '',
        ...deleteHelp,
        'Its notes, drawings, attachments and the folders in it go with it, at one time, and come back together. The',
        'folder holding it stays.',
        '',
        'Examples:',
        '  mosaic folder delete Archive/Old',
        '  mosaic folder delete Projects --json',
      ].join('\n'),
    )
    .action(async (given: string) => {
      output.result(await deleteFolder(services, warnOf, { folder: given }), formatDeleted);
    });

  const project = program
    .command('project')
    .description(
      "the vault's projects: normal projects of tasks and issue projects of issues, and their boards' columns (UC-28 to UC-31)",
    );

  project
    .command('create')
    .description(
      'create a project with its key, its own content key, its board and its columns, then sync once (UC-28)',
    )
    .addOption(
      new Option('--kind <kind>', 'a normal project of tasks, or an issue project of issues and milestones')
        .choices(PROJECT_KIND_OPTIONS)
        .makeOptionMandatory(),
    )
    .argument('<name>', 'its name, unique in the vault ignoring case')
    .option(
      '--key <key>',
      'its key: 1 to 20 lowercase letters, digits and hyphens, unique in the vault; suggested from the name when absent',
    )
    .addHelpText(
      'after',
      [
        '',
        'It syncs once first, so the name and key are checked against the projects every device made. The project gets its',
        'own content key, which only the devices given the project hold, the columns To do, Doing and Done (Closed for an',
        'issue project), a Board view and, for an issue project, its issue counter; then it syncs once more to upload them,',
        'its key first. Unreachable, the project is created here and uploads at the next `mosaic sync`, a warning saying so.',
        'A name or key two devices gave two projects offline is settled once both sync: the younger project is numbered',
        '("Work 2", "work-2"). An agent device is refused: only a full device creates a project.',
        '',
        'Examples:',
        '  mosaic project create --kind normal "Home renovation"',
        '  mosaic project create --kind issue "Mosaic app" --key app --json',
      ].join('\n'),
    )
    .action(async (name: string, options: { kind: ProjectKindOption; key?: string }) => {
      output.result(
        await createProject(services, warnOf, {
          kind: options.kind,
          name,
          ...(options.key === undefined ? {} : { key: options.key }),
        }),
        formatProjectCreated,
      );
    });

  project
    .command('rename')
    .description('rename a project, give it another key, or both, then sync once (UC-29)')
    .argument('<project>', "the project's key")
    .option('--name <name>', 'its new name, unique in the vault ignoring case')
    .option('--key <key>', 'its new key: 1 to 20 lowercase letters, digits and hyphens, unique in the vault')
    .addHelpText(
      'after',
      [
        '',
        'Give --name, --key or both. It syncs once first, so the name and key are checked against the projects every',
        'device made, then once more to upload the change. The new key addresses the project and its issues, and',
        'the old key no longer does. The name Inbox and the key inbox are left to the Inbox, which can be renamed too.',
        'Unreachable, the project is renamed here and uploads at the next `mosaic sync`, a warning saying so.',
        'An agent device is refused: only a full device renames a project.',
        '',
        'Examples:',
        '  mosaic project rename home --name "Home renovation"',
        '  mosaic project rename app --key mosaic --json',
      ].join('\n'),
    )
    .action(async (given: string, options: { name?: string; key?: string }) => {
      output.result(
        await renameProject(services, warnOf, {
          project: given,
          ...(options.name === undefined ? {} : { name: options.name }),
          ...(options.key === undefined ? {} : { key: options.key }),
        }),
        formatProjectRenamed,
      );
    });

  project
    .command('delete')
    .description('put a project in the Trash with its board for 30 days, then sync once (UC-31)')
    .argument('<project>', "the project's key")
    .addOption(
      new Option('--tasks <where>', "a normal project's tasks: moved to the Inbox, or deleted with it").choices([
        'inbox',
        'trash',
      ]),
    )
    .option(
      '--issues <where>',
      "an issue project's issues and milestones: moved to another issue project, given by its key, or `trash`",
    )
    .option('--yes', 'delete it without asking; needed with --no-input or without a terminal')
    .addHelpText(
      'after',
      [
        '',
        'It asks first, at a terminal. The project goes to the Trash with its columns, its views and its issue counter, as',
        'one entry, restored with `mosaic trash restore` within 30 days; its name and key are free meanwhile, and it comes',
        'back numbered when another project took them. A project holding tasks needs --tasks, an issue project holding',
        'issues or milestones --issues, asked at a terminal when absent; only the option of its kind is accepted. It syncs',
        'once first, then once more to upload the deletion; unreachable, it waits here for the next `mosaic sync`. A',
        'project another device changed before the deletion reached it comes back whole. The Inbox cannot be deleted.',
        'An agent device is refused: only a full device deletes a project.',
        '',
        'Examples:',
        '  mosaic project delete home',
        '  mosaic project delete home --tasks inbox',
        '  mosaic project delete app --issues api --yes --json',
      ].join('\n'),
    )
    .action(async (given: string, options: { tasks?: 'inbox' | 'trash'; issues?: string; yes?: boolean }) => {
      const { input } = program.opts<{ input: boolean }>();
      output.result(
        await deleteProject(services, warnOf, {
          project: given,
          ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
          ...(options.issues === undefined ? {} : { issues: options.issues }),
          ...(options.yes === undefined ? {} : { yes: options.yes }),
          input,
        }),
        formatProjectDeleted,
      );
    });

  project
    .command('list')
    .description('list the projects with their kind, key and open work items, after one sync (UC-28)')
    .addHelpText(
      'after',
      [
        '',
        'It syncs once first, so it lists the projects every device made; unreachable, as this device last synced them, a',
        'warning saying so. The Inbox comes first, then the others by name. An agent device lists its own projects.',
        '',
        'Examples:',
        '  mosaic project list',
        '  mosaic project list --json',
      ].join('\n'),
    )
    .action(async () => {
      output.result(await listProjects(services, warnOf), formatProjects);
    });

  const column = project
    .command('column')
    .description("a project's board columns: added, renamed, moved, removed and listed (UC-30)");
  const columnHelp = (lines: string[]) =>
    [
      '',
      ...lines,
      'The project is given by its key and a column by its name, compared ignoring case. It syncs once first, so the',
      'board is the one every device left, then once more to upload the change; unreachable, the change is made here',
      'and uploads at the next `mosaic sync`, a warning saying so. A board keeps 2 to 8 columns, each name unique in it.',
      "An agent device is refused: only a full device changes a board's columns.",
    ].join('\n');

  column
    .command('add')
    .description('add a column before the last one, which keeps what is done, then sync once (UC-30)')
    .argument('<project>', "the project's key")
    .argument('<name>', 'its name, unique in the board ignoring case')
    .addHelpText(
      'after',
      columnHelp([
        'Refused when the board has 8 columns. Examples:',
        '  mosaic project column add home Review',
        '  mosaic project column add app Testing --json',
        '',
      ]),
    )
    .action(async (given: string, name: string) => {
      output.result(await addColumn(services, warnOf, { project: given, name }), formatColumnAdded);
    });

  column
    .command('rename')
    .description('rename a column, then sync once (UC-30)')
    .argument('<project>', "the project's key")
    .argument('<column>', "the column's name now")
    .argument('<new-name>', 'its new name, unique in the board ignoring case')
    .addHelpText('after', columnHelp(['Examples:', '  mosaic project column rename home Doing "In progress"', '']))
    .action(async (given: string, columnName: string, name: string) => {
      output.result(
        await renameColumn(services, warnOf, { project: given, column: columnName, name }),
        formatColumnRenamed,
      );
    });

  column
    .command('move')
    .description('move a column to another position on the board, then sync once (UC-30)')
    .argument('<project>', "the project's key")
    .argument('<column>', "the column's name")
    .requiredOption('--to <position>', 'its new position: 1 for the first')
    .addHelpText(
      'after',
      columnHelp([
        'A move that changes which column is last completes the tasks and closes the issues in the new last column,',
        'and reopens those of the old one. Examples:',
        '  mosaic project column move home Done --to 1',
        '  mosaic project column move app Review --to 3 --json',
        '',
      ]),
    )
    .action(async (given: string, columnName: string, options: { to: string }) => {
      output.result(
        await moveColumn(services, warnOf, { project: given, column: columnName, to: options.to }),
        formatColumnMoved,
      );
    });

  column
    .command('remove')
    .description('remove a column, its work items moved first to another column, then sync once (UC-30)')
    .argument('<project>', "the project's key")
    .argument('<column>', "the column's name")
    .option(
      '--move-to <column>',
      'the column its work items go to; the one to its left (right for the first) when absent',
    )
    .addHelpText(
      'after',
      columnHelp([
        'Refused when the board has 2 columns. Examples:',
        '  mosaic project column remove home Review',
        '  mosaic project column remove home "To do" --move-to Doing --json',
        '',
      ]),
    )
    .action(async (given: string, columnName: string, options: { moveTo?: string }) => {
      output.result(
        await removeColumn(services, warnOf, {
          project: given,
          column: columnName,
          ...(options.moveTo === undefined ? {} : { moveTo: options.moveTo }),
        }),
        formatColumnRemoved,
      );
    });

  column
    .command('list')
    .description("list a project's board columns, first to last, with their work items, after one sync (UC-30)")
    .argument('<project>', "the project's key")
    .addHelpText(
      'after',
      [
        '',
        'It syncs once first; unreachable, it lists the board as this device last synced it, a warning saying so. An',
        "agent device lists its projects' boards.",
        '',
        'Examples:',
        '  mosaic project column list home',
        '  mosaic project column list app --json',
      ].join('\n'),
    )
    .action(async (given: string) => {
      output.result(await listColumns(services, warnOf, { project: given }), formatColumns);
    });

  const issue = program
    .command('issue')
    .description(
      "the issue projects' issues: created, shown, edited, moved to another issue project, closed and reopened, and their comments (UC-61 to UC-64)",
    );
  const collected = (value: string, previous: string[]) => [...previous, value];

  issue
    .command('create')
    .description("create an issue at the end of its board's first column, then sync once to number it (UC-61)")
    .argument('<project-key>', 'the key of the issue project it goes in')
    .requiredOption('--title <title>', 'its title: 1 to 200 characters')
    .option('--description <markdown>', 'its description, in Markdown')
    .option('--description-file <path>', 'a file holding its description, in Markdown')
    .option('--start <date>', 'its start date, YYYY-MM-DD')
    .option('--due <date>', 'its due date, YYYY-MM-DD')
    .option('--due-time <time>', 'its due time on the due date, HH:MM; needs --due')
    .option(
      '--label <label>',
      'a label, repeated for each; labels are compared ignoring case',
      collected,
      [] as string[],
    )
    .option('--estimate <sessions>', 'its estimate in Pomodoro sessions: a whole number of 1 or more')
    .option(
      '--note <note>',
      'a note it links to, by its path in the vault, with or without .md, repeated for each',
      collected,
      [] as string[],
    )
    .option('--subtask <text>', 'a line of its checklist, repeated for each, in order', collected, [] as string[])
    .option('--milestone <milestone>', "one of the project's open milestones: its title, ignoring case, or its id")
    .option('--draft', 'when it cannot be numbered now, offline, keep it as a draft, numbered at the next sync')
    .addHelpText(
      'after',
      [
        '',
        'It syncs once first, so the board is the one every device left, then once more, which gives the issue the next',
        'number of its project and uploads it: it is reported as <project-key>#<number>, app#12. Unreachable, it fails',
        'and creates nothing, exit 6, unless --draft, which creates it as a draft with no number yet; it is numbered and',
        'uploaded at the next `mosaic sync`. Dates are days of the calendar, in no time zone; the start date cannot be',
        'after the due date, nor a due time be without a due date. In a normal project, it creates a task instead, and',
        'says so. A linked note that does not',
        'exist is offered for creation at a terminal; otherwise, or with --no-input, it is refused. Its milestone is one',
        "of its project's open milestones (UC-65), as `mosaic milestone list` lists them. An agent device creates issues",
        'in its projects only, and links no notes.',
        '',
        'Examples:',
        '  mosaic issue create app --title "Fix the login"',
        '  mosaic issue create app --title "Dark mode" --label ui --due 2026-12-20 --subtask "Pick colours" --json',
        '  mosaic issue create app --title "Release 1.0" --due 2026-12-20 --due-time 18:00 --milestone "Beta"',
        '  mosaic issue create app --title "Sync conflicts" --draft',
      ].join('\n'),
    )
    .action(
      async (
        projectKey: string,
        options: {
          title: string;
          description?: string;
          descriptionFile?: string;
          start?: string;
          due?: string;
          dueTime?: string;
          label: string[];
          estimate?: string;
          note: string[];
          subtask: string[];
          milestone?: string;
          draft?: boolean;
        },
      ) => {
        const { input } = program.opts<{ input: boolean }>();
        output.result(
          await createIssue(services, warnOf, {
            project: projectKey,
            title: options.title,
            ...(options.description === undefined ? {} : { description: options.description }),
            ...(options.descriptionFile === undefined ? {} : { descriptionFile: options.descriptionFile }),
            ...(options.start === undefined ? {} : { start: options.start }),
            ...(options.due === undefined ? {} : { due: options.due }),
            ...(options.dueTime === undefined ? {} : { dueTime: options.dueTime }),
            ...(options.estimate === undefined ? {} : { estimate: options.estimate }),
            labels: options.label,
            notes: options.note,
            subtasks: options.subtask,
            ...(options.milestone === undefined ? {} : { milestone: options.milestone }),
            draft: options.draft === true,
            input,
          }),
          formatIssueCreated,
        );
      },
    );

  const issueArgument = [
    '<issue>',
    'the issue: its reference, <project-key>#<number> as app#12, or its id or at least its first 8 characters, as a draft has no number',
  ] as const;
  const issueHelp = (lines: string[]) =>
    [
      '',
      ...lines,
      'The issue is given by its reference, app#12, its project key in any case, or by its id or at least its first 8 characters that',
      'no other issue shares, as a draft is, which has no number yet: `mosaic task list --json` gives each id. It syncs',
      'once first, so the issue is the one every device left, then once more to upload the change; unreachable, the',
      'change is made here and uploads at the next `mosaic sync`, a warning saying so.',
    ].join('\n');

  issue
    .command('list')
    .description('list the open issues of the issue projects, or of one, after one sync (FR-CL-02)')
    .option('--project <project>', "the issue project's key (default: every issue project)")
    .option('--state <state>', 'open, closed or all (default: open)')
    .addHelpText(
      'after',
      [
        '',
        'Each issue comes with its reference, app#12 (a draft with the start of its id), its board column, its due date',
        'and its title, board column by board column. It syncs once first; unreachable, it lists them as this device',
        'last synced them, a warning saying so. A normal project holds tasks: `mosaic task list` lists them.',
        '',
        'Examples:',
        '  mosaic issue list',
        '  mosaic issue list --project app --state all --json',
      ].join('\n'),
    )
    .action(async (options: { project?: string; state?: string }) => {
      output.result(await listIssues(services, warnOf, options), formatIssues);
    });

  issue
    .command('delete')
    .description('move an issue to the Trash, then sync once so every device does (UC-50)')
    .argument(...issueArgument)
    .addHelpText(
      'after',
      issueHelp([
        'Nothing is asked: `mosaic trash restore` brings it back within 30 days, its number kept. An agent device',
        'deletes no work item.',
        '',
        'Examples:',
        '  mosaic issue delete app#12',
        '  mosaic issue delete app#12 --json',
        '',
      ]),
    )
    .action(async (given: string) => {
      output.result(await deleteIssue(services, warnOf, { issue: given }), formatIssueDeleted);
    });

  issue
    .command('show')
    .description('show an issue with every detail, after one sync (UC-62)')
    .argument(...issueArgument)
    .addHelpText(
      'after',
      issueHelp([
        'Its subtasks are numbered, as `mosaic issue subtask` takes them. With --json: {issue, focusSessions}, the issue',
        'as `mosaic task list` gives a work item, and focusSessions the count, null on an agent device.',
        '',
        'Examples:',
        '  mosaic issue show app#12',
        '  mosaic issue show app#12 --json',
        '',
      ]),
    )
    .action(async (given: string) => {
      output.result(await showIssue(services, warnOf, { issue: given }), formatIssueShown);
    });

  issue
    .command('edit')
    .description('change an issue, or move it to another issue project, then sync once (UC-62)')
    .argument(...issueArgument)
    .option('--title <title>', 'its title: 1 to 200 characters')
    .option('--description <markdown>', 'its description, in Markdown; "" for none')
    .option('--description-file <path>', 'a file holding its description, in Markdown')
    .option('--start <date>', 'its start date, YYYY-MM-DD')
    .option('--no-start', 'no start date')
    .option('--due <date>', 'its due date, YYYY-MM-DD')
    .option('--no-due', 'no due date: give --no-due-time too when it has a due time')
    .option('--due-time <time>', 'its due time on the due date, HH:MM')
    .option('--no-due-time', 'no due time')
    .option('--add-label <label>', 'a label to add, repeated for each', collected, [] as string[])
    .option('--remove-label <label>', 'a label to remove, ignoring case, repeated for each', collected, [] as string[])
    .option('--estimate <sessions>', 'its estimate in Pomodoro sessions: a whole number of 1 or more')
    .option('--no-estimate', 'no estimate')
    .option(
      '--link <note>',
      'a note to link: its path in the vault, with or without .md, repeated',
      collected,
      [] as string[],
    )
    .option('--unlink <note>', 'a linked note to unlink: its path or its id, repeated', collected, [] as string[])
    .option('--project <key>', 'the key of the issue project it moves to, at the end of its first column')
    .option('--milestone <milestone>', "one of its project's milestones: its title, ignoring case, or its id")
    .option('--no-milestone', 'no milestone')
    .addHelpText(
      'after',
      issueHelp([
        'Only what is given changes, so what another device changed meanwhile in other fields stays. Dates are days of',
        'the calendar, in no time zone; the start date cannot be after the due date, nor a due time be without a due',
        'date. Labels are compared ignoring case. An issue moved to another issue project goes to the end of its first',
        'column, open, as a draft: the sync after the change gives it the next number there, and it is reported with',
        'its new reference; its old one is never given again. Unreachable, it stays a draft until the next sync. A',
        'linked note that does not exist is offered for creation at a terminal; otherwise, or with --no-input, it is',
        "refused. Its milestone is one of its project's open milestones (UC-65); a closed one it has already stays. Moved",
        "to another project, it leaves its milestone behind, unless --milestone gives one of that project's. An agent",
        "device edits its projects' issues, moves them between its projects only, and links and unlinks no notes.",
        '',
        'Examples:',
        '  mosaic issue edit app#12 --due 2026-12-20 --due-time 18:00 --add-label ui',
        '  mosaic issue edit app#12 --title "Fix the login page" --remove-label bug --json',
        '  mosaic issue edit app#12 --project web',
        '  mosaic issue edit app#12 --milestone "Beta"',
        '  mosaic issue edit app#12 --no-milestone',
        '',
      ]),
    )
    .action(
      async (
        given: string,
        options: {
          title?: string;
          description?: string;
          descriptionFile?: string;
          start?: string | false;
          due?: string | false;
          dueTime?: string | false;
          addLabel: string[];
          removeLabel: string[];
          estimate?: string | false;
          link: string[];
          unlink: string[];
          project?: string;
          milestone?: string | false;
        },
      ) => {
        const { input } = program.opts<{ input: boolean }>();
        const cleared = (value: string | false | undefined) => (value === false ? null : value);
        const start = cleared(options.start);
        const due = cleared(options.due);
        const dueTime = cleared(options.dueTime);
        const estimate = cleared(options.estimate);
        const milestone = cleared(options.milestone);
        output.result(
          await editIssue(services, warnOf, {
            issue: given,
            ...(options.title === undefined ? {} : { title: options.title }),
            ...(options.description === undefined ? {} : { description: options.description }),
            ...(options.descriptionFile === undefined ? {} : { descriptionFile: options.descriptionFile }),
            ...(start === undefined ? {} : { start }),
            ...(due === undefined ? {} : { due }),
            ...(dueTime === undefined ? {} : { dueTime }),
            ...(estimate === undefined ? {} : { estimate }),
            addLabels: options.addLabel,
            removeLabels: options.removeLabel,
            links: options.link,
            unlinks: options.unlink,
            ...(options.project === undefined ? {} : { project: options.project }),
            ...(milestone === undefined ? {} : { milestone }),
            input,
          }),
          formatIssueChanged,
        );
      },
    );

  issue
    .command('close')
    .description(
      "close an issue as completed, or not planned: to the end of its board's last column, then sync once (UC-63)",
    )
    .argument(...issueArgument)
    .option('--not-planned', 'closed as not planned; as completed when absent')
    .addHelpText(
      'after',
      issueHelp([
        'An open issue goes to the end of its board’s last column, closed from now with its reason. A closed one stays',
        'where it is and takes the reason given: this is how its reason is changed. Closed with that reason already,',
        'nothing changes. Moving an issue into the last column any other way, as `mosaic task move` does, closes it as',
        'completed. With --json: {issue, action, changed, from, synced}, the issue as `mosaic task list` gives a work',
        'item, its closeReason Completed or NotPlanned, and from its column and reason before. An agent device closes its',
        "projects' issues.",
        '',
        'Examples:',
        '  mosaic issue close app#12',
        '  mosaic issue close app#12 --not-planned --json',
        '',
      ]),
    )
    .action(async (given: string, options: { notPlanned?: boolean }) => {
      output.result(
        await closeIssue(services, warnOf, { issue: given, notPlanned: options.notPlanned === true }),
        formatIssueState,
      );
    });

  issue
    .command('reopen')
    .description("reopen a closed issue: to the end of its board's first column, then sync once (UC-63)")
    .argument(...issueArgument)
    .addHelpText(
      'after',
      issueHelp([
        'Its reason is cleared and its reference kept. An issue open already stays where it is. Moving a closed issue',
        "out of the last column any other way reopens it in the column it goes to. An agent device reopens its projects'",
        'issues.',
        '',
        'Examples:',
        '  mosaic issue reopen app#12 --json',
        '',
      ]),
    )
    .action(async (given: string) => {
      output.result(await reopenIssue(services, warnOf, { issue: given }), formatIssueState);
    });

  const issueSubtask = issue
    .command('subtask')
    .description("an issue's checklist: lines added, ticked, unticked, renamed, moved and removed (UC-62)");
  const issueLine = ['<subtask>', 'the line: its number in the checklist, 1 for the first, or its id'] as const;
  const issueSubtaskHelp = (lines: string[]) =>
    issueHelp([...lines, 'A line is given by its number, as `mosaic issue show` numbers them, or by its id.']);

  issueSubtask
    .command('add')
    .description("add a line to an issue's checklist, unticked, then sync once (UC-62)")
    .argument(...issueArgument)
    .argument('<text>', 'its text')
    .option('--at <position>', 'its place: 1 for the first; last when absent')
    .addHelpText('after', issueSubtaskHelp(['Examples:', '  mosaic issue subtask add app#12 "Write a test"', '']))
    .action(async (given: string, text: string, options: { at?: string }) => {
      output.result(
        await addIssueSubtask(services, warnOf, {
          issue: given,
          text,
          ...(options.at === undefined ? {} : { at: options.at }),
        }),
        formatIssueSubtaskChanged,
      );
    });

  for (const [name, done] of [
    ['check', true],
    ['uncheck', false],
  ] as const) {
    issueSubtask
      .command(name)
      .description(`${done ? 'tick' : 'untick'} a line of an issue's checklist, then sync once (UC-62)`)
      .argument(...issueArgument)
      .argument(...issueLine)
      .addHelpText('after', issueSubtaskHelp(['Examples:', `  mosaic issue subtask ${name} app#12 2`, '']))
      .action(async (given: string, line: string) => {
        output.result(
          await setIssueSubtaskDone(services, warnOf, { issue: given, subtask: line, done }),
          formatIssueSubtaskChanged,
        );
      });
  }

  issueSubtask
    .command('rename')
    .description("give a line of an issue's checklist another text, then sync once (UC-62)")
    .argument(...issueArgument)
    .argument(...issueLine)
    .argument('<text>', 'its new text')
    .addHelpText(
      'after',
      issueSubtaskHelp(['Examples:', '  mosaic issue subtask rename app#12 1 "Write a failing test"', '']),
    )
    .action(async (given: string, line: string, text: string) => {
      output.result(
        await renameIssueSubtask(services, warnOf, { issue: given, subtask: line, text }),
        formatIssueSubtaskChanged,
      );
    });

  issueSubtask
    .command('move')
    .description("move a line to another place in an issue's checklist, then sync once (UC-62)")
    .argument(...issueArgument)
    .argument(...issueLine)
    .requiredOption('--to <position>', 'its new place: 1 for the first')
    .addHelpText('after', issueSubtaskHelp(['Examples:', '  mosaic issue subtask move app#12 3 --to 1', '']))
    .action(async (given: string, line: string, options: { to: string }) => {
      output.result(
        await moveIssueSubtask(services, warnOf, { issue: given, subtask: line, to: options.to }),
        formatIssueSubtaskChanged,
      );
    });

  issueSubtask
    .command('remove')
    .description("remove a line from an issue's checklist, then sync once (UC-62)")
    .argument(...issueArgument)
    .argument(...issueLine)
    .addHelpText('after', issueSubtaskHelp(['Examples:', '  mosaic issue subtask remove app#12 2 --json', '']))
    .action(async (given: string, line: string) => {
      output.result(
        await removeIssueSubtask(services, warnOf, { issue: given, subtask: line }),
        formatIssueSubtaskChanged,
      );
    });

  const commentArgument = [
    '<comment>',
    'the comment: its id or at least its first 8 characters, as `mosaic issue comments` lists it',
  ] as const;
  const commentText = (lines: string[]) =>
    [
      '',
      ...lines,
      'The text is Markdown, 1 to 65,536 characters, given as an argument, with --body-file or with --stdin: one of',
      'them, never asked for. It syncs once first, so the thread is the one every device left, then once more to upload',
      'the change; unreachable, it is made here and uploads at the next `mosaic sync`, a warning saying so.',
    ].join('\n');

  const comment = issue
    .command('comment')
    .description("write a comment on an issue's thread, then sync once; or edit or delete one (UC-64)")
    .argument(...issueArgument)
    .argument('[body]', 'its text, in Markdown')
    .option('--body-file <path>', 'a file holding its text, in Markdown')
    .option('--stdin', 'take its text from standard input')
    .addHelpText(
      'after',
      commentText([
        'The comment carries this device and the time. The issue is given by its reference, app#12, or by its id or the',
        'start of it, as a draft is; a task has no comments. With --json: {issue, comment, synced}, the issue as `mosaic',
        'task list` gives a work item, and the comment as `mosaic issue comments` gives each. An agent device comments on',
        "its projects' issues.",
        '',
        'Examples:',
        '  mosaic issue comment app#12 "I can take this."',
        '  mosaic issue comment app#12 --body-file review.md --json',
        '  printf "Fixed in **1.2**.\\n" | mosaic issue comment app#12 --stdin --json --no-input',
        '',
      ]),
    )
    .action(async (given: string, body: string | undefined, options: { bodyFile?: string; stdin?: boolean }) => {
      output.result(
        await addComment(services, warnOf, {
          issue: given,
          ...(body === undefined ? {} : { body }),
          ...(options.bodyFile === undefined ? {} : { bodyFile: options.bodyFile }),
          stdin: options.stdin === true,
        }),
        formatCommentAdded,
      );
    });

  comment
    .command('edit')
    .description('give a comment another text, then sync once (UC-64)')
    .argument(...commentArgument)
    .argument('[body]', 'its new text, in Markdown')
    .option('--body-file <path>', 'a file holding its new text, in Markdown')
    .option('--stdin', 'take its new text from standard input')
    .addHelpText(
      'after',
      commentText([
        'The comment says when it was edited. The same text changes nothing. A deleted comment cannot be edited. With',
        '--json: {comment, changed, synced}. A full device edits any comment; an agent device only those it wrote, and',
        "another device's is refused, exit 8.",
        '',
        'Examples:',
        '  mosaic issue comment edit 3f2a91c4 "I can take this tomorrow."',
        '  mosaic issue comment edit 3f2a91c4 --body-file review.md --json',
        '',
      ]),
    )
    .action(async (given: string, body: string | undefined, options: { bodyFile?: string; stdin?: boolean }) => {
      output.result(
        await editComment(services, warnOf, {
          comment: given,
          ...(body === undefined ? {} : { body }),
          ...(options.bodyFile === undefined ? {} : { bodyFile: options.bodyFile }),
          stdin: options.stdin === true,
        }),
        formatCommentEdited,
      );
    });

  comment
    .command('delete')
    .description("delete a comment from its issue's thread, on every device, then sync once (UC-64)")
    .argument(...commentArgument)
    .option('--yes', 'delete it without asking; needed with --no-input or without a terminal')
    .addHelpText(
      'after',
      [
        '',
        'It asks first, at a terminal: a deleted comment leaves the thread at once, is not kept in the Trash and cannot be',
        "restored; its text stays in the issue's history. It syncs once first, then once more to upload the deletion,",
        'which every other device takes at its next sync, even one that edited the comment meanwhile; unreachable, the',
        'deletion waits on this computer. With --json: {comment, synced}, the comment as it was. A full device deletes',
        "any comment; an agent device only those it wrote, and another device's is refused, exit 8.",
        '',
        'Examples:',
        '  mosaic issue comment delete 3f2a91c4',
        '  mosaic issue comment delete 3f2a91c4 --yes --json --no-input',
        '',
      ].join('\n'),
    )
    .action(async (given: string, options: { yes?: boolean }) => {
      const { input } = program.opts<{ input: boolean }>();
      output.result(
        await deleteComment(services, warnOf, { comment: given, yes: options.yes, input }),
        formatCommentDeleted,
      );
    });

  issue
    .command('comments')
    .description("list an issue's comments in the order they were written, after one sync (UC-64)")
    .argument(...issueArgument)
    .addHelpText(
      'after',
      issueHelp([
        'Each comment shows the first 8 characters of its id, the device that wrote it, marked "(agent device)" when it',
        'is one, when it was written and, edited, when; then its Markdown. A deleted comment is not listed. With --json:',
        '{issue, comments}, the issue as `mosaic task list` gives a work item, and each comment {id, issueId, body,',
        'device {id, name, agent, current}, createdAt, editedAt, mayChange}: times in ISO 8601, editedAt null when never',
        'edited, mayChange whether this device may edit and delete it.',
        '',
        'Examples:',
        '  mosaic issue comments app#12',
        '  mosaic issue comments app#12 --json',
        '',
      ]),
    )
    .action(async (given: string) => {
      output.result(await listComments(services, warnOf, { issue: given }), formatComments);
    });

  const milestone = program
    .command('milestone')
    .description(
      "an issue project's milestones: listed with their progress, created, edited, closed, reopened and deleted (UC-65)",
    );
  const projectKeyArgument = ['<project-key>', 'the key of the issue project it belongs to'] as const;
  const milestoneArgument = [
    '<milestone>',
    'the milestone: its title, ignoring case, or its id or at least its first 8 characters, as `mosaic milestone list` shows it',
  ] as const;
  const milestoneHelp = (lines: string[]) =>
    [
      '',
      ...lines,
      'The milestone is given by its project and its title, in any case, or its id or at least its first 8 characters. It syncs once',
      'first, so the milestones are the ones every device left, then once more to upload the change; unreachable, the',
      'change is made here and uploads at the next `mosaic sync`, a warning saying so. With --json: {milestone, action,',
      'changed, synced}, the milestone as `mosaic milestone list` gives each.',
    ].join('\n');

  milestone
    .command('list')
    .description("list an issue project's milestones with their state, due date and progress, after one sync (UC-65)")
    .argument(...projectKeyArgument)
    .addHelpText(
      'after',
      [
        '',
        'The open ones come first, by due date, those without one last, then by title; then the closed ones. Each shows',
        'the first 8 characters of its id, its state, its due date and its progress: how many of its issues are closed,',
        'counting none in the Trash, or "No issues". With --json: {project, milestones}, each milestone {id, project',
        '{id, key, name}, title, description, dueDate, closed, closedAt, progress {closed, total}}, closedAt in ISO 8601,',
        "null while open. An agent device lists its projects' milestones.",
        '',
        'Examples:',
        '  mosaic milestone list app',
        '  mosaic milestone list app --json',
      ].join('\n'),
    )
    .action(async (projectKey: string) => {
      output.result(await listMilestones(services, warnOf, { project: projectKey }), formatMilestones);
    });

  milestone
    .command('create')
    .description('create a milestone in an issue project, open, then sync once (UC-65)')
    .argument(...projectKeyArgument)
    .requiredOption('--title <title>', "its title: 1 to 200 characters, none of the project's other milestones'")
    .option('--description <markdown>', 'its description, in Markdown')
    .option('--description-file <path>', 'a file holding its description, in Markdown')
    .option('--due <date>', 'its due date, YYYY-MM-DD')
    .addHelpText(
      'after',
      [
        '',
        'Titles are compared ignoring case: one another milestone of the project has is refused. Dates are days of the',
        'calendar, in no time zone. It syncs once first, then once more to upload it; unreachable, it waits here for the',
        'next `mosaic sync`. With --json: {milestone, action, changed, synced}, the milestone as `mosaic milestone list`',
        'gives each. An agent device creates milestones in its projects.',
        '',
        'Examples:',
        '  mosaic milestone create app --title "Beta" --due 2027-01-15',
        '  mosaic milestone create app --title "1.0" --description-file release.md --json',
      ].join('\n'),
    )
    .action(
      async (
        projectKey: string,
        options: { title: string; description?: string; descriptionFile?: string; due?: string },
      ) => {
        output.result(
          await createMilestone(services, warnOf, {
            project: projectKey,
            title: options.title,
            ...(options.description === undefined ? {} : { description: options.description }),
            ...(options.descriptionFile === undefined ? {} : { descriptionFile: options.descriptionFile }),
            ...(options.due === undefined ? {} : { due: options.due }),
          }),
          formatMilestoneChanged,
        );
      },
    );

  milestone
    .command('edit')
    .description("change a milestone's title, description or due date, then sync once (UC-65)")
    .argument(...projectKeyArgument)
    .argument(...milestoneArgument)
    .option('--title <title>', "its title: 1 to 200 characters, none of the project's other milestones'")
    .option('--description <markdown>', 'its description, in Markdown; "" for none')
    .option('--description-file <path>', 'a file holding its description, in Markdown')
    .option('--due <date>', 'its due date, YYYY-MM-DD')
    .option('--no-due', 'no due date')
    .addHelpText(
      'after',
      milestoneHelp([
        'Only what is given changes, so what another device changed meanwhile in other fields stays. Its issues keep it',
        'under its new title.',
        '',
        'Examples:',
        '  mosaic milestone edit app beta --title "Beta 1"',
        '  mosaic milestone edit app Beta --due 2027-02-01 --json',
        '  mosaic milestone edit app 3f2a91c4 --no-due',
        '',
      ]),
    )
    .action(
      async (
        projectKey: string,
        given: string,
        options: { title?: string; description?: string; descriptionFile?: string; due?: string | false },
      ) => {
        output.result(
          await editMilestone(services, warnOf, {
            project: projectKey,
            milestone: given,
            ...(options.title === undefined ? {} : { title: options.title }),
            ...(options.description === undefined ? {} : { description: options.description }),
            ...(options.descriptionFile === undefined ? {} : { descriptionFile: options.descriptionFile }),
            ...(options.due === undefined ? {} : { due: options.due === false ? null : options.due }),
          }),
          formatMilestoneChanged,
        );
      },
    );

  milestone
    .command('close')
    .description('close a milestone, whether or not it has open issues, then sync once (UC-65)')
    .argument(...projectKeyArgument)
    .argument(...milestoneArgument)
    .addHelpText(
      'after',
      milestoneHelp([
        'Its issues stay as they are, open or closed, and keep it; a closed milestone is not offered to other issues.',
        'Closed already, nothing changes.',
        '',
        'Examples:',
        '  mosaic milestone close app Beta',
        '  mosaic milestone close app beta --json',
        '',
      ]),
    )
    .action(async (projectKey: string, given: string) => {
      output.result(
        await closeMilestone(services, warnOf, { project: projectKey, milestone: given }),
        formatMilestoneChanged,
      );
    });

  milestone
    .command('reopen')
    .description('reopen a closed milestone, then sync once (UC-65)')
    .argument(...projectKeyArgument)
    .argument(...milestoneArgument)
    .addHelpText(
      'after',
      milestoneHelp([
        'Its issues are unchanged. Open already, nothing changes.',
        '',
        'Examples:',
        '  mosaic milestone reopen app Beta',
        '  mosaic milestone reopen app Beta --json',
        '',
      ]),
    )
    .action(async (projectKey: string, given: string) => {
      output.result(
        await reopenMilestone(services, warnOf, { project: projectKey, milestone: given }),
        formatMilestoneChanged,
      );
    });

  milestone
    .command('delete')
    .description('move a milestone to the Trash and clear it from its issues, then sync once (UC-65)')
    .argument(...projectKeyArgument)
    .argument(...milestoneArgument)
    .addHelpText(
      'after',
      [
        '',
        'It goes to the Trash for 30 days, and every issue that had it has none now, a change in its history.',
        '`mosaic trash restore <id>` brings it back, to none of those issues. The milestone is given by its project and',
        'its title, in any case, or its id or at least its first 8 characters. It syncs once first, then once more to upload the',
        'deletion. With --json: {milestone, trashedAt, issues, synced}, issues the number it was cleared from. An agent',
        'device is refused, exit 8: it deletes no milestones.',
        '',
        'Examples:',
        '  mosaic milestone delete app Beta',
        '  mosaic milestone delete app 3f2a91c4 --json',
      ].join('\n'),
    )
    .action(async (projectKey: string, given: string) => {
      output.result(
        await deleteMilestone(services, warnOf, { project: projectKey, milestone: given }),
        formatMilestoneDeleted,
      );
    });

  const view = program
    .command('view')
    .description(
      "a project's views: listed, added, renamed, given another type, filtered, sorted, grouped, shown and deleted (UC-66)",
    );
  const viewProjectArgument = ['<project-key>', 'the key of the project it belongs to'] as const;
  const viewArgument = [
    '<view>',
    'the view: its name, ignoring case, or its id or at least its first 8 characters, as `mosaic view list` shows it',
  ] as const;
  const viewHelp = (lines: string[]) =>
    [
      '',
      ...lines,
      'The view is given by its project and its name, in any case, or its id or at least its first 8 characters. It syncs once first, so',
      'the views are the ones every device left, then once more to upload the change; unreachable, the change is made',
      'here and uploads at the next `mosaic sync`, a warning saying so. With --json: {view, action, changed, previous,',
      'synced}, the view as `mosaic view list` gives each, previous its name and type before. An agent device manages its',
      "projects' views, but deletes none.",
    ].join('\n');
  const filterSyntax = [
    'The filter is terms separated by spaces, each key:value, values separated by commas, quoted when they hold a',
    'space or a comma; words without a key are text:',
    '  state:open|done          open, or done (closed for an issue: state:closed is taken too)',
    '  column:<name>,...        in one of these columns of its board, names ignoring case',
    '  tag:<tag>,...            with one of these tags (label: for an issue project), ignoring case',
    '  milestone:<m>,...|none   in one of these milestones, by title or id, or none (issue projects)',
    '  start:FROM..TO           its start date in this range, either end left out (start:2026-12-01..), or one day',
    '  due:FROM..TO             its due date in this range, the same way; days are YYYY-MM-DD',
    '  text:<words>             with these words in its title or description, ignoring case',
    'Within a key any value matches; every key given must. A work item without a date is outside every date range.',
  ];

  view
    .command('list')
    .description("list a project's views, first to last, and the one it opens on here, after one sync (UC-66)")
    .argument(...viewProjectArgument)
    .addHelpText(
      'after',
      [
        '',
        'Each shows the first 8 characters of its id, its type, its name and its filter, sorting and grouping. The project',
        'opens on the view last shown on this device with `mosaic view show`, or its first view; which one is kept on',
        'each device and never synced. Views come in the order they were added: there is no reordering them yet. With',
        '--json: {project, views, opening}, each view {id, project {id, key, name}, name, type, position, filter,',
        'filters, sorting, grouping, columns}, filter as --filter takes it, opening the id of the view it opens on here.',
        '',
        'Examples:',
        '  mosaic view list home',
        '  mosaic view list app --json',
      ].join('\n'),
    )
    .action(async (projectKey: string) => {
      output.result(await listViews(services, warnOf, { project: projectKey }), formatViews);
    });

  view
    .command('add')
    .description('add a view after the others, with no filter, sorting or grouping, then sync once (UC-66)')
    .argument(...viewProjectArgument)
    .requiredOption('--name <name>', "its name: 1 to 50 characters, none of the project's other views', ignoring case")
    .requiredOption('--type <type>', 'list, table, board or roadmap')
    .addHelpText(
      'after',
      [
        '',
        'A project has 1 to 20 views: at 20, adding is refused until one is deleted. Every view shows the same work items;',
        'a table shows the fields of its kind of project until --columns picks others. It syncs once first, then once',
        'more to upload it; unreachable, it waits here for the next `mosaic sync`. With --json: {view, action, changed,',
        'previous, synced}. An agent device adds views to its projects.',
        '',
        'Examples:',
        '  mosaic view add home --name "Due soon" --type list',
        '  mosaic view add app --name Sheet --type table --json',
      ].join('\n'),
    )
    .action(async (projectKey: string, options: { name: string; type: string }) => {
      output.result(
        await addView(services, warnOf, { project: projectKey, name: options.name, type: options.type }),
        formatViewChanged,
      );
    });

  view
    .command('rename')
    .description('rename a view, keeping its type, filters, sorting and grouping, then sync once (UC-66)')
    .argument(...viewProjectArgument)
    .argument(...viewArgument)
    .argument('<new-name>', "its name: 1 to 50 characters, none of the project's other views', ignoring case")
    .addHelpText(
      'after',
      viewHelp([
        'Examples:',
        '  mosaic view rename home "Due soon" "This week"',
        '  mosaic view rename app 3f2a91c4 Triage --json',
        '',
      ]),
    )
    .action(async (projectKey: string, given: string, name: string) => {
      output.result(await renameView(services, warnOf, { project: projectKey, view: given, name }), formatViewChanged);
    });

  view
    .command('type')
    .description(
      'show a view as a list, a table, a board or a roadmap, keeping its filters, sorting and grouping (UC-66)',
    )
    .argument(...viewProjectArgument)
    .argument(...viewArgument)
    .argument('<type>', 'list, table, board or roadmap')
    .addHelpText(
      'after',
      viewHelp([
        'A board keeps its columns and orders their cards by the sorting; a roadmap lists the work items by their dates,',
        "as the app's timeline draws them; a table shows its fields.",
        '',
        'Examples:',
        '  mosaic view type home "Due soon" table',
        '  mosaic view type app Triage board --json',
        '',
      ]),
    )
    .action(async (projectKey: string, given: string, type: string) => {
      output.result(await retypeView(services, warnOf, { project: projectKey, view: given, type }), formatViewChanged);
    });

  view
    .command('edit')
    .description("change a view's filters, sorting, grouping or a table's fields, then sync once (UC-66)")
    .argument(...viewProjectArgument)
    .argument(...viewArgument)
    .option('--filter <expression>', 'its filters, replacing those it has: see below')
    .option('--no-filter', 'no filters')
    .option('--sort <field>', 'title, start, due or created, then :asc or :desc (due:desc); none for the board order')
    .option('--group <field>', 'column, state or milestone (issue projects); none for no groups')
    .option(
      '--columns <fields>',
      "a table's fields, separated by commas, in order, of title, number, state, column, start, due, tags, milestone and estimate; default for its kind's",
    )
    .addHelpText(
      'after',
      viewHelp([
        ...filterSyntax,
        '',
        'Only what is given changes. Sorted, work items without the date sorted by come last. A board keeps its columns',
        'as its groups: --group does not change it, and --filter column: hides the other columns. A roadmap goes by its',
        'dates, whatever the sorting and the grouping, which it keeps for another type.',
        '',
        'Examples:',
        '  mosaic view edit home "Due soon" --filter "state:open due:..2026-12-31" --sort due',
        '  mosaic view edit app Triage --filter \'label:bug,"needs review" milestone:none login\' --group column',
        '  mosaic view edit app Sheet --columns number,title,milestone,due --json',
        '  mosaic view edit home "Due soon" --no-filter --sort none --group none',
        '',
      ]),
    )
    .action(
      async (
        projectKey: string,
        given: string,
        options: { filter?: string | false; sort?: string; group?: string; columns?: string },
      ) => {
        output.result(
          await editView(services, warnOf, {
            project: projectKey,
            view: given,
            ...(options.filter === undefined ? {} : { filter: options.filter }),
            ...(options.sort === undefined ? {} : { sort: options.sort }),
            ...(options.group === undefined ? {} : { group: options.group }),
            ...(options.columns === undefined ? {} : { columns: options.columns }),
          }),
          formatViewChanged,
        );
      },
    );

  view
    .command('show')
    .description("print a project's work items as a view shows them, after one sync (UC-66)")
    .argument(...viewProjectArgument)
    .argument('[view]', 'the view, by name, ignoring case, or id; the one the project opens on here when absent')
    .addHelpText(
      'after',
      [
        '',
        'A list prints its work items, a board each of its columns, a table its fields as columns, and a roadmap its work',
        "items by their dates, those without apart (the app draws its timeline); a list's and a table's under each group",
        'when grouped, a roadmap ignoring its grouping as its sorting. The view shown is the one the project opens on here',
        'next. With --json: {view, groups, undated, fields, count}, each group {name, workItems}, each work item as `mosaic',
        "task list --json` gives it; name null when not grouped, undated a roadmap's work items without dates (null for the",
        "others), fields a table's (null for the others).",
        '',
        'Examples:',
        '  mosaic view show home',
        '  mosaic view show home "Due soon"',
        '  mosaic view show app Sheet --json',
      ].join('\n'),
    )
    .action(async (projectKey: string, given: string | undefined) => {
      output.result(
        await showView(services, warnOf, { project: projectKey, ...(given === undefined ? {} : { view: given }) }),
        formatViewShown,
      );
    });

  view
    .command('delete')
    .description('delete a view, then sync once (UC-66)')
    .argument(...viewProjectArgument)
    .argument(...viewArgument)
    .addHelpText(
      'after',
      [
        '',
        'The work items stay: a view only shows them. A project keeps at least 1 view: deleting its last is refused. A',
        'device that last showed it opens the project on its first view. The view is given by its project and its name,',
        'in any case, or its id or at least its first 8 characters. It syncs once first, then once more to upload the deletion. With',
        '--json: {view, deletedAt, synced}. An agent device is refused, exit 8: it deletes no views.',
        '',
        'Examples:',
        '  mosaic view delete home "Due soon"',
        '  mosaic view delete app 3f2a91c4 --json',
      ].join('\n'),
    )
    .action(async (projectKey: string, given: string) => {
      output.result(await deleteView(services, warnOf, { project: projectKey, view: given }), formatViewDeleted);
    });

  const task = program
    .command('task')
    .description(
      "the vault's tasks: created, made of a note's checklist line, listed, shown, edited, moved, made to repeat and deleted (UC-32 to UC-37)",
    );
  const repeated = (value: string, previous: string[]) => [...previous, value];

  task
    .command('create')
    .description("create a task at the end of its board's first column, then sync once (UC-32)")
    .argument('<title>', 'its title: 1 to 200 characters')
    .option('--project <key>', 'the key of the normal project it goes in; the Inbox when absent')
    .option('--description <markdown>', 'its description, in Markdown')
    .option('--description-file <path>', 'a file holding its description, in Markdown')
    .option('--start <date>', 'its start date, YYYY-MM-DD')
    .option('--due <date>', 'its due date, YYYY-MM-DD')
    .option('--due-time <time>', 'its due time on the due date, HH:MM; needs --due')
    .option('--tag <tag>', 'a tag, repeated for each', repeated, [] as string[])
    .option('--estimate <sessions>', 'its estimate in Pomodoro sessions: a whole number of 1 or more')
    .option(
      '--link <note>',
      "a note's path in the vault, with or without .md, repeated for each",
      repeated,
      [] as string[],
    )
    .option('--subtask <text>', 'a line of its checklist, repeated for each, in order', repeated, [] as string[])
    .addHelpText(
      'after',
      [
        '',
        'It syncs once first, so the board is the one every device left, then once more to upload the task; unreachable,',
        'the task is created here and uploads at the next `mosaic sync`, a warning saying so. Dates are days of the',
        'calendar, in no time zone; the start date cannot be after the due date. An issue project holds issues, not tasks.',
        'A linked note that does not exist is offered for creation at a terminal; otherwise, or with --no-input, it is',
        'refused. An agent device creates tasks in its projects only, and links no notes.',
        '',
        'Examples:',
        '  mosaic task create "Call the bank"',
        '  mosaic task create "Paint the hall" --project home --due 2026-12-12 --due-time 18:00 --tag diy',
        '  mosaic task create "Plan the trip" --link Travel/Lisbon --subtask "Book flights" --subtask "Book a hotel" --json',
      ].join('\n'),
    )
    .action(
      async (
        title: string,
        options: {
          project?: string;
          description?: string;
          descriptionFile?: string;
          start?: string;
          due?: string;
          dueTime?: string;
          tag: string[];
          estimate?: string;
          link: string[];
          subtask: string[];
        },
      ) => {
        const { input } = program.opts<{ input: boolean }>();
        output.result(
          await createTask(services, warnOf, {
            title,
            ...(options.project === undefined ? {} : { project: options.project }),
            ...(options.description === undefined ? {} : { description: options.description }),
            ...(options.descriptionFile === undefined ? {} : { descriptionFile: options.descriptionFile }),
            ...(options.start === undefined ? {} : { start: options.start }),
            ...(options.due === undefined ? {} : { due: options.due }),
            ...(options.dueTime === undefined ? {} : { dueTime: options.dueTime }),
            ...(options.estimate === undefined ? {} : { estimate: options.estimate }),
            tags: options.tag,
            links: options.link,
            subtasks: options.subtask,
            input,
          }),
          formatTaskCreated,
        );
      },
    );

  task
    .command('from-line')
    .description(
      "turn a note's unticked checklist line into a task, or an issue, link the line to it, then sync once (UC-37)",
    )
    .argument(
      '<note>',
      "the note's path in the vault, with or without .md, or its id or at least its first 8 characters",
    )
    .argument('<line>', "the line's number in the note, 1 for the first: an unticked checklist line, - [ ] text")
    .option(
      '--project <key>',
      'the key of the project it goes in: an issue in an issue project, a task otherwise; the Inbox when absent',
    )
    .addHelpText(
      'after',
      [
        '',
        "The task is titled with the line's text, at the end of its board's first column, and links back to the note;",
        'a text longer than 200 characters gives its first 200 to the title and the rest to the description. The line',
        'becomes a link to the task, - [text](mosaic://task/<id>), its checkbox dropped. The line is read as this device',
        'holds the note; when the sync that follows brings a change to it, the line is found again by its text, and when',
        'it is gone or on more than one line, the note is left as it is and the task made all the same. A ticked line, or',
        'any other, is refused. It syncs once more to upload both, which numbers an issue; unreachable, the issue is a',
        'draft with no number yet until the next sync. An agent device keeps no notes: it is refused.',
        '',
        'Examples:',
        '  mosaic task from-line House/Plans 4',
        '  mosaic task from-line "House/Plans.md" 12 --project home --json',
      ].join('\n'),
    )
    .action(async (note: string, line: string, options: { project?: string }) => {
      output.result(
        await taskFromLine(services, warnOf, {
          note,
          line,
          ...(options.project === undefined ? {} : { project: options.project }),
        }),
        formatTaskFromLine,
      );
    });

  task
    .command('list')
    .description('list the tasks, project by project and column by column, after one sync (UC-32)')
    .option('--project <key>', "only this project's tasks")
    .addHelpText(
      'after',
      [
        '',
        'It syncs once first; unreachable, it lists the tasks as this device last synced them, a warning saying so. An',
        "agent device lists its projects' tasks.",
        '',
        'Examples:',
        '  mosaic task list',
        '  mosaic task list --project home --json',
      ].join('\n'),
    )
    .action(async (options: { project?: string }) => {
      output.result(
        await listTasks(services, warnOf, options.project === undefined ? {} : { project: options.project }),
        formatTasks,
      );
    });

  const taskArgument = [
    '<task>',
    'the task: its id, or at least its first 8 characters, as `mosaic task list` shows it',
  ] as const;
  const taskHelp = (lines: string[]) =>
    [
      '',
      ...lines,
      'The task is given by its id, or by at least its first 8 characters that no other task shares, in any case: `mosaic task list`',
      'shows the start of each, `mosaic task list --json` the whole. It syncs once first, so the task is the one every',
      'device left, then once more to upload the change; unreachable, the change is made here and uploads at the next',
      '`mosaic sync`, a warning saying so.',
    ].join('\n');

  task
    .command('show')
    .description('show a task with every detail, after one sync (UC-33)')
    .argument(...taskArgument)
    .addHelpText(
      'after',
      [
        '',
        'It syncs once first; unreachable, it shows the task as this device last synced it, a warning saying so. Its',
        'subtasks are numbered, as `mosaic task subtask` takes them. Its estimate shows with the focus sessions completed',
        'for it (UC-47), "3 of 4 sessions", above the estimate once past it. With --json: {task, focusSessions}, the task',
        'as `mosaic task list` gives it, and focusSessions the count, null on an agent device, which has no Pomodoro.',
        '',
        'Examples:',
        '  mosaic task show 3f2a91c4',
        '  mosaic task show 3f2a91c4 --json',
      ].join('\n'),
    )
    .action(async (given: string) => {
      output.result(await showTask(services, warnOf, { task: given }), formatTaskShown);
    });

  task
    .command('edit')
    .description('change a task, or move it to another project, then sync once (UC-33)')
    .argument(...taskArgument)
    .option('--title <title>', 'its title: 1 to 200 characters')
    .option('--description <markdown>', 'its description, in Markdown; "" for none')
    .option('--description-file <path>', 'a file holding its description, in Markdown')
    .option('--start <date>', 'its start date, YYYY-MM-DD')
    .option('--no-start', 'no start date')
    .option('--due <date>', 'its due date, YYYY-MM-DD')
    .option('--no-due', 'no due date: give --no-due-time too when it has a due time')
    .option('--due-time <time>', 'its due time on the due date, HH:MM')
    .option('--no-due-time', 'no due time')
    .option('--add-tag <tag>', 'a tag to add, repeated for each', repeated, [] as string[])
    .option('--remove-tag <tag>', 'a tag to remove, ignoring case, repeated for each', repeated, [] as string[])
    .option('--estimate <sessions>', 'its estimate in Pomodoro sessions: a whole number of 1 or more')
    .option('--no-estimate', 'no estimate')
    .option(
      '--link <note>',
      'a note to link: its path in the vault, with or without .md, repeated',
      repeated,
      [] as string[],
    )
    .option('--unlink <note>', 'a linked note to unlink: its path or its id, repeated', repeated, [] as string[])
    .option('--project <key>', 'the key of the normal project it moves to, at the end of its first column')
    .addHelpText(
      'after',
      taskHelp([
        'Only what is given changes, so what another device changed meanwhile in other fields stays. Dates are days of',
        'the calendar, in no time zone; the start date cannot be after the due date, nor a due time be without a due',
        'date. A task moved to another project goes to the end of its first column, and is open there. A linked note',
        'that does not exist is offered for creation at a terminal; otherwise, or with --no-input, it is refused. An',
        "agent device edits its projects' tasks, moves them between its projects only, and links and unlinks no notes.",
        '',
        'Examples:',
        '  mosaic task edit 3f2a91c4 --due 2026-12-12 --add-tag diy',
        '  mosaic task edit 3f2a91c4 --title "Paint the hall twice" --no-due --no-due-time --json',
        '  mosaic task edit 3f2a91c4 --project garden --link Garden/Bulbs',
        '',
      ]),
    )
    .action(
      async (
        given: string,
        options: {
          title?: string;
          description?: string;
          descriptionFile?: string;
          start?: string | false;
          due?: string | false;
          dueTime?: string | false;
          addTag: string[];
          removeTag: string[];
          estimate?: string | false;
          link: string[];
          unlink: string[];
          project?: string;
        },
      ) => {
        const { input } = program.opts<{ input: boolean }>();
        const cleared = (value: string | false | undefined) => (value === false ? null : value);
        const start = cleared(options.start);
        const due = cleared(options.due);
        const dueTime = cleared(options.dueTime);
        const estimate = cleared(options.estimate);
        output.result(
          await editTask(services, warnOf, {
            task: given,
            ...(options.title === undefined ? {} : { title: options.title }),
            ...(options.description === undefined ? {} : { description: options.description }),
            ...(options.descriptionFile === undefined ? {} : { descriptionFile: options.descriptionFile }),
            ...(start === undefined ? {} : { start }),
            ...(due === undefined ? {} : { due }),
            ...(dueTime === undefined ? {} : { dueTime }),
            ...(estimate === undefined ? {} : { estimate }),
            addTags: options.addTag,
            removeTags: options.removeTag,
            links: options.link,
            unlinks: options.unlink,
            ...(options.project === undefined ? {} : { project: options.project }),
            input,
          }),
          formatTaskChanged,
        );
      },
    );

  const subtask = task
    .command('subtask')
    .description("a task's checklist: lines added, ticked, unticked, renamed, moved and removed (UC-33)");
  const subtaskArgument = ['<subtask>', 'the line: its number in the checklist, 1 for the first, or its id'] as const;
  const subtaskHelp = (lines: string[]) =>
    taskHelp([...lines, 'A line is given by its number, as `mosaic task show` numbers them, or by its id.']);

  subtask
    .command('add')
    .description("add a line to a task's checklist, unticked, then sync once (UC-33)")
    .argument(...taskArgument)
    .argument('<text>', 'its text')
    .option('--at <position>', 'its place: 1 for the first; last when absent')
    .addHelpText(
      'after',
      subtaskHelp([
        'Examples:',
        '  mosaic task subtask add 3f2a91c4 "Buy paint"',
        '  mosaic task subtask add 3f2a91c4 Sand --at 1',
        '',
      ]),
    )
    .action(async (given: string, text: string, options: { at?: string }) => {
      output.result(
        await addSubtask(services, warnOf, {
          task: given,
          text,
          ...(options.at === undefined ? {} : { at: options.at }),
        }),
        formatSubtaskChanged,
      );
    });

  for (const [name, done] of [
    ['check', true],
    ['uncheck', false],
  ] as const) {
    subtask
      .command(name)
      .description(`${done ? 'tick' : 'untick'} a line of a task's checklist, then sync once (UC-33)`)
      .argument(...taskArgument)
      .argument(...subtaskArgument)
      .addHelpText('after', subtaskHelp(['Examples:', `  mosaic task subtask ${name} 3f2a91c4 2`, '']))
      .action(async (given: string, line: string) => {
        output.result(
          await setSubtaskDone(services, warnOf, { task: given, subtask: line, done }),
          formatSubtaskChanged,
        );
      });
  }

  subtask
    .command('rename')
    .description("give a line of a task's checklist another text, then sync once (UC-33)")
    .argument(...taskArgument)
    .argument(...subtaskArgument)
    .argument('<text>', 'its new text')
    .addHelpText('after', subtaskHelp(['Examples:', '  mosaic task subtask rename 3f2a91c4 1 "Buy white paint"', '']))
    .action(async (given: string, line: string, text: string) => {
      output.result(await renameSubtask(services, warnOf, { task: given, subtask: line, text }), formatSubtaskChanged);
    });

  subtask
    .command('move')
    .description("move a line to another place in a task's checklist, then sync once (UC-33)")
    .argument(...taskArgument)
    .argument(...subtaskArgument)
    .requiredOption('--to <position>', 'its new place: 1 for the first')
    .addHelpText('after', subtaskHelp(['Examples:', '  mosaic task subtask move 3f2a91c4 3 --to 1', '']))
    .action(async (given: string, line: string, options: { to: string }) => {
      output.result(
        await moveSubtask(services, warnOf, { task: given, subtask: line, to: options.to }),
        formatSubtaskChanged,
      );
    });

  subtask
    .command('remove')
    .description("remove a line from a task's checklist, then sync once (UC-33)")
    .argument(...taskArgument)
    .argument(...subtaskArgument)
    .addHelpText('after', subtaskHelp(['Examples:', '  mosaic task subtask remove 3f2a91c4 2 --json', '']))
    .action(async (given: string, line: string) => {
      output.result(await removeSubtask(services, warnOf, { task: given, subtask: line }), formatSubtaskChanged);
    });

  task
    .command('move')
    .description('move a task to another column of its board or another place in its column, then sync once (UC-34)')
    .argument(...taskArgument)
    .option('--column <name>', 'the column it moves to, by its name, ignoring case; its own when absent')
    .option('--to <position>', 'its place in the column: 1 for the first; the end when absent')
    .addHelpText(
      'after',
      taskHelp([
        "A task in the board's last column is done, and one moved out of it is open again. Only its column, place and",
        'done state are written. A repeating task moved into the last column gets its next occurrence in the first',
        'column, which --json gives as `next`. An issue, given by its id, moved into the last column is closed as',
        "completed, and moved out of it reopens (UC-63). An agent device moves its projects' tasks.",
        '',
        'Examples:',
        '  mosaic task move 3f2a91c4 --column Doing --to 1',
        '  mosaic task move 3f2a91c4 --to 3 --json',
        '',
      ]),
    )
    .action(async (given: string, options: { column?: string; to?: string }) => {
      output.result(
        await moveTask(services, warnOf, {
          task: given,
          ...(options.column === undefined ? {} : { column: options.column }),
          ...(options.to === undefined ? {} : { to: options.to }),
        }),
        formatTaskMoved,
      );
    });

  task
    .command('done')
    .description("mark a task done: to the end of its board's last column, then sync once (UC-34, UC-36)")
    .argument(...taskArgument)
    .addHelpText(
      'after',
      taskHelp([
        'A repeating task gets its next occurrence in the first column, due on the next date its rule gives, once: a',
        'done occurrence reopened and done again makes no second one. --json gives it as `next`. A task done already, in',
        'the last column, stays where it is. An issue given by its id is closed as completed, as `mosaic issue close`',
        "does; closed already, it keeps its reason. An agent device marks its projects' tasks done.",
        '',
        'Examples:',
        '  mosaic task done 3f2a91c4',
        '',
      ]),
    )
    .action(async (given: string) => {
      output.result(await completeTask(services, warnOf, { task: given }), formatTaskMoved);
    });

  task
    .command('reopen')
    .description("reopen a done task: out of its board's last column to the end of the first, then sync once (UC-34)")
    .argument(...taskArgument)
    .addHelpText(
      'after',
      taskHelp([
        'A task open already, out of the last column, stays where it is. An issue given by its id is reopened, as',
        "`mosaic issue reopen` does. An agent device reopens its projects' tasks.",
        '',
        'Examples:',
        '  mosaic task reopen 3f2a91c4 --json',
        '',
      ]),
    )
    .action(async (given: string) => {
      output.result(await reopenTask(services, warnOf, { task: given }), formatTaskMoved);
    });

  task
    .command('repeat')
    .description('make a task repeat on a schedule or some days after completion, or stop it, then sync once (UC-35)')
    .argument(...taskArgument)
    .option('--weekdays <days>', 'every week on these days: mon, tue, wed, thu, fri, sat, sun, separated by commas')
    .option('--day-of-month <day>', 'every month on this day, 1 to 31: the last day of a month without it')
    .option('--every <n>', 'every n days, weeks or months, with --unit, counted from its due date')
    .option('--unit <unit>', 'what --every counts: days, weeks or months')
    .option('--after-completion <days>', 'this many days after it is completed')
    .option('--stop', 'stop it repeating: the task and its due date stay')
    .addHelpText(
      'after',
      taskHelp([
        'Give exactly one of --weekdays, --day-of-month, --every with --unit, --after-completion and --stop. A task',
        "without a due date gets the first day the rule allows from today, by this computer's calendar, today",
        'included; one with a due date keeps it. Numbers are whole, from 1 to 999. The next occurrence is made when the',
        "task is completed. Only tasks repeat, never issues. An agent device makes its projects' tasks repeat.",
        '',
        'Examples:',
        '  mosaic task repeat 3f2a91c4 --weekdays mon,wed',
        '  mosaic task repeat 3f2a91c4 --day-of-month 31',
        '  mosaic task repeat 3f2a91c4 --every 2 --unit weeks --json',
        '  mosaic task repeat 3f2a91c4 --after-completion 3',
        '  mosaic task repeat 3f2a91c4 --stop',
        '',
      ]),
    )
    .action(
      async (
        given: string,
        options: {
          weekdays?: string;
          dayOfMonth?: string;
          every?: string;
          unit?: string;
          afterCompletion?: string;
          stop?: boolean;
        },
      ) => {
        output.result(
          await repeatTask(services, warnOf, {
            task: given,
            ...(options.weekdays === undefined ? {} : { weekdays: options.weekdays }),
            ...(options.dayOfMonth === undefined ? {} : { dayOfMonth: options.dayOfMonth }),
            ...(options.every === undefined ? {} : { every: options.every }),
            ...(options.unit === undefined ? {} : { unit: options.unit }),
            ...(options.afterCompletion === undefined ? {} : { afterCompletion: options.afterCompletion }),
            ...(options.stop === true ? { stop: true } : {}),
          }),
          formatTaskRepeated,
        );
      },
    );

  task
    .command('reschedule')
    .description('move a task to another day, keeping its time, then sync once (UC-42)')
    .argument(...taskArgument)
    .argument('<date>', 'the day it is due from now on, YYYY-MM-DD')
    .addHelpText(
      'after',
      taskHelp([
        'As a drag on the calendar does: its due date becomes the day given, its due time stays, and its start date',
        "moves by as many days. A repeating task's occurrence moves alone: its rule is unchanged, and its next",
        'occurrence keeps to the schedule. `mosaic task edit --due` moves the whole series instead. A task without a',
        "due date is refused. An agent device moves its projects' tasks.",
        '',
        'Examples:',
        '  mosaic task reschedule 3f2a91c4 2026-12-10',
        '  mosaic task reschedule 3f2a91c4 2026-12-14 --json',
        '',
      ]),
    )
    .action(async (given: string, date: string) => {
      output.result(await rescheduleTask(services, warnOf, { task: given, date }), formatTaskRescheduled);
    });

  task
    .command('delete')
    .description('move a task to the Trash, then sync once (UC-33, UC-50)')
    .argument(...taskArgument)
    .addHelpText(
      'after',
      taskHelp([
        'It goes to the Trash on its own for 30 days: `mosaic trash restore <id>` brings it back to its column, or to',
        'the Inbox when its project is gone. An agent device is refused: it deletes nothing.',
        '',
        'Examples:',
        '  mosaic task delete 3f2a91c4',
        '  mosaic task delete 3f2a91c4 --json',
        '',
      ]),
    )
    .action(async (given: string) => {
      output.result(await deleteTask(services, warnOf, { task: given }), formatTaskDeleted);
    });

  const index = program
    .command('index')
    .description("the notes index: what the vault folder's files are as items, and their links, tags and text (UC-17)");

  index
    .command('rebuild')
    .description(
      "read every file of the vault folder again and rebuild the index from them, taking in other apps' changes (UC-17 AF-01)",
    )
    .addHelpText(
      'after',
      [
        '',
        'Each file is matched to its item by its path, then by its bytes: none becomes an item twice, and a file',
        'unchanged is not uploaded again. Files that cannot be read are listed with why, and read again next time.',
        'Every command that reads or writes notes or files, and `mosaic sync`, takes in such changes first anyway;',
        'this reads every file rather than those whose size or time changed. An agent device is refused.',
        '',
        'Examples:',
        '  mosaic index rebuild',
        '  mosaic index rebuild --json',
      ].join('\n'),
    )
    .action(async () => {
      output.result(await indexRebuild(services, warnOf), formatIndexRebuilt);
    });

  const trash = program
    .command('trash')
    .description('the Trash: what was deleted, kept 30 days, listed, restored or deleted permanently (UC-51, UC-52)');

  trash
    .command('list')
    .description('list the Trash, the latest deleted first, with when each went and the days left (UC-51)')
    .addHelpText(
      'after',
      [
        '',
        'It syncs once first, so it lists what every device deleted and restored. A folder deleted with what was in it is',
        'one entry, restored whole, and so is a project deleted with its board; a task deleted on its own is an entry under',
        'its title. Each entry is purged 30 days after it was deleted; the days left count by this',
        "computer's calendar, and one past its 30 days is purged soon. Unreachable, it lists the Trash as this device last",
        'synced it, a warning saying so. An agent device is refused: the Trash is not one of its projects.',
        '',
        'Examples:',
        '  mosaic trash list',
        '  mosaic trash list --json',
      ].join('\n'),
    )
    .action(async () => {
      output.result(await listTrash(services, warnOf), formatTrash);
    });

  trash
    .command('restore')
    .description('put an entry of the Trash back where it was, then sync once so every device does (UC-51)')
    .argument(
      '<entry>',
      'its id from `mosaic trash list`, or at least its first 8 characters, or the path it was deleted from, "/"-separated, in any case',
    )
    .option(
      '--project <issue-project-key>',
      'for an issue whose issue project is gone for good: the issue project it goes into (UC-51 AF-05)',
    )
    .addHelpText(
      'after',
      [
        '',
        'The file comes back to its folder, made again when it is gone; a folder comes back with everything deleted with',
        'it. A file whose name is taken in its folder since comes back numbered, as `Plan 1.md`, and the command says so.',
        "A note's pin stays released. A path deleted from more than once needs the entry's id; a file deleted with its",
        'folder comes back with the folder. A project, given by its name, comes back with its board, numbered ("Work 2",',
        '"work-2") when another project took its name or key. A task, given by its title or id, goes back to its column,',
        'to its first column when that is gone, or to the Inbox when its project is in the Trash or gone.',
        'An issue never goes to the Inbox: its issue project in the Trash comes back with it, keeping its number; its',
        'project gone for good, it needs --project, an issue project to go into, open at the end of its first column,',
        'numbered there by the sync after it (without --project it fails, exit 2, `issue-project-needed`).',
        'Unreachable, the restoring waits on this device and uploads at the next',
        '`mosaic sync`. An agent device is refused.',
        '',
        'Examples:',
        '  mosaic trash restore Ideas/Plan.md',
        '  mosaic trash restore Projects --json',
        '  mosaic trash restore "Mosaic app"',
        '  mosaic trash restore "Fix the login" --project web',
      ].join('\n'),
    )
    .action(async (given: string, options: { project?: string }) => {
      output.result(
        await restoreFromTrash(services, warnOf, {
          entry: given,
          ...(options.project === undefined ? {} : { project: options.project }),
        }),
        formatTrashRestored,
      );
    });

  trash
    .command('delete')
    .description('delete an entry of the Trash permanently, on every device, then sync once (UC-52)')
    .argument(
      '<entry>',
      'its id from `mosaic trash list`, or at least its first 8 characters, or the path it was deleted from, "/"-separated, in any case',
    )
    .option('--yes', 'delete it without asking; needed with --no-input or without a terminal')
    .addHelpText(
      'after',
      [
        '',
        'It asks first, at a terminal: a deleted item cannot be restored, on any device. A folder deleted with what was in',
        'it goes whole, as it would be restored, and a project with its board. The entry leaves the Trash here at once; one sync then sends the',
        'deletion, and every other device deletes it at its next sync. Unreachable, the deletion waits on this device and',
        'is sent at the next `mosaic sync`. An item another device restored before the deletion reached the server comes',
        'back instead, and the command says so. An agent device is refused.',
        '',
        'Examples:',
        '  mosaic trash delete Ideas/Plan.md',
        '  mosaic trash delete Ideas/Plan.md --yes --json --no-input',
      ].join('\n'),
    )
    .action(async (given: string, options: { yes?: boolean }) => {
      const { input } = program.opts<{ input: boolean }>();
      output.result(
        await deleteFromTrash(services, warnOf, { entry: given, yes: options.yes, input }),
        formatTrashDeleted,
      );
    });

  trash
    .command('empty')
    .description('delete everything in the Trash permanently, on every device, then sync once (UC-52)')
    .option('--yes', 'empty it without asking; needed with --no-input or without a terminal')
    .addHelpText(
      'after',
      [
        '',
        'It asks first, at a terminal, saying how many entries go: a deleted item cannot be restored, on any device. An',
        'empty Trash asks nothing. Unreachable, the deletions wait on this device and are sent at the next `mosaic sync`.',
        'An agent device is refused.',
        '',
        'Examples:',
        '  mosaic trash empty',
        '  mosaic trash empty --yes --json --no-input',
      ].join('\n'),
    )
    .action(async (options: { yes?: boolean }) => {
      const { input } = program.opts<{ input: boolean }>();
      output.result(await emptyTrash(services, warnOf, { yes: options.yes, input }), formatTrashEmptied);
    });

  const vault = program.command('vault').description('the vault of the account this CLI is signed in to');

  vault
    .command('unlock')
    .description(
      "join the account's vault as a full device with the vault passphrase; its keys stay in the keychain, so it is asked once",
    )
    .option(
      '--passphrase-stdin',
      'read the vault passphrase from standard input; without it the passphrase is asked at a terminal, without echo',
    )
    .addHelpText(
      'after',
      [
        '',
        'Examples:',
        '  mosaic vault unlock',
        '  printf %s "$PASSPHRASE" | mosaic vault unlock --json --no-input --passphrase-stdin',
      ].join('\n'),
    )
    .action(async (options: Omit<UnlockVaultOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await unlockVault(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatUnlockVault);
    });

  vault
    .command('change-passphrase')
    .description(
      'change the vault passphrase from this unlocked device; every device keeps its keys, and a new device unlocks with the new one',
    )
    .option(
      '--passphrase-stdin',
      'read the current vault passphrase, then the new one, from standard input, one per line; without it they are asked at a terminal, without echo',
    )
    .addHelpText(
      'after',
      [
        '',
        'If you lose both the vault passphrase and the recovery key, nobody can open the vault again.',
        '',
        'Examples:',
        '  mosaic vault change-passphrase',
        '  printf \'%s\\n%s\\n\' "$CURRENT" "$NEW" | mosaic vault change-passphrase --json --no-input --passphrase-stdin',
      ].join('\n'),
    )
    .action(async (options: Omit<ChangePassphraseOptions, 'input' | 'limits'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await changePassphrase(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatChangePassphrase);
    });

  vault
    .command('recover')
    .description(
      'recover the vault with its recovery key when the passphrase is forgotten, and set a new passphrase; this device keeps its keys',
    )
    .option(
      '--passphrase-stdin',
      'read the recovery key, then the new vault passphrase, from standard input, one per line; without it they are asked at a terminal, without echo',
    )
    .addHelpText(
      'after',
      [
        '',
        'If you lose both the vault passphrase and the recovery key, nobody can open the vault again.',
        '',
        'Examples:',
        '  mosaic vault recover',
        '  printf \'%s\\n%s\\n\' "$RECOVERY_KEY" "$NEW" | mosaic vault recover --json --no-input --passphrase-stdin',
      ].join('\n'),
    )
    .action(async (options: Omit<RecoverVaultOptions, 'input' | 'limits'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await recoverVault(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatRecoverVault);
    });

  vault
    .command('upload-again')
    .description(
      'upload the vault again from this full device after the server deleted it, once a subscription accepts uploads again (UC-76)',
    )
    .option('--yes', 'upload without asking to confirm; needed with --no-input or without a terminal')
    .option(
      '--passphrase-stdin',
      'read the new vault passphrase from standard input; without it it is asked twice at a terminal, without echo',
    )
    .addHelpText(
      'after',
      [
        '',
        'The server deletes the vault 30 days after its subscription ended. This device holds it still, and uploads',
        'everything it holds:',
        '',
        UPLOAD_AGAIN_WARNING,
        '',
        'The first device to upload it wins; another one is refused (vault-uploaded-elsewhere) and syncs with it. Without',
        'a subscription it exits 8 (upload-again-subscription-required); a vault the server holds exits 8 too',
        '(vault-not-deleted).',
        '',
        'Examples:',
        '  mosaic vault upload-again',
        '  printf %s "$PASSPHRASE" | mosaic vault upload-again --yes --json --no-input --passphrase-stdin',
      ].join('\n'),
    )
    .action(async (options: Omit<UploadAgainOptions, 'input'>) => {
      const { input } = program.opts<{ input: boolean }>();
      const report = await uploadVaultAgain(services, { ...options, input }, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatUploadAgain);
    });

  const history = program
    .command('history')
    .description(
      "an item's history and a device's changes: listed, newest first, and undone on a full device (UC-69, FR-HI-02 to FR-HI-05)",
    );
  const historyListHelp = (what: string, examples: string[]) =>
    [
      '',
      `It syncs once first, so it lists what every device recorded; unreachable, as this device last synced it, a`,
      'warning saying so. Newest first, each entry shows the first 8 characters of its id, which `mosaic history undo`',
      'takes, when it was made, by which device (marked when an agent device, or removed), and each field it changed, old',
      'and new, in words, a Markdown text shortened. An entry undone says by which; an undo says which it undoes. The first',
      '--limit entries, 50 when absent; none older than a year is kept (FR-HI-05). An agent device reads the history of',
      `its projects' items. ${what}`,
      '',
      'With --json: {item or device, entries, more}, each entry {id, item {id, kind, name, reference, exists, inTrash},',
      'device {id, name, agent, removed, current}, at, action, undoing, changes [{field, label, old, new}], comment,',
      'undoes, undoneBy}, times in ISO 8601.',
      '',
      'Examples:',
      ...examples.map((example) => `  ${example}`),
    ].join('\n');
  const limitOption = ['--limit <n>', 'how many entries to show, newest first: 50 when absent'] as const;
  const listHistory = async (subject: HistorySubject, options: { limit?: string }) => {
    output.result(
      await itemHistory(services, warnOf, {
        subject,
        ...(options.limit === undefined ? {} : { limit: options.limit }),
      }),
      formatItemHistory,
    );
  };

  history
    .command('task')
    .description("list a task's history, newest first, after one sync (UC-69)")
    .argument('<task>', 'the task: its id or at least its first 8 characters, as `mosaic task list` shows it')
    .option(...limitOption)
    .addHelpText('after', historyListHelp('', ['mosaic history task 4f1c2a7e', 'mosaic history task 4f1c2a7e --json']))
    .action((given: string, options: { limit?: string }) => listHistory({ kind: 'task', task: given }, options));

  history
    .command('issue')
    .description("list an issue's history with its comments', newest first, after one sync (UC-69)")
    .argument('<issue>', 'the issue: its reference, as app#12, or its id or at least its first 8 characters')
    .option(...limitOption)
    .addHelpText(
      'after',
      historyListHelp("An issue's comments' entries are listed with its own, each saying which comment.", [
        'mosaic history issue app#12',
        'mosaic history issue app#12 --limit 100 --json',
      ]),
    )
    .action((given: string, options: { limit?: string }) => listHistory({ kind: 'issue', task: given }, options));

  history
    .command('milestone')
    .description("list a milestone's history, newest first, after one sync (UC-69)")
    .argument(...projectKeyArgument)
    .argument(...milestoneArgument)
    .option(...limitOption)
    .addHelpText(
      'after',
      historyListHelp('', ['mosaic history milestone app Beta', 'mosaic history milestone app Beta --json']),
    )
    .action((projectKey: string, given: string, options: { limit?: string }) =>
      listHistory({ kind: 'milestone', project: projectKey, milestone: given }, options),
    );

  history
    .command('project')
    .description("list a project's history: its name, key and deletion, newest first, after one sync (UC-69)")
    .argument('<project-key>', "the project's key")
    .option(...limitOption)
    .addHelpText('after', historyListHelp('', ['mosaic history project app', 'mosaic history project app --json']))
    .action((projectKey: string, options: { limit?: string }) =>
      listHistory({ kind: 'project', project: projectKey }, options),
    );

  history
    .command('view')
    .description("list a project view's history, newest first, after one sync (UC-69)")
    .argument('<project-key>', 'the key of the project it belongs to')
    .argument('<view>', 'the view: its name, ignoring case, or its id or at least its first 8 characters')
    .option(...limitOption)
    .addHelpText('after', historyListHelp('', ['mosaic history view app Board', 'mosaic history view app Plan --json']))
    .action((projectKey: string, given: string, options: { limit?: string }) =>
      listHistory({ kind: 'view', project: projectKey, view: given }, options),
    );

  history
    .command('device')
    .description("list a device's changes across the vault, newest first, each naming its item, after one sync (UC-69)")
    .argument(
      '<device>',
      'the device: its name, ignoring case, or its id or at least its first 8 characters, as `mosaic device list` shows it',
    )
    .option(...limitOption)
    .addHelpText(
      'after',
      historyListHelp(
        "Each entry names its item. Only the items this device holds keys for are listed: an agent device's changes in its projects, read from a full device, are all of them.",
        ['mosaic history device Laptop', 'mosaic history device 4f1c2a7e --json'],
      ),
    )
    .action(async (given: string, options: { limit?: string }) => {
      output.result(
        await deviceHistory(services, warnOf, {
          device: given,
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        }),
        formatDeviceHistory,
      );
    });

  history
    .command('undo')
    .description(
      'undo a change of the history on a full device, recorded as a change of its own, then sync once (UC-69)',
    )
    .argument('<entry-id>', 'the change: its id or at least its first 8 characters, as `mosaic history` lists it')
    .option(
      '--anyway',
      'restore the fields changed since the change too (AF-01); without it, the undo is refused naming them',
    )
    .option(
      '--project <issue-project-key>',
      'undoing the deletion of an issue or a milestone whose issue project is gone for good: the issue project it goes into',
    )
    .addOption(
      new Option(
        '--tasks <where>',
        "undoing a normal project's creation: its tasks moved to the Inbox, or deleted with it",
      ).choices(['inbox', 'trash']),
    )
    .option(
      '--issues <where>',
      "undoing an issue project's creation: its issues and milestones moved to another issue project, by its key, or `trash`",
    )
    .option(
      '--yes',
      'when the undo deletes the item, do it without asking; needed with --no-input or without a terminal',
    )
    .addHelpText(
      'after',
      [
        '',
        'It syncs once first, then makes the opposite change of every field the change made, through the item’s own path',
        '(its checks, its history, its sync), recorded as a change that names the one it undoes, which can be undone in',
        'turn; then it syncs once more to upload it. A field changed since the change is named with its value now and the',
        'value restored, and nothing is undone, exit 8 (`history-changed-since`), unless --anyway restores every field.',
        'Undoing a creation deletes the item, as its own deletion does (a task, an issue, a milestone or a project to the',
        'Trash), asked first at a terminal or passed with --yes; undoing a deletion restores it as `mosaic trash restore`',
        'does; a deleted comment is written back, an edited one gets its old text, a written one is deleted. A value the',
        'item no longer allows (a deleted milestone, a removed column, a title taken, a limit) is refused with the item’s',
        'own error, nothing saved. An agent device is refused, exit 8 (`agent-device-refused`): undoing is a full device’s.',
        'With --json: {undone, synced}, undone the entry as `mosaic history` lists it, its undoneBy naming the undo.',
        '',
        'Examples:',
        '  mosaic history undo 7a3915a8',
        '  mosaic history undo 7a3915a8 --anyway --json',
        '  mosaic history undo 33b86f55 --yes --tasks inbox',
      ].join('\n'),
    )
    .action(
      async (
        given: string,
        options: { anyway?: boolean; project?: string; tasks?: 'inbox' | 'trash'; issues?: string; yes?: boolean },
      ) => {
        const { input } = program.opts<{ input: boolean }>();
        output.result(
          await undoHistory(services, warnOf, {
            entry: given,
            ...(options.anyway === undefined ? {} : { anyway: options.anyway }),
            ...(options.project === undefined ? {} : { project: options.project }),
            ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
            ...(options.issues === undefined ? {} : { issues: options.issues }),
            ...(options.yes === undefined ? {} : { yes: options.yes }),
            input,
          }),
          formatHistoryUndone,
        );
      },
    );

  const session = program.command('session').description("this CLI's device session");

  session
    .command('renew')
    .description(
      'renew the device session now, as the commands do when they need to; keeps an idle CLI signed in when run on a schedule',
    )
    .addHelpText('after', ['', 'Examples:', '  mosaic session renew', '  mosaic session renew --json'].join('\n'))
    .action(async () => {
      const report = await renewSession(services, (code, message) => {
        output.warning(code, message);
      });
      output.result(report, formatRenewSession);
    });

  documented(program, []);
  program.hook('preAction', (_program, command) => {
    output.reading = COMMAND_DOCS[pathOf(command).join(' ')]?.read === true;
  });
  return program;
}

/** The words that run `command`, the CLI's own name left out: `['issue', 'comment', 'edit']`. */
function pathOf(command: Command): string[] {
  const path: string[] = [];
  let at = command;
  while (at.parent !== null) {
    path.unshift(at.name());
    at = at.parent;
  }
  return path;
}

/**
 * Adds to the help of `command` and of every command under it what it answers with --json and the error shape
 * (FR-CL-03, NFR-24), and examples to those that held none (UC-70 step 3).
 */
function documented(command: Command, path: string[]): void {
  const name = path.join(' ');
  const examples = MORE_EXAMPLES[name];
  if (examples !== undefined) {
    command.addHelpText('after', ['', 'Examples:', ...examples.map((example) => `  ${example}`)].join('\n'));
  }
  const doc = COMMAND_DOCS[name];
  if (doc !== undefined) {
    command.addHelpText('after', jsonHelp(doc));
  }
  for (const sub of command.commands) {
    documented(sub, [...path, sub.name()]);
  }
}

const HELP_WIDTH = 100;

function jsonHelp(doc: CommandDoc): string {
  return [
    '',
    'JSON (--json):',
    ...wrapped(doc.json),
    ...(doc.read === true
      ? [
          '  with "outOfDate": true when it answered from this device\'s data, the sync not having finished (a warning',
          '  on stderr says why), false otherwise.',
        ]
      : []),
    'On failure, on stderr, with a non-zero exit status:',
    '  {"error":{"code","message"}}, with "matches":[{"id","kind","title"}] when what was given names more than',
    '  one item.',
  ].join('\n');
}

/** A shape on lines of at most HELP_WIDTH characters, cut after a comma, each line after the first indented more. */
function wrapped(shape: string): string[] {
  const lines: string[] = [];
  let line = '';
  for (const part of shape.split(/(?<=,)/u)) {
    const indent = lines.length === 0 ? 2 : 4;
    if (line !== '' && indent + line.length + part.length > HELP_WIDTH) {
      lines.push(`${' '.repeat(indent)}${line}`);
      line = '';
    }
    line += part;
  }
  lines.push(`${' '.repeat(lines.length === 0 ? 2 : 4)}${line}`);
  return lines;
}

/**
 * `mosaic help <command> [<subcommand>…]`, said as `mosaic <command> [<subcommand>…] --help`: commander's own help
 * command takes one word, so `mosaic help issue comment` would print `issue`'s help.
 */
function helpSaid(argv: readonly string[]): readonly string[] {
  const end = argv.includes('--') ? argv.indexOf('--') : argv.length;
  const at = argv.findIndex((arg, index) => index < end && !arg.startsWith('-'));
  if (at < 0 || argv[at] !== 'help' || !argv.slice(at + 1, end).some((arg) => !arg.startsWith('-'))) {
    return argv;
  }
  return [...argv.slice(0, at), ...argv.slice(at + 1, end), '--help', ...argv.slice(end)];
}

/**
 * A command that needs a signed-in CLI, run where there is no vault (UC-54): with nothing answered yet, it says to run
 * `mosaic init`; with the vault kept on this computer, that it has no account.
 */
function withoutVault(error: unknown, services: Services): unknown {
  if (!(error instanceof MosaicError) || error.code !== 'not-signed-in') {
    return error;
  }
  if (services.keeping === null) {
    return new NoVaultError();
  }
  if (services.keeping.kind === 'folder') {
    return new KeptInFolderError('there is no account');
  }
  if (services.keeping.kind === 'dropbox') {
    return new KeptInDropboxError('there is no account');
  }
  return services.keeping.kind === 'device' ? new KeptOnThisComputerError('there is no account') : error;
}

/**
 * A project not found, on an agent device, which holds its own projects only: refused naming the rule, exit 8
 * (UC-70 AF-04, FR-CL-12). It cannot know whether the project exists, so it does not say it is not found.
 */
async function onAgentDevice(error: unknown, services: Services): Promise<unknown> {
  if (!(error instanceof MosaicError) || error.code !== 'project-not-found') {
    return error;
  }
  const { storage } = await services.chooseSecureStorage(() => undefined);
  if (
    storage === null ||
    (await new VaultKeyStore(storage).load()) !== null ||
    (await new AgentKeyStore(storage).load()) === null
  ) {
    return error;
  }
  return new AgentDeviceRefusedError(AGENT_NOT_ITS_PROJECT);
}

/** Runs the CLI on its arguments (without the executable and script) and answers its exit status. */
export async function run(argv: readonly string[], { services, streams }: RunOptions): Promise<number> {
  const output = new Output(streams, wantsJson(argv));
  const program = createProgram(services, output, streams);
  try {
    await program.parseAsync(helpSaid(argv), { from: 'user' });
    return EXIT_CODES.ok;
  } catch (error) {
    if (!(error instanceof CommanderError)) {
      return output.error(await onAgentDevice(withoutVault(error, services), services));
    }
    if (DONE.has(error.code) || (error.code === 'commander.help' && error.exitCode === 0)) {
      return EXIT_CODES.ok;
    }
    if (!output.json) {
      // commander already wrote the problem, or the usage when no command was given, on stderr.
      return EXIT_CODES.usage;
    }
    const message =
      error.code === 'commander.help'
        ? 'A command is needed: see mosaic --help.'
        : error.message.replace(/^error: /u, '');
    return output.error(new UsageError(message));
  }
}
