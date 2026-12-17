import type { DeviceList, RemovedDevice, TakenProject } from '../../devices/devices';
import { ProjectKeyReplacedError } from '../../devices/errors';
import {
  parseDeviceList,
  parseRemovedDevice,
  parseTakenProject,
  translateDeviceRefusal,
} from '../../devices/server-devices';
import { DEFAULT_RETRY_AFTER_SECONDS } from '../../accounts/accounts-client';
import { AgentDeviceRefusedError, TooManyAttemptsError } from '../../accounts/errors';
import { SERVER_MESSAGES } from '../../accounts/server-messages';
import { fromBase64, toBase64 } from '../../encoding';
import { VaultNotFoundError } from '../../vault/errors';
import {
  ContentKeyInUseError,
  ContentKeyNotDueError,
  ContentKeysChangedError,
  ItemTooLargeError,
  KeyReplacementHeldError,
  KeyReplacementNotClaimedError,
  VaultKeyVersionChangedError,
  QuotaExceededError,
  RemoteBadResponseError,
  RemoteConflictError,
  RemoteItemDeletedError,
  RemoteItemNotTrashedError,
  RemoteContentKeyTakenError,
  RemoteContentKeyUnknownError,
  RemoteEnvelopeChangedError,
  RemoteRefusedError,
  RemoteVaultExistsError,
  PaymentOverdueError,
  SubscriptionRequiredError,
  VaultMovedElsewhereError,
  VaultMovedError,
} from '../errors';
import {
  isContentKeyKind,
  type ChangeFeed,
  type ItemRevision,
  type ItemUpload,
  type KeyReplacementClaim,
  type KeySeal,
  KEY_REPLACEMENT_CLAIM_MS,
  type NewVault,
  type ProjectSeal,
  type Remote,
  type SealedToDevice,
  type VaultKeyReplacement,
  type RemoteStorage,
  type VaultEnvelope,
  type VaultEnvelopes,
  type VaultMove,
  type VaultMoveTarget,
  type WrappedContentKey,
} from '../remote';
import { parseAccount } from '../../accounts/account';
import { ServerClient, type Exchange } from './server-client';
import { movedIn, parseVaultMove } from './server-move';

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

/** The headers an item's revision travels with (System Requirements Document §5.5): its body is the ciphertext. */
const ITEM_HEADERS = {
  baseRevision: 'Mosaic-Base-Revision',
  contentKey: 'Mosaic-Content-Key',
  signature: 'Mosaic-Signature',
  trashedAt: 'Mosaic-Trashed-At',
  revision: 'Mosaic-Revision',
  device: 'Mosaic-Device',
} as const;

/** How long an item's upload or download may take: a file can be large. */
const ITEM_TIMEOUT_MS = 120_000;

function parseChanges(json: unknown): ChangeFeed {
  const data = (json as { data?: { changes?: unknown; cursor?: unknown; more?: unknown } | null } | null)?.data;
  if (!Array.isArray(data?.changes) || typeof data.cursor !== 'number') {
    throw new TypeError('The answer is not a change feed.');
  }
  return {
    changes: data.changes.map((change: unknown) => {
      const { id, revision, deletedAt } = (change ?? {}) as { id?: unknown; revision?: unknown; deletedAt?: unknown };
      if (typeof id !== 'string' || typeof revision !== 'number') {
        throw new TypeError('A change names no item or revision.');
      }
      // A tombstone (UC-52): the item was deleted permanently at this revision.
      return typeof deletedAt === 'string'
        ? { itemId: id, revision: String(revision), deleted: true as const }
        : { itemId: id, revision: String(revision) };
    }),
    cursor: String(data.cursor),
    more: data.more === true,
  };
}

