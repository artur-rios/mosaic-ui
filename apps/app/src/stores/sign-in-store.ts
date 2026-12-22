import {
  ChallengeExpiredError,
  CredentialsWrongError,
  SERVER_MESSAGES,
  SignInRefusedError,
  TooManyAttemptsError,
  TwoFactorCodeWrongError,
  type AccountsClient,
  type DeviceDescription,
  type DeviceKeys,
  type DeviceSession,
  type SignedIn,
  type SignInField,
  type TwoFactorMethod,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { DeviceIdentity } from '../platform/device';

/** Why the sign-in could not go on, in the terms the screen speaks. */
export type SignInProblem =
  /** UC-02 AF-02: the email or the password is wrong; AF-03 and AF-04 read the same. */
  | { kind: 'credentials-wrong' }
  /** AF-05: the challenge expired, so the sign-in starts again. */
  | { kind: 'challenge-expired' }
  /** AF-05: the code is wrong or was used; try again. */
  | { kind: 'code-wrong' }
  /** AF-07: wait, then try again. */
  | { kind: 'too-many-attempts'; retryAfterSeconds: number }
  /** AF-06: the server or Heimdall is unavailable; try later. */
  | { kind: 'unavailable' };

export type SignInFieldErrors = Partial<Record<SignInField, string>>;

export type SignInStatus =
  | { state: 'no-server' }
  /** Step 1: the email and the password. */
  | { state: 'credentials'; submitting: boolean; fieldErrors: SignInFieldErrors; problem: SignInProblem | null }
  /** AF-01: the code from the authenticator app or the email, or a recovery code. */
  | {
      state: 'challenge';
      methods: TwoFactorMethod[];
      submitting: boolean;
      fieldErrors: SignInFieldErrors;
      problem: SignInProblem | null;
      /** A new email code was asked for. */
      codeResent: boolean;
    }
  /** Step 4: the device is signed in; on to unlocking the vault (UC-10) or creating it (UC-09). */
  | { state: 'signed-in'; hasVault: boolean };

export interface Credentials {
  email: string;
  password: string;
  /** Sign in as the server's owner (UC-77): an explicit choice, carried to the challenge's answer too. */
  owner?: boolean;
}

export interface CodeAnswer {
  code: string;
  /** Whether `code` is one of the recovery codes rather than the app's or the email's. */
  recovery: boolean;
}

export interface SignInState {
  status: SignInStatus;
  /** Signs this device in (steps 1–4); settles once the status says how that went. */
  submit: (credentials: Credentials) => Promise<void>;
  /** Answers the challenge (AF-01); settles once the status says how that went. */
  verify: (answer: CodeAnswer) => Promise<void>;
  /** Asks for a new email code for the challenge (AF-01). */
  resend: () => Promise<void>;
  /** Leaves the challenge for the credentials. */
  restart: () => void;
}

export interface SignInStoreOptions {
  /** The configured server's account endpoints, or null when no server is configured. */
  accounts: (() => Pick<AccountsClient, 'signIn' | 'verifyTwoFactor' | 'resendTwoFactorCode'>) | null;
  /** This device's keys, made the first time they are asked for. */
  deviceKeys: () => Promise<Pick<DeviceKeys, 'encryptionPublicKey' | 'signingPublicKey'>>;
  /** Keeps the new device session in secure storage. */
  saveSession: (session: DeviceSession) => Promise<void>;
  device: DeviceIdentity;
}

const CREDENTIALS: Extract<SignInStatus, { state: 'credentials' }> = {
  state: 'credentials',
  submitting: false,
  fieldErrors: {},
  problem: null,
};

function problemOf(error: unknown): SignInProblem {
  if (error instanceof CredentialsWrongError) {
    return { kind: 'credentials-wrong' };
  }
  if (error instanceof TwoFactorCodeWrongError) {
    return { kind: 'code-wrong' };
  }
  if (error instanceof TooManyAttemptsError) {
    return { kind: 'too-many-attempts', retryAfterSeconds: error.retryAfterSeconds };
  }
  // Unavailable, timed out, a refused address, an answer outside the contract: all say "try later".
  return { kind: 'unavailable' };
}

/**
 * The sign-in screen's store (UC-02): signs this device in with an email and a password and its public keys,
 * answers Heimdall's two-factor challenge when it asks for one, and keeps the new session in secure storage. The
 * password goes to the server once and is never kept; the challenge is kept in memory only, for the length of the
 * sign-in.
 */
export function createSignInStore({
  accounts,
  deviceKeys,
  saveSession,
  device,
}: SignInStoreOptions): StoreApi<SignInState> {
  let challenge: { token: string; device: DeviceDescription; owner: boolean } | null = null;

  return createStore<SignInState>()((set, get) => {
    async function signedIn(result: SignedIn) {
      challenge = null;
      await saveSession(result.session);
      set({ status: { state: 'signed-in', hasVault: result.hasVault } });
    }

    function backToCredentials(problem: SignInProblem | null) {
      challenge = null;
      set({ status: { ...CREDENTIALS, problem } });
    }

    return {
      status: accounts === null ? { state: 'no-server' } : CREDENTIALS,

      async submit({ email, password, owner }) {
        const { status } = get();
        if (accounts === null || status.state !== 'credentials' || status.submitting) {
          return;
        }
        set({ status: { state: 'credentials', submitting: true, fieldErrors: {}, problem: null } });
        try {
          const keys = await deviceKeys();
          const description: DeviceDescription = {
            name: device.name,
            platform: device.platform,
            client: 'App',
            encryptionPublicKey: keys.encryptionPublicKey,
            signingPublicKey: keys.signingPublicKey,
          };
          const result = await accounts().signIn({
            email,
            password,
            device: description,
            ...(owner === true ? { owner: true } : {}),
          });
          if (result.kind === 'challenge') {
            challenge = { token: result.challengeToken, device: description, owner: owner === true };
            set({
              status: {
                state: 'challenge',
                methods: result.methods,
                submitting: false,
                fieldErrors: {},
                problem: null,
                codeResent: false,
              },
            });
            return;
          }
          await signedIn(result);
        } catch (error) {
          if (error instanceof SignInRefusedError) {
            set({ status: { ...CREDENTIALS, fieldErrors: { ...error.fields } } });
          } else {
            set({ status: { ...CREDENTIALS, problem: problemOf(error) } });
          }
        }
      },

      async verify({ code, recovery }) {
        const { status } = get();
        if (accounts === null || challenge === null || status.state !== 'challenge' || status.submitting) {
          return;
        }
        // An app or email code is read without the spaces it is often shown with; a recovery code as typed.
        const value = recovery ? code.trim() : code.replace(/\s+/gu, '');
        if (value === '') {
          set({ status: { ...status, fieldErrors: { code: SERVER_MESSAGES.codeRequired }, problem: null } });
          return;
        }
        set({ status: { ...status, submitting: true, fieldErrors: {}, problem: null, codeResent: false } });
        try {
          await signedIn(
            await accounts().verifyTwoFactor({
              challengeToken: challenge.token,
              ...(recovery ? { recoveryCode: value } : { code: value }),
              device: challenge.device,
              ...(challenge.owner ? { owner: true } : {}),
            }),
          );
        } catch (error) {
          if (error instanceof ChallengeExpiredError) {
            backToCredentials({ kind: 'challenge-expired' });
          } else if (error instanceof CredentialsWrongError) {
            backToCredentials({ kind: 'credentials-wrong' });
          } else if (error instanceof SignInRefusedError) {
            set({ status: { ...status, submitting: false, fieldErrors: { ...error.fields }, problem: null } });
          } else {
            set({ status: { ...status, submitting: false, fieldErrors: {}, problem: problemOf(error) } });
          }
        }
      },

      async resend() {
        const { status } = get();
        if (accounts === null || challenge === null || status.state !== 'challenge' || status.submitting) {
          return;
        }
        try {
          await accounts().resendTwoFactorCode(challenge.token);
          set({ status: { ...status, problem: null, codeResent: true } });
        } catch (error) {
          if (error instanceof ChallengeExpiredError) {
            backToCredentials({ kind: 'challenge-expired' });
          } else {
            set({ status: { ...status, problem: problemOf(error), codeResent: false } });
          }
        }
      },

      restart() {
        if (accounts !== null) {
          backToCredentials(null);
        }
      },
    };
  });
}
