import type { DeviceDescription, DeviceSession } from '../accounts/accounts-client';
import { AgentDeviceRefusedError } from '../accounts/errors';
import {
  AgentDeviceMustBeCliError,
  AgentProjectsRequiredError,
  PairingAlreadyRequestedError,
  PairingDeclinedError,
  PairingExpiredError,
  PairingFinishedError,
  PairingNotFoundError,
} from '../pairing/errors';
import { PAIRING_CODE_ALPHABET, PAIRING_CODE_LENGTH, normalizePairingCode } from '../pairing/pairing-code';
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
  SealedKeyUpload,
} from '../pairing/pairing-remote';
import { systemClock, type Clock } from '../platform/clock';
import { randomUuid } from '../vault/content-keys';

type PairingMethod =
  'openPairing' | 'getPairing' | 'approvePairing' | 'declinePairing' | 'requestPairing' | 'claimPairing';

interface StoredPairing {
  pairingId: string;
  secret: string;
  code: string;
  deviceKind: PairingDeviceKind;
  contentKeyIds: string[];
  expiresAt: Date;
  status: PairingStatus;
  requester: DeviceDescription | null;
  claimToken: string | null;
  sealedKeys: SealedKeyUpload[] | null;
}

export interface MemoryPairingOptions {
  clock?: Clock;
  /** How long a pairing works; the server's default. */
  lifetimeMs?: number;
  /** The calling device's kind, for the host's operations: an agent device is refused, as the server refuses it. */
  hostKind?: PairingDeviceKind;
  /** The account the paired devices join. */
  accountId?: string;
}

function token(): string {
  return randomUuid().replaceAll('-', '');
}

function code(): string {
  const random = crypto.getRandomValues(new Uint8Array(PAIRING_CODE_LENGTH));
  return [...random].map((byte) => PAIRING_CODE_ALPHABET.charAt(byte % PAIRING_CODE_ALPHABET.length)).join('');
}

/**
 * A pairing server in memory, both sides (the Testing Specification, §6.2), for the pairing flows' and the screens'
 * tests: it keeps each pairing's state as the server does (UC-11), refuses as the server refuses (AF-01 to AF-04, AF-07),
 * expires pairings on its clock, answers a made-up device session on a claim, and records every call.
 */
export class MemoryPairing implements PairingHost, PairingGuest {
  readonly remoteKind = 'server';
  readonly calls: { method: PairingMethod; args: unknown[] }[] = [];
  private readonly pairings = new Map<string, StoredPairing>();
  private readonly failures = new Map<PairingMethod, Error[]>();
  private readonly clock: Clock;
  private readonly lifetimeMs: number;
  private devices = 0;

  constructor(private readonly options: MemoryPairingOptions = {}) {
    this.clock = options.clock ?? systemClock;
    this.lifetimeMs = options.lifetimeMs ?? 600_000;
  }

  /** The next call of `method` fails with `error` (several queue up, one per call). */
  failNext(method: PairingMethod, error: Error): void {
    this.failures.set(method, [...(this.failures.get(method) ?? []), error]);
  }

  /** The sealed keys an approval sent, as the server stores them; null before an approval. */
  sealedKeysOf(pairingId: string): SealedKeyUpload[] | null {
    return this.pairings.get(pairingId)?.sealedKeys ?? null;
  }

  openPairing(deviceKind: PairingDeviceKind, contentKeyIds: readonly string[]): Promise<OpenedPairing> {
    return this.call('openPairing', [deviceKind, contentKeyIds], () => {
      this.refuseAgent();
      if (deviceKind === 'Agent' && contentKeyIds.length === 0) {
        throw new AgentProjectsRequiredError();
      }
      const pairing: StoredPairing = {
        pairingId: randomUuid(),
        secret: token(),
        code: code(),
        deviceKind,
        contentKeyIds: deviceKind === 'Agent' ? [...contentKeyIds].sort() : [],
        expiresAt: new Date(this.clock.now().getTime() + this.lifetimeMs),
        status: 'Open',
        requester: null,
        claimToken: null,
        sealedKeys: null,
      };
      this.pairings.set(pairing.pairingId, pairing);
      const { pairingId, secret, code: shown, contentKeyIds: ids, expiresAt } = pairing;
      return { pairingId, secret, code: shown, deviceKind, contentKeyIds: ids, expiresAt };
    });
  }

  getPairing(pairingId: string): Promise<PairingState> {
    return this.call('getPairing', [pairingId], () => {
      this.refuseAgent();
      const pairing = this.find(pairingId);
      return {
        pairingId,
        status: this.statusOf(pairing),
        deviceKind: pairing.deviceKind,
        contentKeyIds: [...pairing.contentKeyIds],
        expiresAt: pairing.expiresAt,
        requester:
          pairing.requester === null || pairing.status === 'Claimed'
            ? null
            : {
                name: pairing.requester.name === '' ? pairing.requester.platform : pairing.requester.name,
                platform: pairing.requester.platform,
                client: pairing.requester.client,
                encryptionPublicKey: pairing.requester.encryptionPublicKey.slice(),
                signingPublicKey: pairing.requester.signingPublicKey.slice(),
              },
      };
    });
  }