/** The `data` of a refusal's JSON envelope; an empty object when it has none. */
function answerData(answer: Exchange): Record<string, unknown> {
  try {
    const data = (JSON.parse(new TextDecoder().decode(answer.body)) as { data?: unknown } | null)?.data;
    return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

/** The error an item upload's refusal stands for (UC-15 AF-01, AF-04, AF-05, AF-09, AF-10). */
function uploadRefusal(answer: Exchange): Error {
  const moved = movedIn(answer.status, new TextDecoder().decode(answer.body));
  if (moved !== null) {
    return new VaultMovedError(moved);
  }
  const data = answerData(answer);
  const payments = data.paymentsEnabled === true;
  switch (answer.status) {
    case 409:
      return new RemoteConflictError(typeof data.currentRevision === 'number' ? String(data.currentRevision) : null);
    case 413:
      return data.quotaBytes !== undefined && data.quotaBytes !== null
        ? new QuotaExceededError(numberOrNull(data.storedBytes), numberOrNull(data.quotaBytes), payments)
        : new ItemTooLargeError(numberOrNull(data.size), numberOrNull(data.itemBytes), payments);
    case 402:
      return ServerClient.refusal(answer).serverErrors.includes(SERVER_MESSAGES.paymentOverdue)
        ? new PaymentOverdueError()
        : new SubscriptionRequiredError(payments);
    case 410:
      return new RemoteItemDeletedError();
    case 403:
      return new AgentDeviceRefusedError();
    case 400: {
      const refusal = ServerClient.refusal(answer);
      // A key a key replacement replaced (UC-59): the device reads its successor and sends the change under it.
      return refusal.serverErrors.includes(SERVER_MESSAGES.contentKeyNotFound)
        ? new RemoteContentKeyUnknownError()
        : refusal;
    }
    default:
      return ServerClient.refusal(answer);
  }
}

function requiredHeader(headers: Headers, name: string): string {
  const value = headers.get(name);
  if (value === null || value === '') {
    throw new TypeError(`The answer has no ${name}.`);
  }
  return value;
}

function parseItem(itemId: string, answer: Exchange): ItemRevision {
  const { headers } = answer;
  const trashedAt = headers.get(ITEM_HEADERS.trashedAt);
  const baseRevision = headers.get(ITEM_HEADERS.baseRevision);
  const trashed = trashedAt === null || trashedAt === '' ? null : new Date(trashedAt);
  if (trashed !== null && Number.isNaN(trashed.getTime())) {
    throw new TypeError('The trash time is not a date.');
  }
  return {
    itemId,
    revision: requiredHeader(headers, ITEM_HEADERS.revision),
    baseRevision: baseRevision === null || baseRevision === '' ? null : baseRevision,
    contentKeyId: requiredHeader(headers, ITEM_HEADERS.contentKey),
    deviceId: requiredHeader(headers, ITEM_HEADERS.device),
    trashedAt: trashed,
    signature: fromBase64(requiredHeader(headers, ITEM_HEADERS.signature)),
    content: answer.body,
  };
}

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

function parseKeyStored(json: unknown): void {
  const created = (json as { data?: { created?: unknown } | null } | null)?.data?.created;
  if (typeof created !== 'boolean') {
    throw new TypeError('The answer does not say the key is stored.');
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
      const { id, kind, wrappedKey, replaces } = (key ?? {}) as {
        id?: unknown;
        kind?: unknown;
        wrappedKey?: unknown;
        replaces?: unknown;
      };
      if (typeof id !== 'string') {
        throw new TypeError("A content key's identifier is missing.");
      }
      if (!isContentKeyKind(kind)) {
        throw new TypeError("A content key's kind is not one there is.");
      }
      // A key replacement's successor (UC-59) names the key it replaces.
      return { keyId: id, kind, wrappedKey: bytes(wrappedKey), ...(typeof replaces === 'string' ? { replaces } : {}) };
    })
    .sort((a, b) => (a.keyId < b.keyId ? -1 : a.keyId > b.keyId ? 1 : 0));
}

function parseClaim(data: Record<string, unknown>): KeyReplacementClaim {
  const { deviceId, deviceName, expiresAt } = data;
  const at = typeof expiresAt === 'string' ? new Date(expiresAt) : null;
  if (typeof deviceId !== 'string' || at === null || Number.isNaN(at.getTime())) {
    throw new RemoteBadResponseError();
  }
  return { deviceId, deviceName: typeof deviceName === 'string' ? deviceName : null, expiresAt: at };
}

function parseVaultKeyVersion(json: unknown): number {
  const version = (json as { data?: { vaultKeyVersion?: unknown } | null } | null)?.data?.vaultKeyVersion;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    throw new TypeError('The answer has no vault key version.');
  }
  return version;
}

