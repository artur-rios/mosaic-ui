import {
  AgentKeyStore,
  DeviceSessionStore,
  JoinByPairing,
  LocalDeviceStore,
  loadOrCreateDeviceKeys,
  MosaicError,
  normalizePairingCode,
  NotSignedInError,
  VaultKeyStore,
  type PairingDeviceKind,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type Services } from '../services';
import { keptFiles, openKept } from './kept-remote';
import { inboxOnUnlocking } from './project';

/** `mosaic pair`'s options, as commander parses them. */
export interface PairOptions {
  /** The code the other device shows; asked at a terminal when omitted. */
  code?: string;
  /** The name this device has in the device list: `Mosaic CLI on <platform>` by default. */
  name?: string;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/** `mosaic pair --json`'s shape: kept within a major version (NFR-24). Nothing secret is in it. */
export interface PairReport {
  paired: true;
  /** The account joined; null through a folder (UC-56), which has none. */
  accountId: string | null;
  deviceId: string;
  deviceKind: PairingDeviceKind;
  /** An agent device's projects' content key identifiers, whose keys it holds; empty for a full device. */
  contentKeyIds: string[];
  /** This device's fingerprint, which it showed while it waited and the approving device showed too. */
  fingerprint: string;
}

type Warn = (code: string, message: string) => void;

/** The longest name a device may have (System Requirements Document §4.5). */
const MAXIMUM_NAME_LENGTH = 100;

/** This CLI holds a device session: pairing would make a second device of it. */
class AlreadySignedInError extends MosaicError {
  constructor() {
    super(
      'already-signed-in',
      'This CLI is already signed in as a device. Sign it out with `mosaic sign-out` first to pair it again.',
    );
  }
}

function until(expiresAt: Date): string {
  return expiresAt.toISOString().replace(/\.\d+Z$/u, 'Z');
}

/**
 * `mosaic pair` (UC-11, the new device's side; FR-CL-06): joins a vault with the code another device shows, as the
 * full or the agent device the pairing was opened for. The code comes with --code or is asked at a terminal; with
 * --no-input or without a terminal and no --code, it fails naming --code (FR-CL-10). The CLI sends its public keys,
 * waits while the User approves it on the other device, then claims its device session and the keys sealed to it,
 * opens and checks them, and keeps them in the keychain or the opted-in key file: a full device the vault's keys, an
 * agent device its projects' keys alone. Nothing is kept unless every key opened; no key or code is printed.
 */
export async function pair(services: Services, options: PairOptions, warn: Warn): Promise<PairReport> {
  const { pairingGuest, pairedRemote, terminal } = services;
  const kept = keptFiles(services.keeping);
  if (kept === null && (pairingGuest === null || pairedRemote === null)) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to pair through: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const name = (options.name ?? `Mosaic CLI on ${services.devicePlatform}`).trim();
  if (name === '' || name.length > MAXIMUM_NAME_LENGTH) {
    throw new UsageError(`The device name must have 1 to ${String(MAXIMUM_NAME_LENGTH)} characters.`);
  }
  let typed = options.code;
  if (typed === undefined) {
    if (!options.input || !terminal.interactive) {
      throw new UsageError('The pairing code is missing: pass --code.');
    }
    typed = await terminal.ask('Pairing code from the other device: ');
  }
  // A code that cannot be one fails here, before anything is stored or sent.
  const code = normalizePairingCode(typed);
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  const sessions = new DeviceSessionStore(storage);
  if ((await sessions.load()) !== null) {
    throw new AlreadySignedInError();
  }
  // Through a folder (UC-56 step 5) or Dropbox (UC-57), the pairing is files there, and this device makes its own
  // identifier.
  const folder = kept === null ? null : openKept(services, storage, kept);
  if (folder !== null && (await new LocalDeviceStore(storage).load()) !== null) {
    throw new MosaicError(
      'already-paired',
      `This CLI is already a device of the vault ${kept?.kind === 'dropbox' ? 'in Dropbox' : 'in this folder'}: it does not pair again.`,
    );
  }
  const joining = new JoinByPairing({
    guest: () => {
      if (folder !== null) {
        return folder.pairing;
      }
      if (pairingGuest === null) {
        throw new NotSignedInError();
      }
      return pairingGuest();
    },
    deviceKeys: () => loadOrCreateDeviceKeys(storage),
    saveSession: (session) => sessions.save(session),
    saveDeviceId: (deviceId) => new LocalDeviceStore(storage).keep(deviceId),
    remoteFor: (session) => {
      if (folder !== null) {
        return folder.remote;
      }
      if (session === null || pairedRemote === null) {
        throw new NotSignedInError();
      }
      return pairedRemote(session);
    },
    vaultKeys: () => Promise.resolve(new VaultKeyStore(storage)),
    agentKeys: () => Promise.resolve(new AgentKeyStore(storage)),
    wait: services.wait,
  });
  const pending = await joining.request({ code }, { name, platform: services.devicePlatform, client: 'Cli' });
  warn(
    'pairing-waiting',
    `Approve "${name}" on the device you pair from, only if it shows the same security code. Security code: ${pending.fingerprint}. Waiting until ${until(pending.expiresAt)}; Ctrl+C stops.`,
  );
  const joined = await joining.complete(pending);
  if (joined.deviceKind === 'Full') {
    await inboxOnUnlocking(services, warn);
  }
  return {
    paired: true,
    accountId: joined.accountId,
    deviceId: joined.deviceId,
    deviceKind: joined.deviceKind,
    contentKeyIds: joined.contentKeyIds,
    fingerprint: pending.fingerprint,
  };
}

export function formatPair(report: PairReport): string {
  const as =
    report.deviceKind === 'Full'
      ? "as a full device. It holds the vault's keys, so it does not ask for the passphrase."
      : `as an agent device with the keys of ${String(report.contentKeyIds.length)} projects.`;
  if (report.accountId === null) {
    return `Paired: this device is ${report.deviceId} in the vault synced through this folder, ${as}\nRun \`mosaic sync\`.`;
  }
  return `Paired: this device is ${report.deviceId} in account ${report.accountId}, ${as}\nSyncing the vault's items is not available in this version yet.`;
}
