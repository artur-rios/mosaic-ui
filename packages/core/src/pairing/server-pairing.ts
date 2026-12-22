import {
  DEFAULT_RETRY_AFTER_SECONDS,
  deviceBody,
  sessionOf,
  type DeviceDescription,
} from '../accounts/accounts-client';
import { AgentDeviceRefusedError, TooManyAttemptsError } from '../accounts/errors';
import { SERVER_MESSAGES } from '../accounts/server-messages';
import { fromBase64, toBase64 } from '../encoding';
import { RemoteRefusedError } from '../remotes/errors';
import { isContentKeyKind } from '../remotes/remote';
import type { ServerClient } from '../remotes/server/server-client';
import { VaultNotFoundError } from '../vault/errors';
import {
  AgentDeviceMustBeCliError,
  AgentProjectsRequiredError,
  PairingAlreadyRequestedError,
  PairingDeclinedError,
  PairingExpiredError,
  PairingFinishedError,
  PairingNotFoundError,
} from './errors';
import { normalizePairingCode } from './pairing-code';
import type {
  OpenedPairing,
  PairingClaim,
  PairingDeviceKind,
  PairingGuest,
  PairingHost,
  PairingRequest,
  PairingRequester,
  PairingSecret,
  PairingState,
  PairingStatus,
  SealedKeyGrant,
  SealedKeyUpload,
} from './pairing-remote';

const DEVICE_KINDS: readonly PairingDeviceKind[] = ['Full', 'Agent'];
const STATUSES: readonly PairingStatus[] = ['Open', 'Requested', 'Approved', 'Claimed', 'Declined', 'Expired'];

function record(json: unknown): Record<string, unknown> {
  if (typeof json !== 'object' || json === null) {
    throw new TypeError('The answer is not an object.');
  }
  return json as Record<string, unknown>;
}

function data(json: unknown): Record<string, unknown> {
  return record(record(json).data);
}

function text(object: Record<string, unknown>, name: string): string {
  const value = object[name];
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`The answer has no ${name}.`);
  }
  return value;
}

function date(object: Record<string, unknown>, name: string): Date {
  const value = new Date(text(object, name));
  if (Number.isNaN(value.getTime())) {
    throw new TypeError(`The answer's ${name} is not a date.`);
  }
  return value;
}

function deviceKind(object: Record<string, unknown>): PairingDeviceKind {
  const kind = object.deviceKind;
  if (!DEVICE_KINDS.includes(kind as PairingDeviceKind)) {
    throw new TypeError('The answer has no device kind.');
  }
  return kind as PairingDeviceKind;
}

function ids(object: Record<string, unknown>): string[] {
  const value = object.contentKeyIds;
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) {
    throw new TypeError('The answer has no content key identifiers.');
  }
  return value as string[];
}

function parseOpened(json: unknown): OpenedPairing {
  const answer = data(json);
  return {
    pairingId: text(answer, 'pairingId'),
    secret: text(answer, 'secret'),
    code: text(answer, 'code'),
    deviceKind: deviceKind(answer),
    contentKeyIds: ids(answer),
    expiresAt: date(answer, 'expiresAt'),
  };
}

function parseRequester(json: unknown): PairingRequester | null {
  if (json === null || json === undefined) {
    return null;
  }
  const requester = record(json);
  const platform = text(requester, 'platform');
  const client = text(requester, 'client');
  if (!['Android', 'Linux', 'Windows', 'Web'].includes(platform) || !['App', 'Cli'].includes(client)) {
    throw new TypeError("The requesting device's platform or client is not one there is.");
  }
  return {
    name: text(requester, 'name'),
    platform: platform as PairingRequester['platform'],
    client: client as PairingRequester['client'],
    encryptionPublicKey: fromBase64(text(requester, 'encryptionPublicKey')),
    signingPublicKey: fromBase64(text(requester, 'signingPublicKey')),
  };
}

function parseState(json: unknown): PairingState {
  const answer = data(json);
  const status = answer.status;
  if (!STATUSES.includes(status as PairingStatus)) {
    throw new TypeError("The answer has no pairing's status.");
  }
  return {
    pairingId: text(answer, 'pairingId'),
    status: status as PairingStatus,
    deviceKind: deviceKind(answer),
    contentKeyIds: ids(answer),
    expiresAt: date(answer, 'expiresAt'),
    requester: parseRequester(answer.requester),
  };
}

function parseRequest(json: unknown): PairingRequest {
  const answer = data(json);
  return {
    pairingId: text(answer, 'pairingId'),
    claimToken: text(answer, 'claimToken'),
    deviceKind: deviceKind(answer),
    expiresAt: date(answer, 'expiresAt'),
  };
}

/** The sealed keys in an answer: the claim's, or `GET /api/keys`'s. */
export function parseSealedKeys(value: unknown): SealedKeyGrant[] {
  if (!Array.isArray(value)) {
    throw new TypeError('The answer has no sealed keys.');
  }
  return value.map((each: unknown) => {
    const grant = record(each);
    const kind = grant.kind;
    if (kind !== 'VaultKey' && kind !== 'ContentKey') {
      throw new TypeError("A sealed key's kind is not one there is.");
    }
    const contentKeyId = grant.contentKeyId ?? null;
    const contentKeyKind = grant.contentKeyKind ?? null;
    if (kind === 'ContentKey' && typeof contentKeyId !== 'string') {
      throw new TypeError("A sealed content key's identifier is missing.");
    }
    if (contentKeyKind !== null && !isContentKeyKind(contentKeyKind)) {
      throw new TypeError("A sealed content key's kind is not one there is.");
    }
    return {
      kind,
      contentKeyId: kind === 'ContentKey' ? (contentKeyId as string) : null,
      contentKeyKind: kind === 'ContentKey' ? contentKeyKind : null,
      sealedKey: fromBase64(text(grant, 'sealedKey')),
    };
  });
}