  approvePairing(pairingId: string, sealedKeys: readonly SealedKeyUpload[]): Promise<void> {
    return this.call('approvePairing', [pairingId, sealedKeys], () => {
      this.refuseAgent();
      const pairing = this.find(pairingId);
      if (this.statusOf(pairing) !== 'Requested') {
        throw new PairingFinishedError();
      }
      const expected = pairing.deviceKind === 'Full' ? [null] : pairing.contentKeyIds;
      const sent = sealedKeys.map((key) => key.contentKeyId);
      if (sent.length !== expected.length || !expected.every((id) => sent.includes(id))) {
        throw new TypeError('The sealed keys are not the ones this pairing hands over.');
      }
      pairing.sealedKeys = sealedKeys.map((key) => ({ ...key, sealedKey: key.sealedKey.slice() }));
      pairing.status = 'Approved';
    });
  }

  declinePairing(pairingId: string): Promise<void> {
    return this.call('declinePairing', [pairingId], () => {
      this.refuseAgent();
      const pairing = this.find(pairingId);
      if (!['Open', 'Requested'].includes(this.statusOf(pairing))) {
        throw new PairingFinishedError();
      }
      pairing.status = 'Declined';
    });
  }

  requestPairing(secret: PairingSecret, device: DeviceDescription): Promise<PairingRequest> {
    return this.call('requestPairing', [secret, device], () => {
      const pairing =
        'code' in secret
          ? [...this.pairings.values()].find(
              (each) =>
                each.code === normalizePairingCode(secret.code) &&
                ['Open', 'Requested', 'Approved'].includes(each.status),
            )
          : [...this.pairings.values()].find(
              (each) => each.pairingId === secret.pairingId && each.secret === secret.secret,
            );
      if (pairing === undefined) {
        throw new PairingNotFoundError();
      }
      const status = this.statusOf(pairing);
      if (status === 'Expired' || status === 'Declined') {
        throw new PairingExpiredError();
      }
      if (status !== 'Open') {
        throw new PairingAlreadyRequestedError();
      }
      if (pairing.deviceKind === 'Agent' && device.client !== 'Cli') {
        throw new AgentDeviceMustBeCliError();
      }
      pairing.requester = {
        ...device,
        encryptionPublicKey: device.encryptionPublicKey.slice(),
        signingPublicKey: device.signingPublicKey.slice(),
      };
      pairing.claimToken = token();
      pairing.status = 'Requested';
      return {
        pairingId: pairing.pairingId,
        claimToken: pairing.claimToken,
        deviceKind: pairing.deviceKind,
        expiresAt: pairing.expiresAt,
      };
    });
  }

  claimPairing(pairingId: string, claimToken: string): Promise<PairingClaim> {
    return this.call('claimPairing', [pairingId, claimToken], () => {
      const pairing = this.pairings.get(pairingId);
      if (pairing?.claimToken !== claimToken) {
        throw new PairingNotFoundError();
      }
      switch (this.statusOf(pairing)) {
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
      this.devices += 1;
      const session: DeviceSession = {
        accountId: this.options.accountId ?? 'paired-account',
        deviceId: `paired-device-${String(this.devices)}`,
        accessToken: `access-${String(this.devices)}`,
        accessTokenExpiresAt: new Date(this.clock.now().getTime() + 900_000).toISOString(),
        renewalToken: `renewal-${String(this.devices)}`,
        renewalTokenExpiresAt: new Date(this.clock.now().getTime() + 30 * 86_400_000).toISOString(),
      };
      const sealedKeys = (pairing.sealedKeys ?? []).map((key) => ({
        kind: key.contentKeyId === null ? ('VaultKey' as const) : ('ContentKey' as const),
        contentKeyId: key.contentKeyId,
        contentKeyKind: key.contentKeyId === null ? null : ('Project' as const),
        sealedKey: key.sealedKey.slice(),
      }));
      pairing.status = 'Claimed';
      pairing.claimToken = null;
      pairing.sealedKeys = null;
      return { status: 'Claimed', session, deviceId: session.deviceId, deviceKind: pairing.deviceKind, sealedKeys };
    });
  }

  private statusOf(pairing: StoredPairing): PairingStatus {
    return ['Open', 'Requested', 'Approved'].includes(pairing.status) && this.clock.now() >= pairing.expiresAt
      ? 'Expired'
      : pairing.status;
  }

  private find(pairingId: string): StoredPairing {
    const pairing = this.pairings.get(pairingId);
    if (pairing === undefined) {
      throw new PairingNotFoundError();
    }
    return pairing;
  }

  private refuseAgent(): void {
    if (this.options.hostKind === 'Agent') {
      throw new AgentDeviceRefusedError('An agent device cannot add devices. Use a full device.');
    }
  }

  private call<T>(method: PairingMethod, args: unknown[], work: () => T): Promise<T> {
    this.calls.push({ method, args });
    const failure = this.failures.get(method)?.shift();
    if (failure !== undefined) {
      return Promise.reject(failure);
    }
    try {
      return Promise.resolve(work());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }
}
