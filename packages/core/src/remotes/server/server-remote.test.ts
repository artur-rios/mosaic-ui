import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError, TooManyAttemptsError } from '../../accounts/errors';
import { SERVER_MESSAGES } from '../../accounts/server-messages';
import {
  ContentKeyInUseError,
  ContentKeyNotDueError,
  ContentKeysChangedError,
  KeyReplacementHeldError,
  KeyReplacementNotClaimedError,
  VaultKeyVersionChangedError,
  RemoteBadResponseError,
  RemoteContentKeyTakenError,
  RemoteEnvelopeChangedError,
  RemoteRefusedError,
  RemoteUnavailableError,
  RemoteVaultExistsError,
  PaymentOverdueError,
  SubscriptionRequiredError,
  VaultDeletedError,
} from '../errors';
import { VaultNotFoundError } from '../../vault/errors';
import { ServerClient } from './server-client';
import { ServerRemote } from './server-remote';
import { SAMPLE_PERSONAL_KEY_ID, sampleEnvelope, sampleEnvelopes, sampleVault } from '../../testing/sample-vault';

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
          contentKeys: [{ id: SAMPLE_PERSONAL_KEY_ID, kind: 'Personal', wrappedKey: 'AQc=' }],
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

  it('given a vault the server deleted, when a device uploads it again, then sends the vault key version it holds', async () => {
    // Arrange
    const { remote, sent } = signedInRemote(201, CREATED);

    // Act
    await remote.createVault({ ...sampleVault(), vaultKeyVersion: 3 });

    // Assert
    expect(sent[0]?.body).toMatchObject({ vaultKeyVersion: 3 });
  });

  it('given no subscription, when a deleted vault is uploaded again, then fails as needing one', async () => {
    // Arrange
    const { remote } = signedInRemote(402, { errors: [SERVER_MESSAGES.subscriptionRequiredToUpload] });

    // Act
    const act = remote.createVault({ ...sampleVault(), vaultKeyVersion: 1 });

    // Assert
    await expect(act).rejects.toThrow(SubscriptionRequiredError);
  });

  it('given a payment overdue, when a deleted vault is uploaded again, then fails as the payment overdue (FR-BL-15)', async () => {
    // Arrange
    const { remote } = signedInRemote(402, { errors: [SERVER_MESSAGES.paymentOverdueToUpload] });

    // Act
    const act = remote.createVault({ ...sampleVault(), vaultKeyVersion: 1 });

    // Assert
    await expect(act).rejects.toThrow(PaymentOverdueError);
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

interface ReadRequest {
  method: string;
  url: string;
  authorization: string | null;
}

function readingRemote(status: number, body: unknown): { remote: ServerRemote; sent: ReadRequest[] } {
  const sent: ReadRequest[] = [];
  const client = new ServerClient({
    baseUrl: 'https://mosaic-api.example.net',
    accessToken: () => Promise.resolve('access-token'),
    fetch: (url, init) => {
      sent.push({ method: init.method ?? 'GET', url, authorization: new Headers(init.headers).get('authorization') });
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    },
  });
  return { remote: new ServerRemote(client), sent };
}

const ENVELOPES_READ = {
  data: {
    passphraseEnvelope: { wrappedKey: 'AQID', salt: 'AQEBAQEBAQEBAQEBAQEBAQ==', opsLimit: 3, memLimit: 268435456 },
    recoveryEnvelope: { wrappedKey: 'CwwN', salt: 'CwsLCwsLCwsLCwsLCwsLCw==', opsLimit: 3, memLimit: 268435456 },
  },
  messages: ["Here are the vault's envelopes."],
  success: true,
};

describe('ServerRemote.getEnvelopes', () => {
  it('given the account has a vault, when its envelopes are read, then gets them from /api/vault with the device session, bytes decoded', async () => {
    // Arrange
    const { remote, sent } = readingRemote(200, ENVELOPES_READ);

    // Act
    const envelopes = await remote.getEnvelopes();

    // Assert
    expect(envelopes).toEqual(sampleEnvelopes());
    expect(sent).toEqual([
      { method: 'GET', url: 'https://mosaic-api.example.net/api/vault', authorization: 'Bearer access-token' },
    ]);
  });

  it('given the account has no vault, when its envelopes are read, then answers null', async () => {
    // Arrange
    const { remote } = readingRemote(404, { errors: ['This account has no vault yet. Create it in the Mosaic app.'] });

    // Act
    const envelopes = await remote.getEnvelopes();

    // Assert
    expect(envelopes).toBeNull();
  });

  it('given a vault the server deleted, when its envelopes are read, then fails as deleted with when, not as no vault', async () => {
    // Arrange
    const { remote } = readingRemote(410, {
      data: { vaultDeletedAt: '2027-01-14T03:00:00+00:00' },
      errors: [SERVER_MESSAGES.vaultDeleted],
    });

    // Act
    const act = remote.getEnvelopes();

    // Assert
    await expect(act).rejects.toThrow(VaultDeletedError);
    await expect(act).rejects.toMatchObject({ deletedAt: new Date('2027-01-14T03:00:00Z') });
  });

  it('given a vault the server deleted, when the feed is read, then fails as deleted', async () => {
    // Arrange
    const { remote } = readingRemote(410, { data: { vaultDeletedAt: null }, errors: [SERVER_MESSAGES.vaultDeleted] });

    // Act
    const act = remote.listChanges('12');

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'vault-deleted', deletedAt: null });
  });

  it('given the account no longer exists, when its envelopes are read, then fails as refused rather than answer no vault', async () => {
    // Arrange
    const { remote } = readingRemote(404, { errors: ['This account no longer exists.'] });

    // Act
    const act = remote.getEnvelopes();

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'remote-refused', status: 404 });
  });

  it('given an agent device, when it reads the envelopes, then fails as an agent device refused', async () => {
    // Arrange
    const reason =
      "An agent device cannot read the vault's envelopes. It receives only its projects' keys, through pairing.";
    const { remote } = readingRemote(403, { errors: [reason] });

    // Act
    const act = remote.getEnvelopes();

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow(reason);
  });

  it('given the server is unavailable, when the envelopes are read, then fails as unavailable', async () => {
    // Arrange
    const { remote } = readingRemote(503, {});

    // Act
    const act = remote.getEnvelopes();

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
  });

  it.each([
    {},
    { data: null },
    { data: { passphraseEnvelope: ENVELOPES_READ.data.passphraseEnvelope } },
    {
      data: {
        ...ENVELOPES_READ.data,
        recoveryEnvelope: { wrappedKey: 'CwwN', salt: 'not base64!', opsLimit: 3, memLimit: 1 },
      },
    },
    {
      data: {
        ...ENVELOPES_READ.data,
        recoveryEnvelope: { wrappedKey: 'CwwN', salt: 'AQ==', opsLimit: '3', memLimit: 1 },
      },
    },
    { data: { ...ENVELOPES_READ.data, recoveryEnvelope: { wrappedKey: 7, salt: 'AQ==', opsLimit: 3, memLimit: 1 } } },
  ])('given the answer %o, when the envelopes are read, then fails as a bad response', async (body) => {
    // Arrange
    const { remote } = readingRemote(200, body);

    // Act
    const act = remote.getEnvelopes();

    // Assert
    await expect(act).rejects.toThrow(RemoteBadResponseError);
  });
});