function parseSealedToDevice(json: unknown): SealedToDevice {
  const data = (json as { data?: { sealedKeys?: unknown } | null } | null)?.data;
  const sealed = data?.sealedKeys;
  if (!Array.isArray(sealed)) {
    throw new TypeError('The answer has no sealed keys.');
  }
  const result: SealedToDevice = { vaultKeyVersion: parseVaultKeyVersion(json), vaultKey: null, contentKeys: [] };
  for (const value of sealed) {
    const grant = (value ?? {}) as Record<string, unknown>;
    if (grant.kind === 'VaultKey') {
      result.vaultKey = bytes(grant.sealedKey);
      continue;
    }
    if (typeof grant.contentKeyId !== 'string' || !isContentKeyKind(grant.contentKeyKind)) {
      throw new TypeError('A sealed key is not one there is.');
    }
    result.contentKeys.push({
      keyId: grant.contentKeyId,
      kind: grant.contentKeyKind,
      sealedKey: bytes(grant.sealedKey),
      replaces: typeof grant.replaces === 'string' ? grant.replaces : null,
    });
  }
  // The server's grants are the device's keys (UC-60): an agent device, which holds no vault key, has the projects whose
  // keys are sealed to it, and no other.
  if (result.vaultKey === null) {
    result.projects = result.contentKeys.map((key) => key.keyId);
  }
  return result;
}

function sealBody(seal: Omit<KeySeal, 'deviceId'> & { deviceId?: string }) {
  return {
    ...(seal.deviceId === undefined ? {} : { deviceId: seal.deviceId }),
    ...(seal.contentKeyId === null ? {} : { contentKeyId: seal.contentKeyId }),
    sealedKey: toBase64(seal.sealedKey),
  };
}

/** A refusal of the key replacement's endpoints (UC-59) as the error the replacement acts on; anything else as it is. */
function keyReplacementRefusal(error: unknown): unknown {
  if (!(error instanceof RemoteRefusedError)) {
    return error;
  }
  const said = (message: string) => error.serverErrors.includes(message);
  if (said(SERVER_MESSAGES.keyReplacementNotClaimed)) {
    return new KeyReplacementNotClaimedError();
  }
  if (said(SERVER_MESSAGES.vaultKeyVersionChanged)) {
    return new VaultKeyVersionChangedError();
  }
  if (said(SERVER_MESSAGES.contentKeysChanged)) {
    return new ContentKeysChangedError();
  }
  if (said(SERVER_MESSAGES.contentKeyInUse)) {
    return new ContentKeyInUseError();
  }
  if (
    said(SERVER_MESSAGES.contentKeyNotDue) ||
    said(SERVER_MESSAGES.vaultKeyNotDue) ||
    said(SERVER_MESSAGES.contentKeyNotReplaced)
  ) {
    return new ContentKeyNotDueError();
  }
  if (agentRefused(error, SERVER_MESSAGES.agentDeviceCannotReplaceKeys)) {
    return new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotReplaceKeys);
  }
  if (error.status === 404 && said(SERVER_MESSAGES.vaultNotFound)) {
    return new VaultNotFoundError();
  }
  return translateDeviceRefusal(error);
}

/** The refusal `answer` stands for: the vault's move (UC-55), or the server's refusal as it is. */
function refusalOf(answer: Exchange): Error {
  const moved = movedIn(answer.status, new TextDecoder().decode(answer.body));
  return moved === null ? ServerClient.refusal(answer) : new VaultMovedError(moved);
}

function parseMoveAnswer(json: unknown): VaultMove {
  return parseVaultMove((json as { data?: unknown } | null)?.data);
}

function agentRefused(error: unknown, message: string): boolean {
  return error instanceof RemoteRefusedError && error.status === 403 && error.serverErrors.includes(message);
}

