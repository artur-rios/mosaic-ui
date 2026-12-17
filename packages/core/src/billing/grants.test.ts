import { describe, expect, it } from 'vitest';

import { TooManyAttemptsError } from '../accounts/errors';
import { RemoteBadResponseError, RemoteUnavailableError } from '../remotes/errors';
import { ServerClient, type FetchLike } from '../remotes/server/server-client';
import { GrantRefusedError, GrantsClient } from './grants';

const VIEW = {
  source: 'Grant',
  plan: 'SyncPlus',
  period: null,
  status: 'Active',
  active: true,
  currentPeriodEndsAt: '2099-12-31T00:00:00+00:00',
  scheduledChange: null,
};

interface Sent {
  url: string;
  body: unknown;
  authorization: string | null;
}

function client(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): { grants: GrantsClient; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch: FetchLike = (url, init) => {
    sent.push({
      url,
      body: init.body instanceof Uint8Array ? JSON.parse(new TextDecoder().decode(init.body)) : null,
      authorization: new Headers(init.headers).get('Authorization'),
    });
    return Promise.resolve(new Response(JSON.stringify(body), { status, headers }));
  };
  const server = new ServerClient({
    baseUrl: 'https://mosaic-api.example.com',
    accessToken: () => Promise.resolve('access-token'),
    fetch,
  });
  return { grants: new GrantsClient(server), sent };
}

function refused(code: string, error: string): unknown {
  return { data: { refusal: { code, message: error } }, errors: [error], success: false };
}

describe('GrantsClient', () => {
  it('given the owner password, when a plan is granted, then the email, plan, end and password are sent with the session', async () => {
    // Arrange
    const { grants, sent } = client(200, { data: { subscription: VIEW, replaced: 'None' } });

    // Act
    const result = await grants.grant('grace@example.com', 'SyncPlus', '2099-12-31T00:00:00.000Z', {
      password: 'owner password',
    });

    // Assert
    expect(result).toEqual({
      kind: 'granted',
      subscription: { ...VIEW, plan: 'SyncPlus', period: null },
      replaced: 'None',
    });
    expect(sent).toEqual([
      {
        url: 'https://mosaic-api.example.com/api/admin/grants',
        body: {
          email: 'grace@example.com',
          plan: 'SyncPlus',
          endsAt: '2099-12-31T00:00:00.000Z',
          password: 'owner password',
        },
        authorization: 'Bearer access-token',
      },
    ]);
  });

  it('given an owner with two-factor authentication, when a plan is granted, then the challenge comes back to answer', async () => {
    // Arrange
    const { grants } = client(200, {
      data: { requiresTwoFactor: true, challengeToken: 'challenge', twoFactorMethods: ['App', 'Sms'] },
    });

    // Act
    const result = await grants.grant('grace@example.com', 'Sync', null, { password: 'owner password' });

    // Assert
    expect(result).toEqual({ kind: 'challenge', challengeToken: 'challenge', methods: ['App'] });
  });

  it('given the challenge and its code, when the grant is removed, then they are sent and the vault deletion date answered', async () => {
    // Arrange
    const { grants, sent } = client(200, {
      data: { subscription: { ...VIEW, status: 'Ended', active: false }, vaultDeletesAt: '2027-01-14T12:00:00Z' },
    });

    // Act
    const result = await grants.removeGrant('grace@example.com', { challengeToken: 'challenge', code: '123456' });

    // Assert
    expect(result).toMatchObject({ kind: 'removed', vaultDeletesAt: '2027-01-14T12:00:00Z' });
    expect(sent[0]).toMatchObject({
      url: 'https://mosaic-api.example.com/api/admin/grants/removal',
      body: { email: 'grace@example.com', challengeToken: 'challenge', code: '123456', recoveryCode: null },
    });
  });

  it.each([
    [403, 'not-owner', "Only the server's owner grants plans. Nothing changed."],
    [403, 'credentials-wrong', 'The password is wrong. Nothing changed.'],
    [404, 'account-not-found', 'No account has this email.'],
    [
      409,
      'paid-subscription-live',
      'The account pays for a plan: it must be cancelled, and the subscription ended, before a plan can be granted.',
    ],
    [409, 'no-grant', 'The account has no grant to remove.'],
    [503, 'grant-unavailable', 'Plans cannot be granted right now. Nothing changed. Try again later.'],
  ])(
    'given the server refuses with %i %s, when a plan is granted, then the refusal names its code in the server words',
    async (status, code, error) => {
      // Arrange
      const { grants } = client(status, refused(code, error));

      // Act
      const granting = grants.grant('grace@example.com', 'Sync', null, { password: 'owner password' });

      // Assert
      await expect(granting).rejects.toEqual(new GrantRefusedError(code as GrantRefusedError['code'], error));
      await expect(granting).rejects.toMatchObject({ code, message: error });
    },
  );

  it("given a refusal code this version does not know, when a plan is granted, then it is the server client's refusal", async () => {
    // Arrange
    const { grants } = client(503, refused('billing-gone', 'Gone.'));

    // Act
    const granting = grants.grant('grace@example.com', 'Sync', null, { password: 'owner password' });

    // Assert
    await expect(granting).rejects.not.toBeInstanceOf(GrantRefusedError);
  });

  it('given payments are off, when a plan is granted, then the refusal says so', async () => {
    // Arrange
    const { grants } = client(404, { errors: ['Not found.'], success: false });

    // Act
    const granting = grants.grant('grace@example.com', 'Sync', null, { password: 'owner password' });

    // Assert
    await expect(granting).rejects.toMatchObject({ code: 'payments-disabled' });
  });

  it('given too many attempts, when a plan is granted, then it says how long to wait', async () => {
    // Arrange
    const { grants } = client(429, { errors: ['Too many attempts.'], success: false }, { 'Retry-After': '30' });

    // Act
    const granting = grants.grant('grace@example.com', 'Sync', null, { password: 'owner password' });

    // Assert
    await expect(granting).rejects.toEqual(new TooManyAttemptsError(30));
  });

  it('given a server error without a refusal, when the grant is removed, then the server is unavailable', async () => {
    // Arrange
    const { grants } = client(502, {});

    // Act
    const removing = grants.removeGrant('grace@example.com', { password: 'owner password' });

    // Assert
    await expect(removing).rejects.toBeInstanceOf(RemoteUnavailableError);
  });

  it('given an answer that does not say what the grant replaced, when a plan is granted, then it is a bad response', async () => {
    // Arrange
    const { grants } = client(200, { data: { subscription: VIEW } });

    // Act
    const granting = grants.grant('grace@example.com', 'Sync', null, { password: 'owner password' });

    // Assert
    await expect(granting).rejects.toBeInstanceOf(RemoteBadResponseError);
  });
});
