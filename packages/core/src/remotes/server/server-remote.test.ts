import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../../accounts/errors';
import { NotAvailableYetError } from '../../errors';
import { RemoteBadResponseError, RemoteRefusedError, RemoteUnavailableError, RemoteVaultExistsError } from '../errors';
import type { Remote } from '../remote';
import { ServerClient } from './server-client';
import { ServerRemote } from './server-remote';
import { SAMPLE_PERSONAL_KEY_ID, sampleEnvelopes, sampleVault } from '../../testing/sample-vault';

function remoteAnswering(body: unknown): { remote: ServerRemote; urls: string[] } {
  const urls: string[] = [];
  const client = new ServerClient({
    baseUrl: 'https://mosaic-api.example.net',
    fetch: (url) => {
      urls.push(url);
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    },
  });
  return { remote: new ServerRemote(client), urls };
}

interface SentRequest {
  method: string;
  url: string;
  authorization: string | null;
  body: unknown;
}

function signedInRemote(status: number, body: unknown): { remote: ServerRemote; sent: SentRequest[] } {
  const sent: SentRequest[] = [];
  const client = new ServerClient({
    baseUrl: 'https://mosaic-api.example.net',
    accessToken: () => Promise.resolve('access-token'),
    fetch: (url, init) => {
      sent.push({
        method: init.method ?? 'GET',
        url,
        authorization: new Headers(init.headers).get('authorization'),
        body: JSON.parse(init.body as string) as unknown,
      });
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    },
  });
  return { remote: new ServerRemote(client), sent };
}

const CREATED = { data: { created: true, contentKeys: 1 }, messages: ["The vault's keys are stored."], success: true };

describe('ServerRemote.createVault', () => {
  it('given a new vault, when created, then posts its envelopes and content keys in base64 to /api/vault with the device session', async () => {
    // Arrange
    const { remote, sent } = signedInRemote(201, CREATED);
    const vault = sampleVault();

    // Act
    await remote.createVault(vault);

    // Assert
    expect(sent).toEqual([
      {
        method: 'POST',
        url: 'https://mosaic-api.example.net/api/vault',
        authorization: 'Bearer access-token',
        body: {
          passphraseEnvelope: {
            wrappedKey: 'AQID',
            salt: 'AQEBAQEBAQEBAQEBAQEBAQ==',
            opsLimit: 3,
            memLimit: 268435456,
          },
          recoveryEnvelope: { wrappedKey: 'CwwN', salt: 'CwsLCwsLCwsLCwsLCwsLCw==', opsLimit: 3, memLimit: 268435456 },
          contentKeys: [{ id: SAMPLE_PERSONAL_KEY_ID, wrappedKey: 'AQc=' }],
        },
      },
    ]);
  });

  it('given the account already has a vault, when created, then fails as existing (AF-03)', async () => {
    // Arrange
    const { remote } = signedInRemote(409, {
      errors: ['This account already has a vault. Unlock it with its passphrase.'],
    });

    // Act
    const act = remote.createVault(sampleVault());

    // Assert
    await expect(act).rejects.toThrow(RemoteVaultExistsError);
  });

  it('given an agent device, when it creates the vault, then fails as an agent device refused', async () => {
    // Arrange
    const reason = 'An agent device cannot create the vault. Use a full device.';
    const { remote } = signedInRemote(403, { errors: [reason] });

    // Act
    const act = remote.createVault(sampleVault());

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow(reason);
  });

  it("given another refusal, when the vault is created, then fails as refused with the server's reason", async () => {
    // Arrange
    const reason = 'An envelope is not one Mosaic makes.';
    const { remote } = signedInRemote(400, { errors: [reason] });

    // Act
    const act = remote.createVault(sampleVault());

    // Assert
    await expect(act).rejects.toThrow(RemoteRefusedError);
    await expect(act).rejects.toMatchObject({ status: 400, serverErrors: [reason] });
  });

  it('given the server is unavailable, when the vault is created, then fails as unavailable (AF-05)', async () => {
    // Arrange
    const { remote } = signedInRemote(503, { errors: ['The vault cannot be created right now. Try again later.'] });

    // Act
    const act = remote.createVault(sampleVault());

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
  });

  it.each([{}, { data: { created: false } }, { data: null }, null])(
    'given the answer %o, when the vault is created, then fails as a bad response',
    async (body) => {
      // Arrange
      const { remote } = signedInRemote(201, body);

      // Act
      const act = remote.createVault(sampleVault());

      // Assert
      await expect(act).rejects.toThrow(RemoteBadResponseError);
    },
  );
});

describe('ServerRemote', () => {
  it('given a server, when asked, then is of the server kind', () => {
    // Act
    const { remote } = remoteAnswering({});

    // Assert
    expect(remote.kind).toBe('server');
  });

  it('given a running server, when asked about it, then answers its version from /api/about', async () => {
    // Arrange
    const { remote, urls } = remoteAnswering({ version: '0.1.0' });

    // Act
    const about = await remote.about();

    // Assert
    expect(about).toEqual({ version: '0.1.0' });
    expect(urls).toEqual(['https://mosaic-api.example.net/api/about']);
  });

  it.each([{}, { version: 3 }, null, 'text'])(
    'given the answer %o, when asked about the server, then fails as a bad response',
    async (body) => {
      // Arrange
      const { remote } = remoteAnswering(body);

      // Act
      const act = remote.about();

      // Assert
      await expect(act).rejects.toThrow(RemoteBadResponseError);
    },
  );

  it.each<[string, (remote: Remote) => Promise<unknown>, string]>([
    ['listChanges', (remote) => remote.listChanges(null), 'UC-15'],
    ['getItem', (remote) => remote.getItem('item'), 'UC-15'],
    [
      'putItem',
      (remote) =>
        remote.putItem({
          itemId: 'item',
          baseRevision: null,
          contentKeyId: 'key',
          deviceId: 'device',
          trashedAt: null,
          signature: new Uint8Array(),
          content: new Uint8Array(),
        }),
      'UC-15',
    ],
    ['deleteItem', (remote) => remote.deleteItem('item'), 'UC-52'],
    ['getEnvelopes', (remote) => remote.getEnvelopes(), 'UC-10'],
    ['putEnvelopes', (remote) => remote.putEnvelopes(sampleEnvelopes()), 'UC-12'],
    ['listContentKeys', (remote) => remote.listContentKeys(), 'UC-10'],
    ['putContentKey', (remote) => remote.putContentKey({ keyId: 'key', wrappedKey: new Uint8Array() }), 'UC-28'],
    ['deleteContentKey', (remote) => remote.deleteContentKey('key'), 'UC-59'],
  ])(
    'given the server contract is not defined yet, when calling %s, then fails naming %s',
    async (_method, call, useCase) => {
      // Arrange
      const { remote, urls } = remoteAnswering({});

      // Act
      const act = call(remote);

      // Assert
      await expect(act).rejects.toThrow(NotAvailableYetError);
      await expect(act).rejects.toMatchObject({ useCase });
      expect(urls).toEqual([]);
    },
  );
});
