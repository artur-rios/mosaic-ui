import { DEFAULT_RETRY_AFTER_SECONDS, type DeviceClient, type DevicePlatform } from '../accounts/accounts-client';
import { AgentDeviceRefusedError, TooManyAttemptsError } from '../accounts/errors';
import { SERVER_MESSAGES } from '../accounts/server-messages';
import { fromBase64 } from '../encoding';
import { RemoteRefusedError } from '../remotes/errors';
import {
  formerSigner,
  type AccountDevice,
  type DeviceKind,
  type DeviceList,
  type KeysDue,
  type RemovedDevice,
  type TakenProject,
  type RemovedSigner,
} from './devices';
import {
  AgentLastProjectError,
  CurrentDeviceRemovalError,
  DeviceNotFoundError,
  FullDeviceHasNoProjectsError,
  ProjectKeyReplacedError,
} from './errors';

// The device endpoints of a Mosaic server (System Requirements Document §5.4) as ServerRemote reads them:
// `GET /api/devices` and `DELETE /api/devices/{id}` (UC-14).

const PLATFORMS: readonly DevicePlatform[] = ['Android', 'Linux', 'Windows', 'Web'];
const CLIENTS: readonly DeviceClient[] = ['App', 'Cli'];
const KINDS: readonly DeviceKind[] = ['Full', 'Agent'];

function record(json: unknown, what: string): Record<string, unknown> {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new TypeError(`The answer has no ${what}.`);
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

function oneOf<T extends string>(object: Record<string, unknown>, name: string, values: readonly T[]): T {
  const value = object[name];
  if (!values.includes(value as T)) {
    throw new TypeError(`The answer's ${name} is not one there is.`);
  }
  return value as T;
}

function date(object: Record<string, unknown>, name: string): Date {
  const value = new Date(text(object, name));
  if (Number.isNaN(value.getTime())) {
    throw new TypeError(`The answer's ${name} is not a date.`);
  }
  return value;
}

function identifiers(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) {
    throw new TypeError(`The answer's ${name} are not identifiers.`);
  }
  return [...(value as string[])];
}

function parseDevice(json: unknown): AccountDevice {
  const device = record(json, 'device');
  return {
    id: text(device, 'id'),
    name: text(device, 'name'),
    platform: oneOf(device, 'platform', PLATFORMS),
    client: oneOf(device, 'client', CLIENTS),
    kind: oneOf(device, 'kind', KINDS),
    projects:
      device.projects === null || device.projects === undefined ? null : identifiers(device.projects, 'projects'),
    signedInAt: date(device, 'signedInAt'),
    lastActiveAt: date(device, 'lastActiveAt'),
    current: device.current === true,
    encryptionPublicKey: fromBase64(text(device, 'encryptionPublicKey')),
    signingPublicKey: fromBase64(text(device, 'signingPublicKey')),
  };
}

function parseRemovedSigner(json: unknown): RemovedSigner {
  const signer = record(json, 'removed signer');
  const bound = signer.removedAtRevision;
  if (typeof bound !== 'number' || !Number.isSafeInteger(bound) || bound < 0) {
    throw new TypeError("The answer's removedAtRevision is not a revision.");
  }
  return {
    id: text(signer, 'id'),
    kind: oneOf(signer, 'kind', KINDS),
    signingPublicKey: fromBase64(text(signer, 'signingPublicKey')),
    removedAtRevision: bound,
  };
}

function parseFormerDevice(json: unknown): RemovedSigner {
  const device = record(json, 'former device');
  const name = device.name;
  if (name !== null && name !== undefined && (typeof name !== 'string' || name === '')) {
    throw new TypeError("The answer's former device name is not a name.");
  }
  return formerSigner({
    id: text(device, 'id'),
    kind: oneOf(device, 'kind', KINDS),
    name: typeof name === 'string' ? name : null,
    signingPublicKey: fromBase64(text(device, 'signingPublicKey')),
  });
}

