import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError, TooManyAttemptsError } from '../accounts/errors';
import { SERVER_MESSAGES } from '../accounts/server-messages';
import { toBase64 } from '../encoding';
import { RemoteBadResponseError, RemoteRefusedError, RemoteUnavailableError } from '../remotes/errors';
import { ServerClient } from '../remotes/server/server-client';
import { ServerRemote } from '../remotes/server/server-remote';
import { CurrentDeviceRemovalError, DeviceNotFoundError } from './errors';

const LAPTOP = 'a1111111-0000-4000-8000-000000000000';
const AGENT = 'b2222222-0000-4000-8000-000000000000';
const PROJECT = 'c3333333-0000-4000-8000-000000000000';

interface Sent {
  method: string;
  url: string;
  authorization: string | null;
}

function remoteAnswering(status: number, body: unknown, headers: Record<string, string> = {}) {
  const sent: Sent[] = [];
  const client = new ServerClient({
    baseUrl: 'https://mosaic-api.example.net',
    accessToken: () => Promise.resolve('access-token'),
    fetch: (url, init) => {
      sent.push({ method: init.method ?? 'GET', url, authorization: new Headers(init.headers).get('authorization') });
      return Promise.resolve(new Response(JSON.stringify(body), { status, headers }));
    },
  });
  return { remote: new ServerRemote(client), sent };
}

const refused = (message: string) => ({ data: null, errors: [message], success: false });

const KEY = toBase64(new Uint8Array(32).fill(6));

function listed(overrides: Record<string, unknown> = {}) {
  return {
    id: LAPTOP,
    name: 'Laptop',
    platform: 'Linux',
    client: 'App',
    kind: 'Full',
    projects: null,
    signedInAt: '2026-12-01T10:00:00+00:00',
    lastActiveAt: '2026-12-05T09:30:00+00:00',
    current: true,
    encryptionPublicKey: KEY,
    signingPublicKey: KEY,
    ...overrides,
  };
}

