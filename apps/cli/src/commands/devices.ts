import {
  AgentDeviceRefusedError,
  CurrentDeviceRemovalError,
  currentDevice,
  DeviceManagement,
  DeviceSessionStore,
  keyReplacementPending,
  MosaicError,
  NotSignedInError,
  SERVER_MESSAGES,
  type AccountDevice,
  type DeviceClient,
  type DeviceKind,
  type DevicePlatform,
  type KeyReplacement,
  type KeyReplacer,
  type KeysDue,
  VaultKeyStore,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type Services } from '../services';
import {
  carryOutReplacement,
  KeyReplacementCancelledError,
  keyReplacementText,
  keyReplacerOf,
  prepareReplacement,
  type KeyReplacementReport,
  type ReplaceKeysOptions,
} from './keys';
import { keptFiles, openKept } from './kept-remote';
import { openSync } from './sync';
import { deviceSessionsIn } from './session';

type Warn = (code: string, message: string) => void;

/** A device as `mosaic device list --json` reports it: kept within a major version (NFR-24). No key is in it. */
export interface DeviceReport {
  id: string;
  name: string;
  platform: DevicePlatform;
  client: DeviceClient;
  kind: DeviceKind;
  /** An agent device's projects, as the identifiers of their content keys; null for a full device. */
  projects: string[] | null;
  signedInAt: string;
  lastActiveAt: string;
  /** Whether it is this CLI. */
  current: boolean;
}

/** `mosaic device list --json`'s shape: kept within a major version (NFR-24). */
export interface DeviceListReport {
  devices: DeviceReport[];
  /** The keys removed devices held that are due to be replaced; null for an agent device. */
  keysDue: KeysDue | null;
}

/** `mosaic device remove --json`'s shape: kept within a major version (NFR-24). */
export interface RemoveDeviceReport {
  removed: true;
  deviceId: string;
  name: string;
  /**
   * What became of the keys it held (UC-59), as `mosaic keys replace` says it; `deferred` when they stay due for a full
   * device to replace (this CLI is not one, or the remote could not be reached), `none` when no key was due.
   */
  keyReplacement: KeyReplacementReport['keyReplacement'] | 'deferred';
  keysDue: KeysDue;
  /** The items re-encrypted with the new keys, once replaced. */
  reEncrypted?: number;
  /** The vault's new recovery key, with --yes only: its one showing (UC-09's convention). */
  recoveryKey?: string;
}