function parseKeysDue(json: unknown): KeysDue {
  const due = record(json, 'key replacement');
  const claim = due.claim === null || due.claim === undefined ? null : record(due.claim, 'claim');
  return {
    vaultKey: due.vaultKey === true,
    contentKeyIds: identifiers(due.contentKeyIds, 'content key identifiers'),
    retiringKeyIds:
      due.retiringKeyIds === undefined ? [] : identifiers(due.retiringKeyIds, 'retiring content key identifiers'),
    claim:
      claim === null
        ? null
        : {
            deviceId: text(claim, 'deviceId'),
            deviceName: typeof claim.deviceName === 'string' ? claim.deviceName : null,
            expiresAt: date(claim, 'expiresAt'),
          },
  };
}

/** `GET /api/devices`'s answer. */
export function parseDeviceList(json: unknown): DeviceList {
  const data = record(record(json, 'answer').data, 'devices');
  if (!Array.isArray(data.devices)) {
    throw new TypeError('The answer has no devices.');
  }
  if (data.removedSigners !== undefined && !Array.isArray(data.removedSigners)) {
    throw new TypeError('The answer has no removed signers.');
  }
  if (data.formerDevices !== undefined && !Array.isArray(data.formerDevices)) {
    throw new TypeError('The answer has no former devices.');
  }
  return {
    devices: data.devices.map(parseDevice),
    keysDue:
      data.keyReplacement === null || data.keyReplacement === undefined ? null : parseKeysDue(data.keyReplacement),
    // A vault moved here (UC-55): the former devices check what they signed before the move, and no item revision.
    removedSigners: [
      ...(data.removedSigners ?? []).map(parseRemovedSigner),
      ...(data.formerDevices ?? []).map(parseFormerDevice),
    ],
  };
}

/** `DELETE /api/devices/{id}`'s answer. */
export function parseRemovedDevice(json: unknown): RemovedDevice {
  const data = record(record(json, 'answer').data, 'removed device');
  return { deviceId: text(data, 'deviceId'), keysDue: parseKeysDue(data.keyReplacement) };
}

/** `DELETE /api/devices/{id}/keys/{keyId}`'s answer (UC-60 step 3): `{ deviceId, keyId, removed, keyReplacement }`. */
export function parseTakenProject(json: unknown): TakenProject {
  const data = record(record(json, 'answer').data, 'taken project');
  return {
    deviceId: text(data, 'deviceId'),
    keyId: text(data, 'keyId'),
    removed: data.removed === true,
    keysDue: parseKeysDue(data.keyReplacement),
  };
}

/** A refusal of the device endpoints as the error a screen or the CLI acts on; anything else as it is. */
export function translateDeviceRefusal(error: unknown): unknown {
  if (!(error instanceof RemoteRefusedError)) {
    return error;
  }
  const said = (message: string) => error.serverErrors.includes(message);
  if (error.status === 429) {
    return new TooManyAttemptsError(error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS);
  }
  if (error.status === 403 && said(SERVER_MESSAGES.agentDeviceCannotRemove)) {
    return new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotRemove);
  }
  if (error.status === 409 && said(SERVER_MESSAGES.currentDeviceCannotBeRemoved)) {
    return new CurrentDeviceRemovalError();
  }
  if (error.status === 404 && said(SERVER_MESSAGES.deviceNotFound)) {
    return new DeviceNotFoundError();
  }
  // UC-60: changing an agent device's projects.
  if (error.status === 403 && said(SERVER_MESSAGES.agentDeviceCannotChangeProjects)) {
    return new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotChangeProjects);
  }
  if (error.status === 400 && said(SERVER_MESSAGES.fullDeviceHasNoProjects)) {
    return new FullDeviceHasNoProjectsError();
  }
  if (error.status === 409 && said(SERVER_MESSAGES.agentLastProject)) {
    return new AgentLastProjectError();
  }
  if (
    (error.status === 409 && said(SERVER_MESSAGES.projectKeyReplaced)) ||
    (error.status === 404 && said(SERVER_MESSAGES.contentKeyNotFound))
  ) {
    return new ProjectKeyReplacedError();
  }
  return error;
}
