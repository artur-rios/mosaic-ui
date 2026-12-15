import type { TwoFactorChallenge } from '../accounts/accounts-client';
import { TooManyAttemptsError } from '../accounts/errors';
import { MosaicError } from '../errors';
import { RemoteBadResponseError, RemoteUnavailableError } from '../remotes/errors';
import { ServerClient, type Exchange } from '../remotes/server/server-client';
import type { PlanName } from './plans';
import { parseSubscriptionView, type SubscriptionView } from './subscription';

// The server's owner grants a plan for free, and removes it (UC-77, FR-BL-11): `POST /api/admin/grants` and
// `POST /api/admin/grants/removal`, from the owner's full device. Each request carries the owner's password, or the
// answer to its challenge, which the server checks with Heimdall every time: the device's session alone grants nothing.

/** The owner's re-authentication on each request: the password, or the answer to the challenge it was answered with. */
export type OwnerReauthentication =
  { password: string } | { challengeToken: string; code?: string; recoveryCode?: string };

/** What a grant took the place of: nothing, a grant, or a paid subscription that ended. */
export type GrantReplacement = 'None' | 'Grant' | 'Subscription';

const REPLACEMENTS: readonly GrantReplacement[] = ['None', 'Grant', 'Subscription'];

/** A plan granted (UC-77 step 2): the account's subscription now, and what the grant replaced. */
export interface PlanGranted {
  kind: 'granted';
  subscription: SubscriptionView | null;
  replaced: GrantReplacement;
}

/** A grant removed (UC-77 step 4): the account's subscription, ended, and when the server deletes its vault. */
export interface GrantRemoved {
  kind: 'removed';
  subscription: SubscriptionView | null;
  vaultDeletesAt: string | null;
}

/** Why the server refuses a grant or its removal, as `data.refusal.code` names it. */
export type GrantRefusal =
  | 'payments-disabled'
  | 'agent-device-refused'
  | 'not-owner'
  | 'credentials-wrong'
  | 'code-wrong'
  | 'challenge-expired'
  | 'account-not-found'
  | 'email-ambiguous'
  | 'paid-subscription-live'
  | 'no-grant'
  | 'paddle-unavailable'
  | 'grant-unavailable'
  | 'plan-invalid'
  | 'grant-end-past'
  | 'email-invalid'
  | 'reauthentication-invalid';

const REFUSALS: readonly GrantRefusal[] = [
  'payments-disabled',
  'agent-device-refused',
  'not-owner',
  'credentials-wrong',
  'code-wrong',
  'challenge-expired',
  'account-not-found',
  'email-ambiguous',
  'paid-subscription-live',
  'no-grant',
  'paddle-unavailable',
  'grant-unavailable',
  'plan-invalid',
  'grant-end-past',
  'email-invalid',
  'reauthentication-invalid',
];

/** What a refusal means, when the server's answer says nothing more. */
const REFUSAL_TEXT: Readonly<Record<GrantRefusal, string>> = {
  'payments-disabled': 'This server takes no payments, so there are no plans to grant.',
  'agent-device-refused': 'An agent device cannot grant plans. Use a full device.',
  'not-owner': "Only the server's owner grants plans. Nothing changed.",
  'credentials-wrong': 'The password is wrong. Nothing changed.',
  'code-wrong': 'The code is wrong or was already used. Nothing changed.',
  'challenge-expired': 'This confirmation has expired: send the password again. Nothing changed.',
  'account-not-found': 'No account has this email.',
  'email-ambiguous': 'More than one account has this email. Nothing changed.',
  'paid-subscription-live':
    'The account pays for a plan through Paddle: it must be cancelled, and its period paid end, before a plan can be granted.',
  'no-grant': 'The account has no grant to remove.',
  'paddle-unavailable': 'Paddle cannot be reached now. Nothing changed. Try again later.',
  'grant-unavailable': 'Plans cannot be granted right now. Nothing changed. Try again later.',
  'plan-invalid': 'The plan is not one this server sells.',
  'grant-end-past': "The grant's end must be in the future.",
  'email-invalid': 'Enter the email of the account to grant a plan to.',
  'reauthentication-invalid': "Enter the owner's password, or the code of its challenge.",
};

/** The refusals that leave everything as it was because Heimdall, Paddle or the server cannot be reached now. */
export const GRANT_UNAVAILABLE: readonly GrantRefusal[] = ['paddle-unavailable', 'grant-unavailable'];

/** The server refused a grant or its removal (UC-77), saying why; `code` is the refusal. */
export class GrantRefusedError extends MosaicError {
  declare readonly code: GrantRefusal;

  constructor(code: GrantRefusal, message?: string) {
    super(code, message ?? REFUSAL_TEXT[code]);
  }
}

function record(json: unknown, what: string): Record<string, unknown> {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new TypeError(`The answer has no ${what}.`);
  }
  return json as Record<string, unknown>;
}

function dataOf(json: unknown): Record<string, unknown> {
  return record(record(json, 'answer').data, 'data');
}