describe('ServerRemote devices', () => {
  it('given the account has devices, when they are listed, then it gets each with its details and the keys due', async () => {
    // Arrange
    const { remote, sent } = remoteAnswering(200, {
      data: {
        devices: [
          listed(),
          listed({ id: AGENT, name: 'Claude', client: 'Cli', kind: 'Agent', projects: [PROJECT], current: false }),
        ],
        keyReplacement: { vaultKey: false, contentKeyIds: [PROJECT], due: true },
      },
      success: true,
    });

    // Act
    const list = await remote.listDevices();

    // Assert
    expect(sent).toEqual([
      { method: 'GET', url: 'https://mosaic-api.example.net/api/devices', authorization: 'Bearer access-token' },
    ]);
    expect(list.devices.map((device) => [device.id, device.name, device.kind, device.current])).toEqual([
      [LAPTOP, 'Laptop', 'Full', true],
      [AGENT, 'Claude', 'Agent', false],
    ]);
    expect(list.devices[0]).toMatchObject({
      platform: 'Linux',
      client: 'App',
      projects: null,
      signedInAt: new Date('2026-12-01T10:00:00+00:00'),
      lastActiveAt: new Date('2026-12-05T09:30:00+00:00'),
      encryptionPublicKey: new Uint8Array(32).fill(6),
    });
    expect(list.devices[1]?.projects).toEqual([PROJECT]);
    expect(list.keysDue).toEqual({ vaultKey: false, contentKeyIds: [PROJECT], retiringKeyIds: [], claim: null });
  });

  it('given an agent device asks, when the devices are listed, then there are no keys due for it', async () => {
    // Arrange
    const { remote } = remoteAnswering(200, { data: { devices: [listed()], keyReplacement: null }, success: true });

    // Act
    const list = await remote.listDevices();

    // Assert
    expect(list.keysDue).toBeNull();
  });

  it('given removed devices signed revisions, when the devices are listed, then each comes as a signer with its bound', async () => {
    // Arrange
    const { remote } = remoteAnswering(200, {
      data: {
        devices: [listed()],
        keyReplacement: null,
        removedSigners: [{ id: AGENT, kind: 'Agent', signingPublicKey: KEY, removedAtRevision: 12 }],
      },
      success: true,
    });

    // Act
    const list = await remote.listDevices();

    // Assert
    expect(list.devices.map((device) => device.id)).toEqual([LAPTOP]);
    expect(list.removedSigners).toEqual([
      { id: AGENT, kind: 'Agent', signingPublicKey: new Uint8Array(32).fill(6), removedAtRevision: 12 },
    ]);
  });

  it('given a vault moved here, when the devices are listed, then its former devices come as signers of no revision here', async () => {
    // Arrange
    const { remote } = remoteAnswering(200, {
      data: {
        devices: [listed()],
        keyReplacement: null,
        removedSigners: [],
        formerDevices: [
          { id: AGENT, kind: 'Agent', name: null, signingPublicKey: KEY },
          { id: PROJECT, kind: 'Full', name: 'Old laptop', signingPublicKey: KEY },
        ],
      },
      success: true,
    });

    // Act
    const list = await remote.listDevices();

    // Assert
    const key = new Uint8Array(32).fill(6);
    expect(list.removedSigners).toEqual([
      { id: AGENT, kind: 'Agent', name: null, signingPublicKey: key, removedAtRevision: 0, former: true },
      { id: PROJECT, kind: 'Full', name: 'Old laptop', signingPublicKey: key, removedAtRevision: 0, former: true },
    ]);
  });

  it('given an answer without removed signers, when the devices are listed, then there are none', async () => {
    // Arrange
    const { remote } = remoteAnswering(200, { data: { devices: [listed()], keyReplacement: null }, success: true });

    // Act
    const list = await remote.listDevices();

    // Assert
    expect(list.removedSigners).toEqual([]);
  });

  it.each([
    ['a removal revision that is not a number', { removedAtRevision: '12' }],
    ['a negative removal revision', { removedAtRevision: -1 }],
    ['a signer without a key', { signingPublicKey: '' }],
  ])(
    'given a removed signer with %s, when the devices are listed, then it is a bad response',
    async (_case, overrides) => {
      // Arrange
      const signer = { id: AGENT, kind: 'Full', signingPublicKey: KEY, removedAtRevision: 3, ...overrides };
      const { remote } = remoteAnswering(200, {
        data: { devices: [listed()], keyReplacement: null, removedSigners: [signer] },
      });

      // Act
      const act = remote.listDevices();

      // Assert
      await expect(act).rejects.toBeInstanceOf(RemoteBadResponseError);
    },
  );

  it.each([
    ['a device without a name', { name: '' }],
    ['a kind that is not one there is', { kind: 'Robot' }],
    ['a platform that is not one there is', { platform: 'Amiga' }],
    ['a date that is not one', { lastActiveAt: 'yesterday' }],
    ['projects that are not identifiers', { projects: [1] }],
  ])('given an answer with %s, when the devices are listed, then it is a bad response', async (_case, overrides) => {
    // Arrange
    const { remote } = remoteAnswering(200, { data: { devices: [listed(overrides)], keyReplacement: null } });

    // Act
    const act = remote.listDevices();

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteBadResponseError);
  });

  it('given another device, when it is removed, then it deletes it with the session and reads the keys due', async () => {
    // Arrange
    const { remote, sent } = remoteAnswering(200, {
      data: { deviceId: AGENT, keyReplacement: { vaultKey: true, contentKeyIds: [], due: true } },
      success: true,
    });

    // Act
    const removed = await remote.removeDevice(AGENT);

    // Assert
    expect(sent).toEqual([
      {
        method: 'DELETE',
        url: `https://mosaic-api.example.net/api/devices/${AGENT}`,
        authorization: 'Bearer access-token',
      },
    ]);
    expect(removed).toEqual({
      deviceId: AGENT,
      keysDue: { vaultKey: true, contentKeyIds: [], retiringKeyIds: [], claim: null },
    });
  });

  it.each([
    [409, SERVER_MESSAGES.currentDeviceCannotBeRemoved, CurrentDeviceRemovalError],
    [404, SERVER_MESSAGES.deviceNotFound, DeviceNotFoundError],
    [403, SERVER_MESSAGES.agentDeviceCannotRemove, AgentDeviceRefusedError],
    [503, 'The device cannot be removed right now. Nothing changed. Try again later.', RemoteUnavailableError],
  ])(
    'given the server answers %i, when a device is removed, then it is the error the screens act on',
    async (status, message, type) => {
      // Arrange
      const { remote } = remoteAnswering(status, refused(message));

      // Act
      const act = remote.removeDevice(AGENT);

      // Assert
      await expect(act).rejects.toBeInstanceOf(type);
    },
  );

  it('given an agent device, when it is refused, then the error says why in the server words', async () => {
    // Arrange
    const { remote } = remoteAnswering(403, refused(SERVER_MESSAGES.agentDeviceCannotRemove));

    // Act
    const act = remote.removeDevice(AGENT);

    // Assert
    await expect(act).rejects.toThrow(SERVER_MESSAGES.agentDeviceCannotRemove);
  });

  it('given too many removals, when a device is removed, then it says how long to wait', async () => {
    // Arrange
    const { remote } = remoteAnswering(429, refused(SERVER_MESSAGES.tooManyAttempts), { 'Retry-After': '120' });

    // Act
    const act = remote.removeDevice(AGENT);

    // Assert
    await expect(act).rejects.toEqual(new TooManyAttemptsError(120));
  });

  it('given a refusal it does not know, when a device is removed, then the refusal passes as it is', async () => {
    // Arrange
    const { remote } = remoteAnswering(400, refused('Something else.'));

    // Act
    const act = remote.removeDevice(AGENT);

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteRefusedError);
  });
});