/**
 * The remote of a Mosaic server (System Requirements Document §5), over the ServerClient's HTTP plumbing. Its
 * endpoints are defined, on both sides, by the use cases that use them: until then each operation fails naming its
 * use case, rather than guessing at a contract the server does not have yet: `about` (`GET /api/about`), creating
 * the vault (`POST /api/vault`, UC-09), reading its envelopes and content keys (`GET /api/vault`, `GET /api/keys`,
 * UC-10), storing a project's new content key (`PUT /api/keys/{id}`, UC-28), replacing its passphrase envelope (`PUT /api/vault/passphrase-envelope`, UC-12) and listing and removing the
 * account's devices (`GET /api/devices`, `DELETE /api/devices/{id}`, UC-14), today.
 */
export class ServerRemote implements Remote {
  readonly kind = 'server';

  constructor(private readonly client: ServerClient) {}

  about(): Promise<ServerAbout> {
    return this.client.request('GET', 'api/about', { authenticated: false, parse: parseAbout });
  }

  /**
   * `GET /api/changes?since=` (UC-15 step 5, AF-03): the items whose current revision is newer than `cursor`, a page at
   * a time; `more` says another page follows.
   */
  listChanges(cursor: string | null): Promise<ChangeFeed> {
    return this.client.request('GET', `api/changes?since=${encodeURIComponent(cursor ?? '0')}`, {
      parse: parseChanges,
    });
  }

  /**
   * `GET /api/items/{id}/content` (UC-15 step 5): the item's current revision, its ciphertext as the body and the rest
   * in headers; null when the server has no such item.
   */
  async getItem(itemId: string): Promise<ItemRevision | null> {
    const answer = await this.client.exchange('GET', `api/items/${encodeURIComponent(itemId)}/content`, {
      timeoutMs: ITEM_TIMEOUT_MS,
    });
    if (answer.status === 404) {
      return null;
    }
    if (answer.status !== 200) {
      throw answer.status === 403 ? new AgentDeviceRefusedError() : ServerClient.refusal(answer);
    }
    try {
      return parseItem(itemId, answer);
    } catch (error) {
      throw new RemoteBadResponseError({ cause: error });
    }
  }

  /**
   * `PUT /api/items/{id}` (UC-15 steps 2–3): the ciphertext as the body, the base, the content key, the signature and
   * the trash time in headers. 409 is RemoteConflictError with the current revision (AF-01), 413 QuotaExceededError
   * (AF-04) or ItemTooLargeError (AF-05), 402 SubscriptionRequiredError (AF-10), 403 AgentDeviceRefusedError (AF-09),
   * 410 RemoteItemDeletedError (an item deleted permanently, UC-52).
   */
  async putItem(upload: ItemUpload): Promise<string> {
    const headers: Record<string, string> = {
      [ITEM_HEADERS.contentKey]: upload.contentKeyId,
      [ITEM_HEADERS.signature]: toBase64(upload.signature),
    };
    if (upload.baseRevision !== null) {
      headers[ITEM_HEADERS.baseRevision] = upload.baseRevision;
    }
    if (upload.trashedAt !== null) {
      headers[ITEM_HEADERS.trashedAt] = upload.trashedAt.toISOString();
    }
    const answer = await this.client.exchange('PUT', `api/items/${encodeURIComponent(upload.itemId)}`, {
      body: upload.content,
      headers,
      timeoutMs: ITEM_TIMEOUT_MS,
    });
    if (answer.status !== 200) {
      throw uploadRefusal(answer);
    }
    const revision = answerData(answer).revision;
    if (typeof revision !== 'number') {
      throw new RemoteBadResponseError();
    }
    return String(revision);
  }

  /**
   * `DELETE /api/items/{id}` (UC-52 step 2): deletes an item in the Trash permanently, its content, revision and size
   * included. 404, an item the vault does not have or no longer (AF-02), is false: there is nothing left to delete. 409
   * is RemoteItemNotTrashedError (restored on another device first), 403 AgentDeviceRefusedError (AF-03).
   */
  async deleteItem(itemId: string): Promise<boolean> {
    const answer = await this.client.exchange('DELETE', `api/items/${encodeURIComponent(itemId)}`);
    switch (answer.status) {
      case 200:
        return true;
      case 404:
        return false;
      case 409: {
        const current = answerData(answer).currentRevision;
        throw new RemoteItemNotTrashedError(typeof current === 'number' ? String(current) : null);
      }
      case 403:
        throw new AgentDeviceRefusedError();
      default:
        throw refusalOf(answer);
    }
  }

