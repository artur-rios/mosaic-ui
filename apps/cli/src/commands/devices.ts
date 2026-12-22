import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  AgentLastProjectError,
  AgentProjects,
  CurrentDeviceRemovalError,
  currentDevice,
  DeviceManagement,
  DeviceSessionStore,
  FullDeviceHasNoProjectsError,
  keyReplacementPending,
  MosaicError,
  namedProjects,
  NotSignedInError,
  ProjectNotFoundError,
  sameProjectName,
  SERVER_MESSAGES,
  type AccountDevice,
  type AgentProjectReplacement,
  type AgentProjectsResult,
  type DeviceClient,
  type DeviceKind,
  type DevicePlatform,
  type KeyReplacement,
  type KeyReplacer,
  type KeysDue,
  type NamedProject,
  type Project,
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
import { projectsOver } from './project';
import { openSync, type OpenedSync } from './sync';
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
  /**
   * An agent device's projects by name, as this CLI knows them (UC-60), one for each of `projects`; null for a full
   * device, or when this CLI holds no vault. A name is null for a project this CLI does not hold.
   */
  projectNames: (string | null)[] | null;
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

function reportOf(device: AccountDevice, names: ProjectNames | null = null): DeviceReport {
  return {
    id: device.id,
    name: device.name,
    platform: device.platform,
    client: device.client,
    kind: device.kind,
    projects: device.projects === null ? null : [...device.projects],
    projectNames:
      device.projects === null || names === null
        ? null
        : device.projects.map((keyId) => names([keyId])[0]?.name ?? null),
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
  const names = list.devices.some((device) => device.projects !== null) ? await projectNamesHere(services) : null;
  return { devices: list.devices.map((device) => reportOf(device, names)), keysDue: list.keysDue };
}

/** The projects an agent device's keys name (UC-60 step 1). */
type ProjectNames = (keyIds: readonly string[]) => NamedProject[];

/** How this CLI names projects, from the vault's projects it holds; null when it cannot read them (no vault here). */
async function projectNamesHere(services: Services): Promise<ProjectNames | null> {
  try {
    const opened = await openSync(services, () => undefined, 'list devices', { syncFirst: false });
    try {
      return await namesIn(opened);
    } finally {
      opened.close();
    }
  } catch {
    return null;
  }
}

async function namesIn(opened: OpenedSync): Promise<ProjectNames | null> {
  const vault = await new VaultKeyStore(opened.storage).load();
  if (vault === null && (await new AgentKeyStore(opened.storage).load()) === null) {
    return null;
  }
  const projects = await projectsOver(opened).list();
  return (keyIds) => namedProjects(keyIds, projects, vault?.successors);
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
      : [
          `  projects: ${
            device.projects.length === 0
              ? 'none'
              : [...new Set(device.projects.map((keyId, index) => device.projectNames?.[index] ?? keyId))].join(', ')
          }`,
        ]),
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

/** A project as `mosaic device projects --json` names it: its current key, its id and name when this CLI holds it. */
export interface DeviceProjectReport {
  keyId: string;
  projectId: string | null;
  name: string | null;
}

/** `mosaic device projects --json`'s shape (UC-60): kept within a major version (NFR-24). No key is in it. */
export interface DeviceProjectsReport {
  deviceId: string;
  name: string;
  /** The agent device's projects, after the change. */
  projects: DeviceProjectReport[];
  added: DeviceProjectReport[];
  removed: DeviceProjectReport[];
  /**
   * What became of each removed project's key (step 4): `replaced`, sealed only to the devices that keep the project;
   * `deferred`, resumed by the next `mosaic sync` or `mosaic keys replace`; `held`, another device replacing the keys
   * replaces it; `passphrase-needed`, waiting for `mosaic keys replace` with the vault passphrase.
   */
  keyReplacements: { keyId: string; state: AgentProjectReplacement }[];
  /** The projects not taken because the change stopped midway; what was done stays done. Absent when it finished. */
  left?: { keyIds: string[]; reason: 'offline' | 'held' };
  /** Its last project was to be taken, and the device was removed instead (AF-01). Absent otherwise. */
  deviceRemoval?: RemoveDeviceReport;
}

/** `mosaic device projects`'s options, as commander parses them. */
export interface DeviceProjectsOptions extends Omit<ReplaceKeysOptions, 'input'> {
  deviceId: string;
  /** The projects to give it, by key, name or id. */
  add?: string[];
  /** The projects to take from it, by key, name or id. */
  remove?: string[];
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/** The person said no to removing an agent device instead of taking its last project (UC-60 AF-01). */
export class AgentProjectsCancelledError extends MosaicError {
  constructor() {
    super('agent-projects-cancelled', 'Nothing was changed.');
  }
}

/** The project `wanted` names among `projects`: by its key, its name or its id. */
function projectNamed(projects: readonly Project[], wanted: string): Project {
  const text = wanted.trim();
  const found =
    projects.find((project) => project.key.toLowerCase() === text.toLowerCase() || project.id === text) ??
    projects.find((project) => sameProjectName(project.name, text));
  if (found === undefined) {
    throw new ProjectNotFoundError();
  }
  return found;
}

/**
 * `mosaic device projects <id>` (UC-60, FR-DV-06): an agent device's projects by name; with --add and --remove, changed
 * from this CLI, an unlocked full device. A project given is sealed to the agent device alone, which reads its items,
 * older ones too, at its next sync; a project taken goes at once, and its key is replaced, sealed only to the devices
 * that keep it, "n of m" said on standard error. Its last project is refused (AF-01): at a terminal, removing the device
 * instead is offered; without one, or with --no-input, it fails, exit 8. An agent device is refused (FR-CL-12).
 */
export async function deviceProjects(
  services: Services,
  options: DeviceProjectsOptions,
  warn: Warn,
): Promise<DeviceProjectsReport> {
  const deviceId = options.deviceId.trim();
  if (deviceId === '') {
    throw new UsageError('Name the agent device by its id, as `mosaic device list` shows it.');
  }
  const { list, device } = await (await management(services, warn)).find(deviceId);
  if (currentDevice(list)?.kind === 'Agent') {
    throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotChangeProjects);
  }
  if (device.kind !== 'Agent') {
    throw new FullDeviceHasNoProjectsError();
  }
  const add = options.add ?? [];
  const remove = options.remove ?? [];
  const opened = await openSync(services, warn, 'change projects');
  try {
    const vault = await new VaultKeyStore(opened.storage).load();
    if (vault === null) {
      throw new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotChangeProjects);
    }
    const projects = await projectsOver(opened).list();
    const names = (keyIds: readonly string[]) => namedProjects(keyIds, projects, vault.successors);
    const report = (result: AgentProjectsResult | null, now: AccountDevice): DeviceProjectsReport => ({
      deviceId: device.id,
      name: device.name,
      projects: names(now.projects ?? []),
      added: names(result?.added ?? []),
      removed: names(result?.removed ?? []),
      keyReplacements: result?.replacements ?? [],
      ...(result?.left === undefined ? {} : { left: { keyIds: result.left.keyIds, reason: result.left.reason } }),
    });
    if (add.length === 0 && remove.length === 0) {
      return report(null, device);
    }
    const keyOf = (wanted: string) => projectNamed(projects, wanted).contentKeyId;
    const change = { add: add.map(keyOf), remove: remove.map(keyOf) };
    const changer = new AgentProjects({
      remote: opened.remote,
      storage: () => Promise.resolve(opened.storage),
      replacement: keyReplacerOf(opened, options.limits),
    });
    let result: AgentProjectsResult;
    try {
      result = await changer.change(device.id, change, ({ removal, removals, keyId, step }) => {
        if (step === null) {
          const name = names([keyId])[0]?.name ?? 'a project';
          warn(
            'project-key-replacement-progress',
            `Taking “${name}” away (${String(removal)} of ${String(removals)}): replacing its key.`,
          );
        }
      });
    } catch (error) {
      if (!(error instanceof AgentLastProjectError)) {
        throw error;
      }
      return { ...report(null, device), deviceRemoval: await removeInstead(services, options, device, warn) };
    }
    const after = (await (await management(services, warn)).find(device.id)).device;
    return report(result, after);
  } finally {
    opened.close();
  }
}

