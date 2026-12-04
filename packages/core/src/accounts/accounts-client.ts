import { toBase64 } from '../encoding';
import { RemoteRefusedError } from '../remotes/errors';
import type { ServerClient } from '../remotes/server/server-client';
import {
  AlreadyRegisteredError,
  InvitationUnusableError,
  RegistrationRefusedError,
  TooManyAttemptsError,
} from './errors';
import { FIELD_MESSAGES, SERVER_MESSAGES, type RegistrationField } from './server-messages';

/** Where a device runs, in the server's words. */
export type DevicePlatform = 'Android' | 'Linux' | 'Windows' | 'Web';

/** Which of Mosaic's clients a device is. */
export type DeviceClient = 'App' | 'Cli';

/** What a device says about itself when it signs in (FR-AC-09): the private halves of its keys never leave it. */
export interface DeviceDescription {
  /** Shown in the device list; empty lets the server name it after its platform. */
  name: string;
  platform: DevicePlatform;
  client: DeviceClient;
  /** The X25519 public key, 32 bytes. */
  encryptionPublicKey: Uint8Array;
  /** The Ed25519 public key, 32 bytes. */
  signingPublicKey: Uint8Array;
}

export interface Registration {
  invitationCode: string;
  name: string;
  email: string;
  password: string;
  device: DeviceDescription;
}

/**
 * A device session (FR-AC-09): the short-lived access token every request carries, and the single-use renewal
 * token that gets the next one. Both are secrets: kept in secure storage, never logged.
 */
export interface DeviceSession {
  accountId: string;
  deviceId: string;
  accessToken: string;
  accessTokenExpiresAt: string;
  renewalToken: string;
  renewalTokenExpiresAt: string;
}

/** How long to wait when the server refused for too many attempts without saying. */
export const DEFAULT_RETRY_AFTER_SECONDS = 60;

function record(json: unknown): Record<string, unknown> {
  if (typeof json !== 'object' || json === null) {
    throw new TypeError('The answer is not an object.');
  }
  return json as Record<string, unknown>;
}

function text(object: Record<string, unknown>, name: string): string {
  const value = object[name];
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`The answer has no ${name}.`);
  }
  return value;
}

function parseCheck(json: unknown): boolean {
  const valid = record(record(json).data).valid;
  if (typeof valid !== 'boolean') {
    throw new TypeError('The answer has no validity.');
  }
  return valid;
}

function parseSession(json: unknown): DeviceSession {
  const data = record(record(json).data);
  return {
    accountId: text(data, 'accountId'),
    deviceId: text(data, 'deviceId'),
    accessToken: text(data, 'accessToken'),
    accessTokenExpiresAt: text(data, 'accessTokenExpiresAt'),
    renewalToken: text(data, 'renewalToken'),
    renewalTokenExpiresAt: text(data, 'renewalTokenExpiresAt'),
  };
}

/** The refused fields, when every message names one; null when any message is something else. */
function refusedFields(messages: readonly string[]): Partial<Record<RegistrationField, string>> | null {
  const fields: Partial<Record<RegistrationField, string>> = {};
  for (const message of messages) {
    const field = (Object.keys(FIELD_MESSAGES) as RegistrationField[]).find((name) =>
      FIELD_MESSAGES[name].includes(message),
    );
    if (field === undefined) {
      return null;
    }
    fields[field] ??= message;
  }
  return messages.length === 0 ? null : fields;
}

/**
 * Turns a refusal into the error a screen can act on: too many attempts (AF-05) from any endpoint, and the
 * registration's own refusals (AF-01, AF-02, AF-03). Anything else stays what the server client made of it, and a
 * 503 is its RemoteUnavailableError (AF-04).
 */
function translate(error: unknown): unknown {
  if (!(error instanceof RemoteRefusedError)) {
    return error;
  }
  if (error.status === 429) {
    return new TooManyAttemptsError(error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS);
  }
  if (error.status === 409 && error.serverErrors.includes(SERVER_MESSAGES.alreadyRegistered)) {
    return new AlreadyRegisteredError();
  }
  if (error.status === 400 && error.serverErrors.includes(SERVER_MESSAGES.invitationUnusable)) {
    return new InvitationUnusableError();
  }
  if (error.status === 400) {
    const fields = refusedFields(error.serverErrors);
    if (fields !== null) {
      return new RegistrationRefusedError(fields);
    }
  }
  return error;
}

/**
 * The server's account endpoints (System Requirements Document §5.1), which it relays to Heimdall: anonymous, and
 * answered in Mosaic's words. A password is sent once, over the server client's HTTPS, and never kept.
 */
export class AccountsClient {
  constructor(private readonly client: ServerClient) {}

  /** Whether an invitation code can be used now (UC-01 step 2); nothing else about it. */
  async checkInvitation(code: string): Promise<boolean> {
    try {
      return await this.client.request('POST', 'api/auth/invitations/check', {
        authenticated: false,
        body: { code },
        parse: parseCheck,
      });
    } catch (error) {
      throw translate(error);
    }
  }

  /**
   * Registers with an invitation and signs this device in with its public keys (UC-01 steps 4–5); answers the new
   * device session.
   */
  async register(registration: Registration): Promise<DeviceSession> {
    const { device } = registration;
    try {
      return await this.client.request('POST', 'api/auth/register', {
        authenticated: false,
        body: {
          invitationCode: registration.invitationCode,
          name: registration.name,
          email: registration.email,
          password: registration.password,
          device: {
            name: device.name,
            platform: device.platform,
            client: device.client,
            encryptionPublicKey: toBase64(device.encryptionPublicKey),
            signingPublicKey: toBase64(device.signingPublicKey),
          },
        },
        parse: parseSession,
      });
    } catch (error) {
      throw translate(error);
    }
  }
}
