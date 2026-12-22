import type { DeviceClient, DeviceDescription, DevicePlatform } from '../../accounts/accounts-client';
import { AgentDeviceRefusedError } from '../../accounts/errors';
import { SERVER_MESSAGES } from '../../accounts/server-messages';
import { fromBase64, sameBytes, sha256Hex, toBase64 } from '../../encoding';
import {
  AgentDeviceMustBeCliError,
  AgentProjectsRequiredError,
  PairingAlreadyRequestedError,
  PairingDeclinedError,
  PairingExpiredError,
  PairingFinishedError,
  PairingNotFoundError,
} from '../../pairing/errors';
import { PAIRING_CODE_ALPHABET, PAIRING_CODE_LENGTH, normalizePairingCode } from '../../pairing/pairing-code';
import type {
  OpenedPairing,
  PairingClaim,
  PairingDeviceKind,
  PairingGuest,
  PairingHost,
  PairingRequest,
  PairingSecret,
  PairingState,
  PairingStatus,
  SealedKeyGrant,
  SealedKeyUpload,
} from '../../pairing/pairing-remote';
import { systemClock, type Clock } from '../../platform/clock';
import type { RemoteFiles } from '../remote-files';
import { randomUuid } from '../../vault/content-keys';
import { RemoteBadResponseError } from '../errors';
import type { FolderRemote } from './folder-remote';

// Pairing a device through a folder remote (UC-11 as UC-56 step 5 carries it, FR-DV-08): no server, so the pairing is
// files in `pairing/<pairing id>/`, which every program on the computer can read:
//
//   offer     the pairing the unlocked device opened: its kind, an agent device's projects, when it expires, and the
//             hashes of its code and its QR code's secret (each with the pairing's identifier), never the code itself
//   request   the device that asked: the identifier it made itself, its name and public keys, the hash of its claim token;
//             created only when none is there, so a second device's request is refused
//   answer    the User's answer: declined, or approved with the keys sealed to the requester's public key
//   claimed   written by the new device once it took its keys, which it removes from the answer
//
// Approving adds the device to the signed device list first, so a key is sealed only to a listed device, and only to the
// request the User saw: one changed since it was read is refused. Pairings over are removed when the next one opens.

const PAIRINGS = 'pairing';
const FORMAT = 1;
const LIFETIME_MS = 600_000;
const ID = /^[0-9a-f-]{36}$/u;

export interface FolderPairingOptions {
  clock?: Clock;
  /** How long a pairing works: 10 minutes, as on a server. */
  lifetimeMs?: number;
  /** Makes the joining device's identifier; tests pass a fixed one. */
  newDeviceId?: () => string;
}

interface Offer {
  pairingId: string;
  deviceKind: PairingDeviceKind;
  contentKeyIds: string[];
  expiresAt: Date;
  code: string;
  secret: string;
}

interface Request {
  claim: string;
  device: DeviceDescription & { id: string };
}

type Answer = { status: 'Declined' } | { status: 'Approved'; sealedKeys: SealedKeyGrant[] };

function token(): string {
  return randomUuid().replaceAll('-', '');
}

function newCode(): string {
  // 31 letters and digits: a byte under 248 picks one evenly.
  const picked: string[] = [];
  while (picked.length < PAIRING_CODE_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(PAIRING_CODE_LENGTH))) {
      if (byte < 248 && picked.length < PAIRING_CODE_LENGTH) {
        picked.push(PAIRING_CODE_ALPHABET.charAt(byte % PAIRING_CODE_ALPHABET.length));
      }
    }
  }
  return picked.join('');
}

function hashOf(what: string, pairingId: string, value: string): Promise<string> {
  return sha256Hex(`mosaic:pairing-${what}:1\n${pairingId}\n${value}`);
}

function json(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

function parse(bytes: Uint8Array): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof value === 'object' && value !== null && (value as { format?: unknown }).format === FORMAT) {
      return value as Record<string, unknown>;
    }
  } catch (error) {
    throw new RemoteBadResponseError({ cause: error });
  }
  throw new RemoteBadResponseError();
}

function text(value: unknown): string {
  if (typeof value !== 'string') {
    throw new RemoteBadResponseError();
  }
  return value;
}

function bytes(value: unknown): Uint8Array {
  try {
    return fromBase64(text(value));
  } catch (error) {
    throw new RemoteBadResponseError({ cause: error });
  }
}

