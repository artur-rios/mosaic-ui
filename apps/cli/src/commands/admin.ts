import {
  GrantRefusedError,
  MosaicError,
  PLAN_LABELS,
  PLAN_NAMES,
  type GrantReplacement,
  type OwnerReauthentication,
  type PlanName,
  type SubscriptionView,
  type TwoFactorChallenge,
} from '@mosaic/core';

import { UsageError } from '../output';
import { SERVER_URL_OVERRIDE, type Services } from '../services';
import { requireServerKeeping } from './keeping';
import { openDeviceSessions } from './session';
import { passwordFrom } from './sign-in';
import { planOf } from './subscribe';

type Warn = (code: string, message: string) => void;

/** `mosaic admin grant`'s options, as commander parses them. */
export interface GrantOptions {
  /** The plan as typed: `sync`, `sync-plus` or `syncplus`, `sync-pro` or `syncpro`, any case. */
  plan?: string;
  /** The day the grant ends, `YYYY-MM-DD`, or an ISO instant; none for a grant with no end. */
  until?: string;
  /** Remove the account's grant instead: it ends now. */
  remove?: boolean;
  /** Read the owner's password from standard input. */
  passwordStdin?: boolean;
  code?: string;
  recoveryCode?: string;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/**
 * `mosaic admin grant --json`'s shape: kept within a major version (NFR-24). The server, the email, and what was done:
 * a plan granted, with its end and what it replaced, or a grant removed, with when the server deletes the vault.
 * Nothing secret is in it.
 */
export type GrantReport =
  | {
      server: string;
      email: string;
      granted: true;
      plan: PlanName;
      endsAt: string | null;
      replaced: GrantReplacement;
      subscription: SubscriptionView | null;
    }
  | {
      server: string;
      email: string;
      removed: true;
      vaultDeletesAt: string | null;
      subscription: SubscriptionView | null;
    };

/** How many codes may be typed at one challenge before the command gives up. */
const CODE_ATTEMPTS = 3;

/** An app or email code is read without the spaces it is often shown with; anything not digits is a recovery code. */
function readCode(typed: string): { code: string } | { recoveryCode: string } {
  const digits = typed.replace(/\s+/gu, '');
  return /^\d+$/u.test(digits) ? { code: digits } : { recoveryCode: typed.trim() };
}

/**
 * The end a grant is given: a day (`2099-12-31`) is granted through its last second in UTC, and an instant with a
 * time zone as written. The server refuses an end that is not in the future.
 */
export function grantEnd(typed: string): string {
  const value = typed.trim();
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    const end = new Date(`${value}T23:59:59Z`);
    if (!Number.isNaN(end.getTime()) && end.toISOString().startsWith(value)) {
      return end.toISOString();
    }
  } else if (/^\d{4}-\d{2}-\d{2}T.+(Z|[+-]\d{2}:\d{2})$/u.test(value) && !Number.isNaN(new Date(value).getTime())) {
    return new Date(value).toISOString();
  }
  throw new UsageError(`--until takes a day, such as 2099-12-31, or an instant with its time zone: not "${typed}".`);
}

function checkOptions(options: GrantOptions): PlanName | null {
  if (options.code !== undefined && options.recoveryCode !== undefined) {
    throw new UsageError('Pass --code or --recovery-code, not both.');
  }
  if (options.remove === true) {
    if (options.plan !== undefined || options.until !== undefined) {
      throw new UsageError('Pass --remove without --plan or --until: removing a grant ends it now.');
    }
    return null;
  }
  if (options.plan === undefined) {
    throw new UsageError('Pass --plan sync, sync-plus or sync-pro, or --remove.');
  }
  const plan = planOf(options.plan);
  if (plan === null) {
    throw new UsageError(
      `There is no plan "${options.plan}": choose ${PLAN_NAMES.map((name) => PLAN_LABELS[name]).join(', ')}.`,
    );
  }
  return plan;
}

type Ask = (question: string, options?: { hidden?: boolean }) => Promise<string>;

async function password(services: Services, options: GrantOptions, ask: Ask | null): Promise<string> {
  let typed = '';
  if (options.passwordStdin === true) {
    typed = passwordFrom(await services.terminal.readStdin());
  } else if (ask !== null) {
    typed = await ask("The owner's password: ", { hidden: true });
  }
  if (typed === '') {
    throw new UsageError("The owner's password is missing: pass it on standard input with --password-stdin.");
  }
  return typed;
}

