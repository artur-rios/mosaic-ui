import type { DeviceList, RemovedDevice } from '../../devices/devices';
import { parseDeviceList, parseRemovedDevice, translateDeviceRefusal } from '../../devices/server-devices';
import { DEFAULT_RETRY_AFTER_SECONDS } from '../../accounts/accounts-client';
import { AgentDeviceRefusedError, TooManyAttemptsError } from '../../accounts/errors';
import { SERVER_MESSAGES } from '../../accounts/server-messages';
import { fromBase64, toBase64 } from '../../encoding';
import { NotAvailableYetError } from '../../errors';
import { VaultNotFoundError } from '../../vault/errors';
import { RemoteEnvelopeChangedError, RemoteRefusedError, RemoteVaultExistsError } from '../errors';
import {
  isContentKeyKind,
  type ChangeFeed,
  type ItemRevision,
  type NewVault,
  type Remote,
  type VaultEnvelope,
  type VaultEnvelopes,
  type WrappedContentKey,
} from '../remote';
import type { ServerClient } from './server-client';

export interface ServerAbout {
  version: string;
}

function parseAbout(json: unknown): ServerAbout {
  const version = (json as { version?: unknown } | null)?.version;
  if (typeof version !== 'string') {
    throw new TypeError('The answer has no version.');
  }
  return { version };
}

const SYNC = 'Syncing through a Mosaic server';

function envelopeBody(envelope: VaultEnvelope) {
  return {
    wrappedKey: toBase64(envelope.wrappedKey),
    salt: toBase64(envelope.salt),
    opsLimit: envelope.opsLimit,
    memLimit: envelope.memLimit,
  };
}

function parseCreated(json: unknown): void {
  const created = (json as { data?: { created?: unknown } | null } | null)?.data?.created;
  if (created !== true) {
    throw new TypeError('The answer does not say the vault was created.');
  }
}

function parseReplaced(json: unknown): void {
  const replaced = (json as { data?: { replaced?: unknown } | null } | null)?.data?.replaced;
  if (replaced !== true) {
    throw new TypeError('The answer does not say the envelope was replaced.');
  }
}

function bytes(text: unknown): Uint8Array {
  if (typeof text !== 'string') {
    throw new TypeError('A key is missing.');
  }
  return fromBase64(text);
}

function parseEnvelope(json: unknown): VaultEnvelope {
  const envelope = json as { wrappedKey?: unknown; salt?: unknown; opsLimit?: unknown; memLimit?: unknown } | null;
  if (typeof envelope?.opsLimit !== 'number' || typeof envelope.memLimit !== 'number') {
    throw new TypeError("An envelope's limits are missing.");
  }
  return {
    wrappedKey: bytes(envelope.wrappedKey),
    salt: bytes(envelope.salt),
    opsLimit: envelope.opsLimit,
    memLimit: envelope.memLimit,
  };
}

function parseEnvelopes(json: unknown): VaultEnvelopes {
  const data = (json as { data?: { passphraseEnvelope?: unknown; recoveryEnvelope?: unknown } | null } | null)?.data;
  if (typeof data !== 'object' || data === null) {
    throw new TypeError('The answer has no envelopes.');
  }
  return { passphrase: parseEnvelope(data.passphraseEnvelope), recovery: parseEnvelope(data.recoveryEnvelope) };
}

function parseContentKeys(json: unknown): WrappedContentKey[] {
  const keys = (json as { data?: { contentKeys?: unknown } | null } | null)?.data?.contentKeys;
  if (!Array.isArray(keys)) {
    throw new TypeError('The answer has no content keys.');
  }
  return keys
    .map((key: unknown) => {
      const { id, kind, wrappedKey } = (key ?? {}) as { id?: unknown; kind?: unknown; wrappedKey?: unknown };
      if (typeof id !== 'string') {
        throw new TypeError("A content key's identifier is missing.");
      }
      if (!isContentKeyKind(kind)) {
        throw new TypeError("A content key's kind is not one there is.");
      }
      return { keyId: id, kind, wrappedKey: bytes(wrappedKey) };
    })
    .sort((a, b) => (a.keyId < b.keyId ? -1 : a.keyId > b.keyId ? 1 : 0));
}

function agentRefused(error: unknown, message: string): boolean {
  return error instanceof RemoteRefusedError && error.status === 403 && error.serverErrors.includes(message);
}

function notYet<T>(feature: string, useCase: string): Promise<T> {
  return Promise.reject(new NotAvailableYetError(feature, useCase));
}

/**
 * The remote of a Mosaic server (System Requirements Document §5), over the ServerClient's HTTP plumbing. Its
 * endpoints are defined, on both sides, by the use cases that use them: until then each operation fails naming its
 * use case, rather than guessing at a contract the server does not have yet: `about` (`GET /api/about`), creating
 * the vault (`POST /api/vault`, UC-09), reading its envelopes and content keys (`GET /api/vault`, `GET /api/keys`,
 * UC-10), replacing its passphrase envelope (`PUT /api/vault/passphrase-envelope`, UC-12) and listing and removing the
 * account's devices (`GET /api/devices`, `DELETE /api/devices/{id}`, UC-14), today.
 */
export class ServerRemote implements Remote {
  readonly kind = 'server';

  constructor(private readonly client: ServerClient) {}

  about(): Promise<ServerAbout> {
    return this.client.request('GET', 'api/about', { authenticated: false, parse: parseAbout });
  }

  listChanges(): Promise<ChangeFeed> {
    return notYet(SYNC, 'UC-15');
  }