function kindOf(value: unknown): PairingDeviceKind {
  if (value !== 'Full' && value !== 'Agent') {
    throw new RemoteBadResponseError();
  }
  return value;
}

function decodeOffer(raw: Uint8Array): Offer {
  const offer = parse(raw);
  const expiresAt = new Date(text(offer.expiresAt));
  if (Number.isNaN(expiresAt.getTime()) || !Array.isArray(offer.contentKeyIds)) {
    throw new RemoteBadResponseError();
  }
  return {
    pairingId: text(offer.pairingId),
    deviceKind: kindOf(offer.deviceKind),
    contentKeyIds: offer.contentKeyIds.map(text),
    expiresAt,
    code: text(offer.code),
    secret: text(offer.secret),
  };
}

function decodeRequest(raw: Uint8Array): Request {
  const request = parse(raw);
  const device = request.device as Record<string, unknown> | undefined;
  if (typeof device !== 'object') {
    throw new RemoteBadResponseError();
  }
  return {
    claim: text(request.claim),
    device: {
      id: text(device.id),
      name: text(device.name),
      platform: text(device.platform) as DevicePlatform,
      client: text(device.client) as DeviceClient,
      encryptionPublicKey: bytes(device.encryptionPublicKey),
      signingPublicKey: bytes(device.signingPublicKey),
    },
  };
}

function decodeAnswer(raw: Uint8Array): Answer {
  const answer = parse(raw);
  if (answer.status === 'Declined') {
    return { status: 'Declined' };
  }
  if (answer.status !== 'Approved' || !Array.isArray(answer.sealedKeys)) {
    throw new RemoteBadResponseError();
  }
  return {
    status: 'Approved',
    sealedKeys: answer.sealedKeys.map((each: Record<string, unknown>): SealedKeyGrant => {
      const contentKeyId = each.contentKeyId === null ? null : text(each.contentKeyId);
      return {
        kind: contentKeyId === null ? 'VaultKey' : 'ContentKey',
        contentKeyId,
        contentKeyKind: contentKeyId === null ? null : 'Project',
        sealedKey: bytes(each.sealedKey),
      };
    }),
  };
}

/** Both sides of a pairing through a folder remote: the unlocked full device that adds another, and the one joining. */
export class FolderPairing implements PairingHost, PairingGuest {
  /** The remote the pairing's files are in: a folder (UC-56) or Dropbox (UC-57), which the agent warning names. */
  readonly remoteKind: 'folder' | 'dropbox';

  private readonly clock: Clock;
  private readonly lifetimeMs: number;
  private readonly newDeviceId: () => string;
  /** Each request as the host read it, which is the only one it approves. */
  private readonly seen = new Map<string, Uint8Array>();

  constructor(
    private readonly files: RemoteFiles,
    private readonly remote: FolderRemote,
    options: FolderPairingOptions = {},
  ) {
    this.remoteKind = remote.kind;
    this.clock = options.clock ?? systemClock;
    this.lifetimeMs = options.lifetimeMs ?? LIFETIME_MS;
    this.newDeviceId = options.newDeviceId ?? randomUuid;
  }

  // The device that adds another ----------------------------------------------------------------------------------------

  async openPairing(deviceKind: PairingDeviceKind, contentKeyIds: readonly string[]): Promise<OpenedPairing> {
    await this.refuseAgent();
    if (deviceKind === 'Agent' && contentKeyIds.length === 0) {
      throw new AgentProjectsRequiredError();
    }
    await this.removeFinished();
    const pairingId = randomUuid();
    const code = newCode();
    const secret = token();
    const expiresAt = new Date(this.clock.now().getTime() + this.lifetimeMs);
    const ids = deviceKind === 'Agent' ? [...new Set(contentKeyIds)].sort() : [];
    await this.files.write(
      `${PAIRINGS}/${pairingId}/offer`,
      json({
        format: FORMAT,
        pairingId,
        deviceKind,
        contentKeyIds: ids,
        expiresAt: expiresAt.toISOString(),
        code: await hashOf('code', pairingId, code),
        secret: await hashOf('secret', pairingId, secret),
      }),
    );
    return { pairingId, secret, code, deviceKind, contentKeyIds: ids, expiresAt };
  }