const REPLACED = {
  data: { replaced: true },
  messages: [SERVER_MESSAGES.passphraseEnvelopeReplaced],
  success: true,
};

const KEY_STORED = { data: { created: true }, messages: ['The content key is stored.'], success: true };
const PROJECT_KEY = {
  keyId: 'a1111111-0000-4000-8000-00000000000a',
  kind: 'Project' as const,
  wrappedKey: new Uint8Array([1, 2, 3]),
};

describe('ServerRemote.putContentKey (UC-28)', () => {
  it.each([201, 200])(
    "given a project's new key, when the server answers %i, then it was put wrapped to /api/keys/{id} with the device session",
    async (status) => {
      // Arrange
      const { remote, sent } = signedInRemote(status, { ...KEY_STORED, data: { created: status === 201 } });

      // Act
      await remote.putContentKey(PROJECT_KEY);

      // Assert
      expect(sent).toEqual([
        {
          method: 'PUT',
          url: 'https://mosaic-api.example.net/api/keys/a1111111-0000-4000-8000-00000000000a',
          authorization: 'Bearer access-token',
          body: { kind: 'Project', wrappedKey: 'AQID' },
        },
      ]);
    },
  );

  it('given another key under the identifier on the server, when put, then fails as taken', async () => {
    // Arrange
    const { remote } = signedInRemote(409, { errors: [SERVER_MESSAGES.contentKeyTaken] });

    // Act
    const act = remote.putContentKey(PROJECT_KEY);

    // Assert
    await expect(act).rejects.toThrow(RemoteContentKeyTakenError);
  });

  it('given the account has no vault, when put, then fails as there is no vault', async () => {
    // Arrange
    const { remote } = signedInRemote(404, { errors: [SERVER_MESSAGES.vaultNotFound] });

    // Act
    const act = remote.putContentKey(PROJECT_KEY);

    // Assert
    await expect(act).rejects.toThrow(VaultNotFoundError);
  });

  it('given an agent device, when it puts a key, then fails as an agent device refused', async () => {
    // Arrange
    const { remote } = signedInRemote(403, { errors: [SERVER_MESSAGES.agentDeviceCannotCreateKey] });

    // Act
    const act = remote.putContentKey(PROJECT_KEY);

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toMatchObject({ message: SERVER_MESSAGES.agentDeviceCannotCreateKey });
  });

  it('given an answer that does not say the key is stored, when put, then fails as a bad response', async () => {
    // Arrange
    const { remote } = signedInRemote(200, { data: null, success: true });

    // Act
    const act = remote.putContentKey(PROJECT_KEY);

    // Assert
    await expect(act).rejects.toThrow(RemoteBadResponseError);
  });
});

