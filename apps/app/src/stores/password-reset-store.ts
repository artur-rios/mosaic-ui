import {
  PasswordResetRefusedError,
  ResetLinkUnusableError,
  TooManyAttemptsError,
  type AccountsClient,
  type PasswordResetField,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** Why asking for a link or setting the password could not go on, in the terms the screens speak. */
export type PasswordResetProblem =
  /** UC-04 AF-04: wait, then try again. */
  | { kind: 'too-many-attempts'; retryAfterSeconds: number }
  /** AF-03: the server or Heimdall is unavailable; try later. */
  | { kind: 'unavailable' };

export type PasswordResetFieldErrors = Partial<Record<PasswordResetField, string>>;

interface FormStatus {
  state: 'form';
  submitting: boolean;
  fieldErrors: PasswordResetFieldErrors;
  problem: PasswordResetProblem | null;
}

/** Steps 1–2: asking for the email with the link. */
export type RecoveryStatus =
  | { state: 'no-server' }
  | FormStatus
  /** The server answered, as it does whether or not the address has an account: a link may be on its way. */
  | { state: 'requested'; owner?: true };

/** Steps 3–5: the link's page, where the new password is chosen. */
export type ResetStatus =
  | { state: 'no-server' }
  | FormStatus
  /** AF-01: the link's token is missing, unknown, used or expired; a new link is asked for. */
  | { state: 'link-unusable' }
  /** Step 5: the password changed, and the vault passphrase did not. */
  | { state: 'changed' };

export interface PasswordResetState {
  recovery: RecoveryStatus;
  reset: ResetStatus;
  /** Shows the email form afresh, for a new request. */
  openRecovery: () => void;
  /** Asks for an email with a link (steps 1–2); settles once `recovery` says how that went. */
  /** With `owner`, the server's owner asks (UC-77): Heimdall emails a link to its own reset page. */
  request: (email: string, options?: { owner?: boolean }) => Promise<void>;
  /** Opens the link's page with the token it carries (step 3), or says the link does not work without one. */
  openLink: (token: string | null) => void;
  /** Sets the new password with the link's token (step 4); settles once `reset` says how that went. */
  submit: (newPassword: string) => Promise<void>;
}

export interface PasswordResetStoreOptions {
  /** The configured server's account endpoints, or null when no server is configured. */
  accounts: (() => Pick<AccountsClient, 'requestPasswordReset' | 'resetPassword'>) | null;
}

const FORM: FormStatus = { state: 'form', submitting: false, fieldErrors: {}, problem: null };

function problemOf(error: unknown): PasswordResetProblem {
  if (error instanceof TooManyAttemptsError) {
    return { kind: 'too-many-attempts', retryAfterSeconds: error.retryAfterSeconds };
  }
  // Unavailable, timed out, a refused address, an answer outside the contract: all say "try later".
  return { kind: 'unavailable' };
}

/**
 * The password-reset screens' store (UC-04): asks the server to email a link to reset a forgotten password, then, on
 * the page the link opens, sets the new password with the link's token. The token is kept in memory only, for the
 * length of the page; the password goes to the server once and is never kept. Only the identity's password
 * changes: the vault, its keys and its passphrase are untouched.
 */
export function createPasswordResetStore({ accounts }: PasswordResetStoreOptions): StoreApi<PasswordResetState> {
  let token: string | null = null;
  const initial = accounts === null ? ({ state: 'no-server' } as const) : FORM;

  return createStore<PasswordResetState>()((set, get) => ({
    recovery: initial,
    reset: initial,

    openRecovery() {
      if (accounts !== null) {
        set({ recovery: FORM });
      }
    },

    async request(email, options = {}) {
      const { recovery } = get();
      if (accounts === null || recovery.state !== 'form' || recovery.submitting) {
        return;
      }
      set({ recovery: { ...FORM, submitting: true } });
      try {
        if (options.owner === true) {
          await accounts().requestPasswordReset(email.trim(), { owner: true });
          set({ recovery: { state: 'requested', owner: true } });
        } else {
          await accounts().requestPasswordReset(email.trim());
          set({ recovery: { state: 'requested' } });
        }
      } catch (error) {
        if (error instanceof PasswordResetRefusedError) {
          set({ recovery: { ...FORM, fieldErrors: { ...error.fields } } });
        } else {
          set({ recovery: { ...FORM, problem: problemOf(error) } });
        }
      }
    },

    openLink(linkToken) {
      if (accounts === null) {
        return;
      }
      const trimmed = linkToken?.trim() ?? '';
      token = trimmed === '' ? null : trimmed;
      set({ reset: token === null ? { state: 'link-unusable' } : FORM });
    },

    async submit(newPassword) {
      const { reset } = get();
      if (accounts === null || token === null || reset.state !== 'form' || reset.submitting) {
        return;
      }
      set({ reset: { ...FORM, submitting: true } });
      try {
        await accounts().resetPassword(token, newPassword);
        token = null;
        set({ reset: { state: 'changed' } });
      } catch (error) {
        if (error instanceof ResetLinkUnusableError) {
          token = null;
          set({ reset: { state: 'link-unusable' } });
        } else if (error instanceof PasswordResetRefusedError) {
          set({ reset: { ...FORM, fieldErrors: { ...error.fields } } });
        } else {
          set({ reset: { ...FORM, problem: problemOf(error) } });
        }
      }
    },
  }));
}