  /**
   * `POST /api/vault` (UC-09 step 4): the server keeps the envelopes and the content keys per account, as sent, and
   * refuses a second vault with 409, which is RemoteVaultExistsError (AF-03), and an agent device with 403, which is
   * AgentDeviceRefusedError. A vault the server deleted (UC-76) is uploaded again the same way, with its key version,
   * refused with 402, SubscriptionRequiredError, until a subscription accepts uploads. Only wrapped keys travel: the body holds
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
          // A vault moved here (UC-55 step 2): the devices of the remote it left.
          ...(vault.formerDevices === undefined || vault.formerDevices.length === 0
            ? {}
            : {
                formerDevices: vault.formerDevices.map((device) => ({
                  id: device.id,
                  kind: device.kind,
                  name: device.name,
                  signingPublicKey: toBase64(device.signingPublicKey),
                })),
              }),
          // A vault the server deleted, uploaded again (UC-76): at the key version its devices hold.
          ...(vault.vaultKeyVersion === undefined ? {} : { vaultKeyVersion: vault.vaultKeyVersion }),
        },
        parse: parseCreated,
      });
    } catch (error) {
      if (error instanceof RemoteRefusedError && error.status === 409) {
        throw new RemoteVaultExistsError();
      }
      // A deleted vault goes up again only into a live subscription (UC-76).
      if (error instanceof RemoteRefusedError && error.status === 402) {
        throw error.serverErrors.includes(SERVER_MESSAGES.paymentOverdueToUpload)
          ? new PaymentOverdueError()
          : new SubscriptionRequiredError(true);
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
   * the vault key. A 404 for another reason, such as an account that no longer exists, is refused as it is. A vault the
   * server deleted after its subscription ended is VaultDeletedError (UC-76), not null: it is uploaded again, not made.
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

  /** `GET /api/keys`'s vault key version (UC-59): 1 until a key replacement, 0 for an account without a vault. */
  vaultKeyVersion(): Promise<number> {
    return this.client.request('GET', 'api/keys', { parse: parseVaultKeyVersion });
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

  /**
   * `PUT /api/keys/{id}` (UC-28): stores a new project's content key, wrapped by the vault key, for the account's other
   * full devices. The same key again answers stored, so a lost answer is tried again. 409 is RemoteContentKeyTakenError,
   * 404 VaultNotFoundError, 403 AgentDeviceRefusedError (AF-04).
   */
  async putContentKey(key: WrappedContentKey): Promise<void> {
    try {
      await this.client.request('PUT', `api/keys/${encodeURIComponent(key.keyId)}`, {
        body: {
          kind: key.kind,
          wrappedKey: toBase64(key.wrappedKey),
          // A successor (UC-59 step 3), over the vault key version it is wrapped by.
          ...(key.replaces === undefined ? {} : { replaces: key.replaces }),
        },
        parse: parseKeyStored,
      });
    } catch (error) {
      if (!(error instanceof RemoteRefusedError)) {
        throw error;
      }
      if (key.replaces !== undefined) {
        throw keyReplacementRefusal(error);
      }
      if (error.status === 409 && error.serverErrors.includes(SERVER_MESSAGES.keyReplacementHeldElsewhere)) {
        // Another device is replacing the keys (UC-59): a new key waits until it is done.
        throw new KeyReplacementHeldError({ deviceId: '', deviceName: null, expiresAt: new Date(0) });
      }
      if (error.status === 409 && error.serverErrors.includes(SERVER_MESSAGES.contentKeyTaken)) {
        throw new RemoteContentKeyTakenError();
      }
      if (error.status === 404 && error.serverErrors.includes(SERVER_MESSAGES.vaultNotFound)) {
        throw new VaultNotFoundError();
      }
      if (agentRefused(error, SERVER_MESSAGES.agentDeviceCannotCreateKey)) {
        throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotCreateKey);
      }
      throw error;
    }
  }