/** The challenge the password was answered with, when the answer is one. */
function challengeOf(data: Record<string, unknown>): TwoFactorChallenge | null {
  if (data.requiresTwoFactor !== true) {
    return null;
  }
  const { challengeToken } = data;
  if (typeof challengeToken !== 'string' || challengeToken === '') {
    throw new TypeError('The answer has no challenge.');
  }
  const methods = Array.isArray(data.twoFactorMethods) ? (data.twoFactorMethods as unknown[]) : [];
  return {
    kind: 'challenge',
    challengeToken,
    methods: (['App', 'Email'] as const).filter((method) => methods.includes(method)),
  };
}

function parseGranted(json: unknown): PlanGranted | TwoFactorChallenge {
  const data = dataOf(json);
  const challenge = challengeOf(data);
  if (challenge !== null) {
    return challenge;
  }
  const { replaced } = data;
  if (typeof replaced !== 'string' || !REPLACEMENTS.includes(replaced as GrantReplacement)) {
    throw new TypeError('The answer does not say what the grant replaced.');
  }
  return {
    kind: 'granted',
    subscription: parseSubscriptionView(data.subscription),
    replaced: replaced as GrantReplacement,
  };
}

function parseRemoved(json: unknown): GrantRemoved | TwoFactorChallenge {
  const data = dataOf(json);
  const challenge = challengeOf(data);
  if (challenge !== null) {
    return challenge;
  }
  const { vaultDeletesAt } = data;
  if (vaultDeletesAt !== null && vaultDeletesAt !== undefined && typeof vaultDeletesAt !== 'string') {
    throw new TypeError("The answer's vaultDeletesAt is not text.");
  }
  return {
    kind: 'removed',
    subscription: parseSubscriptionView(data.subscription),
    vaultDeletesAt: vaultDeletesAt ?? null,
  };
}

/** The refusal `answer` carries in `data.refusal`, if it names one the apps know, in the server's words. */
function grantRefusal(answer: Exchange): GrantRefusedError | null {
  try {
    const json: unknown = JSON.parse(new TextDecoder().decode(answer.body));
    const code = record(dataOf(json).refusal, 'refusal').code;
    if (typeof code !== 'string' || !REFUSALS.includes(code as GrantRefusal)) {
      return null;
    }
    const said = ServerClient.refusal(answer).serverErrors[0];
    return new GrantRefusedError(code as GrantRefusal, said);
  } catch {
    return null;
  }
}

function reauthenticationBody(reauth: OwnerReauthentication): Record<string, string | null> {
  if ('password' in reauth) {
    return { password: reauth.password };
  }
  return {
    challengeToken: reauth.challengeToken,
    code: reauth.code ?? null,
    recoveryCode: reauth.recoveryCode ?? null,
  };
}

/**
 * The owner's grants (UC-77) on the server, with the device's session. A refusal is GrantRefusedError naming its code;
 * too many attempts TooManyAttemptsError; a server that cannot be reached RemoteUnavailableError.
 */
export class GrantsClient {
  constructor(private readonly client: ServerClient) {}

  /**
   * `POST /api/admin/grants`: grants the account `email` names `plan` until `endsAt` (an ISO instant), or with no end
   * for null. With a password, the answer may be the challenge to send back with its code.
   */
  grant(
    email: string,
    plan: PlanName,
    endsAt: string | null,
    reauth: OwnerReauthentication,
  ): Promise<PlanGranted | TwoFactorChallenge> {
    return this.send('api/admin/grants', { email, plan, endsAt, ...reauthenticationBody(reauth) }, parseGranted);
  }

  /** `POST /api/admin/grants/removal`: ends the grant of the account `email` names now, as any subscription ends. */
  removeGrant(email: string, reauth: OwnerReauthentication): Promise<GrantRemoved | TwoFactorChallenge> {
    return this.send('api/admin/grants/removal', { email, ...reauthenticationBody(reauth) }, parseRemoved);
  }

  private async send<T>(path: string, body: Record<string, unknown>, parse: (json: unknown) => T): Promise<T> {
    const answer = await this.client.exchange('POST', path, {
      body: new TextEncoder().encode(JSON.stringify(body)),
      contentType: 'application/json',
      serverErrors: 'answer',
    });
    if (answer.status === 200) {
      try {
        return parse(JSON.parse(new TextDecoder().decode(answer.body)));
      } catch (error) {
        throw new RemoteBadResponseError({ cause: error });
      }
    }
    const refusal = grantRefusal(answer);
    if (refusal !== null) {
      throw refusal;
    }
    if (answer.status === 404) {
      throw new GrantRefusedError('payments-disabled');
    }
    if (answer.status >= 500) {
      throw new RemoteUnavailableError();
    }
    const refused = ServerClient.refusal(answer);
    if (answer.status === 429) {
      throw new TooManyAttemptsError(refused.retryAfterSeconds ?? 60);
    }
    throw refused;
  }
}
