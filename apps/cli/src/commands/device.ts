import {
  AddDevice,
  agentReachWarning,
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessionStore,
  deviceFingerprint,
  formatPairingCode,
  MosaicError,
  NotSignedInError,
  PairingDeclinedError,
  PairingExpiredError,
  VaultKeyStore,
  type DeviceClient,
  type DevicePlatform,
  type PairingDeviceKind,
  type PairingHost,
  type PairingState,
  type RemoteKind,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type Services } from '../services';
import { keptFolder, openFolder } from './folder';
import { deviceSessionsIn } from './session';

/** `mosaic device add`'s options, as commander parses them. */
export interface AddDeviceOptions {
  /** `full` or `agent`. */
  kind: string;
  /** An agent device's projects, by identifier: at least one (AF-07). */
  project: string[];
  /** False with --no-input: never ask (FR-CL-10). Approving is always asked, so this fails. */
  input: boolean;
}

/** `mosaic device add --json`'s shape: kept within a major version (NFR-24). Nothing secret is in it. */
export interface AddDeviceReport {
  /** Whether the User approved the device; false when they declined it. */
  approved: boolean;
  deviceKind: PairingDeviceKind;
  requester: { name: string; platform: DevicePlatform; client: DeviceClient };
  /** The fingerprint of the public keys the device sent, which the User compared with the one it shows. */
  fingerprint: string;
}

type Warn = (code: string, message: string) => void;

/** How often the CLI asks whether a device asked to pair. */
export const REQUEST_POLL_MS = 2000;

const KINDS: Readonly<Record<string, PairingDeviceKind>> = { full: 'Full', agent: 'Agent' };

function kindName(kind: PairingDeviceKind): string {
  return kind === 'Full' ? 'a full device' : 'an agent device';
}

function until(expiresAt: Date): string {
  return expiresAt.toISOString().replace(/\.\d+Z$/u, 'Z');
}

/** Reads the pairing until a device asks (step 4), the pairing expires (AF-01) or it is declined. */
async function requested(services: Services, adding: AddDevice, pairingId: string): Promise<PairingState> {
  for (;;) {
    await services.wait(REQUEST_POLL_MS);
    const state = await adding.read(pairingId);
    if (state.status === 'Requested' && state.requester !== null) {
      return state;
    }
    if (state.status === 'Expired') {
      throw new PairingExpiredError();
    }
    if (state.status === 'Declined') {
      throw new PairingDeclinedError();
    }
  }
}

/**
 * `mosaic device add` (UC-11, the Other device's side, FR-CL-02): from a CLI that holds the vault's keys, opens a
 * pairing for a full device, or an agent device and its projects (AF-07), prints the code (the QR code is the app's),
 * waits for a device to ask, prints its name, platform, client, kind and fingerprint, and asks to approve it. Approving
 * seals the vault key, or each project's key, to that device's public key: only the keys whose fingerprint was shown.
 * Approval is always a person's answer at a terminal: with --no-input or without one it fails, and no option approves
 * for them. An agent device cannot add devices.
 */
export async function addDevice(services: Services, options: AddDeviceOptions, warn: Warn): Promise<AddDeviceReport> {
  const deviceKind = KINDS[options.kind.toLowerCase()];
  if (deviceKind === undefined) {
    throw new UsageError('--kind is full or agent.');
  }
  if (deviceKind === 'Full' && options.project.length > 0) {
    throw new UsageError('Pass --project with --kind agent.');
  }
  const { terminal, sessions: anonymous, pairingHost } = services;
  if (!options.input || !terminal.interactive) {
    throw new UsageError(
      'Adding a device needs you at a terminal to approve it: run `mosaic device add` at a terminal without --no-input. No option approves it for you.',
    );
  }
  const folderPath = keptFolder(services.keeping);
  if (folderPath === null && (anonymous === null || pairingHost === null)) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to pair through: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  if (folderPath === null && (await new DeviceSessionStore(storage).load()) === null) {
    throw new NotSignedInError();
  }
  const vaultKeys = new VaultKeyStore(storage);
  if ((await vaultKeys.load()) === null && (await new AgentKeyStore(storage).load()) !== null) {
    throw new AgentDeviceRefusedError('An agent device cannot add devices. Add it from a full device.');
  }
  let host: PairingHost;
  if (folderPath !== null) {
    // Through a folder (UC-56 step 5), the pairing is files there, and the device joins its signed device list.
    host = openFolder(services, storage, folderPath).pairing;
  } else if (anonymous !== null && pairingHost !== null) {
    host = pairingHost(deviceSessionsIn(services, storage, (renewalToken) => anonymous().renewSession(renewalToken)));
  } else {
    throw new NotSignedInError();
  }
  const adding = new AddDevice({
    host: () => host,
    keys: () => Promise.resolve(vaultKeys),
    projects: services.projects,
  });
  const reach = deviceKind === 'Agent' ? agentReachWarning(host.remoteKind as RemoteKind) : null;
  if (reach !== null) {
    // FR-RM-06, before the code.
    warn('agent-reach', reach);
  }
  let contentKeyIds: string[] = [];
  if (deviceKind === 'Agent') {
    const pairable = await adding.pairableProjects();
    contentKeyIds = options.project.map((projectId) => {
      const found = pairable.find((project) => project.projectId === projectId);
      if (found === undefined) {
        throw new UsageError(`No project "${projectId}" is on this device.`);
      }
      return found.contentKeyId;
    });
  }

  const opened = await adding.open(deviceKind, contentKeyIds);
  warn(
    'pairing-code',
    `On the new device, run \`mosaic pair\` or choose "Pair with another device" in the app, and type ${formatPairingCode(opened.code)}. It works once, for ${kindName(deviceKind)}, until ${until(opened.expiresAt)}; Ctrl+C stops.`,
  );
  const state = await requested(services, adding, opened.pairingId);
  const requester = state.requester;
  if (requester === null) {
    throw new PairingExpiredError();
  }
  const fingerprint = await deviceFingerprint(requester.encryptionPublicKey, requester.signingPublicKey);
  const client = requester.client === 'Cli' ? 'the Mosaic CLI' : 'the Mosaic app';
  warn(
    'pairing-requested',
    `${requester.name} (${requester.platform}, ${client}) asks to join your vault as ${kindName(deviceKind)}. Security code: ${fingerprint}. Approve only if the new device shows the same code.`,
  );
  const answer = (await terminal.ask('Approve this device? [y/N] ')).trim().toLowerCase();
  const approved = answer === 'y' || answer === 'yes';
  // The keys are sealed to the requester read above, whose fingerprint was shown: to no other.
  if (approved) {
    await adding.approve(state);
  } else {
    await adding.decline(opened.pairingId);
  }
  return {
    approved,
    deviceKind,
    requester: { name: requester.name, platform: requester.platform, client: requester.client },
    fingerprint,
  };
}

export function formatAddDevice(report: AddDeviceReport): string {
  return report.approved
    ? `Approved ${report.requester.name} as ${kindName(report.deviceKind)}: it finishes joining by itself.`
    : `Declined ${report.requester.name}: the pairing is closed and no key was handed over.`;
}