  async getPairing(pairingId: string): Promise<PairingState> {
    await this.refuseAgent();
    const offer = await this.offer(pairingId);
    const status = await this.statusOf(offer);
    const raw = await this.read(`${PAIRINGS}/${pairingId}/request`);
    let requester: PairingState['requester'] = null;
    if (raw !== null && status !== 'Claimed') {
      this.seen.set(pairingId, raw);
      const { device } = decodeRequest(raw);
      requester = {
        name: device.name === '' ? device.platform : device.name,
        platform: device.platform,
        client: device.client,
        encryptionPublicKey: device.encryptionPublicKey,
        signingPublicKey: device.signingPublicKey,
      };
    }
    return {
      pairingId,
      status,
      deviceKind: offer.deviceKind,
      contentKeyIds: [...offer.contentKeyIds],
      expiresAt: offer.expiresAt,
      requester,
    };
  }

  async approvePairing(pairingId: string, sealedKeys: readonly SealedKeyUpload[]): Promise<void> {
    await this.refuseAgent();
    const offer = await this.offer(pairingId);
    if ((await this.statusOf(offer)) !== 'Requested') {
      throw new PairingFinishedError();
    }
    const raw = await this.read(`${PAIRINGS}/${pairingId}/request`);
    const seen = this.seen.get(pairingId);
    if (raw === null || seen === undefined || !sameBytes(raw, seen)) {
      // Not the request the User saw and approved: another program changed it since.
      throw new PairingFinishedError();
    }
    const expected = offer.deviceKind === 'Full' ? [null] : offer.contentKeyIds;
    const sent = sealedKeys.map((key) => key.contentKeyId);
    if (sent.length !== expected.length || !expected.every((id) => sent.includes(id))) {
      throw new TypeError('The sealed keys are not the ones this pairing hands over.');
    }
    const { device } = decodeRequest(raw);
    await this.remote.addPairedDevice({
      id: device.id,
      name: device.name === '' ? device.platform : device.name,
      platform: device.platform,
      client: device.client,
      kind: offer.deviceKind,
      projects: offer.deviceKind === 'Agent' ? [...offer.contentKeyIds] : null,
      encryptionPublicKey: device.encryptionPublicKey,
      signingPublicKey: device.signingPublicKey,
    });
    const answered = await this.create(
      `${PAIRINGS}/${pairingId}/answer`,
      json({
        format: FORMAT,
        status: 'Approved',
        sealedKeys: sealedKeys.map((key) => ({ contentKeyId: key.contentKeyId, sealedKey: toBase64(key.sealedKey) })),
      }),
    );
    if (!answered) {
      throw new PairingFinishedError();
    }
  }

  async declinePairing(pairingId: string): Promise<void> {
    await this.refuseAgent();
    const offer = await this.offer(pairingId);
    const status = await this.statusOf(offer);
    if (
      (status !== 'Open' && status !== 'Requested') ||
      !(await this.create(`${PAIRINGS}/${pairingId}/answer`, json({ format: FORMAT, status: 'Declined' })))
    ) {
      throw new PairingFinishedError();
    }
  }

  // The device that joins -----------------------------------------------------------------------------------------------

  async requestPairing(secret: PairingSecret, device: DeviceDescription): Promise<PairingRequest> {
    const offer = await this.find(secret);
    const status = await this.statusOf(offer);
    if (status === 'Expired' || status === 'Declined') {
      throw new PairingExpiredError();
    }
    if (status !== 'Open') {
      throw new PairingAlreadyRequestedError();
    }
    if (offer.deviceKind === 'Agent' && device.client !== 'Cli') {
      throw new AgentDeviceMustBeCliError();
    }
    const claimToken = token();
    const created = await this.create(
      `${PAIRINGS}/${offer.pairingId}/request`,
      json({
        format: FORMAT,
        claim: await hashOf('claim', offer.pairingId, claimToken),
        device: {
          id: this.newDeviceId(),
          name: device.name,
          platform: device.platform,
          client: device.client,
          encryptionPublicKey: toBase64(device.encryptionPublicKey),
          signingPublicKey: toBase64(device.signingPublicKey),
        },
        requestedAt: this.clock.now().toISOString(),
      }),
    );
    if (!created) {
      throw new PairingAlreadyRequestedError();
    }
    return { pairingId: offer.pairingId, claimToken, deviceKind: offer.deviceKind, expiresAt: offer.expiresAt };
  }