describe('ServerRemote.replacePassphraseEnvelope', () => {
  it('given a new passphrase envelope, when it replaces the one read, then puts it with the wrapped key it replaces to /api/vault/passphrase-envelope with the device session', async () => {
    // Arrange
    const { remote, sent } = signedInRemote(200, REPLACED);

    // Act
    await remote.replacePassphraseEnvelope(sampleEnvelope(40), sampleEnvelope(1));

    // Assert
    expect(sent).toEqual([
      {
        method: 'PUT',
        url: 'https://mosaic-api.example.net/api/vault/passphrase-envelope',
        authorization: 'Bearer access-token',
        body: {
          passphraseEnvelope: {
            wrappedKey: 'KCkq',
            salt: 'KCgoKCgoKCgoKCgoKCgoKA==',
            opsLimit: 3,
            memLimit: 268435456,
          },
          replacedWrappedKey: 'AQID',
        },
      },
    ]);
  });

  it('given the envelope was replaced since it was read, when replaced, then fails as changed', async () => {
    // Arrange
    const { remote } = signedInRemote(409, { errors: [SERVER_MESSAGES.passphraseEnvelopeChanged] });

    // Act
    const act = remote.replacePassphraseEnvelope(sampleEnvelope(40), sampleEnvelope(1));

    // Assert
    await expect(act).rejects.toThrow(RemoteEnvelopeChangedError);
  });

  it('given the account has no vault, when replaced, then fails as there is no vault', async () => {
    // Arrange
    const { remote } = signedInRemote(404, { errors: [SERVER_MESSAGES.vaultNotFound] });

    // Act
    const act = remote.replacePassphraseEnvelope(sampleEnvelope(40), sampleEnvelope(1));

    // Assert
    await expect(act).rejects.toThrow(VaultNotFoundError);
  });

  it('given an agent device, when it replaces the envelope, then fails as an agent device refused', async () => {
    // Arrange
    const { remote } = signedInRemote(403, { errors: [SERVER_MESSAGES.agentDeviceCannotChangePassphrase] });

    // Act
    const act = remote.replacePassphraseEnvelope(sampleEnvelope(40), sampleEnvelope(1));

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toMatchObject({ message: SERVER_MESSAGES.agentDeviceCannotChangePassphrase });
  });

  it('given too many changes, when replaced, then fails as too many attempts with the wait the server asked', async () => {
    // Arrange
    const client = new ServerClient({
      baseUrl: 'https://mosaic-api.example.net',
      accessToken: () => Promise.resolve('access-token'),
      fetch: () =>
        Promise.resolve(
          new Response(JSON.stringify({ errors: [SERVER_MESSAGES.tooManyAttempts] }), {
            status: 429,
            headers: { 'Retry-After': '42' },
          }),
        ),
    });

    // Act
    const act = new ServerRemote(client).replacePassphraseEnvelope(sampleEnvelope(40), sampleEnvelope(1));

    // Assert
    await expect(act).rejects.toThrow(TooManyAttemptsError);
    await expect(act).rejects.toMatchObject({ retryAfterSeconds: 42 });
  });

  it("given another refusal, when replaced, then fails as refused with the server's reason", async () => {
    // Arrange
    const { remote } = signedInRemote(400, { errors: ['An envelope is not one Mosaic makes.'] });

    // Act
    const act = remote.replacePassphraseEnvelope(sampleEnvelope(40), sampleEnvelope(1));

    // Assert
    await expect(act).rejects.toThrow(RemoteRefusedError);
    await expect(act).rejects.toMatchObject({ status: 400, serverErrors: ['An envelope is not one Mosaic makes.'] });
  });

  it('given the server is unavailable, when replaced, then fails as unavailable', async () => {
    // Arrange
    const { remote } = signedInRemote(503, { errors: [SERVER_MESSAGES.passphraseChangeUnavailable] });

    // Act
    const act = remote.replacePassphraseEnvelope(sampleEnvelope(40), sampleEnvelope(1));

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
  });

  it.each([{}, { data: { replaced: false } }, { data: null }, null])(
    'given the answer %o, when replaced, then fails as a bad response',
    async (body) => {
      // Arrange
      const { remote } = signedInRemote(200, body);

      // Act
      const act = remote.replacePassphraseEnvelope(sampleEnvelope(40), sampleEnvelope(1));

      // Assert
      await expect(act).rejects.toThrow(RemoteBadResponseError);
    },
  );
});

