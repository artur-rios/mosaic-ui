import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError, TooManyAttemptsError } from '../accounts/errors';
import { SERVER_MESSAGES } from '../accounts/server-messages';
import { RemoteBadResponseError, RemoteRefusedError } from '../remotes/errors';
import { ServerClient } from '../remotes/server/server-client';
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
import { ServerPairing } from './server-pairing';

const PAIRING_ID = 'a1111111-0000-4000-8000-000000000000';
const KEY_ID = 'b2222222-0000-4000-8000-000000000000';
const EXPIRES = '2026-12-04T12:10:00+00:00';

interface Sent {
  method: string;
  url: string;
  authorization: string | null;
  body: unknown;
}

function pairingAnswering(status: number, body: unknown, headers: Record<string, string> = {}) {
  const sent: Sent[] = [];
  const client = new ServerClient({
    baseUrl: 'https://mosaic-api.example.net',
    accessToken: () => Promise.resolve('access-token'),
    fetch: (url, init) => {
      sent.push({
        method: init.method ?? 'GET',
        url,
        authorization: new Headers(init.headers).get('authorization'),
        body: init.body === null || init.body === undefined ? undefined : (JSON.parse(init.body as string) as unknown),
      });
      return Promise.resolve(new Response(JSON.stringify(body), { status, headers }));
    },
  });
  return { pairing: new ServerPairing(client), sent };
}

const refused = (_status: number, message: string) => ({ data: null, errors: [message], success: false });

const DEVICE = {
  name: 'New laptop',
  platform: 'Linux' as const,
  client: 'App' as const,
  encryptionPublicKey: new Uint8Array([1, 2, 3]),
  signingPublicKey: new Uint8Array([4, 5, 6]),
};