/** The password's challenge, answered with the code given, or typed at the terminal; a wrong one may be typed again. */
async function answerChallenge<T>(
  send: (reauth: OwnerReauthentication) => Promise<T | TwoFactorChallenge>,
  challenge: TwoFactorChallenge,
  options: GrantOptions,
  ask: Ask | null,
  warn: Warn,
): Promise<T | TwoFactorChallenge> {
  const { challengeToken } = challenge;
  if (options.code !== undefined) {
    return send({ challengeToken, code: options.code.replace(/\s+/gu, '') });
  }
  if (options.recoveryCode !== undefined) {
    return send({ challengeToken, recoveryCode: options.recoveryCode.trim() });
  }
  if (ask === null) {
    throw new UsageError(
      "The owner's identity asks for a second factor: pass --code with the code from the authenticator app or email, or --recovery-code.",
    );
  }
  const question = challenge.methods.includes('Email')
    ? 'Code from the authenticator app or email, or a recovery code: '
    : 'Code from the authenticator app, or a recovery code: ';
  for (let attempt = 1; ;) {
    const typed = await ask(question);
    if (typed.trim() === '') {
      continue;
    }
    try {
      return await send({ challengeToken, ...readCode(typed) });
    } catch (error) {
      if (!(error instanceof GrantRefusedError) || error.code !== 'code-wrong' || attempt >= CODE_ATTEMPTS) {
        throw error;
      }
      attempt += 1;
      warn(error.code, `${error.message} Try again.`);
    }
  }
}

/** Sends with the password, then answers its challenge when there is one. */
async function reauthenticated<T extends { kind: string }>(
  services: Services,
  options: GrantOptions,
  warn: Warn,
  send: (reauth: OwnerReauthentication) => Promise<T | TwoFactorChallenge>,
): Promise<T> {
  const ask = options.input && services.terminal.interactive ? services.terminal.ask.bind(services.terminal) : null;
  const first = await send({ password: await password(services, options, ask) });
  if (first.kind !== 'challenge') {
    return first as T;
  }
  // Standard input is spent once the password came from it: a code has to come with the command.
  const answered = await answerChallenge(
    send,
    first as TwoFactorChallenge,
    options,
    options.passwordStdin === true ? null : ask,
    warn,
  );
  if (answered.kind === 'challenge') {
    throw new MosaicError('remote-bad-response', 'The server asked for a second factor again.');
  }
  return answered as T;
}

/**
 * `mosaic admin grant <email> --plan <plan> [--until <day>]` (UC-77): the server's owner, signed in with
 * `mosaic sign-in --owner`, grants the account the email names a plan, until the day or with no end; `--remove` ends
 * its grant now. Every request carries the owner's password, asked without echo or read from standard input, and its
 * code when the identity asks for one: the server checks it with Heimdall each time, and keeps nothing. Refusals name
 * their code: not-owner, account-not-found, paid-subscription-live, no-grant and the others GrantRefusedError lists.
 */
export async function adminGrant(
  services: Services,
  email: string,
  options: GrantOptions,
  warn: Warn,
): Promise<GrantReport> {
  const plan = checkOptions(options);
  const endsAt = options.until === undefined ? null : grantEnd(options.until);
  const target = email.trim();
  if (target === '') {
    throw new UsageError('Name the account by its email: mosaic admin grant <email> --plan <plan>.');
  }
  requireServerKeeping(services, 'there is no server to grant a plan on');
  const { grants: grantsOf, serverUrl } = services;
  if (grantsOf === null || serverUrl === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to grant a plan on: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const grants = grantsOf(await openDeviceSessions(services, warn));
  if (plan === null) {
    const removed = await reauthenticated(services, options, warn, (reauth) => grants.removeGrant(target, reauth));
    return {
      server: serverUrl,
      email: target,
      removed: true,
      vaultDeletesAt: removed.vaultDeletesAt,
      subscription: removed.subscription,
    };
  }
  const granted = await reauthenticated(services, options, warn, (reauth) =>
    grants.grant(target, plan, endsAt, reauth),
  );
  return {
    server: serverUrl,
    email: target,
    granted: true,
    plan,
    endsAt,
    replaced: granted.replaced,
    subscription: granted.subscription,
  };
}

/** A date the server sent, as the day it falls on, in UTC. */
function dayText(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString().slice(0, 10);
}

const REPLACED_TEXT: Readonly<Record<GrantReplacement, string>> = {
  None: '',
  Grant: ' It replaces the grant the account had.',
  Subscription: ' It takes the place of the paid subscription that ended.',
};

export function formatAdminGrant(report: GrantReport): string {
  if ('removed' in report) {
    return [
      `The grant of ${report.email} was removed: its subscription ended, and syncing stopped.`,
      report.vaultDeletesAt === null
        ? 'The server deletes its copy of the vault after the retention.'
        : `The server deletes its copy of the vault on ${dayText(report.vaultDeletesAt)}.`,
    ].join('\n');
  }
  const until = report.endsAt === null ? 'with no end' : `until ${dayText(report.endsAt)}`;
  return `${report.email} has ${PLAN_LABELS[report.plan]}, granted ${until}.${REPLACED_TEXT[report.replaced]} Its devices were told.`;
}