  /**
   * `PUT /api/keys/replacement-claim` (UC-59): claims or renews the key replacement for this device. 409 is
   * KeyReplacementHeldError, naming the device holding it; 403 AgentDeviceRefusedError.
   */
  async claimKeyReplacement(): Promise<KeyReplacementClaim> {
    const answer = await this.client.exchange('PUT', 'api/keys/replacement-claim', {
      body: new TextEncoder().encode('{}'),
      contentType: 'application/json',
    });
    if (answer.status === 409) {
      throw new KeyReplacementHeldError(parseClaim(answerData(answer)));
    }
    if (answer.status !== 200) {
      throw keyReplacementRefusal(refusalOf(answer));
    }
    return parseClaim(answerData(answer));
  }

  /** `DELETE /api/keys/replacement-claim` (UC-59): lets this device's claim go. */
  async releaseKeyReplacement(): Promise<void> {
    try {
      await this.client.request('DELETE', 'api/keys/replacement-claim', { parse: () => undefined });
    } catch (error) {
      throw keyReplacementRefusal(error);
    }
  }

  /**
   * `PUT /api/vault/envelopes` (UC-59 steps 2–3): the vault key's replacement, stored at once; answers the new version.
   * Only wrapped and sealed keys travel.
   */
  async replaceVaultKey(replacement: VaultKeyReplacement): Promise<number> {
    try {
      return await this.client.request('PUT', 'api/vault/envelopes', {
        body: {
          vaultKeyVersion: replacement.vaultKeyVersion,
          passphraseEnvelope: envelopeBody(replacement.envelopes.passphrase),
          recoveryEnvelope: envelopeBody(replacement.envelopes.recovery),
          contentKeys: replacement.contentKeys.map((key) => ({
            id: key.keyId,
            kind: key.kind,
            wrappedKey: toBase64(key.wrappedKey),
            ...(key.replaces === undefined ? {} : { replaces: key.replaces }),
          })),
          sealedKeys: replacement.seals.map((seal) => sealBody(seal)),
        },
        parse: parseVaultKeyVersion,
      });
    } catch (error) {
      throw keyReplacementRefusal(error);
    }
  }

  /** `PUT /api/devices/{id}/keys` (UC-59 step 3): seals keys to a remaining device. 404 is DeviceNotFoundError. */
  async sealKeys(deviceId: string, seals: readonly Omit<KeySeal, 'deviceId'>[]): Promise<void> {
    try {
      await this.client.request('PUT', `api/devices/${encodeURIComponent(deviceId)}/keys`, {
        body: { keys: seals.map((seal) => sealBody(seal)) },
        parse: () => undefined,
      });
    } catch (error) {
      throw keyReplacementRefusal(error);
    }
  }

  /**
   * `DELETE /api/keys/{id}` (UC-59 step 5): retires a replaced key; answers whether this call retired it. 409 is
   * ContentKeyInUseError while an item still names it; a key the vault has not, false.
   */
  async retireContentKey(keyId: string): Promise<boolean> {
    try {
      return await this.client.request('DELETE', `api/keys/${encodeURIComponent(keyId)}`, {
        parse: (json) => (json as { data?: { retired?: unknown } | null } | null)?.data?.retired === true,
      });
    } catch (error) {
      if (
        error instanceof RemoteRefusedError &&
        error.status === 404 &&
        error.serverErrors.includes(SERVER_MESSAGES.contentKeyNotFound)
      ) {
        return false;
      }
      throw keyReplacementRefusal(error);
    }
  }