describe('ServerRemote.listContentKeys', () => {
  it('given the vault has content keys, when listed, then gets them from /api/keys with the device session, sorted by identifier', async () => {
    // Arrange
    const { remote, sent } = readingRemote(200, {
      data: {
        contentKeys: [
          { id: 'b2222222-0000-4000-8000-000000000000', kind: 'Personal', wrappedKey: 'AQc=' },
          { id: 'a1111111-0000-4000-8000-000000000000', kind: 'Project', wrappedKey: 'Ags=' },
        ],
      },
    });

    // Act
    const keys = await remote.listContentKeys();

    // Assert
    expect(keys).toEqual([
      { keyId: 'a1111111-0000-4000-8000-000000000000', kind: 'Project', wrappedKey: new Uint8Array([2, 11]) },
      { keyId: 'b2222222-0000-4000-8000-000000000000', kind: 'Personal', wrappedKey: new Uint8Array([1, 7]) },
    ]);
    expect(sent).toEqual([
      { method: 'GET', url: 'https://mosaic-api.example.net/api/keys', authorization: 'Bearer access-token' },
    ]);
  });

  it('given no content keys, when listed, then answers none', async () => {
    // Arrange
    const { remote } = readingRemote(200, { data: { contentKeys: [] } });

    // Act
    const keys = await remote.listContentKeys();

    // Assert
    expect(keys).toEqual([]);
  });

  it.each([
    {},
    { data: {} },
    { data: { contentKeys: [{ id: 3, kind: 'Personal', wrappedKey: 'AQc=' }] } },
    { data: { contentKeys: [{ id: 'a', kind: 'Personal', wrappedKey: '!' }] } },
    { data: { contentKeys: [{ id: 'a', wrappedKey: 'AQc=' }] } },
    { data: { contentKeys: [{ id: 'a', kind: 'personal', wrappedKey: 'AQc=' }] } },
    { data: { contentKeys: [{ id: 'a', kind: 'Agent', wrappedKey: 'AQc=' }] } },
  ])('given the answer %o, when the content keys are listed, then fails as a bad response', async (body) => {
    // Arrange
    const { remote } = readingRemote(200, body);

    // Act
    const act = remote.listContentKeys();

    // Assert
    await expect(act).rejects.toThrow(RemoteBadResponseError);
  });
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
});

/** A signed-in remote answering `status` and `body`, recording each request with its body as JSON, bytes included. */
function replying(status: number, body: unknown): { remote: ServerRemote; sent: SentRequest[] } {
  const sent: SentRequest[] = [];
  const client = new ServerClient({
    baseUrl: 'https://mosaic-api.example.net',
    accessToken: () => Promise.resolve('access-token'),
    fetch: (url, init) => {
      const raw = init.body;
      const text =
        raw === undefined || raw === null
          ? null
          : typeof raw === 'string'
            ? raw
            : new TextDecoder().decode(raw as Uint8Array);
      sent.push({
        method: init.method ?? 'GET',
        url,
        authorization: new Headers(init.headers).get('authorization'),
        body: text === null || text === '' ? null : (JSON.parse(text) as unknown),
      });
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    },
  });
  return { remote: new ServerRemote(client), sent };
}