describe('ServerPairing', () => {
  it('given an agent device and its projects, when a pairing is opened, then it posts them with the session and reads the code and secret', async () => {
    // Arrange
    const { pairing, sent } = pairingAnswering(201, {
      data: {
        pairingId: PAIRING_ID,
        secret: 'secret',
        code: '7KQM4WXD',
        deviceKind: 'Agent',
        contentKeyIds: [KEY_ID],
        expiresAt: EXPIRES,
      },
      success: true,
    });

    // Act
    const opened = await pairing.openPairing('Agent', [KEY_ID]);

    // Assert
    expect(sent).toEqual([
      {
        method: 'POST',
        url: 'https://mosaic-api.example.net/api/pairings',
        authorization: 'Bearer access-token',
        body: { deviceKind: 'Agent', contentKeyIds: [KEY_ID] },
      },
    ]);
    expect(opened).toEqual({
      pairingId: PAIRING_ID,
      secret: 'secret',
      code: '7KQM4WXD',
      deviceKind: 'Agent',
      contentKeyIds: [KEY_ID],
      expiresAt: new Date(EXPIRES),
    });
  });

  it('given a full device, when a pairing is opened, then it sends no projects', async () => {
    // Arrange
    const { pairing, sent } = pairingAnswering(201, {
      data: {
        pairingId: PAIRING_ID,
        secret: 's',
        code: 'C',
        deviceKind: 'Full',
        contentKeyIds: [],
        expiresAt: EXPIRES,
      },
    });

    // Act
    await pairing.openPairing('Full', [KEY_ID]);

    // Assert
    expect(sent[0]?.body).toEqual({ deviceKind: 'Full', contentKeyIds: [] });
  });

  it("given a requested pairing, when read, then the requester's name, kind and public keys come back", async () => {
    // Arrange
    const { pairing, sent } = pairingAnswering(200, {
      data: {
        pairingId: PAIRING_ID,
        status: 'Requested',
        deviceKind: 'Full',
        contentKeyIds: [],
        expiresAt: EXPIRES,
        requester: {
          name: 'New laptop',
          platform: 'Linux',
          client: 'App',
          encryptionPublicKey: 'AQID',
          signingPublicKey: 'BAUG',
        },
      },
    });

    // Act
    const state = await pairing.getPairing(PAIRING_ID);

    // Assert
    expect(sent[0]?.url).toBe(`https://mosaic-api.example.net/api/pairings/${PAIRING_ID}`);
    expect(state.status).toBe('Requested');
    expect(state.requester).toEqual(DEVICE);
  });

  it('given an open pairing, when read, then it has no requester yet', async () => {
    // Arrange
    const { pairing } = pairingAnswering(200, {
      data: { pairingId: PAIRING_ID, status: 'Open', deviceKind: 'Full', contentKeyIds: [], expiresAt: EXPIRES },
    });

    // Act and Assert
    expect((await pairing.getPairing(PAIRING_ID)).requester).toBeNull();
  });

  it.each([
    [{ status: 'Unknown' }],
    [{ status: 'Open', deviceKind: 'Robot' }],
    [{ status: 'Open', deviceKind: 'Full', contentKeyIds: 'none' }],
    [{ status: 'Open', deviceKind: 'Full', contentKeyIds: [], expiresAt: 'later' }],
    [
      {
        status: 'Requested',
        deviceKind: 'Full',
        contentKeyIds: [],
        expiresAt: EXPIRES,
        requester: { name: 'x', platform: 'Mac', client: 'App' },
      },
    ],
  ])('given an answer that is not a pairing (%j), when read, then it is a bad response', async (data) => {
    // Arrange
    const { pairing } = pairingAnswering(200, { data: { pairingId: PAIRING_ID, ...data } });

    // Act and Assert
    await expect(pairing.getPairing(PAIRING_ID)).rejects.toBeInstanceOf(RemoteBadResponseError);
  });

  it('given sealed keys, when approved, then they go in base64 with the approval, and a decline sends none', async () => {
    // Arrange
    const { pairing, sent } = pairingAnswering(200, { data: { status: 'Approved' } });

    // Act
    await pairing.approvePairing(PAIRING_ID, [{ contentKeyId: KEY_ID, sealedKey: new Uint8Array([1, 2, 3]) }]);
    await pairing.declinePairing(PAIRING_ID);

    // Assert
    expect(sent).toEqual([
      {
        method: 'PUT',
        url: `https://mosaic-api.example.net/api/pairings/${PAIRING_ID}/approval`,
        authorization: 'Bearer access-token',
        body: { approved: true, sealedKeys: [{ contentKeyId: KEY_ID, sealedKey: 'AQID' }] },
      },
      {
        method: 'PUT',
        url: `https://mosaic-api.example.net/api/pairings/${PAIRING_ID}/approval`,
        authorization: 'Bearer access-token',
        body: { approved: false },
      },
    ]);
  });

  it('given a typed code, when the new device asks, then it sends the code normalized and its device anonymously', async () => {
    // Arrange
    const { pairing, sent } = pairingAnswering(200, {
      data: { pairingId: PAIRING_ID, claimToken: 'claim', deviceKind: 'Full', expiresAt: EXPIRES },
    });

    // Act
    const request = await pairing.requestPairing({ code: '7kqm-4wxd' }, DEVICE);

    // Assert
    expect(sent).toEqual([
      {
        method: 'PUT',
        url: 'https://mosaic-api.example.net/api/pairings/request',
        authorization: null,
        body: {
          code: '7KQM4WXD',
          device: {
            name: 'New laptop',
            platform: 'Linux',
            client: 'App',
            encryptionPublicKey: 'AQID',
            signingPublicKey: 'BAUG',
          },
        },
      },
    ]);
    expect(request).toEqual({
      pairingId: PAIRING_ID,
      claimToken: 'claim',
      deviceKind: 'Full',
      expiresAt: new Date(EXPIRES),
    });
  });

  it("given the QR code's secret, when the new device asks, then it sends the pairing's identifier and secret", async () => {
    // Arrange
    const { pairing, sent } = pairingAnswering(200, {
      data: { pairingId: PAIRING_ID, claimToken: 'claim', deviceKind: 'Full', expiresAt: EXPIRES },
    });

    // Act
    await pairing.requestPairing({ pairingId: PAIRING_ID, secret: 'secret' }, DEVICE);

    // Assert
    expect(sent[0]?.body).toMatchObject({ pairingId: PAIRING_ID, secret: 'secret' });
  });

  it('given a pairing the User has not decided on, when claimed, then it is still requested', async () => {
    // Arrange
    const { pairing, sent } = pairingAnswering(202, { data: { status: 'Requested' } });

    // Act
    const claim = await pairing.claimPairing(PAIRING_ID, 'claim');

    // Assert
    expect(claim).toEqual({ status: 'Requested' });
    expect(sent[0]).toMatchObject({
      method: 'POST',
      authorization: null,
      body: { pairingId: PAIRING_ID, claimToken: 'claim' },
    });
  });

  it('given an approved pairing, when claimed, then the session, the kind and the sealed keys come back', async () => {
    // Arrange
    const { pairing } = pairingAnswering(200, {
      data: {
        status: 'Claimed',
        accountId: 'account',
        deviceId: 'device',
        deviceKind: 'Agent',
        accessToken: 'access',
        accessTokenExpiresAt: EXPIRES,
        renewalToken: 'renewal',
        renewalTokenExpiresAt: EXPIRES,
        sealedKeys: [{ kind: 'ContentKey', contentKeyId: KEY_ID, sealedKey: 'AQID' }],
      },
    });

    // Act
    const claim = await pairing.claimPairing(PAIRING_ID, 'claim');

    // Assert
    expect(claim).toEqual({
      status: 'Claimed',
      session: {
        accountId: 'account',
        deviceId: 'device',
        accessToken: 'access',
        accessTokenExpiresAt: EXPIRES,
        renewalToken: 'renewal',
        renewalTokenExpiresAt: EXPIRES,
      },
      deviceId: 'device',
      deviceKind: 'Agent',
      sealedKeys: [
        { kind: 'ContentKey', contentKeyId: KEY_ID, contentKeyKind: null, sealedKey: new Uint8Array([1, 2, 3]) },
      ],
    });
  });

  it.each([
    [{ status: 'Gone' }],
    [
      {
        status: 'Claimed',
        accountId: 'a',
        deviceId: 'd',
        deviceKind: 'Full',
        accessToken: 'x',
        accessTokenExpiresAt: 'x',
        renewalToken: 'x',
        renewalTokenExpiresAt: 'x',
        sealedKeys: 'none',
      },
    ],
    [
      {
        status: 'Claimed',
        accountId: 'a',
        deviceId: 'd',
        deviceKind: 'Full',
        accessToken: 'x',
        accessTokenExpiresAt: 'x',
        renewalToken: 'x',
        renewalTokenExpiresAt: 'x',
        sealedKeys: [{ kind: 'Other', sealedKey: 'AQ==' }],
      },
    ],
    [
      {
        status: 'Claimed',
        accountId: 'a',
        deviceId: 'd',
        deviceKind: 'Full',
        accessToken: 'x',
        accessTokenExpiresAt: 'x',
        renewalToken: 'x',
        renewalTokenExpiresAt: 'x',
        sealedKeys: [{ kind: 'ContentKey', sealedKey: 'AQ==' }],
      },
    ],
    [
      {
        status: 'Claimed',
        accountId: 'a',
        deviceId: 'd',
        deviceKind: 'Full',
        accessToken: 'x',
        accessTokenExpiresAt: 'x',
        renewalToken: 'x',
        renewalTokenExpiresAt: 'x',
        sealedKeys: [{ kind: 'ContentKey', contentKeyId: KEY_ID, contentKeyKind: 'Team', sealedKey: 'AQ==' }],
      },
    ],
  ])('given a claim answer that is not one (%j), when claimed, then it is a bad response', async (data) => {
    // Arrange
    const { pairing } = pairingAnswering(200, { data });

    // Act and Assert
    await expect(pairing.claimPairing(PAIRING_ID, 'claim')).rejects.toBeInstanceOf(RemoteBadResponseError);
  });

  it.each([
    [404, SERVER_MESSAGES.pairingNotFound, PairingNotFoundError],
    [410, SERVER_MESSAGES.pairingExpired, PairingExpiredError],
    [410, SERVER_MESSAGES.pairingDeclined, PairingDeclinedError],
    [409, SERVER_MESSAGES.pairingAlreadyRequested, PairingAlreadyRequestedError],
    [409, SERVER_MESSAGES.pairingFinished, PairingFinishedError],
    [409, SERVER_MESSAGES.pairingNotRequested, PairingFinishedError],
    [400, SERVER_MESSAGES.projectsRequired, AgentProjectsRequiredError],
    [400, SERVER_MESSAGES.agentDeviceMustBeCli, AgentDeviceMustBeCliError],
    [403, SERVER_MESSAGES.agentDeviceCannotPair, AgentDeviceRefusedError],
    [404, SERVER_MESSAGES.vaultNotFound, VaultNotFoundError],
    [400, 'Something else.', RemoteRefusedError],
  ])('given a %i answer saying %j, when asked, then it is the matching error', async (status, message, expected) => {
    // Arrange
    const { pairing } = pairingAnswering(status, refused(status, message));

    // Act
    const asking = pairing.requestPairing({ code: '7KQM4WXD' }, DEVICE);

    // Assert
    await expect(asking).rejects.toBeInstanceOf(expected);
  });

  it('given too many attempts, when asked, then it says how long to wait', async () => {
    // Arrange
    const { pairing } = pairingAnswering(429, refused(429, SERVER_MESSAGES.tooManyAttempts), { 'Retry-After': '42' });

    // Act
    const error: unknown = await pairing.claimPairing(PAIRING_ID, 'claim').catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(TooManyAttemptsError);
    expect((error as TooManyAttemptsError).retryAfterSeconds).toBe(42);
  });

  it('given the server is unreachable, when asked, then its error passes through as it is', async () => {
    // Arrange
    const client = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      fetch: () => Promise.reject(new TypeError('offline')),
    });

    // Act
    const asking = new ServerPairing(client).claimPairing(PAIRING_ID, 'claim');

    // Assert
    await expect(asking).rejects.toMatchObject({ code: 'remote-unavailable' });
  });
});