  async claimPairing(pairingId: string, claimToken: string): Promise<PairingClaim> {
    const offer = await this.offer(pairingId);
    const raw = await this.read(`${PAIRINGS}/${pairingId}/request`);
    const request = raw === null ? null : decodeRequest(raw);
    if (request?.claim !== (await hashOf('claim', pairingId, claimToken))) {
      throw new PairingNotFoundError();
    }
    switch (await this.statusOf(offer)) {
      case 'Requested':
        return { status: 'Requested' };
      case 'Declined':
        throw new PairingDeclinedError();
      case 'Expired':
        throw new PairingExpiredError();
      case 'Approved':
        break;
      default:
        throw new PairingNotFoundError();
    }
    const answer = await this.read(`${PAIRINGS}/${pairingId}/answer`);
    const decoded = answer === null ? null : decodeAnswer(answer);
    if (decoded?.status !== 'Approved') {
      throw new PairingNotFoundError();
    }
    // The keys are taken: the sealed keys leave the folder, and the pairing is marked done.
    await this.files.write(`${PAIRINGS}/${pairingId}/claimed`, json({ format: FORMAT }));
    await this.files.delete(`${PAIRINGS}/${pairingId}/answer`);
    return {
      status: 'Claimed',
      session: null,
      deviceId: request.device.id,
      deviceKind: offer.deviceKind,
      sealedKeys: decoded.sealedKeys,
    };
  }

  // Reading ---------------------------------------------------------------------------------------------------------

  private async refuseAgent(): Promise<void> {
    const self = await this.remote.self();
    if (self?.kind !== 'Full' || self.vaultKey === null) {
      throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotPair);
    }
  }

  private async read(path: string): Promise<Uint8Array | null> {
    if ((await this.files.stat(path)) === null) {
      return null;
    }
    return this.files.read(path);
  }

  /** Creates `path` only when nothing is there; false when something is. */
  private async create(path: string, content: Uint8Array): Promise<boolean> {
    if (this.files.create !== undefined) {
      return this.files.create(path, content);
    }
    if ((await this.files.stat(path)) !== null) {
      return false;
    }
    await this.files.write(path, content);
    return true;
  }

  private async offer(pairingId: string): Promise<Offer> {
    const raw = ID.test(pairingId) ? await this.read(`${PAIRINGS}/${pairingId}/offer`) : null;
    if (raw === null) {
      throw new PairingNotFoundError();
    }
    const offer = decodeOffer(raw);
    if (offer.pairingId !== pairingId) {
      throw new PairingNotFoundError();
    }
    return offer;
  }

  private async offers(): Promise<Offer[]> {
    const offers: Offer[] = [];
    for (const entry of await this.files.list(PAIRINGS)) {
      const [, pairingId, name] = entry.path.split('/');
      if (name !== 'offer' || pairingId === undefined) {
        continue;
      }
      try {
        offers.push(await this.offer(pairingId));
      } catch (error) {
        if (!(error instanceof PairingNotFoundError || error instanceof RemoteBadResponseError)) {
          throw error;
        }
      }
    }
    return offers;
  }

  private async find(secret: PairingSecret): Promise<Offer> {
    if ('code' in secret) {
      const code = normalizePairingCode(secret.code);
      for (const offer of await this.offers()) {
        if (offer.code === (await hashOf('code', offer.pairingId, code))) {
          return offer;
        }
      }
      throw new PairingNotFoundError();
    }
    const offer = await this.offer(secret.pairingId);
    if (offer.secret !== (await hashOf('secret', offer.pairingId, secret.secret))) {
      throw new PairingNotFoundError();
    }
    return offer;
  }

  private async statusOf(offer: Offer): Promise<PairingStatus> {
    const at = `${PAIRINGS}/${offer.pairingId}`;
    if ((await this.files.stat(`${at}/claimed`)) !== null) {
      return 'Claimed';
    }
    const answer = await this.read(`${at}/answer`);
    if (answer !== null && decodeAnswer(answer).status === 'Declined') {
      return 'Declined';
    }
    if (this.clock.now() >= offer.expiresAt) {
      return 'Expired';
    }
    if (answer !== null) {
      return 'Approved';
    }
    return (await this.files.stat(`${at}/request`)) === null ? 'Open' : 'Requested';
  }

  /** Removes every pairing that is over: expired, declined or claimed; its sealed keys go with it. */
  private async removeFinished(): Promise<void> {
    for (const offer of await this.offers()) {
      const status = await this.statusOf(offer);
      if (status === 'Expired' || status === 'Declined' || status === 'Claimed') {
        for (const entry of await this.files.list(`${PAIRINGS}/${offer.pairingId}`)) {
          await this.files.delete(entry.path);
        }
      }
    }
  }
}