/** `mosaic device remove`'s options, as commander parses them. */
export interface RemoveDeviceOptions extends Omit<ReplaceKeysOptions, 'input'> {
  deviceId: string;
  /** Remove without asking (FR-CL-10), and replace the vault key without asking whether its recovery key was saved. */
  yes?: boolean;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/** The person said no to removing the device (UC-14 step 2). */
export class DeviceRemovalCancelledError extends MosaicError {
  constructor() {
    super('device-removal-cancelled', 'Nothing was removed.');
  }
}

/** The account's devices, through the server, with this CLI's session renewed as needed. */
async function management(services: Services, warn: Warn, keyReplacement?: KeyReplacement): Promise<DeviceManagement> {
  const kept = keptFiles(services.keeping);
  if (kept !== null) {
    // Through a folder (UC-56) or Dropbox (UC-57), the devices are its signed device list, which this CLI reads and,
    // removing, signs.
    const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
    const { remote } = openKept(services, storage, kept);
    return new DeviceManagement({ remote: () => remote, keyReplacement });
  }
  const { sessions: anonymous, vaultRemote } = services;
  if (anonymous === null || vaultRemote === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to manage devices through: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  if ((await new DeviceSessionStore(storage).load()) === null) {
    throw new NotSignedInError();
  }
  // A session found ended (this device was removed meanwhile) takes its keys and details with it (UC-14 step 5).
  const sessions = deviceSessionsIn(services, storage, (renewalToken) => anonymous().renewSession(renewalToken));
  return new DeviceManagement({ remote: () => vaultRemote(sessions), keyReplacement });
}

/** The key replacement of this CLI when it is a full device of a vault that syncs (UC-59); null otherwise. */
async function replacingHere(
  services: Services,
  warn: Warn,
  options: RemoveDeviceOptions,
): Promise<{ replacer: KeyReplacer; close: () => void } | null> {
  if (services.keeping?.kind === 'device') {
    return null;
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  if ((await new VaultKeyStore(storage).load()) === null) {
    return null;
  }
  const opened = await openSync(services, warn, 'replace keys', { syncFirst: false });
  return { replacer: keyReplacerOf(opened, options.limits), close: opened.close };
}

function reportOf(device: AccountDevice): DeviceReport {
  return {
    id: device.id,
    name: device.name,
    platform: device.platform,
    client: device.client,
    kind: device.kind,
    projects: device.projects === null ? null : [...device.projects],
    signedInAt: device.signedInAt.toISOString(),
    lastActiveAt: device.lastActiveAt.toISOString(),
    current: device.current,
  };
}

function describe(device: Pick<AccountDevice, 'platform' | 'client' | 'kind'>): string {
  const client = device.client === 'Cli' ? 'Mosaic CLI' : 'Mosaic app';
  return `${device.platform} · ${client} · ${device.kind === 'Agent' ? 'agent device' : 'full device'}`;
}

function instant(iso: string): string {
  return iso.replace(/\.\d+Z$/u, 'Z');
}

/**
 * `mosaic device list` (UC-14 step 1, FR-DV-01): the account's devices still signed in, this CLI marked, each with its
 * platform, client, kind, an agent device's projects, sign-in date and last activity, and the keys removed devices
 * held that are due to be replaced. Any device may list them, an agent device included.
 */
export async function listDevices(services: Services, warn: Warn): Promise<DeviceListReport> {
  const list = await (await management(services, warn)).list();
  return { devices: list.devices.map(reportOf), keysDue: list.keysDue };
}

/** Asks whether to remove `device` at a terminal; without one, or with --no-input, fails naming --yes (FR-CL-10). */
async function confirm(services: Services, options: RemoveDeviceOptions, device: AccountDevice): Promise<void> {
  const question = `Remove ${device.name} (${describe(device)})? It is signed out at once, and removes its keys when it next reaches the server.`;
  if (!options.input || !services.terminal.interactive) {
    throw new UsageError(`Removing ${device.name} asks you to confirm. Pass --yes to remove it without asking.`);
  }
  const answer = await services.terminal.ask(`${question} [y/N] `);
  if (!/^y(es)?$/iu.test(answer.trim())) {
    throw new DeviceRemovalCancelledError();
  }
}

/**
 * `mosaic device remove <id>` (UC-14 steps 2–4, FR-DV-02, FR-DV-03): removes another device of the account, once a
 * person at a terminal confirmed it, or with --yes. The server ends its session and revokes its keys, and the keys it
 * held become due to be replaced, which comes with a later version (UC-59). This CLI itself is refused, pointing to
 * `mosaic sign-out` (AF-01); a device the account does not have is not found (AF-02); an agent device removes none
 * (AF-04). Destructive but not secret-bearing, so --yes may answer for a script, as `mosaic sign-out --yes` does.
 */
export async function removeDevice(
  services: Services,
  options: RemoveDeviceOptions,
  warn: Warn,
): Promise<RemoveDeviceReport> {
  const deviceId = options.deviceId.trim();
  if (deviceId === '') {
    throw new UsageError('Name the device to remove by its id, as `mosaic device list` shows it.');
  }
  const { list, device } = await (await management(services, warn)).find(deviceId);
  if (device.current) {
    throw new CurrentDeviceRemovalError(
      "This is the device you are using: sign it out with `mosaic sign-out` instead. Removing is for the account's other devices.",
    );
  }
  if (currentDevice(list)?.kind === 'Agent') {
    throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotRemove);
  }
  if (options.yes !== true) {
    await confirm(services, options, device);
  }
  // UC-59: this CLI, a full device, replaces the keys the removed one held: a full device's with the vault passphrase,
  // asked (and checked) before anything is removed; an agent device's at once, without asking.
  const replacing = await replacingHere(services, warn, options);
  try {
    const made =
      replacing !== null && device.kind === 'Full'
        ? await prepareReplacement(replacing.replacer, services, options, warn)
        : null;
    const { removed, replacement } = await (await management(services, warn, replacing?.replacer)).remove(device, list);
    const report = {
      removed: true as const,
      deviceId: removed.deviceId,
      name: device.name,
      keysDue: removed.keysDue,
    };
    if (replacement.state !== 'passphrase-needed' || made === null) {
      await made?.discard();
      return { ...report, keyReplacement: replacement.state };
    }
    try {
      const replaced = await carryOutReplacement(made, services, options, warn);
      return {
        ...report,
        keyReplacement: replaced.keyReplacement,
        reEncrypted: replaced.reEncrypted,
        ...(replaced.recoveryKey === undefined ? {} : { recoveryKey: replaced.recoveryKey }),
      };
    } catch (error) {
      // The device is removed either way; its keys stay due for `mosaic keys replace` (AF-03).
      if (error instanceof KeyReplacementCancelledError) {
        return { ...report, keyReplacement: 'passphrase-needed' };
      }
      throw error;
    }
  } finally {
    replacing?.close();
  }
}

function keysDueText(keys: KeysDue): string {
  const claim = keys.claim ?? null;
  if (claim !== null && claim.expiresAt > new Date()) {
    return `${claim.deviceName ?? 'Another device'} is replacing the keys removed devices held.`;
  }
  return keys.vaultKey
    ? "The vault's keys, which removed devices held, are due to be replaced: run `mosaic keys replace` on a full device."
    : "Projects' keys, which removed agent devices held, are due to be replaced: run `mosaic keys replace` on a full device.";
}

export function formatDeviceList(report: DeviceListReport): string {
  const lines = report.devices.flatMap((device) => [
    device.current ? `${device.name} (this device)` : device.name,
    `  id: ${device.id}`,
    `  ${describe(device)}`,
    ...(device.projects === null
      ? []
      : [`  projects: ${device.projects.length === 0 ? 'none' : device.projects.join(', ')}`]),
    `  signed in ${instant(device.signedInAt)}, last active ${instant(device.lastActiveAt)}`,
  ]);
  if (report.devices.length === 0) {
    lines.push('No device of this account is signed in.');
  }
  if (report.keysDue !== null && keyReplacementPending(report.keysDue)) {
    lines.push('', keysDueText(report.keysDue));
  }
  return lines.join('\n');
}

export function formatRemoveDevice(report: RemoveDeviceReport): string {
  const lines = [`Removed ${report.name}: it is signed out, and removes its keys when it next reaches the server.`];
  if (report.keyReplacement === 'deferred') {
    lines.push(
      report.keysDue.vaultKey
        ? "The removed device held the vault's keys, which are due to be replaced: run `mosaic keys replace` on a full device."
        : "The removed device held its projects' keys, which are due to be replaced: run `mosaic keys replace` on a full device.",
      'Until they are, a copy it kept can still open what it could open before.',
    );
  } else if (report.keyReplacement !== 'none') {
    lines.push(
      ...keyReplacementText({
        keyReplacement: report.keyReplacement,
        vaultKey: report.keysDue.vaultKey,
        reEncrypted: report.reEncrypted ?? 0,
        ...(report.recoveryKey === undefined ? {} : { recoveryKey: report.recoveryKey }),
      }),
    );
  }
  lines.push(
    'If the device was lost or stolen, also change your account password, so it cannot be used to sign in again.',
  );
  return lines.join('\n');
}