  /** `GET /api/keys`'s keys sealed to this device (UC-59 step 6), with the vault key version now. */
  sealedKeys(): Promise<SealedToDevice> {
    return this.client.request('GET', 'api/keys', { parse: parseSealedToDevice });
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

  /**
   * `PUT /api/devices/{id}/keys` (UC-60 step 2): gives an agent device projects, their keys sealed to it, with no claim.
   * 409 is KeyReplacementHeldError while another device replaces the keys, 400 for a key replaced meanwhile
   * ProjectKeyReplacedError, 404 DeviceNotFoundError, 403 AgentDeviceRefusedError.
   */
  async addAgentProjects(deviceId: string, seals: readonly ProjectSeal[]): Promise<void> {
    try {
      await this.client.request('PUT', `api/devices/${encodeURIComponent(deviceId)}/keys`, {
        body: { keys: seals.map((seal) => ({ contentKeyId: seal.contentKeyId, sealedKey: toBase64(seal.sealedKey) })) },
        parse: () => undefined,
      });
    } catch (error) {
      throw await this.projectRefusal(error);
    }
  }

  /**
   * `DELETE /api/devices/{id}/keys/{keyId}` (UC-60 step 3): takes a project from an agent device; answers the keys due.
   * 409 is AgentLastProjectError for its last project (AF-01), ProjectKeyReplacedError for a key replaced meanwhile,
   * KeyReplacementHeldError while another device replaces the keys; 404 DeviceNotFoundError, 403 AgentDeviceRefusedError.
   */
  async takeAgentProject(deviceId: string, keyId: string): Promise<TakenProject> {
    try {
      return await this.client.request(
        'DELETE',
        `api/devices/${encodeURIComponent(deviceId)}/keys/${encodeURIComponent(keyId)}`,
        { parse: parseTakenProject },
      );
    } catch (error) {
      throw await this.projectRefusal(error);
    }
  }

  /** A refusal of a change to an agent device's projects (UC-60), the claim another device holds read to name it. */
  private async projectRefusal(error: unknown): Promise<unknown> {
    if (
      error instanceof RemoteRefusedError &&
      error.status === 409 &&
      error.serverErrors.includes(SERVER_MESSAGES.keyReplacementHeldElsewhere)
    ) {
      const claim = await this.listDevices()
        .then((list) => list.keysDue?.claim ?? null)
        .catch(() => null);
      return new KeyReplacementHeldError(
        claim ?? { deviceId: '', deviceName: null, expiresAt: new Date(Date.now() + KEY_REPLACEMENT_CLAIM_MS) },
      );
    }
    if (
      error instanceof RemoteRefusedError &&
      error.status === 400 &&
      error.serverErrors.includes(SERVER_MESSAGES.sealedKeysInvalid)
    ) {
      return new ProjectKeyReplacedError();
    }
    return translateDeviceRefusal(error);
  }

  /** `GET /api/vault/move` (UC-55 step 5): where the vault was moved; null while it was not (404). */
  async getMove(): Promise<VaultMove | null> {
    try {
      return await this.client.request('GET', 'api/vault/move', { parse: parseMoveAnswer });
    } catch (error) {
      if (error instanceof RemoteRefusedError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  /**
   * `PUT /api/vault/move` (UC-55 step 4): records the move, the same one again answering the record that stands. 409 is
   * VaultMovedElsewhereError with the move that stands, 404 VaultNotFoundError, 403 AgentDeviceRefusedError. It is
   * accepted whatever the account's subscription (AF-04).
   */
  async recordMove(target: VaultMoveTarget): Promise<VaultMove> {
    try {
      return await this.client.request('PUT', 'api/vault/move', {
        body: { kind: target.kind, address: target.address },
        parse: parseMoveAnswer,
      });
    } catch (error) {
      if (!(error instanceof RemoteRefusedError)) {
        throw error;
      }
      if (error.status === 409) {
        const standing = await this.getMove();
        if (standing !== null) {
          throw new VaultMovedElsewhereError(standing);
        }
      }
      if (error.status === 404 && error.serverErrors.includes(SERVER_MESSAGES.vaultNotFound)) {
        throw new VaultNotFoundError();
      }
      if (error.status === 403) {
        throw new AgentDeviceRefusedError();
      }
      throw error;
    }
  }

  /**
   * `GET /api/accounts/me`'s storage (UC-55 AF-03): what the account stores, its quota and its item limit; and whether
   * the server stores nothing until the account subscribes, its plan being none on a server with payments.
   */
  async storage(): Promise<RemoteStorage> {
    const account = await this.client.request('GET', 'api/accounts/me', { parse: parseAccount });
    return { ...account.storage, subscriptionRequired: account.plan !== null && account.plan.plan === null };
  }
}