const refused = (message: string) => ({ data: null, errors: [message], success: false });

describe('ServerRemote replacing keys (UC-59)', () => {
  const claim = {
    deviceId: 'd1111111-0000-4000-8000-000000000000',
    deviceName: 'Laptop',
    expiresAt: '2026-12-14T10:02:00Z',
  };

  it('given no other claim, when the key replacement is claimed, then puts /api/keys/replacement-claim and answers the claim', async () => {
    // Arrange
    const { remote, sent } = replying(200, { data: claim, messages: [], success: true });

    // Act
    const answer = await remote.claimKeyReplacement();

    // Assert
    expect(sent[0]).toMatchObject({ method: 'PUT', url: 'https://mosaic-api.example.net/api/keys/replacement-claim' });
    expect(answer).toEqual({ deviceId: claim.deviceId, deviceName: 'Laptop', expiresAt: new Date(claim.expiresAt) });
  });

  it('given another device holds the claim, when claimed, then fails as held naming that device', async () => {
    // Arrange
    const { remote } = replying(409, {
      data: claim,
      errors: [SERVER_MESSAGES.keyReplacementHeldElsewhere],
      success: false,
    });

    // Act
    const act = remote.claimKeyReplacement();

    // Assert
    await expect(act).rejects.toThrow(KeyReplacementHeldError);
    await expect(act).rejects.toMatchObject({ claim: { deviceName: 'Laptop' } });
  });

  it('given an agent device, when it claims, then fails as an agent device refused', async () => {
    // Arrange
    const { remote } = replying(403, refused(SERVER_MESSAGES.agentDeviceCannotReplaceKeys));

    // Act
    const act = remote.claimKeyReplacement();

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
  });

  it('given a claim, when released, then deletes /api/keys/replacement-claim', async () => {
    // Arrange
    const { remote, sent } = replying(200, { data: {}, messages: [], success: true });

    // Act
    await remote.releaseKeyReplacement();

    // Assert
    expect(sent[0]).toMatchObject({
      method: 'DELETE',
      url: 'https://mosaic-api.example.net/api/keys/replacement-claim',
    });
  });

  it('given a vault key replacement, when stored, then puts its envelopes, keys and seals in base64 to /api/vault/envelopes and answers the new version', async () => {
    // Arrange
    const { remote, sent } = replying(200, { data: { vaultKeyVersion: 2 }, messages: [], success: true });

    // Act
    const version = await remote.replaceVaultKey({
      vaultKeyVersion: 1,
      envelopes: sampleEnvelopes(),
      contentKeys: [
        { keyId: 'k1', kind: 'Personal', wrappedKey: new Uint8Array([1]) },
        { keyId: 'k2', kind: 'Personal', wrappedKey: new Uint8Array([2]), replaces: 'k1' },
      ],
      seals: [{ deviceId: 'd1', contentKeyId: null, sealedKey: new Uint8Array([3]) }],
    });

    // Assert
    expect(version).toBe(2);
    expect(sent[0]).toMatchObject({
      method: 'PUT',
      url: 'https://mosaic-api.example.net/api/vault/envelopes',
      body: {
        vaultKeyVersion: 1,
        contentKeys: [
          { id: 'k1', kind: 'Personal', wrappedKey: 'AQ==' },
          { id: 'k2', kind: 'Personal', wrappedKey: 'Ag==', replaces: 'k1' },
        ],
        sealedKeys: [{ deviceId: 'd1', sealedKey: 'Aw==' }],
      },
    });
  });

  it.each<[string, Error]>([
    [SERVER_MESSAGES.vaultKeyVersionChanged, new VaultKeyVersionChangedError()],
    [SERVER_MESSAGES.contentKeysChanged, new ContentKeysChangedError()],
    [SERVER_MESSAGES.keyReplacementNotClaimed, new KeyReplacementNotClaimedError()],
    [SERVER_MESSAGES.vaultKeyNotDue, new ContentKeyNotDueError()],
  ])(
    'given the server refuses with "%s", when the vault key is replaced, then fails as that refusal',
    async (message, error) => {
      // Arrange
      const { remote } = replying(409, refused(message));

      // Act
      const act = remote.replaceVaultKey({
        vaultKeyVersion: 1,
        envelopes: sampleEnvelopes(),
        contentKeys: [],
        seals: [],
      });

      // Assert
      await expect(act).rejects.toThrow(error.constructor);
    },
  );

  it('given a successor of a project key, when put, then sends the key it replaces', async () => {
    // Arrange
    const { remote, sent } = replying(201, { data: { created: true }, messages: [], success: true });

    // Act
    await remote.putContentKey({ keyId: 'k2', kind: 'Project', wrappedKey: new Uint8Array([2]), replaces: 'k1' });

    // Assert
    expect(sent[0]?.body).toEqual({ kind: 'Project', wrappedKey: 'Ag==', replaces: 'k1' });
  });

  it('given a successor of a key that is not due, when put, then fails as not due', async () => {
    // Arrange
    const { remote } = replying(409, refused(SERVER_MESSAGES.contentKeyNotDue));

    // Act
    const act = remote.putContentKey({ keyId: 'k2', kind: 'Project', wrappedKey: new Uint8Array([2]), replaces: 'k1' });

    // Assert
    await expect(act).rejects.toThrow(ContentKeyNotDueError);
  });

  it('given seals for a device, when sealed, then puts them to /api/devices/{id}/keys', async () => {
    // Arrange
    const { remote, sent } = replying(200, { data: { deviceId: 'd2', sealed: 1 }, messages: [], success: true });

    // Act
    await remote.sealKeys('d2', [{ contentKeyId: 'k2', sealedKey: new Uint8Array([4]) }]);

    // Assert
    expect(sent[0]).toMatchObject({
      method: 'PUT',
      url: 'https://mosaic-api.example.net/api/devices/d2/keys',
      body: { keys: [{ contentKeyId: 'k2', sealedKey: 'BA==' }] },
    });
  });

  it('given a removed device, when keys are sealed to it, then fails as no such device', async () => {
    // Arrange
    const { remote } = replying(404, refused(SERVER_MESSAGES.deviceNotFound));

    // Act
    const act = remote.sealKeys('d2', []);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'device-not-found' });
  });

  it('given a replaced key no item uses, when retired, then deletes /api/keys/{id} and answers true', async () => {
    // Arrange
    const { remote, sent } = replying(200, { data: { id: 'k1', retired: true }, messages: [], success: true });

    // Act
    const retired = await remote.retireContentKey('k1');

    // Assert
    expect(retired).toBe(true);
    expect(sent[0]).toMatchObject({ method: 'DELETE', url: 'https://mosaic-api.example.net/api/keys/k1' });
  });

  it('given a key an item still uses, when retired, then fails as in use', async () => {
    // Arrange
    const { remote } = replying(409, refused(SERVER_MESSAGES.contentKeyInUse));

    // Act
    const act = remote.retireContentKey('k1');

    // Assert
    await expect(act).rejects.toThrow(ContentKeyInUseError);
  });

  it('given a key the vault no longer has, when retired, then answers false', async () => {
    // Arrange
    const { remote } = replying(404, refused(SERVER_MESSAGES.contentKeyNotFound));

    // Act
    const retired = await remote.retireContentKey('k1');

    // Assert
    expect(retired).toBe(false);
  });

  it('given keys sealed to the device, when read, then answers the vault key and the content keys with what they replace', async () => {
    // Arrange
    const { remote } = replying(200, {
      data: {
        vaultKeyVersion: 2,
        contentKeys: [{ id: 'k2', kind: 'Project', wrappedKey: 'AQ==', replaces: 'k1' }],
        sealedKeys: [
          { kind: 'VaultKey', sealedKey: 'AQ==' },
          { kind: 'ContentKey', contentKeyId: 'k2', contentKeyKind: 'Project', replaces: 'k1', sealedKey: 'Ag==' },
        ],
      },
      messages: [],
      success: true,
    });

    // Act
    const sealed = await remote.sealedKeys();
    const keys = await remote.listContentKeys();
    const version = await remote.vaultKeyVersion();

    // Assert
    expect(sealed).toEqual({
      vaultKeyVersion: 2,
      vaultKey: new Uint8Array([1]),
      contentKeys: [{ keyId: 'k2', kind: 'Project', sealedKey: new Uint8Array([2]), replaces: 'k1' }],
    });
    expect(keys).toEqual([{ keyId: 'k2', kind: 'Project', wrappedKey: new Uint8Array([1]), replaces: 'k1' }]);
    expect(version).toBe(2);
  });
});