/**
 * UC-60 AF-01: an agent device keeps at least one project. At a terminal, removing it instead (UC-14) is offered; no
 * changes nothing. Without a terminal, or with --no-input, the refusal stands.
 */
async function removeInstead(
  services: Services,
  options: DeviceProjectsOptions,
  device: AccountDevice,
  warn: Warn,
): Promise<RemoveDeviceReport> {
  if (!options.input || !services.terminal.interactive) {
    throw new AgentLastProjectError();
  }
  const answer = await services.terminal.ask(
    `${device.name} keeps at least one project: it cannot lose its last. Remove the device instead? It is signed out at once. [y/N] `,
  );
  if (!/^y(es)?$/iu.test(answer.trim())) {
    throw new AgentProjectsCancelledError();
  }
  return removeDevice(services, { deviceId: device.id, yes: true, input: options.input, limits: options.limits }, warn);
}

function projectNames(projects: readonly DeviceProjectReport[]): string {
  return projects.map((project) => project.name ?? `a project this device does not hold (${project.keyId})`).join(', ');
}

export function formatDeviceProjects(report: DeviceProjectsReport): string {
  if (report.deviceRemoval !== undefined) {
    return formatRemoveDevice(report.deviceRemoval);
  }
  const lines = [
    `${report.name}'s projects: ${report.projects.length === 0 ? 'none' : projectNames(report.projects)}.`,
  ];
  if (report.added.length > 0) {
    lines.push(`Given: ${projectNames(report.added)}. It reads their items, older ones too, at its next sync.`);
  }
  if (report.removed.length > 0) {
    lines.push(
      `Taken away: ${projectNames(report.removed)}. It drops their items at its next sync, and the server no longer sends them.`,
    );
  }
  for (const { keyId, state } of report.keyReplacements) {
    const name = report.removed.find((project) => project.keyId === keyId)?.name ?? 'a project';
    lines.push(
      state === 'replaced'
        ? `The key of “${name}” is replaced, sealed only to the devices that keep it.`
        : state === 'passphrase-needed'
          ? `The key of “${name}” is due to be replaced with the vault key: run \`mosaic keys replace\`, which asks for the vault passphrase.`
          : state === 'held'
            ? `The key of “${name}” is due: the device replacing the keys now replaces it too.`
            : `The key of “${name}” is due, and is replaced at the next \`mosaic sync\` or \`mosaic keys replace\`.`,
    );
  }
  if (report.left !== undefined) {
    lines.push(
      report.left.reason === 'offline'
        ? 'The server could not be reached midway: the other projects were not taken. Run the command again.'
        : 'Another device began replacing the keys midway: the other projects were not taken. Run the command again once it is done.',
    );
  }
  return lines.join('\n');
}