function parseClaim(json: unknown): PairingClaim {
  const answer = data(json);
  if (answer.status === 'Requested') {
    return { status: 'Requested' };
  }
  if (answer.status !== 'Claimed') {
    throw new TypeError("The answer has no claim's status.");
  }
  const session = sessionOf(answer);
  return {
    status: 'Claimed',
    session,
    deviceId: session.deviceId,
    deviceKind: deviceKind(answer),
    sealedKeys: parseSealedKeys(answer.sealedKeys),
  };
}

function ignore(): void {
  // The answer's body says nothing the caller needs: its status is what matters.
}

/** A refusal of the pairing endpoints as the error a screen or the CLI acts on; anything else as it is. */
function translate(error: unknown): unknown {
  if (!(error instanceof RemoteRefusedError)) {
    return error;
  }
  const said = (message: string) => error.serverErrors.includes(message);
  if (error.status === 429) {
    return new TooManyAttemptsError(error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS);
  }
  if (said(SERVER_MESSAGES.agentDeviceCannotPair)) {
    return new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotPair);
  }
  if (said(SERVER_MESSAGES.projectsRequired)) {
    return new AgentProjectsRequiredError();
  }
  if (said(SERVER_MESSAGES.vaultNotFound)) {
    return new VaultNotFoundError();
  }
  if (said(SERVER_MESSAGES.pairingNotFound)) {
    return new PairingNotFoundError();
  }
  if (said(SERVER_MESSAGES.pairingExpired)) {
    return new PairingExpiredError();
  }
  if (said(SERVER_MESSAGES.pairingDeclined)) {
    return new PairingDeclinedError();
  }
  if (said(SERVER_MESSAGES.pairingAlreadyRequested)) {
    return new PairingAlreadyRequestedError();
  }
  if (said(SERVER_MESSAGES.pairingFinished) || said(SERVER_MESSAGES.pairingNotRequested)) {
    return new PairingFinishedError();
  }
  if (said(SERVER_MESSAGES.agentDeviceMustBeCli)) {
    return new AgentDeviceMustBeCliError();
  }
  return error;
}

async function translated<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw translate(error);
  }
}

/**
 * Pairing through a Mosaic server (UC-11, System Requirements Document §5.3), both sides: the full device that adds
 * another with its device session, and the new device, anonymously, until its claim answers its own session. The code,
 * the secret, the claim token and the sealed keys travel over the server client's HTTPS and are never logged.
 */
export class ServerPairing implements PairingHost, PairingGuest {
  readonly remoteKind = 'server';

  constructor(private readonly client: ServerClient) {}

  /** `POST /api/pairings` (steps 1–2). */
  openPairing(deviceKind: PairingDeviceKind, contentKeyIds: readonly string[]): Promise<OpenedPairing> {
    return translated(() =>
      this.client.request('POST', 'api/pairings', {
        body: { deviceKind, contentKeyIds: deviceKind === 'Agent' ? [...contentKeyIds] : [] },
        parse: parseOpened,
      }),
    );
  }

  /** `GET /api/pairings/{id}` (step 4): only the device that opened it reads it. */
  getPairing(pairingId: string): Promise<PairingState> {
    return translated(() =>
      this.client.request('GET', `api/pairings/${encodeURIComponent(pairingId)}`, { parse: parseState }),
    );
  }

  /** `PUT /api/pairings/{id}/approval` with the sealed keys (step 5). */
  approvePairing(pairingId: string, sealedKeys: readonly SealedKeyUpload[]): Promise<void> {
    return translated(() =>
      this.client.request('PUT', `api/pairings/${encodeURIComponent(pairingId)}/approval`, {
        body: {
          approved: true,
          sealedKeys: sealedKeys.map((key) => ({ contentKeyId: key.contentKeyId, sealedKey: toBase64(key.sealedKey) })),
        },
        parse: ignore,
      }),
    );
  }

  /** `PUT /api/pairings/{id}/approval` declining (AF-03). */
  declinePairing(pairingId: string): Promise<void> {
    return translated(() =>
      this.client.request('PUT', `api/pairings/${encodeURIComponent(pairingId)}/approval`, {
        body: { approved: false },
        parse: ignore,
      }),
    );
  }

  /** `PUT /api/pairings/request` (step 3), anonymous: the code normalized, or the QR code's identifier and secret. */
  requestPairing(secret: PairingSecret, device: DeviceDescription): Promise<PairingRequest> {
    const body =
      'code' in secret
        ? { code: normalizePairingCode(secret.code), device: deviceBody(device) }
        : { pairingId: secret.pairingId, secret: secret.secret, device: deviceBody(device) };
    return translated(() =>
      this.client.request('PUT', 'api/pairings/request', { body, authenticated: false, parse: parseRequest }),
    );
  }

  /** `POST /api/pairings/claim` (step 6), anonymous: waiting while the User decides, then the session and the keys. */
  claimPairing(pairingId: string, claimToken: string): Promise<PairingClaim> {
    return translated(() =>
      this.client.request('POST', 'api/pairings/claim', {
        body: { pairingId, claimToken },
        authenticated: false,
        parse: parseClaim,
      }),
    );
  }
}