describe("ServerRemote changing an agent device's projects (UC-60)", () => {
  const due = { vaultKey: false, contentKeyIds: ['k1'], retiringKeyIds: [], claim: null };

  it('given projects to give, when given, then puts their keys sealed to /api/devices/{id}/keys', async () => {
    // Arrange
    const { remote, sent } = replying(200, { data: { deviceId: 'd2', sealed: 1 }, messages: [], success: true });

    // Act
    await remote.addAgentProjects('d2', [{ contentKeyId: 'k2', sealedKey: new Uint8Array([4]) }]);

    // Assert
    expect(sent[0]).toMatchObject({
      method: 'PUT',
      url: 'https://mosaic-api.example.net/api/devices/d2/keys',
      body: { keys: [{ contentKeyId: 'k2', sealedKey: 'BA==' }] },
    });
  });

  it('given a project of the device, when taken, then deletes its key there and answers the keys due', async () => {
    // Arrange
    const { remote, sent } = replying(200, {
      data: { deviceId: 'd2', keyId: 'k1', removed: true, keyReplacement: due },
      messages: [],
      success: true,
    });

    // Act
    const taken = await remote.takeAgentProject('d2', 'k1');

    // Assert
    expect(sent[0]).toMatchObject({ method: 'DELETE', url: 'https://mosaic-api.example.net/api/devices/d2/keys/k1' });
    expect(taken).toEqual({
      deviceId: 'd2',
      keyId: 'k1',
      removed: true,
      keysDue: { vaultKey: false, contentKeyIds: ['k1'], retiringKeyIds: [], claim: null },
    });
  });

  it.each([
    [409, SERVER_MESSAGES.agentLastProject, 'agent-last-project'],
    [409, SERVER_MESSAGES.projectKeyReplaced, 'project-key-replaced'],
    [404, SERVER_MESSAGES.contentKeyNotFound, 'project-key-replaced'],
    [404, SERVER_MESSAGES.deviceNotFound, 'device-not-found'],
    [400, SERVER_MESSAGES.fullDeviceHasNoProjects, 'full-device-has-no-projects'],
    [403, SERVER_MESSAGES.agentDeviceCannotChangeProjects, 'agent-device-refused'],
  ])(
    'given the server refusing with %i "%s", when a project is taken, then fails as %s',
    async (status, message, code) => {
      // Arrange
      const { remote } = replying(status, refused(message));

      // Act
      const act = remote.takeAgentProject('d2', 'k1');

      // Assert
      await expect(act).rejects.toMatchObject({ code });
    },
  );

  it('given a key replaced meanwhile, when a project is given, then fails as replaced', async () => {
    // Arrange
    const { remote } = replying(400, refused(SERVER_MESSAGES.sealedKeysInvalid));

    // Act
    const act = remote.addAgentProjects('d2', [{ contentKeyId: 'k2', sealedKey: new Uint8Array([4]) }]);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'project-key-replaced' });
  });

  it('given another device replacing the keys, when a project is given, then fails naming the claim', async () => {
    // Arrange
    const { remote } = replying(409, refused(SERVER_MESSAGES.keyReplacementHeldElsewhere));

    // Act
    const act = remote.addAgentProjects('d2', [{ contentKeyId: 'k2', sealedKey: new Uint8Array([4]) }]);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'key-replacement-held' });
  });

  it("given an agent device's keys, when read, then its projects are the keys sealed to it", async () => {
    // Arrange
    const { remote } = replying(200, {
      data: {
        vaultKeyVersion: 1,
        sealedKeys: [{ kind: 'ContentKey', contentKeyId: 'k2', contentKeyKind: 'Project', sealedKey: 'Ag==' }],
      },
      messages: [],
      success: true,
    });

    // Act
    const sealed = await remote.sealedKeys();

    // Assert
    expect(sealed.projects).toEqual(['k2']);
  });
});
