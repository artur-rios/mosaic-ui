import {
  AlreadyRegisteredError,
  InvitationUnusableError,
  RegistrationRefusedError,
  TooManyAttemptsError,
  type AccountsClient,
  type DeviceKeys,
  type DeviceSession,
  type RegistrationField,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { DeviceIdentity } from '../platform/device';

/** Why the invitation check or the registration could not go on, in the terms the screen speaks. */
export type RegistrationProblem =
  /** UC-01 AF-03: sign in instead. */
  | { kind: 'already-registered' }
  /** UC-01 AF-05: wait, then try again. */
  | { kind: 'too-many-attempts'; retryAfterSeconds: number }
  /** UC-01 AF-04: the server or Heimdall is unavailable; try later. */
  | { kind: 'unavailable' };

export type FieldErrors = Partial<Record<RegistrationField, string>>;

export type RegistrationStatus =
  | { state: 'no-server' }
  | { state: 'checking' }
  /** UC-01 AF-01: invalid, used, revoked or expired; no form is offered. */
  | { state: 'invitation-unusable' }
  | { state: 'check-failed'; problem: RegistrationProblem }
  | { state: 'form'; submitting: boolean; fieldErrors: FieldErrors; problem: RegistrationProblem | null }
  /** The account exists and this device is signed in: on to creating the vault (UC-09). */
  | { state: 'registered' };

export interface RegistrationForm {
  name: string;
  email: string;
  password: string;
  /** UC-01 AF-06: nothing is sent until the privacy notice is accepted. */
  privacyNoticeAccepted: boolean;
}

export interface RegistrationState {
  status: RegistrationStatus;
  /** Checks the invitation link's code (UC-01 steps 1–2); settles once the status says how that went. */
  check: (code: string | null) => Promise<void>;
  /** Registers with the checked code and signs this device in (steps 3–6); settles once the status says. */
  submit: (form: RegistrationForm) => Promise<void>;
}

export interface RegistrationStoreOptions {
  /** The configured server's account endpoints, or null when no server is configured. */
  accounts: (() => Pick<AccountsClient, 'checkInvitation' | 'register'>) | null;
  /** This device's keys, made the first time they are asked for. */
  deviceKeys: () => Promise<Pick<DeviceKeys, 'encryptionPublicKey' | 'signingPublicKey'>>;
  /** Keeps the new device session in secure storage. */
  saveSession: (session: DeviceSession) => Promise<void>;
  device: DeviceIdentity;
}

function problemOf(error: unknown): RegistrationProblem {
  if (error instanceof TooManyAttemptsError) {
    return { kind: 'too-many-attempts', retryAfterSeconds: error.retryAfterSeconds };
  }
  if (error instanceof AlreadyRegisteredError) {
    return { kind: 'already-registered' };
  }
  // Unavailable, timed out, a refused address, an answer outside the contract: all say "try later".
  return { kind: 'unavailable' };
}

/**
 * The invitation screen's store (UC-01): checks the link's code, then registers with it and signs this device in
 * with its public keys, keeping the new session in secure storage. The password goes to the server once and is
 * never kept, here or anywhere.
 */
export function createRegistrationStore({
  accounts,
  deviceKeys,
  saveSession,
  device,
}: RegistrationStoreOptions): StoreApi<RegistrationState> {
  let checkedCode: string | null = null;

  return createStore<RegistrationState>()((set, get) => ({
    status: { state: 'checking' },

    async check(code) {
      checkedCode = null;
      if (accounts === null) {
        set({ status: { state: 'no-server' } });
        return;
      }
      const trimmed = code?.trim() ?? '';
      if (trimmed === '') {
        set({ status: { state: 'invitation-unusable' } });
        return;
      }
      set({ status: { state: 'checking' } });
      try {
        if (!(await accounts().checkInvitation(trimmed))) {
          set({ status: { state: 'invitation-unusable' } });
          return;
        }
        checkedCode = trimmed;
        set({ status: { state: 'form', submitting: false, fieldErrors: {}, problem: null } });
      } catch (error) {
        set({ status: { state: 'check-failed', problem: problemOf(error) } });
      }
    },

    async submit(form) {
      const { status } = get();
      if (accounts === null || checkedCode === null || status.state !== 'form' || status.submitting) {
        return;
      }
      if (!form.privacyNoticeAccepted) {
        return;
      }
      set({ status: { state: 'form', submitting: true, fieldErrors: {}, problem: null } });
      try {
        const keys = await deviceKeys();
        const session = await accounts().register({
          invitationCode: checkedCode,
          name: form.name,
          email: form.email,
          password: form.password,
          device: {
            name: device.name,
            platform: device.platform,
            client: 'App',
            encryptionPublicKey: keys.encryptionPublicKey,
            signingPublicKey: keys.signingPublicKey,
          },
        });
        await saveSession(session);
        set({ status: { state: 'registered' } });
      } catch (error) {
        if (error instanceof InvitationUnusableError) {
          checkedCode = null;
          set({ status: { state: 'invitation-unusable' } });
        } else if (error instanceof RegistrationRefusedError) {
          set({ status: { state: 'form', submitting: false, fieldErrors: { ...error.fields }, problem: null } });
        } else {
          set({ status: { state: 'form', submitting: false, fieldErrors: {}, problem: problemOf(error) } });
        }
      }
    },
  }));
}