  getItem(): Promise<ItemRevision | null> {
    return notYet(SYNC, 'UC-15');
  }

  putItem(): Promise<string> {
    return notYet(SYNC, 'UC-15');
  }

  deleteItem(): Promise<boolean> {
    return notYet('Deleting an item permanently from a Mosaic server', 'UC-52');
  }

  /**
   * `POST /api/vault` (UC-09 step 4): the server keeps the envelopes and the content keys per account, as sent, and
   * refuses a second vault with 409, which is RemoteVaultExistsError (AF-03), and an agent device with 403, which is
   * AgentDeviceRefusedError. Only wrapped keys travel: the body holds
   * nothing the server could read.
   */
  async createVault(vault: NewVault): Promise<void> {
    try {
      await this.client.request('POST', 'api/vault', {
        body: {
          passphraseEnvelope: envelopeBody(vault.envelopes.passphrase),
          recoveryEnvelope: envelopeBody(vault.envelopes.recovery),
          contentKeys: vault.contentKeys.map((key) => ({
            id: key.keyId,
            kind: key.kind,
            wrappedKey: toBase64(key.wrappedKey),
          })),
        },
        parse: parseCreated,
      });
    } catch (error) {
      if (error instanceof RemoteRefusedError && error.status === 409) {
        throw new RemoteVaultExistsError();
      }
      if (agentRefused(error, SERVER_MESSAGES.agentDeviceCannotCreateVault)) {
        throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotCreateVault);
      }
      throw error;
    }
  }

  /**
   * `GET /api/vault` (UC-10 step 2): the account's envelopes as the vault's creation stored them, or null when the
   * account has no vault (404). An agent device is refused with 403, which is AgentDeviceRefusedError: it never receives
   * the vault key. A 404 for another reason, such as an account that no longer exists, is refused as it is.
   */
  async getEnvelopes(): Promise<VaultEnvelopes | null> {
    try {
      return await this.client.request('GET', 'api/vault', { parse: parseEnvelopes });
    } catch (error) {
      if (
        error instanceof RemoteRefusedError &&
        error.status === 404 &&
        error.serverErrors.includes(SERVER_MESSAGES.vaultNotFound)
      ) {
        return null;
      }
      if (agentRefused(error, SERVER_MESSAGES.agentDeviceCannotReadVault)) {
        throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotReadVault);
      }
      throw error;
    }
  }

  putEnvelopes(): Promise<void> {
    return notYet("Replacing the vault's envelopes on a Mosaic server", 'UC-59');
  }

  /**
   * `PUT /api/vault/passphrase-envelope` (UC-12 step 4): the server replaces the account's passphrase envelope with
   * `envelope` while it still holds the wrapped key of `replaced`, and refuses one replaced meanwhile with 409, which is
   * RemoteEnvelopeChangedError; an account without a vault is VaultNotFoundError, an agent device AgentDeviceRefusedError,
   * too many changes TooManyAttemptsError. Only the new envelope and the replaced one's wrapped key travel.
   */
  async replacePassphraseEnvelope(envelope: VaultEnvelope, replaced: VaultEnvelope): Promise<void> {
    try {
      await this.client.request('PUT', 'api/vault/passphrase-envelope', {
        body: { passphraseEnvelope: envelopeBody(envelope), replacedWrappedKey: toBase64(replaced.wrappedKey) },
        parse: parseReplaced,
      });
    } catch (error) {
      if (!(error instanceof RemoteRefusedError)) {
        throw error;
      }
      if (error.status === 409) {
        throw new RemoteEnvelopeChangedError();
      }
      if (error.status === 404 && error.serverErrors.includes(SERVER_MESSAGES.vaultNotFound)) {
        throw new VaultNotFoundError();
      }
      if (error.status === 429) {
        throw new TooManyAttemptsError(error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS);
      }
      if (agentRefused(error, SERVER_MESSAGES.agentDeviceCannotChangePassphrase)) {
        throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotChangePassphrase);
      }
      throw error;
    }
  }

  /**
   * `GET /api/keys` (UC-10 step 3): every current content key of the account, wrapped by the vault key, sorted by
   * identifier. An agent device receives none of them: the keys sealed to it come with pairing (UC-11).
   */
  listContentKeys(): Promise<WrappedContentKey[]> {
    return this.client.request('GET', 'api/keys', { parse: parseContentKeys });
  }

  putContentKey(): Promise<void> {
    return notYet("Adding a project's content key on a Mosaic server", 'UC-28');
  }

  deleteContentKey(): Promise<boolean> {
    return notYet('Retiring a replaced content key on a Mosaic server', 'UC-59');
  }

  /**
   * `GET /api/devices` (UC-14 step 1): the account's devices still signed in, the one asking marked, and the keys due to
   * be replaced; an agent device gets its own projects only, and no keys due.
   */
  listDevices(): Promise<DeviceList> {
    return this.client.request('GET', 'api/devices', { parse: parseDeviceList });
  }

  /**
   * `DELETE /api/devices/{id}` (UC-14 step 3): the server ends the device's session, revokes its keys, tells it live and
   * answers the keys due. 409 is CurrentDeviceRemovalError (AF-01), 404 DeviceNotFoundError (AF-02), 403
   * AgentDeviceRefusedError (AF-04), 429 TooManyAttemptsError.
   */
  async removeDevice(deviceId: string): Promise<RemovedDevice> {
    try {
      return await this.client.request('DELETE', `api/devices/${encodeURIComponent(deviceId)}`, {
        parse: parseRemovedDevice,
      });
    } catch (error) {
      throw translateDeviceRefusal(error);
    }
  }
}
